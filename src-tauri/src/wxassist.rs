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
    /// 会话名 -> 上次处理时最后一条消息（用于识别"开着会话来新消息"）
    pub last_msg: HashMap<String, String>,
    /// 通知读取诊断（给界面显示）
    pub notify_diag: String,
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
        // ① 先看当前会话是不是就是它（跟随模式下通常已经是，省去切换）
        let mut cur = crate::wechat::run_bridge_public(&a, &["current".into()], 20)?;
        let mut title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
        let matched = title.contains(&chat2) || chat2.contains(&title);

        if !matched {
            // ② 不是就尝试切换
            let sel = crate::wechat::run_bridge2(&a, "select", serde_json::json!({ "name": chat2 }), 25);
            match sel {
                Ok(v) if v.get("ok").and_then(|x| x.as_bool()) == Some(true) => {
                    std::thread::sleep(std::time::Duration::from_millis(700));
                    cur = crate::wechat::run_bridge_public(&a, &["current".into()], 20)?;
                    title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
                    if !(title.contains(&chat2) || chat2.contains(&title)) {
                        return Err(AppError::Message(format!(
                            "没切到「{chat2}」（当前是「{title}」）。请先在微信里点开这个会话，再回来点读并回。"
                        )));
                    }
                }
                Ok(_) => {
                    return Err(AppError::Message(format!(
                        "「{chat2}」不在微信会话列表可见范围里。请先在微信里点开它，再回来点读并回。"
                    )));
                }
                Err(e) => {
                    return Err(AppError::Message(format!(
                        "切换会话失败（{e}）。请先在微信里点开「{chat2}」，再回来点读并回。"
                    )));
                }
            }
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
        d.last_msg.insert(chat.clone(), text.clone());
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
            d.last_msg.insert(chat.clone(), text.clone());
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

fn scan_once(app: &tauri::AppHandle) -> AppResult<Value> {
    use tauri::Manager;
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();

    // ① 先在「不加锁」的情况下把所有 bridge 读取做完（避免长时间持锁卡界面）
    //    - 滚到顶读一遍
    //    - 再滚到底读一遍（合并，扩大覆盖）
    //    - 读当前打开的会话
    // ⓿ 优先用系统通知：客户发消息 → 通知库有记录（比列表可靠、无需滚动/点开）
    let (notices, notify_note) = recent_wechat_messages_diag(30);
    let notice_count = notices.len();

    let mut seen: Vec<(String, String, String)> = Vec::new(); // (name, preview, unread)
    for (n, pv) in &notices {
        seen.push((n.clone(), pv.clone(), "[通知]".into()));
    }
    let _ = crate::wechat::run_bridge2(&a, "scroll", serde_json::json!({ "notches": 30 }), 15);
    std::thread::sleep(std::time::Duration::from_millis(350));
    let mut merge = |r: Value, seen: &mut Vec<(String, String, String)>| {
        if let Some(list) = r.get("chats").and_then(|c| c.as_array()) {
            for c in list {
                let n = c.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                if n.is_empty() || seen.iter().any(|(x, _, _)| *x == n) { continue; }
                seen.push((
                    n,
                    c.get("preview").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    c.get("unread").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                ));
            }
        }
    };
    if let Ok(r) = crate::wechat::run_bridge_public(&a, &["list".into()], 20) { merge(r, &mut seen); }
    if let Ok(r) = crate::wechat::run_bridge2(&a, "scroll", serde_json::json!({ "notches": -6 }), 15) {
        std::thread::sleep(std::time::Duration::from_millis(350));
        merge(r, &mut seen);
    }
    // 滚回顶部，别把用户的列表留在下面
    let _ = crate::wechat::run_bridge2(&a, "scroll", serde_json::json!({ "notches": 30 }), 12);

    let cur = crate::wechat::run_bridge_public(&a, &["current".into()], 15).ok();

    // ② 再一次性加锁，写队列
    let greet = app.state::<crate::greet::GreetStore>();
    let st = app.state::<AssistStore>();
    let mut d = st.0.lock().unwrap();
    let cfg = d.config.clone();
    if !cfg.enabled {
        return Ok(serde_json::json!({"added":0,"seen":seen.len(),"note":"未开启"}));
    }

    let mut added = 0;
    let mut skip_group = 0;
    let mut skip_nowhite = 0;
    let mut skip_nounread = 0;

    for (name, preview, unread) in &seen {
        if preview.contains(": ") || name.contains("群") { skip_group += 1; continue; }
        if d.queue.iter().any(|q| q.chat_name == *name) { continue; }
        let (ok, tag, stage) = is_allowed(name, &cfg, &greet);
        if !ok { skip_nowhite += 1; continue; }
        if !unread.contains('[') { skip_nounread += 1; continue; }
        d.queue.push(QueueItem {
            chat_name: name.clone(),
            preview: preview.clone(),
            unread: unread.clone(),
            first_seen: chrono::Local::now().to_rfc3339(),
            tag, stage, status: "pending".into(),
        });
        added += 1;
    }

    // ③ 当前打开的会话：客户刚发、没形成未读红点时也要抓
    if let Some(cur) = cur {
        let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
        if !title.is_empty() && !title.contains("群") && !d.queue.iter().any(|q| q.chat_name == title) {
            let last = cur.get("messages").and_then(|m| m.as_array())
                .and_then(|arr| arr.iter().rev().find_map(|m| {
                    let k = m.get("kind").and_then(|x| x.as_str()).unwrap_or("");
                    if k == "text" { m.get("text").and_then(|t| t.as_str()).map(|s| s.trim().to_string()) } else { None }
                }))
                .unwrap_or_default();
            let prev = d.last_msg.get(&title).cloned().unwrap_or_default();
            let (ok, tag, stage) = is_allowed(&title, &cfg, &greet);
            if ok && !last.is_empty() && last != prev {
                d.queue.push(QueueItem {
                    chat_name: title.clone(),
                    preview: last.chars().take(40).collect::<String>(),
                    unread: "[当前会话]".into(),
                    first_seen: chrono::Local::now().to_rfc3339(),
                    tag, stage, status: "pending".into(),
                });
                added += 1;
            }
        }
    }

    d.last_scan = chrono::Local::now().to_rfc3339();
    d.notify_diag = notify_note.clone();
    let _ = save(&d);
    Ok(serde_json::json!({
        "noticeNote": notify_note,
        "added": added,
        "seen": seen.len(),
        "notice": notice_count,
        "skipGroup": skip_group,
        "skipNoWhite": skip_nowhite,
        "skipNoUnread": skip_nounread,
        "queue": d.queue.len(),
    }))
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

    // 巡检始终执行（发现消息不受时间窗限制，只是不发送）
    let scan = scan_once(app).unwrap_or_else(|_| serde_json::json!({"added":0}));
    let added = scan.get("added").and_then(|v| v.as_u64()).unwrap_or(0);

    if !cfg.auto_send {
        return Ok(serde_json::json!({"ok":true,"added":added,"sent":0,"mode":"draft","scan":scan}));
    }
    if !force && !in_window(&cfg) {
        return Ok(serde_json::json!({"ok":true,"added":added,"sent":0,"skipped":"不在时间窗（只发现不发送）","scan":scan}));
    }
    if sent_today >= cfg.daily_max {
        return Ok(serde_json::json!({"ok":true,"added":added,"sent":0,"skipped":"已达今日上限","scan":scan}));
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
            d.last_msg.insert(chat.clone(), text.clone());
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
        // 心跳：证明循环真的在跑（便于诊断）
        let hb = crate::paths::app_data_dir().join("wx_assist_heartbeat.txt");
        let mut last_full = chrono::Local::now() - chrono::Duration::seconds(120);
        loop {
            let _ = std::fs::write(&hb, format!("{}", chrono::Local::now().to_rfc3339()));

            // 每 10 秒：轻量跟随检查（只读当前会话）
            {
                let app3 = app.clone();
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let _ = follow_check(&app3);
                }));
            }

            // 满足间隔才做完整扫描 + 自动发送
            let interval_min = {
                use tauri::Manager;
                let st = app.state::<AssistStore>();
                let d = st.0.lock().unwrap();
                d.config.interval_min.max(1)
            };
            if (chrono::Local::now() - last_full).num_minutes() < interval_min {
                std::thread::sleep(std::time::Duration::from_secs(10));
                continue;
            }
            last_full = chrono::Local::now();
            std::thread::sleep(std::time::Duration::from_secs(1));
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
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {}));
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
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let _ = tick(&app2, false);
                    }));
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

/// 兜底：把微信当前打开的会话直接抓进队列（不依赖未读/扫描）
#[tauri::command]
pub async fn wx_assist_grab_current(
    app: tauri::AppHandle,
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    use tauri::Manager;
    let a = lock.0.clone();
    let cur = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&a, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    if title.is_empty() {
        return Err(AppError::Message("微信里没有打开的会话".into()));
    }
    if title.contains("群") {
        return Err(AppError::Message("这是群聊，私助不处理群消息".into()));
    }
    let last = cur.get("messages").and_then(|m| m.as_array())
        .and_then(|arr| arr.iter().rev().find_map(|m| {
            let k = m.get("kind").and_then(|x| x.as_str()).unwrap_or("");
            if k == "text" { m.get("text").and_then(|t| t.as_str()).map(|s| s.trim().to_string()) } else { None }
        }))
        .unwrap_or_default();

    let st = app.state::<AssistStore>();
    let mut d = st.0.lock().unwrap();
    let (tag, stage) = {
        let greet = app.state::<crate::greet::GreetStore>();
        let (_, t, s2) = is_allowed(&title, &d.config.clone(), &greet);
        (t, s2)
    };
    d.queue.retain(|q| q.chat_name != title);
    d.queue.push(QueueItem {
        chat_name: title.clone(),
        preview: last.chars().take(60).collect::<String>(),
        unread: "[手动抓取]".into(),
        first_seen: chrono::Local::now().to_rfc3339(),
        tag, stage, status: "pending".into(),
    });
    let _ = save(&d);
    Ok(serde_json::json!({ "ok": true, "chat": title, "queue": d.queue.len() }))
}

// ==================== 读 macOS 通知库（更可靠的"谁发来消息"来源）====================

fn notify_db() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    std::path::Path::new(&home).join("Library/Group Containers/group.com.apple.usernoted/db2/db")
}

fn sql_string(v: &str) -> String {
    v.replace('\'', "''")
}

/// 调试：看通知库里微信通知的真实字段
#[tauri::command]
pub fn wx_notify_debug() -> AppResult<Value> {
    let db = notify_db();
    if !db.exists() {
        return Ok(serde_json::json!({"ok": false, "error": "通知库文件不存在"}));
    }
    let out = std::process::Command::new("/usr/bin/sqlite3")
        .arg(&db)
        .arg("select hex(data) from record where app_id like '%xinWeChat%' order by delivered_date desc limit 3;")
        .output()
        .map_err(|e| AppError::Message(format!("{e}")))?;
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        return Ok(serde_json::json!({
            "ok": false,
            "error": err.trim(),
            "hint": "需要在 系统设置→隐私与安全性→完全磁盘访问权限 里勾选本软件和 WxBridge",
        }));
    }
    let txt = String::from_utf8_lossy(&out.stdout).to_string();
    let mut samples: Vec<Value> = Vec::new();
    for line in txt.lines().take(3) {
        let hexs = line.trim();
        if hexs.is_empty() { continue; }
        let bytes = hex_to_bytes(hexs);
        if let Ok(pl) = plist::Value::from_reader(std::io::Cursor::new(bytes)) {
            let mut keys: Vec<String> = Vec::new();
            if let Some(d) = pl.as_dictionary() {
                for (k, v) in d.iter() {
                    let sval = match v {
                        plist::Value::String(s) => s.clone(),
                        other => format!("{other:?}"),
                    };
                    keys.push(format!("{k} = {}", sval.chars().take(60).collect::<String>()));
                }
            }
            samples.push(serde_json::json!({ "keys": keys }));
        }
    }
    Ok(serde_json::json!({ "ok": true, "count": samples.len(), "samples": samples }))
}

fn hex_to_bytes(h: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(h.len() / 2);
    let b = h.as_bytes();
    let mut i = 0;
    while i + 1 < b.len() {
        let hi = (b[i] as char).to_digit(16).unwrap_or(0) as u8;
        let lo = (b[i + 1] as char).to_digit(16).unwrap_or(0) as u8;
        out.push(hi * 16 + lo);
        i += 2;
    }
    out
}

/// 从通知 data(plist) 里提取 标题/正文
fn parse_notification(bytes: Vec<u8>) -> Option<(String, String)> {
    let pl = plist::Value::from_reader(std::io::Cursor::new(bytes)).ok()?;
    let dict = pl.as_dictionary()?;
    let get = |names: &[&str]| -> Option<String> {
        for n in names {
            if let Some(v) = dict.get(*n) {
                if let Some(s) = v.as_string() {
                    if !s.trim().is_empty() { return Some(s.trim().to_string()); }
                }
            }
        }
        // 再扫一层：req / app 等嵌套字典
        for (_, v) in dict.iter() {
            if let Some(d2) = v.as_dictionary() {
                for n in names {
                    if let Some(s) = d2.get(*n).and_then(|x| x.as_string()) {
                        if !s.trim().is_empty() { return Some(s.trim().to_string()); }
                    }
                }
            }
        }
        None
    };
    let title = get(&["titl", "title", "TITLE", "sender", "subt", "subtitle"])?;
    let body = get(&["body", "bdoy", "BODY", "message", "text"]).unwrap_or_default();
    Some((title, body))
}

/// 读最近 N 分钟的微信通知，返回 (会话名, 消息预览)
pub fn recent_wechat_messages_diag(minutes: i64) -> (Vec<(String, String)>, String) {
    let db = notify_db();
    if !db.exists() { return (vec![], "通知库文件不存在".into()); }
    // macOS 通知库的 delivered_date 是 Core Data 时间（2001-01-01 起算的秒）
    let sql = format!(
        "select hex(data) from record where app_id like '%xinWeChat%' and delivered_date > (strftime('%s','now') - 978307200 - {}) order by delivered_date desc limit 50;",
        minutes * 60
    );
    let out = match std::process::Command::new("/usr/bin/sqlite3").arg(&db).arg(&sql).output() {
        Ok(o) => o,
        Err(e) => return (vec![], format!("sqlite3 启动失败: {e}")),
    };
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let short: String = err.chars().take(120).collect();
        return (vec![], if short.is_empty() { "sqlite3 返回失败（多半没有完全磁盘访问权限）".into() } else { short });
    }
    let txt = String::from_utf8_lossy(&out.stdout).to_string();
    let mut res: Vec<(String, String)> = Vec::new();
    for line in txt.lines() {
        let hexs = line.trim();
        if hexs.is_empty() { continue; }
        if let Some((title, body)) = parse_notification(hex_to_bytes(hexs)) {
            if title.is_empty() { continue; }
            // "张三: 消息内容" 这种格式，拆出名字
            let (name, preview) = if let Some(pos) = title.find(':') {
                (title[..pos].trim().to_string(), title[pos + 1..].trim().to_string())
            } else {
                (title.clone(), body.clone())
            };
            let preview = if preview.is_empty() { body } else { preview };
            if res.iter().any(|(n, _)| *n == name) { continue; }
            res.push((name, preview));
        }
    }
    let _ = sql_string("");
    let note = if res.is_empty() {
        // 详细探测：到底是"没通知"还是"查询条件不对"
        let probe = |sql: &str| -> String {
            std::process::Command::new("/usr/bin/sqlite3")
                .arg(&db).arg(sql).output().ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_else(|| "err".into())
        };
        let total = probe("select count(*) from record;");
        let wx_all = probe("select count(*) from record where app_id like '%eChat%';");
        let latest = probe("select datetime(max(delivered_date)+978307200,'unixepoch','localtime') from record where app_id like '%eChat%';");
        let apps = probe("select distinct app_id from record where app_id like '%eChat%' limit 3;");
        format!("可读库 | 总通知{total} | 微信类{wx_all} | 最新[{latest}] | app_id[{apps}]")
    } else {
        format!("读到 {} 条微信通知", res.len())
    };
    (res, note)
}

pub fn recent_wechat_messages(minutes: i64) -> Vec<(String, String)> {
    recent_wechat_messages_diag(minutes).0
}

/// 轻量跟随检查：只读当前打开的会话，客户来新消息就立刻入队
/// （不依赖界面是否打开，10 秒一次，代价只有 1 次桥接调用）
pub fn follow_check(app: &tauri::AppHandle) -> usize {
    use tauri::Manager;
    let st = app.state::<AssistStore>();
    let cfg = {
        let d = st.0.lock().unwrap();
        if !d.config.enabled { return 0; }
        d.config.clone()
    };
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let Ok(cur) = crate::wechat::run_bridge_public(&a, &["current".into()], 12) else { return 0 };
    let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    if title.is_empty() || title.contains("群") { return 0; }
    let last = cur.get("messages").and_then(|m| m.as_array())
        .and_then(|arr| arr.iter().rev().find_map(|m| {
            let k = m.get("kind").and_then(|x| x.as_str()).unwrap_or("");
            if k == "text" { m.get("text").and_then(|t| t.as_str()).map(|s| s.trim().to_string()) } else { None }
        }))
        .unwrap_or_default();
    if last.is_empty() { return 0; }

    let greet = app.state::<crate::greet::GreetStore>();
    let mut d = st.0.lock().unwrap();
    let prev = d.last_msg.get(&title).cloned().unwrap_or_default();
    if last == prev { return 0; }                     // 没变化
    if d.queue.iter().any(|q| q.chat_name == title) { return 0; } // 已在队列
    let (ok, tag, stage) = is_allowed(&title, &cfg, &greet);
    if !ok { return 0; }
    d.queue.push(QueueItem {
        chat_name: title.clone(),
        preview: last.chars().take(60).collect::<String>(),
        unread: "[跟随]".into(),
        first_seen: chrono::Local::now().to_rfc3339(),
        tag, stage, status: "pending".into(),
    });
    d.last_msg.insert(title, last);
    let _ = save(&d);
    1
}
