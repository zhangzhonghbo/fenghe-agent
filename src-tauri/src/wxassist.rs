//! 微信 AI 私助：盯着会话列表，发现客户来问就准备回复（草稿/自动开关）

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistConfig {
    pub enabled: bool,
    /// 自动发送（默认关）
    pub auto_send: bool,
    /// 巡检间隔（分钟）
    pub interval_min: i64,
    pub window_start: String,
    pub window_end: String,
    /// 自动发送每日上限
    pub daily_max: usize,
    /// 手动白名单（会话名）
    pub whitelist: Vec<String>,
    /// 每轮自动最多处理几条
    pub auto_batch: usize,
}

impl Default for AssistConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            auto_send: false,
            interval_min: 15,
            window_start: "09:00".into(),
            window_end: "21:00".into(),
            daily_max: 20,
            whitelist: vec![],
            auto_batch: 3,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub chat_name: String,
    pub preview: String,
    pub unread: String,
    pub first_seen: String,
    pub tag: String,
    pub stage: String,
    /// pending / drafted / sent / skipped
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssistData {
    pub config: AssistConfig,
    pub queue: Vec<QueueItem>,
    /// 会话名 -> 上次处理时间
    pub handled: HashMap<String, String>,
    /// 会话名 -> 已邀约次数
    pub invites: HashMap<String, usize>,
    pub sent_day: String,
    pub sent_today: usize,
    pub last_scan: String,
    pub last_tick: String,
}

pub struct AssistStore(pub Mutex<AssistData>);

fn file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("wx_assist.json")
}

pub fn load_all() -> AssistData {
    let mut d: AssistData = std::fs::read_to_string(file())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if d.config.interval_min == 0 { d.config = AssistConfig::default(); }
    d
}

fn save(d: &AssistData) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    std::fs::write(file(), serde_json::to_string_pretty(d)?)?;
    Ok(())
}

fn now_hm() -> String { chrono::Local::now().format("%H:%M").to_string() }
fn now_day() -> String { chrono::Local::now().format("%Y-%m-%d").to_string() }

fn in_window(cfg: &AssistConfig) -> bool {
    let h = now_hm();
    h >= cfg.window_start && h <= cfg.window_end
}

/// 某会话是否在白名单（标签=客户 或 阶段=意向/信任/成交，或手动名单）
fn is_allowed(chat: &str, cfg: &AssistConfig, greet: &crate::greet::GreetStore) -> (bool, String, String) {
    if cfg.whitelist.iter().any(|w| w == chat) { return (true, "手动".into(), "".into()); }
    let d = greet.0.lock().unwrap();
    if let Some(f) = d.friends.iter().find(|f| f.name == chat) {
        let tag = f.tags.first().cloned().unwrap_or_default();
        let stage = f.stage.clone();
        let ok = tag == "客户" || matches!(stage.as_str(), "intent" | "trust" | "deal" | "repurchase");
        return (ok, tag, stage);
    }
    (false, "".into(), "".into())
}

#[tauri::command]
pub fn wx_assist_get(state: tauri::State<'_, AssistStore>) -> AppResult<Value> {
    let d = state.0.lock().unwrap();
    Ok(serde_json::json!({
        "ok": true,
        "config": d.config,
        "queue": d.queue,
        "sentToday": if d.sent_day == now_day() { d.sent_today } else { 0 },
        "lastScan": d.last_scan,
        "invites": d.invites,
    }))
}

#[tauri::command]
pub fn wx_assist_set(
    state: tauri::State<'_, AssistStore>,
    config: Value,
) -> AppResult<Value> {
    let mut d = state.0.lock().unwrap();
    if let Ok(c) = serde_json::from_value::<AssistConfig>(config) {
        d.config = c;
        save(&d)?;
    }
    Ok(serde_json::json!({ "ok": true, "config": d.config }))
}

#[tauri::command]
pub async fn wx_assist_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, AssistStore>,
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    use tauri::Manager;
    let _ = &app;
    let a = lock.0.clone();
    let chats = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&a, &["list".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let list = chats.get("chats").and_then(|c| c.as_array()).cloned().unwrap_or_default();
    let greet = app.state::<crate::greet::GreetStore>();

    let mut d = state.0.lock().unwrap();
    let cfg = d.config.clone();
    if !cfg.enabled {
        return Ok(serde_json::json!({ "ok": true, "added": 0, "note": "助手未开启" }));
    }

    let mut added = 0;
    let mut skipped_group = 0;
    for c in &list {
        let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let preview = c.get("preview").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let unread = c.get("unread").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if name.is_empty() { continue; }
        // 群聊排除
        if preview.contains(": ") || name.contains("群") { skipped_group += 1; continue; }
        // 已有在队列里就跳过
        if d.queue.iter().any(|q| q.chat_name == name) { continue; }
        let (ok, tag, stage) = is_allowed(&name, &cfg, &greet);
        if !ok { continue; }
        // 未读 或 预览像客户新发的（排除自己刚回过：用 handled 时间粗判）
        let has_unread = unread.contains('[');
        if !has_unread { continue; }
        d.queue.push(QueueItem {
            chat_name: name,
            preview,
            unread,
            first_seen: chrono::Local::now().to_rfc3339(),
            tag,
            stage,
            status: "pending".into(),
        });
        added += 1;
    }
    d.last_scan = chrono::Local::now().to_rfc3339();
    save(&d)?;
    Ok(serde_json::json!({
        "ok": true, "added": added, "queue": d.queue.len(), "skippedGroup": skipped_group,
    }))
}

/// 打开会话并读完整对话
#[tauri::command]
pub async fn wx_assist_read(
    lock: tauri::State<'_, crate::wechat::WxLock>,
    chat: String,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let chat2 = chat.clone();
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let sel = crate::wechat::run_bridge2(&a, "select", serde_json::json!({ "name": chat2 }), 20)?;
        if sel.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            return Err(AppError::Message(format!("打不开「{chat2}」（不在最近会话里）")));
        }
        std::thread::sleep(std::time::Duration::from_millis(700));
        let cur = crate::wechat::run_bridge_public(&a, &["current".into()], 20)?;
        let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
        if !title.contains(&chat2) && !chat2.contains(&title) {
            return Err(AppError::Message(format!("当前会话是「{title}」，没切过去")));
        }
        Ok(serde_json::json!({
            "ok": true, "chatTitle": title,
            "messages": cur.get("messages").cloned().unwrap_or(serde_json::json!([])),
        }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}

/// 核心：生成私助回复（命令与后端循环共用）
pub async fn draft_core(
    app: &tauri::AppHandle,
    chat: &str,
    messages: &Value,
) -> AppResult<Value> {
    use tauri::Manager;
    let (invites, stage) = {
        let st = app.state::<AssistStore>();
        let d = st.0.lock().unwrap();
        (d.invites.get(chat).copied().unwrap_or(0),
         d.queue.iter().find(|q| q.chat_name == chat).map(|q| q.stage.clone()).unwrap_or_default())
    };

    let kb_state = app.state::<crate::kb::KbStore>();
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &format!("{chat} 价格 服务 邀约"), 1400);

    let mut ctx = String::new();
    if let Some(arr) = messages.as_array() {
        let start = arr.len().saturating_sub(14);
        for m in &arr[start..] {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
            let t = m.get("text").and_then(|x| x.as_str()).unwrap_or("");
            match kind {
                "time" => ctx.push_str(&format!("—— {t} ——\n")),
                "media" => ctx.push_str(&format!("[{t}]\n")),
                _ => ctx.push_str(&format!("{t}\n")),
            }
        }
    }

    let invite_rule = if invites >= 3 {
        "【本次不邀约】已经邀约过 3 次，这次只回答问题，不再提约电话。"
    } else if stage == "intent" || stage == "trust" {
        "【本次邀约】答完问题后，用一句话约电话：给一个具体时间点，并给对方不答应的台阶。例如「明天下午三点我打给你？不方便就算了」"
    } else {
        "【本次轻邀约】答完问题后，问一个具体问题把话往下带，先不急着约电话。"
    };

    let system = format!(
        "你是老板的微信私人助理，代表老板跟客户说话。\n\
         {kb_block}\n\n\
         【对话记录】（微信不提供谁说的，通常最后一条是客户说的）\n{ctx}\n\n\
         【本次任务】\n{invite_rule}\n\n\
         【硬性规则，违反即失败】\n\
         1. 先直接回答客户的问题，资料里有就照实说，没有就说「我确认下再回你」\n\
         2. 价格必须和资料完全一致，不许编、不许打折、不许模糊\n\
         3. 不承诺效果、不保证收益、不谈命理\n\
         4. 每条 30-70 字，口语，像微信打字\n\
         5. 不写「您好」「感谢您的信任」「希望对您有帮助」\n\
         6. 称呼用「您」，最多出现一次，不要喊全名\n\
         7. 一次只推进一步，不要一口气说完所有事\n\n\
         【输出格式】\n【应景】\n（第一种说法）\n【承接】\n（第二种，换个切入）\n【关心】\n（第三种，换个角度）"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(format!("给「{chat}」回一条")),
    ], None).await?;

    let cands = crate::replyassist::parse_titled_pub(&outcome.content, &["应景", "承接", "关心"]);
    Ok(serde_json::json!({
        "ok": true,
        "candidates": cands,
        "inviteLevel": if invites >= 3 { "none" } else if stage == "intent" || stage == "trust" { "phone" } else { "light" },
        "invites": invites,
    }))
}

/// 命令：生成私助回复
#[tauri::command]
pub async fn wx_assist_draft(
    app: tauri::AppHandle,
    chat: String,
    messages: Value,
) -> AppResult<Value> {
    draft_core(&app, &chat, &messages).await
}

/// 发送并记账
#[tauri::command]
pub async fn wx_assist_send(
    app: tauri::AppHandle,
    state: tauri::State<'_, AssistStore>,
    lock: tauri::State<'_, crate::wechat::WxLock>,
    chat: String,
    text: String,
    invited: Option<bool>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let chat2 = chat.clone();
    let text2 = text.clone();
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let sel = crate::wechat::run_bridge2(&a, "select", serde_json::json!({ "name": chat2 }), 20)?;
        if sel.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            return Err(AppError::Message(format!("打不开「{chat2}」")));
        }
        std::thread::sleep(std::time::Duration::from_millis(600));
        let s = crate::wechat::run_bridge2(&a, "send", serde_json::json!({ "text": text2 }), 30)?;
        if s.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            return Err(AppError::Message(
                s.get("error").and_then(|e| e.as_str()).unwrap_or("发送失败").to_string(),
            ));
        }
        Ok(serde_json::json!({ "ok": true }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let _ = &app;
    {
        let mut d = state.0.lock().unwrap();
        let today = now_day();
        if d.sent_day != today { d.sent_day = today; d.sent_today = 0; }
        d.sent_today += 1;
        d.handled.insert(chat.clone(), chrono::Local::now().to_rfc3339());
        if invited.unwrap_or(false) {
            *d.invites.entry(chat.clone()).or_insert(0) += 1;
        }
        d.queue.retain(|q| q.chat_name != chat);
        save(&d)?;
    }
    Ok(serde_json::json!({ "ok": true }))
}

/// 从队列移除（不回复）
#[tauri::command]
pub fn wx_assist_skip(state: tauri::State<'_, AssistStore>, chat: String) -> AppResult<Value> {
    let mut d = state.0.lock().unwrap();
    d.queue.retain(|q| q.chat_name != chat);
    d.handled.insert(chat, chrono::Local::now().to_rfc3339());
    save(&d)?;
    Ok(serde_json::json!({ "ok": true }))
}

/// 自动模式：处理队列前 N 条（读 → 生成 → 发第一条）
#[tauri::command]
pub async fn wx_assist_auto(
    app: tauri::AppHandle,
    state: tauri::State<'_, AssistStore>,
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    let (cfg, pending) = {
        let d = state.0.lock().unwrap();
        let cfg = d.config.clone();
        let mut p: Vec<(String, String, String)> = d.queue.iter()
            .filter(|q| q.status == "pending")
            .take(cfg.auto_batch)
            .map(|q| (q.chat_name.clone(), q.stage.clone(), q.tag.clone()))
            .collect();
        p.truncate(cfg.auto_batch);
        (cfg, p)
    };
    if !cfg.enabled || !cfg.auto_send {
        return Ok(serde_json::json!({ "ok": true, "handled": 0, "note": "自动发送未开启" }));
    }
    if !in_window(&cfg) {
        return Ok(serde_json::json!({ "ok": true, "handled": 0, "note": "不在时间窗内" }));
    }
    {
        let d = state.0.lock().unwrap();
        let today = now_day();
        let sent = if d.sent_day == today { d.sent_today } else { 0 };
        if sent >= cfg.daily_max {
            return Ok(serde_json::json!({ "ok": true, "handled": 0, "note": "今日已达上限" }));
        }
    }

    let a = lock.0.clone();
    let mut handled = 0;
    let mut errors: Vec<String> = Vec::new();
    for (chat, _stage, _tag) in pending {
        // 读
        let a2 = a.clone();
        let c2 = chat.clone();
        let cur = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
            let sel = crate::wechat::run_bridge2(&a2, "select", serde_json::json!({ "name": c2 }), 20)?;
            if sel.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                return Err(AppError::Message("打不开会话".into()));
            }
            std::thread::sleep(std::time::Duration::from_millis(700));
            crate::wechat::run_bridge_public(&a2, &["current".into()], 20)
        }).await;
        let Ok(Ok(cur)) = cur else {
            errors.push(format!("{chat}: 读取失败"));
            continue;
        };
        let messages = cur.get("messages").cloned().unwrap_or(serde_json::json!([]));

        // 生成
        let draft = draft_core(&app, &chat, &messages).await;
        let Ok(draft) = draft else {
            errors.push(format!("{chat}: 生成失败"));
            continue;
        };
        let text = draft.get("candidates").and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        if text.is_empty() { errors.push(format!("{chat}: 没生成内容")); continue; }
        let invited = draft.get("inviteLevel").and_then(|v| v.as_str()) == Some("phone");

        // 发
        let a3 = a.clone();
        let c3 = chat.clone();
        let t3 = text.clone();
        let sent = tauri::async_runtime::spawn_blocking(move || -> AppResult<()> {
            crate::wechat::run_bridge2(&a3, "send", serde_json::json!({ "text": t3 }), 30)?;
            Ok(())
        }).await;
        if sent.is_err() { errors.push(format!("{chat}: 发送失败")); continue; }

        {
            let mut d = state.0.lock().unwrap();
            let today = now_day();
            if d.sent_day != today { d.sent_day = today; d.sent_today = 0; }
            d.sent_today += 1;
            d.handled.insert(chat.clone(), chrono::Local::now().to_rfc3339());
            if invited { *d.invites.entry(chat.clone()).or_insert(0) += 1; }
            d.queue.retain(|q| q.chat_name != chat);
            let _ = save(&d);
        }
        handled += 1;
        std::thread::sleep(std::time::Duration::from_millis(1200));
    }

    Ok(serde_json::json!({ "ok": true, "handled": handled, "errors": errors }))
}

// ==================== 后端定时循环（不依赖界面是否打开）====================

fn scan_once(app: &tauri::AppHandle) -> AppResult<usize> {
    use tauri::Manager;
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let chats = crate::wechat::run_bridge_public(&a, &["list".into()], 20)?;
    let list = chats.get("chats").and_then(|c| c.as_array()).cloned().unwrap_or_default();
    let greet = app.state::<crate::greet::GreetStore>();
    let st = app.state::<AssistStore>();
    let mut d = st.0.lock().unwrap();
    let cfg = d.config.clone();
    if !cfg.enabled { return Ok(0); }
    let mut added = 0;
    for c in &list {
        let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let preview = c.get("preview").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let unread = c.get("unread").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if name.is_empty() { continue; }
        if preview.contains(": ") || name.contains("群") { continue; }
        if d.queue.iter().any(|q| q.chat_name == name) { continue; }
        let (ok, tag, stage) = is_allowed(&name, &cfg, &greet);
        if !ok { continue; }
        if !unread.contains('[') { continue; }
        d.queue.push(QueueItem {
            chat_name: name, preview, unread,
            first_seen: chrono::Local::now().to_rfc3339(),
            tag, stage, status: "pending".into(),
        });
        added += 1;
    }
    d.last_scan = chrono::Local::now().to_rfc3339();
    let _ = save(&d);
    Ok(added)
}

fn send_no_state(app: &tauri::AppHandle, chat: &str) -> AppResult<()> {
    use tauri::Manager;
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    crate::wechat::run_bridge_public(&a, &["status".into()], 6)?;
    Ok(())
}

/// 一次完整巡检+自动回复
pub fn tick(app: &tauri::AppHandle, force: bool) -> AppResult<Value> {
    use tauri::Manager;
    let st = app.state::<AssistStore>();
    let (cfg, pending, sent_today) = {
        let d = st.0.lock().unwrap();
        let today = now_day();
        let sent = if d.sent_day == today { d.sent_today } else { 0 };
        (d.config.clone(), d.queue.iter().filter(|q| q.status == "pending")
            .map(|q| q.chat_name.clone()).collect::<Vec<_>>(), sent)
    };
    if !cfg.enabled { return Ok(serde_json::json!({"ok":true,"skipped":"未开启"})); }
    if !force && !in_window(&cfg) { return Ok(serde_json::json!({"ok":true,"skipped":"不在时间窗"})); }

    // 巡检
    let added = scan_once(app).unwrap_or(0);

    if !cfg.auto_send {
        return Ok(serde_json::json!({"ok":true,"added":added,"sent":0,"mode":"draft"}));
    }
    if sent_today >= cfg.daily_max {
        return Ok(serde_json::json!({"ok":true,"added":added,"sent":0,"skipped":"已达今日上限"}));
    }

    // 逐条自动回复
    let lock = app.state::<crate::wechat::WxLock>();
    let mut handled = 0;
    let mut errors: Vec<String> = Vec::new();
    let budget = cfg.auto_batch.min(cfg.daily_max.saturating_sub(sent_today));
    for chat in pending.into_iter().take(budget) {
        let a = lock.0.clone();
        let c2 = chat.clone();
        // 读
        let cur = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            crate::wechat::run_bridge2(&a, "select", serde_json::json!({"name": c2}), 20)
                .and_then(|_| {
                    std::thread::sleep(std::time::Duration::from_millis(700));
                    crate::wechat::run_bridge_public(&a, &["current".into()], 20)
                })
        }));
        let messages = match cur {
            Ok(Ok(v)) => v.get("messages").cloned().unwrap_or(serde_json::json!([])),
            _ => { errors.push(format!("{chat}: 读取失败")); continue; }
        };

        // 生成（在同步线程里 block_on 异步 LLM 调用）
        let draft = tauri::async_runtime::block_on(draft_core(app, &chat, &messages));
        let draft = match draft {
            Ok(d) => d,
            Err(e) => { errors.push(format!("{chat}: 生成失败 {e}")); continue; }
        };
        let text = draft.get("candidates").and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("").to_string();
        if text.trim().is_empty() { errors.push(format!("{chat}: 内容为空")); continue; }
        let invited = draft.get("inviteLevel").and_then(|v| v.as_str()) == Some("phone");

        // 发
        let a2 = lock.0.clone();
        let c3 = chat.clone();
        let t3 = text.clone();
        let sent = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            crate::wechat::run_bridge2(&a2, "send", serde_json::json!({"text": t3}), 30)
        }));
        match sent {
            Ok(Ok(_)) => {}
            _ => { errors.push(format!("{chat}: 发送失败")); continue; }
        }

        {
            let mut d = st.0.lock().unwrap();
            let today = now_day();
            if d.sent_day != today { d.sent_day = today; d.sent_today = 0; }
            d.sent_today += 1;
            d.handled.insert(chat.clone(), chrono::Local::now().to_rfc3339());
            if invited { *d.invites.entry(chat.clone()).or_insert(0) += 1; }
            d.queue.retain(|q| q.chat_name != chat);
            let _ = save(&d);
        }
        handled += 1;
        std::thread::sleep(std::time::Duration::from_millis(1500));
    }

    Ok(serde_json::json!({"ok":true,"added":added,"sent":handled,"errors":errors,"mode":"auto"}))
}

/// 启动后端循环：每 30 秒看一次，到了间隔就跑一轮
pub fn start_loop(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(30));
            let should = {
                use tauri::Manager;
                let st = app.state::<AssistStore>();
                let d = st.0.lock().unwrap();
                if !d.config.enabled { false }
                else {
                    let last = chrono::DateTime::parse_from_rfc3339(&d.last_tick).ok()
                        .map(|t| t.with_timezone(&chrono::Local));
                    let elapsed_min = last.map(|t| (chrono::Local::now() - t).num_minutes()).unwrap_or(999);
                    elapsed_min >= d.config.interval_min.max(1)
                }
            };
            if !should { continue; }
            {
                use tauri::Manager;
                let st = app.state::<AssistStore>();
                let mut d = st.0.lock().unwrap();
                d.last_tick = chrono::Local::now().to_rfc3339();
                let _ = save(&d);
            }
            let app2 = app.clone();
            let _ = tauri::async_runtime::spawn(async move {
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = tick(&app2, false);
                }).await;
            });
        }
    });
}

/// 命令：立即跑一轮（用户点按钮 / 开启后立刻生效）
#[tauri::command]
pub async fn wx_assist_run_now(app: tauri::AppHandle) -> AppResult<Value> {
    tauri::async_runtime::spawn_blocking(move || tick(&app, true))
        .await
        .map_err(|e| AppError::Message(format!("任务失败: {e}")))?
}
