//! 微信桥接：通过 macOS 辅助功能读写"当前打开的聊天"
//!
//! 重要设计约束（勿改）：
//! 1. **只操作当前聊天**——绝不自动切换会话，避免误标已读、打扰用户。
//! 2. **半自动**：AI 只生成草稿，发送必须由用户点击触发。
//! 3. 桥接程序必须用 `open -a` 启动（TCC 权限归属 launchd，否则会被算到父进程头上导致无权限）。

use crate::error::{AppError, AppResult};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 串行化桥接调用：桥接程序是单实例 CLI，并发会互相干扰
/// 用 Arc 包裹，便于移入 spawn_blocking（桥接是阻塞 IO，不能占 async 线程）
#[derive(Clone)]
pub struct WxLock(pub Arc<Mutex<()>>);

impl Default for WxLock {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(())))
    }
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

/// 桥接 App 路径：优先内置（App 包内），其次工作区（POC 阶段）
fn bridge_app() -> Option<PathBuf> {
    let candidates = [
        home().join("FengheWorkspace/poc/WxBridge.app"),
        home().join("Applications/WxBridge.app"),
        PathBuf::from("/Applications/WxBridge.app"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

/// 常驻桥接守护目录
fn bridge_dirs() -> (PathBuf, PathBuf) {
    // 必须用 /tmp 绝对路径：std::env::temp_dir() 在 macOS 返回沙盒私有目录
    // (/var/folders/.../T/)，与 Swift 端写死的 /tmp 不通，会导致桥接永远超时。
    let base = PathBuf::from("/tmp");
    (base.join("wxbridge_in"), base.join("wxbridge_out"))
}

/// 确保常驻服务在跑（首次启动约 1 秒，之后毫秒级）
fn ensure_daemon() -> AppResult<()> {
    #[cfg(not(target_os = "macos"))]
    {
        return Err(AppError::Message(
            "当前系统不支持直接读取微信。请用「粘贴对话」模式：复制微信对话后粘贴进来。".into(),
        ));
    }
    #[cfg(target_os = "macos")]
    {
    use std::io::Write;

    let (in_dir, out_dir) = bridge_dirs();
    std::fs::create_dir_all(&in_dir).ok();
    std::fs::create_dir_all(&out_dir).ok();

    // 已有进程且能 ping 通 → 直接复用
    if send_cmd_raw("ping", serde_json::json!({}), 900).is_ok() {
        return Ok(());
    }

    // ping 不通 → 可能有僵尸/多实例，先彻底清理再启动
    // 注意：必须用 -x 精确匹配进程名。用 -f "WxBridge" 会匹配到宿主进程的命令行，
    // 可能误杀调用方（实测会 kill 掉自己的父 shell）。
    let _ = Command::new("pkill").arg("-9").arg("-x").arg("WxBridge").output();
    std::thread::sleep(Duration::from_millis(500));

    // 清理 pid 与残留命令，避免多进程抢同一批命令文件
    let pid_file = PathBuf::from("/tmp/wxbridge.pid");
    let _ = std::fs::remove_file(&pid_file);
    if let Ok(rd) = std::fs::read_dir(&in_dir) {
        for e in rd.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
    if let Ok(rd) = std::fs::read_dir(&out_dir) {
        for e in rd.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }

    let app = bridge_app().ok_or_else(|| {
        AppError::Message("未找到微信桥接组件（WxBridge），请重新安装。".into())
    })?;

    let mut cmd = Command::new("open");
    cmd.arg("-n").arg("-a").arg(&app).arg("--args").arg("serve");
    // 用 nohup 方式脱离父进程，避免随 App 退出
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.spawn()
        .map_err(|e| AppError::Message(format!("启动微信桥接失败: {e}")))?;

    // 等 daemon 就绪（最多 6 秒）
    for _ in 0..60 {
        std::thread::sleep(Duration::from_millis(100));
        if send_cmd_raw("ping", serde_json::json!({}), 400).is_ok() {
            return Ok(());
        }
    }
    Err(AppError::Message(
        "微信桥接启动超时。请确认已给 WxBridge 授予「辅助功能」权限。".into(),
    ))
    }
}
/// 发一条命令并等待结果（毫秒级）
fn send_cmd_raw(cmd: &str, extra: serde_json::Value, timeout_ms: u64) -> AppResult<Value> {
    use std::io::Write;

    let (in_dir, out_dir) = bridge_dirs();
    std::fs::create_dir_all(&in_dir).ok();
    std::fs::create_dir_all(&out_dir).ok();

    let stamp = chrono::Local::now().timestamp_micros();
    let id = format!("c{}", stamp);
    let cmd_path = in_dir.join(format!("{id}.cmd"));
    let out_path = out_dir.join(format!("{id}.json"));

    let mut payload = serde_json::json!({ "cmd": cmd });
    if let (Some(obj), Some(extra_obj)) = (payload.as_object_mut(), extra.as_object()) {
        for (k, v) in extra_obj {
            obj.insert(k.clone(), v.clone());
        }
    }

    std::fs::write(&cmd_path, payload.to_string())
        .map_err(|e| AppError::Message(format!("写命令失败: {e}")))?;

    let start = Instant::now();
    loop {
        if out_path.exists() {
            if let Ok(txt) = std::fs::read_to_string(&out_path) {
                let _ = std::fs::remove_file(&out_path);
                let v: Value = serde_json::from_str(txt.trim()).unwrap_or_else(|_| {
                    serde_json::json!({"ok": false, "error": "桥接返回格式错误"})
                });
                if v.get("ok").and_then(|b| b.as_bool()) == Some(false) {
                    let msg = v.get("error").and_then(|e| e.as_str()).unwrap_or("未知错误");
                    return Err(AppError::Message(friendly(msg)));
                }
                return Ok(v);
            }
        }
        if start.elapsed() > Duration::from_millis(timeout_ms) {
            let _ = std::fs::remove_file(&cmd_path);
            return Err(AppError::Message(
                "微信桥接响应超时。请确认微信已打开。".into(),
            ));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

/// 统一入口：确保 daemon 在跑后发命令
/// 供其它模块复用（content.rs 提取选题时读会话）
pub fn run_bridge_public(lock: &Arc<Mutex<()>>, args: &[String], timeout_secs: u64) -> AppResult<Value> {
    run_bridge(lock, args, timeout_secs)
}

/// 带参数调用桥接（用于 scroll 这类需要传参的命令）
pub fn run_bridge2(lock: &std::sync::Arc<std::sync::Mutex<()>>, cmd: &str, extra: Value, timeout_s: u64) -> AppResult<Value> {
    let _g = lock.lock().map_err(|_| AppError::Message("桥接忙".into()))?;
    ensure_daemon()?;
    let (in_dir, out_dir) = bridge_dirs();
    let id = format!("{}-{}", cmd, uuid::Uuid::new_v4().simple());
    let mut obj = extra;
    if let Some(m) = obj.as_object_mut() {
        m.insert("id".into(), Value::String(id.clone()));
        m.insert("cmd".into(), Value::String(cmd.to_string()));
    }
    let in_path = in_dir.join(format!("{id}.cmd"));
    std::fs::write(&in_path, serde_json::to_string(&obj)?)?;

    let out_path = out_dir.join(format!("{id}.json"));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(timeout_s);
    loop {
        if out_path.exists() {
            let txt = std::fs::read_to_string(&out_path).unwrap_or_default();
            let _ = std::fs::remove_file(&out_path);
            let v: Value = serde_json::from_str(&txt)
                .map_err(|e| AppError::Message(format!("桥接返回异常: {e}")))?;
            if v.get("ok").and_then(|b| b.as_bool()) == Some(false) {
                let msg = v.get("error").and_then(|e| e.as_str()).unwrap_or("桥接调用失败");
                return Err(AppError::Message(msg.to_string()));
            }
            return Ok(v);
        }
        if std::time::Instant::now() > deadline {
            let _ = std::fs::remove_file(&in_path);
            return Err(AppError::Message("桥接超时".into()));
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
}

fn run_bridge(_lock: &Arc<Mutex<()>>, args: &[String], _timeout_secs: u64) -> AppResult<Value> {
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("status");
    match cmd {
        "status" | "current" | "list" => {
            ensure_daemon()?;
            send_cmd_raw(cmd, serde_json::json!({}), 8000)
        }
        "send" => {
            // 兼容旧调用：args[1] 是文本文件路径
            let text = args.get(1).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
            ensure_daemon()?;
            send_cmd_raw("send", serde_json::json!({ "text": text }), 15000)
        }
        "select" => {
            let name = args.get(1).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
            ensure_daemon()?;
            send_cmd_raw("select", serde_json::json!({ "name": name.trim() }), 12000)
        }
        _ => Err(AppError::Message(format!("未知桥接命令: {cmd}"))),
    }
}

fn friendly(msg: &str) -> String {
    if msg.contains("辅助功能") {
        return "还没有授权「辅助功能」权限。请到 系统设置 → 隐私与安全性 → 辅助功能 里勾选 WxBridge。"
            .into();
    }
    if msg.contains("没有打开的聊天") {
        return "请先在微信里点开一个对话，再回到这里刷新。".into();
    }
    if msg.contains("微信未运行") {
        return "微信没有在运行，请先打开微信。".into();
    }
    msg.to_string()
}

/// 检查桥接与微信状态
#[tauri::command]
pub async fn wx_status(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || run_bridge(&a, &["status".into()], 15))
        .await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 读取当前打开的聊天（标题 + 消息列表）
#[tauri::command]
pub async fn wx_current(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || run_bridge(&a, &["current".into()], 20))
        .await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 读取会话列表（只读，不切换）
#[tauri::command]
pub async fn wx_chats(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || run_bridge(&a, &["list".into()], 20))
        .await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 切到微信「通讯录」界面（坐标点击，AXPress 对自绘按钮无效）
#[tauri::command]
pub async fn wx_open_contacts(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_bridge2(&a, "axclick", serde_json::json!({ "title": "通讯录" }), 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 读通讯录当前可见的联系人
#[tauri::command]
pub async fn wx_contacts(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || run_bridge2(&a, "contacts", serde_json::json!({}), 20))
        .await
        .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 通讯录翻页（滚动后重新读取）
#[tauri::command]
pub async fn wx_contacts_scroll(
    lock: tauri::State<'_, WxLock>,
    notches: Option<i32>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let n = notches.unwrap_or(6).clamp(-40, 40);
    tauri::async_runtime::spawn_blocking(move || {
        run_bridge2(&a, "contactscroll", serde_json::json!({ "notches": n }), 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 全量提取通讯录：切到通讯录 → 反复读取+滚动 → 去重
/// 会占用微信窗口约 1-3 分钟（滚动过程微信窗口在前台）
#[tauri::command]
pub async fn wx_contacts_extract_all(
    app: tauri::AppHandle,
    lock: tauri::State<'_, WxLock>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let emit = |level: &str, msg: &str, extra: serde_json::Value| {
            let mut v = serde_json::json!({ "level": level, "message": msg });
            if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
                for (k, val) in e { o.insert(k.clone(), val.clone()); }
            }
            let _ = tauri::Emitter::emit(&app2, "contacts-progress", v);
        };

        emit("info", "正在切换到通讯录…", serde_json::json!({ "count": 0 }));
        run_bridge2(&a, "axclick", serde_json::json!({ "title": "通讯录" }), 20)?;
        std::thread::sleep(std::time::Duration::from_millis(900));

        // 关键：先滚回顶部。否则列表若停在中间/底部，只能读到下面那一段，
        // 几轮就"到底"停止，看起来像提取不全。
        emit("info", "正在回到通讯录顶部…", serde_json::json!({ "count": 0 }));
        for _ in 0..14 {
            let _ = run_bridge2(&a, "contactscroll", serde_json::json!({ "notches": -25 }), 20);
            std::thread::sleep(std::time::Duration::from_millis(130));
        }
        std::thread::sleep(std::time::Duration::from_millis(400));

        // 多次 pass：不同步长采样能互补漏读。目标是尽量接近列表总行数。
        let read_names = |bridge: &std::sync::Arc<std::sync::Mutex<()>>| -> Vec<String> {
            let r = run_bridge2(bridge, "contacts", serde_json::json!({}), 20);
            r.ok()
                .and_then(|v| v.get("contacts").and_then(|c| c.as_array()).cloned())
                .map(|arr| arr.iter().filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(String::from)).collect())
                .unwrap_or_default()
        };

        // 读列表总行数（顺便拿到行高信息）
        let mut total_rows = 0usize;
        if let Ok(v) = run_bridge2(&a, "contactscrollpx", serde_json::json!({ "pages": 0.0 }), 20) {
            if let Some(r) = v.get("rows").and_then(|x| x.as_u64()) { total_rows = r as usize; }
        }

        let mut all: Vec<String> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        // 三轮，步长分别 1 / 2 / 3，互相补漏
        for (pass, step) in [1i32, 2, 3].iter().enumerate() {
            // 每轮都先回顶部
            for _ in 0..16 {
                let _ = run_bridge2(&a, "contactscroll", serde_json::json!({ "notches": -30 }), 20);
                std::thread::sleep(std::time::Duration::from_millis(90));
            }
            std::thread::sleep(std::time::Duration::from_millis(400));

            let before = all.len();
            let mut prev: std::collections::HashSet<String> = std::collections::HashSet::new();
            let mut idle_rounds = 0;

            // 先读一屏
            for n in read_names(&a) {
                let t = n.trim().to_string();
                if !t.is_empty() && seen.insert(t.clone()) { all.push(t); }
            }
            prev = seen.clone();

            for round in 0..460 {
                let _ = run_bridge2(&a, "contactscroll", serde_json::json!({ "notches": *step }), 20);

                let mut changed = false;
                for _ in 0..10 {
                    std::thread::sleep(std::time::Duration::from_millis(110));
                    let names = read_names(&a);
                    if names.is_empty() { continue; }
                    let cur: std::collections::HashSet<String> =
                        names.iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
                    if cur != prev {
                        // 检测到变化后再等 180ms，确保这一屏渲染完整（否则会漏掉下半屏）
                        std::thread::sleep(std::time::Duration::from_millis(180));
                        let full = read_names(&a);
                        changed = true;
                        for n in full.iter().chain(names.iter()) {
                            let t = n.trim().to_string();
                            if t.is_empty() { continue; }
                            if seen.insert(t.clone()) { all.push(t); }
                        }
                        prev = cur;
                        break;
                    }
                }

                if round % 25 == 0 {
                    emit("info",
                         &format!("第 {} 轮采集中，已提取 {} 位（越到后面越慢，请耐心等）…", pass + 1, all.len()),
                         serde_json::json!({ "count": all.len(), "totalRows": total_rows, "pass": pass + 1 }));
                }

                if !changed {
                    idle_rounds += 1;
                    if idle_rounds >= 6 { break; }
                } else {
                    idle_rounds = 0;
                }
            }

            let gained = all.len() - before;
            emit("info",
                 &format!("第 {} 轮完成，本轮新增 {} 位，累计 {} 位", pass + 1, gained, all.len()),
                 serde_json::json!({ "count": all.len(), "totalRows": total_rows, "pass": pass + 1 }));

            // 已经足够接近总行数就停（总行数未知时至少跑完第一轮，若一轮就 0 新增也停）
            if total_rows > 0 && all.len() * 100 >= total_rows * 93 { break; }
            if pass > 0 && gained == 0 { break; }
        }


        emit("done", &format!("提取完成，共 {} 位", all.len()),
             serde_json::json!({ "count": all.len(), "totalRows": total_rows }));

        Ok(serde_json::json!({
            "ok": true,
            "count": all.len(),
            "totalRows": total_rows,
            "contacts": all,
        }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 会话翻页：向下滚动微信会话列表后重新读取（notches>0 向下，<0 向上）
#[tauri::command]
pub async fn wx_chats_scroll(
    lock: tauri::State<'_, WxLock>,
    notches: Option<i32>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let n = notches.unwrap_or(4).clamp(-40, 40);
    tauri::async_runtime::spawn_blocking(move || {
        run_bridge2(&a, "scroll", serde_json::json!({ "notches": n }), 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 向当前聊天发送文本（半自动：必须先由用户确认）
#[tauri::command]
pub async fn wx_send(
    lock: tauri::State<'_, WxLock>,
    history: tauri::State<'_, HistoryStore>,
    text: String,
    tone: Option<String>,
    chat_title: Option<String>,
) -> AppResult<Value> {
    let t = text.trim().to_string();
    if t.is_empty() {
        return Err(AppError::Message("发送内容为空".into()));
    }
    if t.chars().count() > 2000 {
        return Err(AppError::Message("消息过长（超过 2000 字），请拆分".into()));
    }
    let a = lock.0.clone();
    let t2 = t.clone();
    let r = tauri::async_runtime::spawn_blocking(move || {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("wxbridge_text_{stamp}.txt"));
        std::fs::write(&p, &t2).map_err(|e| AppError::Message(format!("写临时文件失败: {e}")))?;
        let r = run_bridge(&a, &["send".into(), p.to_string_lossy().to_string()], 25);
        let _ = std::fs::remove_file(&p);
        r
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?;

    // 发送成功才记历史
    if r.is_ok() {
        record_sent(
            &history,
            chat_title.as_deref().unwrap_or(""),
            &t,
            tone.as_deref().unwrap_or(""),
        );
    }
    r
}

/// 把聊天记录拼成给模型的上下文
fn build_chat_context(current: &Value, max_msgs: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(msgs) = current.get("messages").and_then(|m| m.as_array()) {
        let start = msgs.len().saturating_sub(max_msgs);
        for m in &msgs[start..] {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("text");
            let text = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
            match kind {
                "time" => lines.push(format!("—— {text} ——")),
                "media" => lines.push(format!("[{text}]")),
                _ => lines.push(text.to_string()),
            }
        }
    }
    lines.join("\n")
}

/// 基于当前聊天内容生成 3 条候选回复（不发送）
#[tauri::command]
pub async fn wx_suggest(
    app: tauri::AppHandle,
    lock: tauri::State<'_, WxLock>,
    extra_context: Option<String>,
    agent_id: Option<String>,
) -> AppResult<Value> {
    // 关键：桥接是阻塞 IO（open -W 会等进程结束），必须放到 blocking 线程池，
    // 否则会占死 async worker，导致界面卡住/命令超时。
    let lock_arc = lock.0.clone();
    let current = tauri::async_runtime::spawn_blocking(move || {
        run_bridge(&lock_arc, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("读取任务失败: {e}")))??;

    let (chat_title, last_text, context, cands) = suggest_from_current(&app, &current, extra_context, agent_id).await?;
    Ok(serde_json::json!({
        "chatTitle": chat_title,
        "lastMessage": last_text,
        "context": context,
        "candidates": cands,
    }))
}

// ==================== 全自动（白名单）====================

use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoConfig {
    /// 白名单：只有这些联系人会被自动回复
    pub whitelist: Vec<String>,
    /// 轮询间隔（秒），最小 30
    pub interval_secs: u64,
    /// 单日最多自动回复条数（防封）
    pub daily_limit: u32,
    /// 回复前随机延迟下限（秒）
    pub delay_min_secs: u64,
    /// 回复前随机延迟上限（秒）
    pub delay_max_secs: u64,
    /// 演练模式：只生成不发送
    pub dry_run: bool,
}

impl Default for AutoConfig {
    fn default() -> Self {
        Self {
            whitelist: vec![],
            interval_secs: 90,
            daily_limit: 30,
            delay_min_secs: 5,
            delay_max_secs: 15,
            dry_run: true,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoLog {
    pub at: String,
    pub chat: String,
    pub action: String,
    pub detail: String,
}

pub struct AutoState {
    pub running: Arc<AtomicBool>,
    pub config: Mutex<AutoConfig>,
    pub logs: Mutex<Vec<AutoLog>>,
    pub sent_today: Mutex<(String, u32)>, // (日期, 已发条数)
    pub last_seen: Mutex<std::collections::HashMap<String, String>>, // 联系人 -> 上次预览
}

impl Default for AutoState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            config: Mutex::new(AutoConfig::default()),
            logs: Mutex::new(Vec::new()),
            sent_today: Mutex::new((String::new(), 0)),
            last_seen: Mutex::new(std::collections::HashMap::new()),
        }
    }
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn push_log(state: &AutoState, chat: &str, action: &str, detail: &str) {
    let mut logs = state.logs.lock().unwrap();
    logs.insert(0, AutoLog {
        at: chrono::Local::now().format("%H:%M:%S").to_string(),
        chat: chat.to_string(),
        action: action.to_string(),
        detail: detail.to_string(),
    });
    logs.truncate(200);
}

/// 切换会话
#[tauri::command]
pub async fn wx_select(lock: tauri::State<'_, WxLock>, name: String) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("wxsel_{stamp}.txt"));
        std::fs::write(&p, &name).map_err(|e| AppError::Message(format!("写临时文件失败: {e}")))?;
        let r = run_bridge(&a, &["select".into(), p.to_string_lossy().to_string()], 20);
        let _ = std::fs::remove_file(&p);
        r
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 读自动回复状态与日志
#[tauri::command]
pub fn wx_auto_status(state: tauri::State<'_, AutoState>) -> AppResult<Value> {
    let cfg = state.config.lock().unwrap().clone();
    let logs = state.logs.lock().unwrap().clone();
    let sent = state.sent_today.lock().unwrap().clone();
    Ok(serde_json::json!({
        "running": state.running.load(Ordering::Relaxed),
        "config": cfg,
        "logs": logs,
        "sentToday": 0u32,
        "limitToday": 0u32,
    }))
}

/// 保存配置
#[tauri::command]
pub fn wx_auto_config(state: tauri::State<'_, AutoState>, config: AutoConfig) -> AppResult<Value> {
    let mut c = config;
    c.interval_secs = c.interval_secs.max(30);
    c.daily_limit = c.daily_limit.clamp(1, 100);
    if c.delay_max_secs < c.delay_min_secs {
        c.delay_max_secs = c.delay_min_secs;
    }
    *state.config.lock().unwrap() = c.clone();
    Ok(serde_json::json!({ "ok": true, "config": c }))
}

/// 停止
#[tauri::command]
pub fn wx_auto_stop(state: tauri::State<'_, AutoState>) -> AppResult<()> {
    state.running.store(false, Ordering::Relaxed);
    push_log(&state, "-", "stop", "已手动停止自动回复");
    Ok(())
}

/// 启动（后台循环）
#[tauri::command]
pub fn wx_auto_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AutoState>,
) -> AppResult<Value> {
    use tauri::Manager;

    let cfg = state.config.lock().unwrap().clone();
    if cfg.whitelist.iter().all(|w| w.trim().is_empty()) {
        return Err(AppError::Message("请先在白名单里至少添加一个联系人，否则不会自动回复任何人".into()));
    }
    if state.running.load(Ordering::Relaxed) {
        return Err(AppError::Message("自动回复已在运行".into()));
    }
    state.running.store(true, Ordering::Relaxed);
    push_log(&state, "-", "start", "自动回复已启动");

    let running = state.running.clone();

    tauri::async_runtime::spawn(async move {
        loop {
            if !running.load(Ordering::Relaxed) { break; }

            let app2 = app.clone();
            // 每个 tick 重新拿 state（tauri 的 state 在 app 里）
            let st = app2.state::<AutoState>();
            let cfg = st.config.lock().unwrap().clone();

            // 每日限额
            {
                let mut sent = st.sent_today.lock().unwrap();
                if sent.0 != today() { *sent = (today(), 0); }
                if sent.1 >= cfg.daily_limit {
                    push_log(&st, "-", "pause", "已达今日上限，暂停自动回复");
                    running.store(false, Ordering::Relaxed);
                    break;
                }
            }

            // 拉会话列表
            let lock = app2.state::<WxLock>();
            let lock_arc = lock.0.clone();
            let list = tauri::async_runtime::spawn_blocking(move || {
                run_bridge(&lock_arc, &["list".into()], 20)
            })
            .await
            .unwrap_or_else(|e| Err(AppError::Message(format!("任务失败: {e}"))));
            match list {
                Ok(v) => {
                    let chats = v.get("chats").and_then(|c| c.as_array()).cloned().unwrap_or_default();
                    for chat in chats {
                        if !running.load(Ordering::Relaxed) { break; }
                        let name = chat.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                        let preview = chat.get("preview").and_then(|p| p.as_str()).unwrap_or("").to_string();
                        let unread = chat.get("unread").and_then(|u| u.as_str()).unwrap_or("").to_string();

                        if name.is_empty() { continue; }
                        let in_wl = cfg.whitelist.iter().any(|w| {
                            let w = w.trim();
                            !w.is_empty() && (name == w || name.contains(w))
                        });
                        if !in_wl { continue; }

                        // 没有未读 → 跳过（避免重复回复）
                        if unread.trim().is_empty() {
                            continue;
                        }
                        // 预览没变化 → 跳过
                        {
                            let mut seen = st.last_seen.lock().unwrap();
                            if seen.get(&name) == Some(&preview) { continue; }
                            seen.insert(name.clone(), preview.clone());
                        }
                        if !running.load(Ordering::Relaxed) { break; }

                        push_log(&st, &name, "detect", &format!("发现未读：{}", preview.chars().take(40).collect::<String>()));

                        // 随机延迟（模拟真人）
                        let dmin = cfg.delay_min_secs;
                        let dmax = cfg.delay_max_secs.max(dmin);
                        let delay = if dmax > dmin {
                            dmin + (chrono::Local::now().timestamp() as u64 % (dmax - dmin + 1))
                        } else { dmin };
                        tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
                        if !running.load(Ordering::Relaxed) { break; }

                        // 切到该会话
                        let sel = {
                            let stamp = chrono::Local::now().timestamp_micros();
                            let p = std::env::temp_dir().join(format!("wxsel_{stamp}.txt"));
                            let _ = std::fs::write(&p, &name);
                            let la = lock.0.clone();
                            let ps = p.to_string_lossy().to_string();
                            let r = tauri::async_runtime::spawn_blocking(move || {
                                run_bridge(&la, &["select".into(), ps], 20)
                            })
                            .await
                            .unwrap_or_else(|e| Err(AppError::Message(format!("任务失败: {e}"))));
                            let _ = std::fs::remove_file(&p);
                            r
                        };
                        if sel.is_err() {
                            push_log(&st, &name, "error", "切换会话失败，跳过");
                            continue;
                        }

                        // 读消息
                        let la2 = lock.0.clone();
                        let cur_res = tauri::async_runtime::spawn_blocking(move || {
                            run_bridge(&la2, &["current".into()], 20)
                        })
                        .await
                        .unwrap_or_else(|e| Err(AppError::Message(format!("任务失败: {e}"))));
                        let cur = match cur_res {
                            Ok(v) => v,
                            Err(e) => { push_log(&st, &name, "error", &format!("读取失败: {e}")); continue; }
                        };

                        // 语义校验：消息里应包含预览内容片段
                        let msgs_text = cur.get("messages").and_then(|m| m.as_array())
                            .map(|arr| arr.iter()
                                .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>().join("
"))
                            .unwrap_or_default();
                        let probe: String = preview.chars().take(12).collect();
                        if !probe.is_empty() && !msgs_text.contains(&probe) {
                            push_log(&st, &name, "skip", "会话内容与预览不符，跳过（防止回错人）");
                            continue;
                        }

                        // 生成回复
                        let reply = match generate_reply(&app2, &cur).await {
                            Ok(r) => r,
                            Err(e) => { push_log(&st, &name, "error", &format!("生成失败: {e}")); continue; }
                        };
                        let text = reply.candidates.first().map(|c| c.text.clone()).unwrap_or_default();
                        if text.trim().is_empty() {
                            push_log(&st, &name, "error", "生成内容为空，跳过");
                            continue;
                        }

                        if cfg.dry_run {
                            push_log(&st, &name, "dry", &format!("演练：{}", text.chars().take(60).collect::<String>()));
                            continue;
                        }

                        // 发送
                        let la3 = lock.0.clone();
                        let tx = text.clone();
                        let send_res = tauri::async_runtime::spawn_blocking(move || send_text(&la3, &tx))
                            .await
                            .unwrap_or_else(|e| Err(AppError::Message(format!("任务失败: {e}"))));
                        match send_res {
                            Ok(_) => {
                                let mut sent = st.sent_today.lock().unwrap();
                                sent.1 += 1;
                                push_log(&st, &name, "sent", &format!("已回复：{}", text.chars().take(60).collect::<String>()));
                            }
                            Err(e) => push_log(&st, &name, "error", &format!("发送失败: {e}")),
                        }

                        // 每处理完一个，歇一会
                        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                    }
                }
                Err(e) => push_log(&st, "-", "error", &format!("拉取会话失败: {e}")),
            }

            let cfg2 = app.state::<AutoState>().config.lock().unwrap().clone();
            tokio::time::sleep(std::time::Duration::from_secs(cfg2.interval_secs.max(30))).await;
        }
        let st2 = app.state::<AutoState>();
        push_log(&st2, "-", "stop", "循环结束");
    });

    Ok(serde_json::json!({ "ok": true, "running": true }))
}

// ---------- 自动回复用的辅助函数 ----------

#[derive(Clone, serde::Serialize)]
pub struct SimpleReply {
    pub candidates: Vec<crate::replyassist::ReplyCandidate>,
    pub lastMessage: String,
}

/// 从 current 里取最后一条对方文本
fn last_incoming(current: &Value) -> String {
    current
        .get("messages")
        .and_then(|m| m.as_array())
        .and_then(|arr| {
            arr.iter().rev().find_map(|m| {
                let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
                let t = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
                if kind == "text" && !t.trim().is_empty() { Some(t.to_string()) } else { None }
            })
        })
        .unwrap_or_default()
}

/// 基于当前聊天内容 + 知识库生成候选（供 wx_suggest 与自动回复共用）
/// 拼装岗位设定 + 知识库 + 异议库（多个命令共用）
fn build_prompt_parts(
    app: &tauri::AppHandle,
    last_text: &str,
    agent_id: Option<&String>,
) -> (String, String, String) {
    use tauri::Manager;

    let kb_state = app.state::<crate::kb::KbStore>();
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, last_text, 1400);

    let obj_state = app.state::<crate::objection::ObjectionStore>();
    let objections = obj_state.0.lock().unwrap().clone();
    let obj_block = crate::objection::build_objection_block(&objections, last_text);

    let kb_part = if kb_block.trim().is_empty() {
        "（知识库里没有匹配资料。这种情况一律不要编，按「我确认一下」处理。）".to_string()
    } else {
        format!("【可以用的事实资料】\n{kb_block}\n\n以上是唯一可信的信息来源。")
    };
    let obj_part = if obj_block.trim().is_empty() { String::new() } else { format!("\n{obj_block}\n") };

    let mut persona = String::new();
    if let Some(aid) = agent_id {
        let agent_state = app.state::<crate::agents::AgentCardStore>();
        let cards = agent_state.0.lock().unwrap().clone();
        if let Some(card) = cards.iter().find(|a| &a.id == aid) {
            if !card.system_extra.trim().is_empty() {
                persona = format!("\n【岗位设定：{}】\n{}\n", card.name, card.system_extra);
            }
        }
    }
    (persona, kb_part, obj_part)
}

/// 「去 AI 化」规则块：让输出像真人在微信打字
pub const HUMAN_RULES: &str = "\
【真人化要求（最高优先级，违反即失败）】\n\
以下都是 AI 味，一律禁止出现：\n\
· 对仗排比：「不是…而是…」全篇最多用一次\n\
· 书面连接词：因此、从而、然而、此外、综上、首先、其次、再者、与此同时\n\
· 空泛副词：极大地、显著地、有效地、充分地、深入地、进一步\n\
· 万能收尾：希望对你有帮助、有问题随时问我、祝您生活愉快、感谢您的信任\n\
· 过度礼貌：您好、请问、麻烦您、非常感谢、万分感谢、很高兴为您服务\n\
· 破折号「——」、括号补充说明、书名号引用\n\
· 每句都完整主谓宾、句长均匀、像作文\n\
· 商业黑话：赋能、闭环、抓手、落地、对齐、颗粒度\n\
· **直接喊对方全名**（如「张三」「李四」）——这是最像机器人的地方\n\
\n\
【怎么称呼对方（硬规则）】\n\
· 绝不写对方全名，一个字都不带全名\n\
· 有称呼就用称呼：王总、李总、张姐、老李、陈哥\n\
· 不知道对方怎么称呼，就用「您」，开头不要带名字\n\
· 一个对话里，称呼最多出现一次，不要每句都带\n\
· 对长辈/客户用「您」，对熟人朋友可以「你」\n\
\n\
真人打微信是这样的：\n\
· 一句话通常只有 3-10 个字，一句一个意思，宁短不长\n\
· 很少用句号，用逗号断开或者直接断句\n\
· 会用语气词：啊、呢、吧、呗、嘛、哈、看情况\n\
· 会省略主语：「看了，行」「等下发你」「这个可以有」\n\
· 数字口语化：「三千二」「一百来块」「两三天」「小一万」\n\
· 会用反问：「你说呢」「这不就是」「那你说咋办」\n\
· 先给结论，理由放后面，或者干脆不给\n\
· 想强调就重复一遍：「真的，确实不行」\n\
· 偶尔自我修正：「我意思是」「或者说」「不对，应该说」\n\
· 不用完整句子也能回：一个字「行」「懂」「好」，都算正常\n\
";

/// 起草回复的核心逻辑：不依赖微信桥接，macOS / Windows 通用。
/// chat_title / context / last_text 由调用方提供（桥接读取，或用户粘贴）。
pub async fn suggest_core(
    app: &tauri::AppHandle,
    chat_title: &str,
    context: &str,
    last_text: &str,
    extra_context: Option<String>,
    agent_id: Option<String>,
) -> AppResult<(String, String, String, Vec<crate::replyassist::ReplyCandidate>)> {
    use tauri::Manager;

    let chat_title = chat_title.to_string();
    let context = context.to_string();
    let last_text = last_text.to_string();
    if context.trim().is_empty() {
        return Err(AppError::Message("没有对话内容".into()));
    }

    let (persona, kb_part, obj_part) = build_prompt_parts(app, &last_text, agent_id.as_ref());

    let system = format!(
        "你是老板的私人回复助手。下面是老板和一个聊天对象的微信对话记录，你要帮老板起草**下一条**要发出去的消息。\n\
         {persona}{kb_part}\n{obj_part}\n\
         【重要：对话没有标注谁说的】\n\
         微信不提供消息方向，所以下面只是按时间排列的文字。\n\
         请根据内容自行判断：通常**最后一条是客户说的**，老板是要回复的一方；\n\
         如果某句话明显是老板的口吻（介绍服务、报价、安抚），就不要把它当成客户说的。\n\
         拿不准时按「最后一条是客户发来的问题」来处理。\n\n\
         【硬性规则，违反即失败】\n\
         1. 只能用资料里明确写到的信息。资料没写的一律回答「我确认下，稍后回复你」，绝不编造价格、时间、效果、案例。\n\
         2. 不承诺效果、不保证结果、不透露底价、不贬低同行、不提法律赔偿。\n\
         3. 禁止出现「AI」「机器人」「智能助手」「自动回复」字样。\n\
         4. 禁止分点、编号、markdown、加粗。\n\n\
         {HUMAN_RULES}\n\
         【输出格式，严格照此，三条缺一不可】\n\
         【简洁】\n（20-40 字，直接给结论或下一步）\n\
         【详细】\n（60-100 字，给理由 + 具体下一步）\n\
         【安抚】\n（先共情再给方案，适合对方有情绪时）"
    );

    let user_content = format!(
        "聊天对象：{chat_title}\n\n【最近的对话】\n{context}\n\n【对方最后说的话】\n{last_text}{}",
        extra_context.as_ref().filter(|s| !s.trim().is_empty())
            .map(|s| format!("\n\n【老板补充的背景】\n{s}")).unwrap_or_default()
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(user_content),
    ], None).await?;

    let cands = crate::replyassist::parse_candidates_pub(&outcome.content);
    if cands.is_empty() {
        return Err(AppError::Message("模型没有返回可用内容".into()));
    }
    Ok((chat_title, last_text, context, cands))
}

/// macOS：读当前打开的微信对话后起草
pub async fn suggest_from_current(
    app: &tauri::AppHandle,
    current: &Value,
    extra_context: Option<String>,
    agent_id: Option<String>,
) -> AppResult<(String, String, String, Vec<crate::replyassist::ReplyCandidate>)> {
    let chat_title = current.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let context = build_chat_context(current, 30);
    if context.trim().is_empty() {
        return Err(AppError::Message("当前聊天还没有消息内容".into()));
    }
    let last_text = last_incoming(current);
    suggest_core(app, &chat_title, &context, &last_text, extra_context, agent_id).await
}

/// 全平台：把用户粘贴的对话文本拆成消息后起草（Windows 主用路径）
#[tauri::command]
pub async fn wx_suggest_text(
    app: tauri::AppHandle,
    text: String,
    extra_context: Option<String>,
    agent_id: Option<String>,
) -> AppResult<Value> {
    let raw = text.trim();
    if raw.is_empty() {
        return Err(AppError::Message("先把微信里的对话复制粘贴进来".into()));
    }

    // 逐行解析：支持「我：」「对方：」前缀
    let mut lines: Vec<String> = Vec::new();
    let mut last_in = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() { continue; }
        let (is_me, body) = if let Some(rest) = t.strip_prefix("我：").or_else(|| t.strip_prefix("我:")) {
            (true, rest.trim())
        } else if let Some(rest) = t.strip_prefix("对方：").or_else(|| t.strip_prefix("对方:")) {
            (false, rest.trim())
        } else if let Some(rest) = t.strip_prefix("客户：").or_else(|| t.strip_prefix("客户:")) {
            (false, rest.trim())
        } else {
            (false, t)
        };
        if body.is_empty() { continue; }
        let prefix = if is_me { "我" } else { "对方" };
        lines.push(format!("{prefix}：{body}"));
        if !is_me { last_in = body.to_string(); }
    }
    if lines.is_empty() {
        return Err(AppError::Message("没解析出对话内容".into()));
    }
    if last_in.is_empty() {
        last_in = lines.last().cloned().unwrap_or_default();
    }
    let context = lines.join("\n");

    let (title, last_message, ctx, cands) =
        suggest_core(&app, "粘贴的对话", &context, &last_in, extra_context, agent_id).await?;

    Ok(serde_json::json!({
        "chatTitle": title,
        "lastMessage": last_message,
        "context": ctx,
        "candidates": cands,
    }))
}

/// 单条重生成 / 真人化改写
/// mode: "regen"（换一条同风格）| "human"（把这条改得更像真人）| "shorter"（砍短）
#[tauri::command]
pub async fn wx_suggest_one(
    app: tauri::AppHandle,
    context: String,
    last_text: String,
    tone: String,
    mode: String,
    extra_context: Option<String>,
    agent_id: Option<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    let (persona, kb_part, obj_part) = build_prompt_parts(&app, &last_text, agent_id.as_ref());

    let (task, extra_rule) = match mode.as_str() {
        "human" => (
            format!("把下面这条微信回复改写得更像真人手打的。\n原句：{context}"),
            "只输出改写后的一句话，不要解释，不要加引号。保持原意和信息量，字数可以上下浮动。",
        ),
        "shorter" => (
            format!("把下面这条微信回复砍短，去掉可有可无的字，事实一个不能少。\n原句：{context}"),
            "只输出改写后的一句话，不要解释。",
        ),
        _ => (
            format!("重新写一条「{tone}」风格的回复。\n对话：\n{context}\n\n对方最后说的：{last_text}"),
            "只输出这一条回复的正文，不要加【标签】，不要解释。",
        ),
    };

    let system = format!(
        "你是老板的私人回复助手，帮老板起草微信消息。\n\
         {persona}{kb_part}\n{obj_part}\n\
         【硬性规则】\n\
         1. 只能用资料里写到的信息，没写的一律「我确认下，稍后回复你」。\n\
         2. 不承诺效果、不透露底价、不提「AI/机器人」。\n\
         3. {extra_rule}\n\n\
         {HUMAN_RULES}"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(format!(
            "{task}{}",
            extra_context.as_ref().filter(|s| !s.trim().is_empty())
                .map(|s| format!("\n\n【老板补充的背景】\n{s}")).unwrap_or_default()
        )),
    ], None).await?;

    let mut text = outcome.content.trim().to_string();
    // 去掉可能带的标签和引号
    for pfx in ["【简洁】", "【详细】", "【安抚】", "【", "「", "\""] {
        if text.starts_with(pfx) {
            if let Some(end) = text.find('】') { text = text[end + 1..].trim().to_string(); }
            else { text = text.trim_start_matches(pfx).trim().to_string(); }
        }
    }
    text = text.trim_matches('「').trim_matches('」').trim_matches('"').trim().to_string();

    if text.is_empty() {
        return Err(AppError::Message("模型没有返回内容，请重试".into()));
    }

    Ok(serde_json::json!({ "ok": true, "tone": tone, "text": text, "mode": mode }))
}

/// 当前平台（前端据此切换：macOS 直读 / 其他平台粘贴）
#[tauri::command]
pub fn app_platform() -> Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "canReadWeChat": cfg!(target_os = "macos"),
    })
}

/// 自动回复用：生成
async fn generate_reply(app: &tauri::AppHandle, current: &Value) -> AppResult<SimpleReply> {
    let (_title, last, _ctx, cands) = suggest_from_current(app, current, None, None).await?;
    Ok(SimpleReply { candidates: cands, lastMessage: last })
}

/// 自动回复用：发送
fn send_text(lock: &Arc<Mutex<()>>, text: &str) -> AppResult<Value> {
    let stamp = chrono::Local::now().timestamp_micros();
    let p = std::env::temp_dir().join(format!("wxsend_{stamp}.txt"));
    std::fs::write(&p, text).map_err(|e| AppError::Message(format!("写临时文件失败: {e}")))?;
    let r = run_bridge(lock, &["send".into(), p.to_string_lossy().to_string()], 25);
    let _ = std::fs::remove_file(&p);
    r
}

// ==================== 发送历史 ====================

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentRecord {
    pub id: String,
    pub chat_title: String,
    pub text: String,
    pub tone: String,
    pub at: String,
}

pub struct HistoryStore(pub std::sync::Mutex<Vec<SentRecord>>);

impl Default for HistoryStore {
    fn default() -> Self {
        Self(std::sync::Mutex::new(load_history()))
    }
}

fn history_path() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("wx_sent_history.json")
}

fn load_history() -> Vec<SentRecord> {
    std::fs::read_to_string(history_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<SentRecord>>(&t).ok())
        .unwrap_or_default()
}

fn save_history(items: &[SentRecord]) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    let txt = serde_json::to_string_pretty(items)?;
    std::fs::write(history_path(), txt)?;
    Ok(())
}

/// 记录一条已发送的消息（内部调用，最多保留 500 条）
pub fn record_sent(store: &HistoryStore, chat_title: &str, text: &str, tone: &str) {
    let mut list = store.0.lock().unwrap();
    list.insert(0, SentRecord {
        id: format!("s-{}", uuid::Uuid::new_v4().simple()),
        chat_title: chat_title.to_string(),
        text: text.to_string(),
        tone: tone.to_string(),
        at: chrono::Local::now().to_rfc3339(),
    });
    list.truncate(500);
    let _ = save_history(&list);
}

#[tauri::command]
pub fn wx_history(store: tauri::State<'_, HistoryStore>, limit: Option<usize>) -> AppResult<Value> {
    let list = store.0.lock().unwrap().clone();
    let n = limit.unwrap_or(100).min(list.len());
    Ok(serde_json::json!({
        "ok": true,
        "total": list.len(),
        "items": &list[..n],
    }))
}

#[tauri::command]
pub fn wx_history_clear(store: tauri::State<'_, HistoryStore>) -> AppResult<()> {
    store.0.lock().unwrap().clear();
    let _ = save_history(&[]);
    Ok(())
}

/// 删除单条历史
#[tauri::command]
pub fn wx_history_delete(store: tauri::State<'_, HistoryStore>, id: String) -> AppResult<Value> {
    let mut list = store.0.lock().unwrap();
    list.retain(|x| x.id != id);
    let _ = save_history(&list);
    Ok(serde_json::json!({ "ok": true, "total": list.len() }))
}

/// 给指定联系人发一条消息（只对「最近会话列表」里的人有效，安全起见不做搜索跳转）
#[tauri::command]
pub async fn wx_send_to(
    app: tauri::AppHandle,
    lock: tauri::State<'_, WxLock>,
    name: String,
    text: String,
) -> AppResult<Value> {
    let _ = app;
    if name.trim().is_empty() || text.trim().is_empty() {
        return Err(AppError::Message("联系人或内容为空".into()));
    }
    let a = lock.0.clone();
    let name2 = name.clone();
    let text2 = text.clone();

    let r = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        // ① 在会话列表里点开这个人
        let sel = run_bridge2(&a, "select", serde_json::json!({ "name": name2 }), 20)?;
        if sel.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            let e = sel.get("error").and_then(|v| v.as_str()).unwrap_or("没找到这个人");
            return Err(AppError::Message(format!(
                "{e}。请先在微信里打开和「{name2}」的对话，再点发送。"
            )));
        }
        std::thread::sleep(std::time::Duration::from_millis(900));

        // ② 确认真的切过去了
        let cur = run_bridge2(&a, "current", serde_json::json!({}), 20)?;
        let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("");
        if !title.contains(&name2) && !name2.contains(title) {
            return Err(AppError::Message(format!(
                "当前对话是「{title}」，没有切到「{name2}」。为防误发，已中止。"
            )));
        }

        // ③ 发送
        let s = run_bridge2(&a, "send", serde_json::json!({ "text": text2 }), 30)?;
        if s.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            let e = s.get("error").and_then(|v| v.as_str()).unwrap_or("发送失败");
            return Err(AppError::Message(e.to_string()));
        }
        Ok(serde_json::json!({ "ok": true, "chatTitle": title }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    Ok(r)
}

/// 强制重启微信桥接（用户点「重新连接」时调用）
#[tauri::command]
pub async fn wx_restart_bridge(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    let a = lock.0.clone();
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let _g = a.lock().map_err(|_| AppError::Message("桥接忙".into()))?;
        // 先看能不能直接用
        if send_cmd_raw("ping", serde_json::json!({}), 600).is_ok() {
            let st = send_cmd_raw("status", serde_json::json!({}), 5000)?;
            return Ok(serde_json::json!({ "ok": true, "restarted": false, "status": st }));
        }
        // 杀掉所有实例，清残留
        let _ = Command::new("pkill").arg("-9").arg("-x").arg("WxBridge").output();
        std::thread::sleep(Duration::from_millis(600));
        let (in_dir, out_dir) = bridge_dirs();
        for d in [&in_dir, &out_dir] {
            if let Ok(rd) = std::fs::read_dir(d) {
                for e in rd.flatten() { let _ = std::fs::remove_file(e.path()); }
            }
        }
        let app = bridge_app().ok_or_else(|| {
            AppError::Message("未找到微信桥接组件（WxBridge）".into())
        })?;
        let mut cmd = Command::new("open");
        cmd.arg("-n").arg("-a").arg(&app).arg("--args").arg("serve")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        cmd.spawn().map_err(|e| AppError::Message(format!("启动失败: {e}")))?;

        for _ in 0..80 {
            std::thread::sleep(Duration::from_millis(100));
            if send_cmd_raw("ping", serde_json::json!({}), 400).is_ok() {
                std::thread::sleep(Duration::from_millis(400));
                let st = send_cmd_raw("status", serde_json::json!({}), 5000)?;
                return Ok(serde_json::json!({ "ok": true, "restarted": true, "status": st }));
            }
        }
        Err(AppError::Message(
            "重连超时。请检查：① 微信是否在运行 ② 系统设置里 WxBridge 是否有「辅助功能」权限".into(),
        ))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}
