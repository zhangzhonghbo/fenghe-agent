use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use tokio_tungstenite::tungstenite::Message;

use crate::error::{AppError, AppResult};
use crate::types::{
    known_providers, ExtensionStatus, ProviderRateStatus, RelayRateLimit, RelayTab,
};

pub struct RelayState {
    pub status: Mutex<ExtensionStatus>,
    /// 本机鉴权 token：扩展连接时必须携带（ws url query + hello 消息）
    pub auth_token: String,
    pub outbound: Mutex<Option<UnboundedSender<Message>>>,
    /// 当前连接代号：只有最新连接的 hello 才算「真正就绪」，
    /// 旧连接断开时也不会误清新连接的 outbound。
    pub generation: std::sync::atomic::AtomicU64,
    /// 平台流式回答广播：ask_web 等订阅者按 requestId/provider 过滤
    pub stream_tx: broadcast::Sender<Value>,
    /// SSE 跨 chunk 行缓冲：(requestId, provider) -> (未完结行, 快照已出现)
    pub sse_pending: Mutex<HashMap<(String, String), (String, bool)>>,
}

impl Default for RelayState {
    fn default() -> Self {
        Self {
            status: Mutex::new(ExtensionStatus {
                connected: false,
                ws_url: format!("ws://127.0.0.1:{}", crate::types::RELAY_PORT),
                extension_version: String::new(),
                tabs: Vec::new(),
                rate_statuses: Vec::new(),
                rate_limit: crate::store::load_settings_from_disk().relay,
                providers: known_providers(),
                last_hello_at: None,
                last_ping_at: None,
            }),
            auth_token: crate::paths::relay_token(),
            outbound: Mutex::new(None),
            generation: std::sync::atomic::AtomicU64::new(0),
            stream_tx: broadcast::channel(2048).0,
            sse_pending: Mutex::new(HashMap::new()),
        }
    }
}

/// 在应用启动时拉起本地中继 WebSocket 服务
pub fn spawn_server(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{}", crate::types::RELAY_PORT);
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(e) => {
                let _ = app.emit(
                    "relay-server-error",
                    json!({ "error": format!("本地中继端口 {} 启动失败: {e}", crate::types::RELAY_PORT) }),
                );
                return;
            }
        };
        let _ = app.emit("relay-server-ready", json!({ "url": addr }));
        // 把鉴权 token 写进扩展目录（用户加载的副本 + app 内置副本），扩展经
        // chrome.runtime.getURL('token.json') 读取，实现本机握手校验
        let token = app.state::<RelayState>().auth_token.clone();
        let home_dir = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_default();
        for dir in [
            std::path::PathBuf::from(format!("{}/FengheExtension", home_dir)),
            std::env::current_exe()
                .ok()
                .and_then(|p| p.ancestors().nth(3).map(|d| d.join("Resources/extension")))
                .unwrap_or_default(),
        ] {
            if dir.is_dir() {
                let _ = std::fs::write(dir.join("token.json"), format!("{{\"token\":\"{}\"}}", token));
            }
        }
        loop {
            match listener.accept().await {
                Ok((stream, _peer)) => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = handle_connection(app, stream).await {
                            eprintln!("[relay] connection error: {e}");
                        }
                    });
                }
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
            }
        }
    });
}

async fn handle_connection(app: AppHandle, stream: tokio::net::TcpStream) -> AppResult<()> {
    // 鉴权：握手请求必须带 ?token=<relay_token>，不匹配直接拒绝
    let expect = app.state::<RelayState>().auth_token.clone();
    let ws = tokio_tungstenite::accept_hdr_async(
        stream,
        |req: &http::Request<()>, resp: tungstenite::handshake::server::Response| {
        let ok = req.uri().query().and_then(|q| {
            q.split('&').find_map(|kv| {
                let (k, v) = kv.split_once('=')?;
                (k == "token").then(|| v.to_string())
            })
        });
            match ok {
                Some(t) if t == expect => Ok(resp),
                _ => {
                    let mut e = tungstenite::handshake::server::ErrorResponse::new(Some("unauthorized".to_string()));
                    *e.status_mut() = http::StatusCode::UNAUTHORIZED;
                    Err(e)
                }
            }
        },
    )
    .await
    .map_err(|e| AppError::Message(format!("WebSocket 握手失败或鉴权被拒: {e}")))?;
    let (mut sink, mut source) = ws.split();
    let (tx, mut rx) = unbounded_channel::<Message>();

    let generation = {
        let state = app.state::<RelayState>();
        *state.outbound.lock().unwrap() = Some(tx);
        {
            let mut st = state.status.lock().unwrap();
            // 连接建立后仍需等待扩展 hello 才算就绪
            st.connected = false;
            st.tabs.clear();
            st.ws_url = format!("ws://127.0.0.1:{}", crate::types::RELAY_PORT);
        }
        state
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    };

    // 发送任务
    let send_task = tauri::async_runtime::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    });

    // 接收循环
    while let Some(incoming) = source.next().await {
        let msg = match incoming {
            Ok(m) => m,
            Err(_) => break,
        };
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    handle_extension_message(&app, v, generation);
                }
            }
            Message::Ping(p) => {
                let sender = {
                    let state = app.state::<RelayState>();
                    let guard = state.outbound.lock().unwrap();
                    guard.clone()
                };
                if let Some(tx) = sender {
                    let _ = tx.send(Message::Pong(p));
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
    {
        let state = app.state::<RelayState>();
        let is_current =
            state.generation.load(std::sync::atomic::Ordering::SeqCst) == generation;
        if is_current {
            *state.outbound.lock().unwrap() = None;
            let mut st = state.status.lock().unwrap();
            st.connected = false;
            st.tabs.clear();
            st.rate_statuses.clear();
            st.extension_version.clear();
            st.last_hello_at = None;
        }
    }
    let _ = app.emit("relay-status", json!({ "connected": false }));
    Ok(())
}

fn handle_extension_message(app: &AppHandle, v: Value, generation: u64) {
    let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let state = app.state::<RelayState>();
    // 旧连接迟到的事件不应覆盖新连接的状态
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return;
    }
    match ty {
        "hello" => {
            // 消息级二次校验：token 不对视为非法客户端
            let msg_token = v.get("token").and_then(|t| t.as_str()).unwrap_or("");
            if msg_token != state.auth_token {
                return;
            }
            let mut st = state.status.lock().unwrap();
            st.connected = true;
            st.extension_version = v.get("extensionVersion").and_then(|x| x.as_str()).unwrap_or("").to_string();
            st.last_hello_at = Some(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
            if let Some(tabs) = v.get("tabs").and_then(|t| t.as_array()) {
                st.tabs = tabs.iter().filter_map(parse_tab).collect();
            }
            drop(st);
            let _ = app.emit("relay-status", json!({ "connected": true }));
            let _ = app.emit("relay-hello", v);
        }
        "ping" => {
            // 扩展心跳：更新 last_ping_at + tabs（含登录态）
            let mut st = state.status.lock().unwrap();
            st.last_ping_at = Some(chrono::Local::now().to_rfc3339());
            if let Some(tabs) = v.get("tabs").and_then(|t| t.as_array()) {
                st.tabs = tabs.iter().filter_map(parse_tab).collect();
            }
            drop(st);
        }
        "tabs_updated" => {
            let tabs: Vec<RelayTab> = v
                .get("tabs")
                .and_then(|t| t.as_array())
                .map(|arr| arr.iter().filter_map(parse_tab).collect())
                .unwrap_or_default();
            state.status.lock().unwrap().tabs = tabs.clone();
            let _ = app.emit("relay-tabs", json!({ "tabs": tabs }));
        }
        "rate_limit_status" => {
            let statuses: Vec<ProviderRateStatus> = v
                .get("statuses")
                .and_then(|t| t.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|s| ProviderRateStatus {
                            provider: s.get("provider").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                            queue_length: s.get("queueLength").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                            cooldown_ms: s.get("cooldownMs").and_then(|x| x.as_u64()).unwrap_or(0),
                            recent_count: s.get("recentCount").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                            max_rpm: s.get("maxRpm").and_then(|x| x.as_u64()).unwrap_or(12) as u32,
                        })
                        .collect()
                })
                .unwrap_or_default();
            state.status.lock().unwrap().rate_statuses = statuses;
        }
        "stream_start" | "stream_raw_chunk" | "stream_done" | "stream_error" | "rate_limit_wait" => {
            if ty == "stream_raw_chunk" {
                let raw = v.get("rawChunk").and_then(|r| r.as_str()).unwrap_or("").to_string();
                let snap = v.get("isSnapshotJson").and_then(|x| x.as_bool()).unwrap_or(false);
                let rid = v.get("requestId").and_then(|r| r.as_str()).unwrap_or("").to_string();
                let prov = v.get("provider").and_then(|p| p.as_str()).unwrap_or("").to_string();
                let key = (rid.clone(), prov.clone());
                let mut sse_pending = state.sse_pending.lock().unwrap();
                let entry = sse_pending.entry(key).or_insert_with(|| (String::new(), false));
                let delta = extract_delta_buffered(&raw, snap, &mut entry.0, &mut entry.1);
                let is_snapshot_chunk = snap;
                if ty == "stream_done" || ty == "stream_error" {
                    sse_pending.remove(&(rid.clone(), prov.clone()));
                }
                drop(sse_pending);
                if !delta.is_empty() {
                    let _ = app.emit(
                        "relay-delta",
                        json!({
                            "requestId": rid,
                            "provider": prov,
                            "delta": delta,
                            "isSnapshot": is_snapshot_chunk,
                        }),
                    );
                }
            } else if ty == "stream_done" || ty == "stream_error" {
                let rid = v.get("requestId").and_then(|r| r.as_str()).unwrap_or("").to_string();
                let prov = v.get("provider").and_then(|p| p.as_str()).unwrap_or("").to_string();
                if let Some((pending, _)) = state.sse_pending.lock().unwrap().remove(&(rid.clone(), prov.clone())) {
                    // 冲刷残行：尽力提取可见正文，避免流结束时丢尾巴
                    if !pending.trim().is_empty() {
                        let tail = flush_pending_text(&pending);
                        if !tail.is_empty() {
                            let _ = app.emit(
                                "relay-delta",
                                json!({ "requestId": rid, "provider": prov, "delta": tail, "isSnapshot": false }),
                            );
                        }
                    }
                }
            }
            let _ = state.stream_tx.send(v.clone());
            let _ = app.emit("relay-stream", v);
        }
        "stream_debug" => {
            let sample = v.get("sample").and_then(|x| x.as_str()).unwrap_or("");
            let prov = v.get("provider").and_then(|p| p.as_str()).unwrap_or("");
            let rid = v.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            let dir = crate::paths::app_data_dir().join("logs");
            let _ = std::fs::create_dir_all(&dir);
            let line = format!(
                "[{}] provider={} rid={} sample_first_1200_chars:\n{}\n----\n",
                chrono::Local::now().format("%H:%M:%S"),
                prov,
                rid,
                sample
            );
            let log_path = dir.join("relay-debug.log");
            // 简易轮转：超过 1MB 时砍掉前一半，避免无限膨胀
            if let Ok(meta) = std::fs::metadata(&log_path) {
                if meta.len() > 1024 * 1024 {
                    if let Ok(old) = std::fs::read_to_string(&log_path) {
                        let half = &old[old.len() / 2..];
                        let _ = std::fs::write(&log_path, half);
                    }
                }
            }
            let _ = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
                .and_then(|mut f| std::io::Write::write_all(&mut f, line.as_bytes()));
            let _ = app.emit("relay-debug", json!({ "provider": prov, "sample": sample }));
        }
        "pong" => {}
        _ => {
            let _ = app.emit("relay-event", v);
        }
    }
}

fn parse_tab(t: &Value) -> Option<RelayTab> {
    Some(RelayTab {
        logged_in: t.get("loggedIn").and_then(|x| x.as_bool()),
        tab_id: t.get("tabId").and_then(|x| x.as_i64()).unwrap_or(-1),
        provider: t.get("provider").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        title: t.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        url: t.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        active: t.get("active").and_then(|x| x.as_bool()).unwrap_or(false),
        ready: t.get("ready").and_then(|x| x.as_bool()).unwrap_or(false),
        supports_streaming: t.get("supportsStreaming").and_then(|x| x.as_bool()).unwrap_or(false),
    })
}

fn send_to_extension(app: &AppHandle, v: Value) -> AppResult<()> {
    let state = app.state::<RelayState>();
    let guard = state.outbound.lock().unwrap();
    match guard.as_ref() {
        Some(tx) => tx
            .send(Message::Text(v.to_string().into()))
            .map_err(|_| AppError::Message("向浏览器扩展发送指令失败，连接可能已断开".into())),
        None => Err(AppError::Message(
            "浏览器扩展尚未连接。请先在 Chrome 中加载并启用「风合智能体 Web 中继」扩展。".into(),
        )),
    }
}

#[tauri::command]
pub fn get_extension_status(state: State<'_, RelayState>) -> AppResult<ExtensionStatus> {
    Ok(state.status.lock().unwrap().clone())
}

/// 连接中心：综合状态（中继+扩展+各平台 tab 就绪/登录态）——前端一键自愈依据
#[tauri::command]
pub fn connection_center(state: State<'_, RelayState>) -> AppResult<Value> {
    let st = state.status.lock().unwrap().clone();
    let ping_age: Option<i64> = st.last_ping_at.as_ref().and_then(|t| {
        chrono::DateTime::parse_from_rfc3339(t).ok().map(|x| (chrono::Local::now() - x.with_timezone(&chrono::Local)).num_seconds())
    });
    // 心跳 90 秒内算活
    let ext_alive = st.connected && ping_age.map(|a| a < 90).unwrap_or(true);
    let providers: Vec<Value> = ["deepseek", "yuanbao", "doubao", "qianwen"]
        .iter()
        .map(|p| {
            let meta = st.providers.iter().find(|m| &m.id == p);
            let tabs: Vec<&RelayTab> = st.tabs.iter().filter(|t| &t.provider == p).collect();
            let ready = tabs.iter().any(|t| t.ready);
            let logged = tabs.iter().find_map(|t| t.logged_in);
            json!({
                "id": p,
                "name": meta.map(|m| m.name.clone()).unwrap_or_else(|| p.to_string()),
                "url": meta.map(|m| m.url.clone()).unwrap_or_default(),
                "tabCount": tabs.len(),
                "ready": ready,
                "loggedIn": logged,
                // 状态码：ok=就绪已登录 warn=有tab但登录存疑 none=无tab
                "state": if ready && logged != Some(false) { "ok" } else if ready { "warn" } else { "none" },
            })
        })
        .collect();
    Ok(json!({
        "relayRunning": true,
        "extensionConnected": st.connected,
        "extensionAlive": ext_alive,
        "extensionVersion": st.extension_version,
        "lastPingAt": st.last_ping_at,
        "pingAgeSecs": ping_age,
        "providers": providers,
    }))
}

#[tauri::command]
pub fn request_tabs_refresh(app: AppHandle) -> AppResult<()> {
    send_to_extension(&app, json!({ "type": "get_tabs" }))
}

#[tauri::command]
pub fn open_ai_tabs_via_extension(app: AppHandle, providers: Vec<String>) -> AppResult<()> {
    send_to_extension(&app, json!({ "type": "open_tabs", "providers": providers }))
}

#[tauri::command]
pub fn dispatch_prompt_to_extension(
    app: AppHandle,
    state: State<'_, RelayState>,
    prompt: String,
    targets: Vec<Value>,
    new_chat: Option<bool>,
    request_id: Option<String>,
) -> AppResult<String> {
    if prompt.trim().is_empty() {
        return Err(AppError::Message("提示词不能为空".into()));
    }
    // 预检：目标平台没有就绪 tab → 立即报错（带自愈指引），不白等超时
    {
        let st = state.status.lock().unwrap();
        for target in &targets {
            let prov = target.get("provider").and_then(|x| x.as_str()).unwrap_or("");
            if prov.is_empty() {
                continue;
            }
            let has_ready = st.tabs.iter().any(|t| t.provider == prov && t.ready);
            if !has_ready {
                let name = provider_display_name(prov);
                let has_tab = st.tabs.iter().any(|t| t.provider == prov);
                let hint = if has_tab {
                    format!("{name} 的网页 tab 尚未就绪（可能正在加载或登录态失效）。请打开 {name} 网页确认已登录，然后重试。")
                } else {
                    format!("没有检测到 {name} 的网页。请在浏览器打开 {name} 并登录，扩展会自动识别。")
                };
                return Err(AppError::Message(format!("预检失败：{hint}")));
            }
        }
    }
    let rid = request_id.unwrap_or_else(|| format!("fh-{}", uuid::Uuid::new_v4().simple()));
    let rate = state.status.lock().unwrap().rate_limit.clone();
    send_to_extension(&app, json!({ "type": "update_rate_limit", "config": rate }))?;
    send_to_extension(
        &app,
        json!({
            "type": "dispatch_prompt",
            "requestId": rid,
            "prompt": prompt,
            "targets": targets,
            "newChat": new_chat.unwrap_or(true),
        }),
    )?;
    Ok(rid)
}

#[tauri::command]
pub fn set_relay_rate_limit(state: State<'_, RelayState>, config: RelayRateLimit) -> AppResult<RelayRateLimit> {
    let sanitized = RelayRateLimit {
        min_interval_ms: config.min_interval_ms.max(0),
        max_rpm: config.max_rpm.max(1),
        jitter_min_ms: config.jitter_min_ms,
        jitter_max_ms: config.jitter_max_ms.max(config.jitter_min_ms),
    };
    state.status.lock().unwrap().rate_limit = sanitized.clone();
    // 持久化到 settings（重启不丢）
    let mut settings = crate::store::load_settings_from_disk();
    settings.relay = sanitized.clone();
    let _ = crate::store::persist_settings(&settings);
    Ok(sanitized)
}

#[tauri::command]
pub fn get_relay_rate_limit(state: State<'_, RelayState>) -> AppResult<RelayRateLimit> {
    Ok(state.status.lock().unwrap().rate_limit.clone())
}


/// 清洗网页 AI 回答中的界面残留：引用角标、工具调用 JSON 块等（UTF-8 安全）
pub fn clean_web_answer(text: &str) -> String {
    let mut out = text
        .replace("[](@mark_underline=1)", "")
        .replace("[](@mark_underline=2)", "")
        .replace("[](@mark_underline=3)", "")
        .replace("[](@mark_underline=4)", "")
        .replace("[](@mark_underline=5)", "")
        .replace("[](@mark_underline=6)", "")
        .replace("[](@mark_underline=7)", "")
        .replace("[](@mark_underline=8)", "")
        .replace("[](@mark_underline=9)", "")
        .replace("[](@mark_underline=10)", "")
        .replace("[](@mark_underline=11)", "")
        .replace("[](@mark_underline=12)", "")
        .replace("[](@mark_underline=13)", "")
        .replace("[](@mark_underline=14)", "")
        .replace("[](@mark_underline=15)", "")
        .replace("[](@mark_underline=16)", "")
        .replace("[](@mark_underline=17)", "")
        .replace("[](@mark_underline=18)", "");
    // [citation:N] 通用清理（N 最多 3 位）
    let mut out2 = String::with_capacity(out.len());
    let mut rest = out.as_str();
    while let Some(pos) = rest.find("[citation:") {
        let after = &rest[pos..];
        if let Some(close_rel) = after.find(']') {
            let inner = &after[10..close_rel];
            if !inner.is_empty() && inner.chars().all(|c| c.is_ascii_digit()) && inner.len() <= 3 {
                out2.push_str(&rest[..pos]);
                rest = &after[close_rel + 1..];
                continue;
            }
        }
        out2.push_str(&rest[..pos + 10]);
        rest = &rest[pos + 10..];
    }
    out2.push_str(rest);
    // 收敛 3+ 连续换行
    let mut out3 = String::with_capacity(out2.len());
    let mut nl = 0usize;
    for ch in out2.chars() {
        if ch == '\n' { nl += 1; } else { nl = 0; }
        if nl <= 2 { out3.push(ch); }
    }
    out3
}
/// 单个平台的网页回答结果
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAnswer {
    pub provider: String,
    pub content: String,
    pub error: String,
    pub elapsed_ms: u64,
}

/// 从扩展回传的原始 chunk 中提取正文增量文本
/// 每个 (requestId, provider) 的 SSE 行缓冲：网络分块可能把一行 JSON 切成两半，
/// 不做跨 chunk 拼行就会丢内容（DeepSeek 长回答最常见的丢字原因）。
pub fn extract_delta_buffered(
    raw: &str,
    snapshot: bool,
    pending: &mut String,
    snapshot_seen: &mut bool,
) -> String {
    if snapshot {
        // 快照流（元宝）整段重发，直接替换累积
        *snapshot_seen = true;
        *pending = String::new();
        return extract_snapshot_text(raw);
    }
    let mut out = String::new();
    let mut stream = raw.to_string();
    if !pending.is_empty() {
        stream = std::mem::take(pending) + &stream;
    }
    let mut lines = stream.split('\n');
    // 逐行消费；最后一行若不带换行符且是残缺 JSON，则存回 pending 等下一个 chunk
    let consumed: Vec<String> = lines.by_ref().map(|l| l.to_string()).collect();
    let total = consumed.len();
    for (i, line) in consumed.iter().enumerate() {
        let mut line = line.trim_end_matches('\r').to_string();
        let is_last = i + 1 == total;
        if is_last && !raw.ends_with('\n') {
            // 残行：先尝试解析（可能是完整 JSON 恰好在末尾），失败则缓存
            if let Some(text) = try_parse_sse_line(&line) {
                out.push_str(&text);
            } else {
                *pending = line;
            }
            continue;
        }
        if let Some(text) = try_parse_sse_line(&line) {
            out.push_str(&text);
        } else if line.starts_with('{') || line.starts_with("data:") {
            // 本应完整的行解析失败：可能是超长行被平台截断，丢弃但不清 pending
            // （保持静默，避免把元数据当正文）
        }
        let _ = &mut line;
    }
    out
}

/// 流结束时冲刷残行缓冲：能解析就解析，不能就把可见文本掏出来
fn flush_pending_text(pending: &str) -> String {
    if let Some(t) = try_parse_sse_line(pending) {
        return t;
    }
    // 兜底：剥掉 data: 前缀后，若内容像被截断的 JSON，提取已完整的字符串字段值
    let body = pending.trim().strip_prefix("data:").unwrap_or(pending.trim()).trim();
    if body.starts_with('{') {
        // 从截断 JSON 里捞 "content":"..." 的已完整值
        if let Some(pos) = body.find("\"content\":\"") {
            let rest = &body[pos + 11..];
            if let Some(end) = rest.find("\"") {
                let val = &rest[..end];
                if !val.trim().is_empty() && !val.contains('{') {
                    return val.replace("\\n", "\n").replace("\\\"","\"").replace("\\\\","\\");
                }
            }
        }
    }
    String::new()
}

/// 解析单行 SSE / JSON 增量；失败返回 None
fn try_parse_sse_line(line: &str) -> Option<String> {
    let line = line.trim();
    let data = if let Some(d) = line.strip_prefix("data:") {
        d.trim()
    } else if line.starts_with("event:") || line.starts_with(':') || line.is_empty() {
        return Some(String::new());
    } else if line.starts_with('{') || line.starts_with('[') {
        line
    } else {
        return Some(String::new());
    };
    if data == "[DONE]" || data.is_empty() {
        return Some(String::new());
    }
    serde_json::from_str::<Value>(data)
        .ok()
        .map(|v| json_delta_text(&v))
}

/// 兼容旧签名的无状态解析（单元测试 / 简单场景用）
pub fn extract_delta_text(raw: &str, snapshot: bool) -> String {
    let mut pending = String::new();
    let mut seen = false;
    extract_delta_buffered(raw, snapshot, &mut pending, &mut seen)
}

/// 从单个 JSON 增量里尽量提取正文文本（兼容 OpenAI 风格与各家网页私有格式）
fn json_delta_text(v: &Value) -> String {
    for ptr in ["/choices/0/delta/content", "/choices/0/message/content", "/choices/0/text"] {
        if let Some(c) = v.pointer(ptr).and_then(|x| x.as_str()) {
            if !c.is_empty() {
                return c.to_string();
            }
        }
    }
    if let Some(d) = v.get("data") {
        if d.is_string() {
            return d.as_str().unwrap_or_default().to_string();
        }
        if d.is_object() {
            return json_delta_text(d);
        }
    }
    for k in ["fragment", "content", "text", "result", "answer", "msg", "v", "delta", "message"] {
        match v.get(k) {
            Some(Value::String(c)) => return c.clone(),
            Some(Value::Object(m)) => {
                // 嵌套对象仅下钻一层，避免误拼无关字段
                for kk in ["content", "text", "fragment", "msg"] {
                    if let Some(c) = m.get(kk).and_then(|x| x.as_str()) {
                        return c.to_string();
                    }
                }
                return String::new();
            }
            _ => {}
        }
    }
    String::new()
}

/// 从整段快照 JSON 提取正文（腾讯元宝 convs 结构 + 通用兜底）
fn extract_snapshot_text(raw: &str) -> String {
    let trimmed = raw.trim();
    let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
        return String::new();
    };
    if let Some(convs) = v.get("convs").and_then(|c| c.as_array()) {
        let mut out = String::new();
        for conv in convs {
            if conv.get("speaker").and_then(|s| s.as_str()) != Some("ai") {
                continue;
            }
            if let Some(speeches) = conv.get("speechesV2").and_then(|s| s.as_array()) {
                for sp in speeches {
                    let Some(parts) = sp.get("content").and_then(|c| c.as_array()) else { continue };
                    for part in parts {
                        match part.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                            "text" => {
                                if let Some(m) = part.get("msg").and_then(|m| m.as_str()) {
                                    out.push_str(m);
                                }
                            }
                            "deepSearchAgent" => {
                                if let Some(conts) = part.get("contents").and_then(|c| c.as_array()) {
                                    for c2 in conts {
                                        if c2.get("type").and_then(|t| t.as_str()) == Some("think") {
                                            if let Some(t) = c2.get("text").and_then(|t| t.as_str()) {
                                                out.push_str(t);
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        if !out.trim().is_empty() {
            return out;
        }
    }
    json_delta_text(&v)
}

/// 通过网页中继提问：把提示词分发给已登录平台标签页，聚合流式回答
pub async fn ask_web(
    app: &AppHandle,
    prompt: &str,
    providers: &[String],
    new_chat: bool,
    timeout: Duration,
) -> AppResult<Vec<WebAnswer>> {
    if providers.is_empty() {
        return Err(AppError::Message("未选择任何 AI 平台".into()));
    }
    let state = app.state::<RelayState>();
    {
        let st = state.status.lock().unwrap();
        if !st.connected {
            return Err(AppError::Message(
                "网页中继未连接：请先启动 Chrome 并加载「风合智能体 Web 中继」扩展（可在「网页中继」页查看准备步骤）".into(),
            ));
        }
    }
    let mut rx = state.stream_tx.subscribe();
    let targets: Vec<Value> = providers.iter().map(|p| json!({ "provider": p })).collect();
    let rate = state.status.lock().unwrap().rate_limit.clone();
    send_to_extension(app, json!({ "type": "update_rate_limit", "config": rate }))?;
    let rid = format!("fh-{}", uuid::Uuid::new_v4().simple());
    send_to_extension(
        app,
        json!({
            "type": "dispatch_prompt",
            "requestId": rid,
            "prompt": prompt,
            "targets": targets,
            "newChat": new_chat,
        }),
    )?;

    let mut answers: Vec<WebAnswer> = providers
        .iter()
        .map(|p| WebAnswer { provider: p.clone(), content: String::new(), error: String::new(), elapsed_ms: 0 })
        .collect();
    let started = std::time::Instant::now();
    let deadline = started + timeout;
    let mut finished = 0usize;
    let mut sse_state: HashMap<(String, String), (String, bool)> = HashMap::new();
    while finished < answers.len() {
        let Some(remain) = deadline.checked_duration_since(std::time::Instant::now()) else {
            break;
        };
        match tokio::time::timeout(remain, rx.recv()).await {
            Ok(Ok(v)) => {
                let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("").to_string();
                let prov = v.get("provider").and_then(|p| p.as_str()).unwrap_or("").to_string();
                let Some(idx) = answers.iter().position(|a| a.provider == prov) else { continue };
                match ty.as_str() {
                    "stream_raw_chunk" => {
                        let raw = v.get("rawChunk").and_then(|r| r.as_str()).unwrap_or("").to_string();
                        let snap = v.get("isSnapshotJson").and_then(|x| x.as_bool()).unwrap_or(false);
                        let mut entry = sse_state.remove(&(rid.clone(), prov.clone())).unwrap_or_default();
                        let delta = extract_delta_buffered(&raw, snap, &mut entry.0, &mut entry.1);
                        if !entry.0.is_empty() {
                            sse_state.insert((rid.clone(), prov.clone()), entry);
                        }
                        if !delta.is_empty() {
                            let a = &mut answers[idx];
                            if snap {
                                if delta.contains(a.content.as_str()) {
                                    a.content = delta;
                                } else if !a.content.contains(&delta) {
                                    a.content.push_str(&delta);
                                }
                            } else {
                                a.content.push_str(&delta);
                            }
                        }
                    }
                    "stream_done" => {
                        answers[idx].elapsed_ms = started.elapsed().as_millis() as u64;
                        finished += 1;
                    }
                    "stream_error" => {
                        answers[idx].error = v.get("error").and_then(|e| e.as_str()).unwrap_or("平台返回错误").to_string();
                        finished += 1;
                    }
                    _ => {}
                }
            }
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => {
                // 接收端短暂积压：跳过错过的帧，继续等
                continue;
            }
            _ => {
                return Err(AppError::Message("中继连接已断开，回答中断".into()));
            }
        }
    }
    for a in &mut answers {
        if a.elapsed_ms == 0 {
            a.elapsed_ms = started.elapsed().as_millis() as u64;
            if a.error.is_empty() && a.content.trim().is_empty() {
                a.error = "等待超时，平台未返回内容".into();
            }
        }
    }
    for a in &mut answers {
        if !a.error.is_empty() { continue; }
        a.content = clean_web_answer(&a.content);
    }

    Ok(answers)
}

/// 供前端直接调用的网页中继提问命令
#[tauri::command]
pub async fn ask_web_relay(
    app: AppHandle,
    prompt: String,
    providers: Vec<String>,
    new_chat: Option<bool>,
    timeout_secs: Option<u64>,
) -> AppResult<Vec<WebAnswer>> {
    let t = timeout_secs.unwrap_or(180).clamp(10, 600);
    ask_web(&app, &prompt, &providers, new_chat.unwrap_or(true), Duration::from_secs(t)).await
}

#[cfg(test)]
mod web_parse_tests {
    use super::*;

    #[test]
    fn parses_openai_sse_delta() {
        let raw = "event: message\ndata: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\ndata: [DONE]\n";
        assert_eq!(extract_delta_text(raw, false), "你好");
    }

    #[test]
    fn parses_plain_json_lines() {
        let raw = "{\"content\":\"第1段\"}\n{\"content\":\"第2段\"}";
        assert_eq!(extract_delta_text(raw, false), "第1段第2段");
    }

    #[test]
    fn parses_yuanbao_snapshot() {
        let raw = r#"{"convs":[{"speaker":"human","speechesV2":[{"content":[{"type":"text","msg":"问题"}]}]},{"speaker":"ai","speechesV2":[{"content":[{"type":"deepSearchAgent","contents":[{"type":"think","text":"思考过程"}]},{"type":"text","msg":"最终答案"}]}]}]}"#;
        let out = extract_delta_text(raw, true);
        assert!(out.contains("最终答案"), "got: {out}");
    }

    #[test]
    fn snapshot_fallback_generic() {
        let raw = r#"{"choices":[{"message":{"content":"快照正文"}}]}"#;
        assert_eq!(extract_delta_text(raw, true), "快照正文");
    }

    #[test]
    fn parses_fragmented_sse_across_chunks() {
        // 真实场景：网络分块把一行 JSON 切成两半
        let mut pending = String::new();
        let mut seen = false;
                let a = extract_delta_buffered("data: {\"choices\": [{\"delt", false, &mut pending, &mut seen);
        assert_eq!(a, "");
        assert!(!pending.is_empty(), "残行应进入缓冲");
                let b = extract_delta_buffered("a\": {\"content\": \"世界\"}}]}\n", false, &mut pending, &mut seen);
        assert_eq!(format!("{a}{b}"), "世界");
        assert!(pending.is_empty());
    }

    #[test]
    fn ignores_control_lines() {
        let raw = ": keep-alive\nevent: ping\ndata: {\"choices\":[{\"delta\":{\"content\":\"A\"}}]}";
        assert_eq!(extract_delta_text(raw, false), "A");
    }
}

/// 平台显示名（任务台等处使用）
pub fn provider_display_name(id: &str) -> &'static str {
    match id {
        "deepseek" => "DeepSeek",
        "doubao" => "豆包",
        "qianwen" => "千问",
        "yuanbao" => "腾讯元宝",
        _ => "网页平台",
    }
}

/* ---------------- 中继健康自检 ---------------- */

/// 各平台可达性探测（请求登录页 HTTP 状态，不驱动页面）
#[tauri::command]
pub async fn relay_health() -> AppResult<Vec<crate::intel::FeedEntry>> {
    let targets: Vec<(&str, &str)> = vec![
        ("deepseek", "https://chat.deepseek.com/"),
        ("yuanbao", "https://yuanbao.tencent.com/"),
        ("doubao", "https://www.doubao.com/"),
        ("qianwen", "https://www.tongyi.com/"),
    ];
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36")
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| crate::error::AppError::Message(e.to_string()))?;
    let mut out = Vec::new();
    for (name, url) in targets {
        let status = match client.get(url).send().await {
            Ok(r) => {
                let code = r.status().as_u16();
                if code < 500 {
                    "✅".to_string()
                } else {
                    format!("⚠ {code}")
                }
            }
            Err(e) => format!("❌ {}", e.to_string().chars().take(40).collect::<String>()),
        };
        out.push(crate::intel::FeedEntry {
            title: crate::relay::provider_display_name(name).to_string(),
            url: url.into(),
            metric: status,
            extra: String::new(),
        });
    }
    // 本地中继端口
    let relay_ok = std::net::TcpListener::bind("127.0.0.1:19836").is_err();
    out.push(crate::intel::FeedEntry {
        title: "本地中继服务".into(),
        url: "ws://127.0.0.1:19836".into(),
        metric: if relay_ok { "✅ 运行中".into() } else { "❌ 未启动".into() },
        extra: String::new(),
    });
    Ok(out)
}

#[cfg(test)]
mod clean_tests {
    use super::clean_web_answer;

    #[test]
    fn test_clean_citation_marks() {
        let raw = "工商底数已经对齐：北京风合信息咨询有限公司，代码 91110117MA7NDNE544。[](@mark_underline=1)[citation:1][](@mark_underline=2)[](@mark_";
        let out = clean_web_answer(raw);
        assert!(!out.contains("mark_underline"), "残留 mark_underline: {out}");
        assert!(!out.contains("[citation:1]"), "残留 citation: {out}");
        assert!(out.contains("91110117MA7NDNE544"));
    }

    #[test]
    fn test_clean_preserves_chinese_and_brackets() {
        let raw = "正常**加粗**和[链接](https://a.com)保留 [citation:99] 删除";
        let out = clean_web_answer(raw);
        assert!(out.contains("[链接](https://a.com)"));
        assert!(!out.contains("[citation:99]"));
    }
}
