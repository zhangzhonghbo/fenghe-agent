//! 群运营：读当前群聊 → 话题捕手找机会 + 群主助理拟发言
//!
//! 安全设计：AI 只在**人工确认后**往群里发；不做群发、不主动加人。

use crate::error::{AppError, AppResult};
use serde_json::Value;
use tauri::Manager;

/// 分析当前打开的群：找出机会点 + 拟一条可发的群消息
#[tauri::command]
pub async fn group_analyze(app: tauri::AppHandle) -> AppResult<Value> {
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();

    // 读当前会话
    let cur = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&a, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let chat_title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let msgs = cur.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();
    if msgs.is_empty() {
        return Err(AppError::Message("当前会话没有消息。请先在微信里点开一个群".into()));
    }

    // 拼对话文本（最多 40 条）
    let start = msgs.len().saturating_sub(40);
    let dialogue = msgs[start..]
        .iter()
        .map(|m| {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
            let text = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
            if kind == "out" { format!("我：{text}") } else { format!("对方：{text}") }
        })
        .collect::<Vec<_>>()
        .join("\n");

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();

    // ① 话题捕手：找机会点
    let system1 = "你是社群营销顾问。下面是一个微信群最近的聊天记录。\n\
        任务：找出其中**值得接话的机会点**——有人问具体问题、有人抱怨痛点、有人提到需求。\n\n\
        对每个机会给出：\n\
        - quote：对方说的原话（10-30 字，照抄）\n\
        - why：为什么这是机会（15 字内）\n\
        - reply：一句可以接的话（20-40 字，口语、像群友搭话、不推销、不自我介绍）\n\
        - strength：1-5，越高越值得接\n\n\
        只输出 JSON 数组，最多 4 条，按 strength 降序：\n\
        [{\"quote\":\"...\",\"why\":\"...\",\"reply\":\"...\",\"strength\":4}]\n\
        如果确实没有机会，输出 []";

    let outcome1 = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system1.to_string()),
        crate::llm::LlmMessage::user(format!("群名：{chat_title}\n\n聊天记录：\n{dialogue}")),
    ], None).await?;

    let raw1 = outcome1.content;
    let arr1 = {
        let t = raw1.trim();
        if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
    };
    let opportunities: Vec<Value> = serde_json::from_str(arr1).unwrap_or_default();

    // ② 群主助理：拟一条有价值的群消息
    let system2 = "你是社群运营。根据这个群最近的聊天，写一条**值得发到群里**的消息。\n\
        要求：\n\
        1. 对群友有价值：回答问题、给方法、给资源，不要广告\n\
        2. 不提自己的产品，不报价，不要求加好友\n\
        3. 60-120 字，口语，可以分 2-3 段\n\
        4. 和群里正在聊的话题相关\n\
        5. 禁止：各位老板好、感谢大家、希望对大家有帮助 这类套话\n\n\
        只输出消息正文，不要解释，不要加引号。";

    let outcome2 = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system2.to_string()),
        crate::llm::LlmMessage::user(format!("群名：{chat_title}\n\n最近聊天：\n{dialogue}")),
    ], None).await?;

    let post = outcome2.content.trim().to_string();

    Ok(serde_json::json!({
        "ok": true,
        "chatTitle": chat_title,
        "messageCount": msgs.len(),
        "opportunities": opportunities,
        "suggestedPost": post,
    }))
}

/// 发消息到当前群（人工确认后调用）
#[tauri::command]
pub async fn group_post(
    app: tauri::AppHandle,
    history: tauri::State<'_, crate::wechat::HistoryStore>,
    text: String,
) -> AppResult<Value> {
    let t = text.trim().to_string();
    if t.is_empty() {
        return Err(AppError::Message("消息内容为空".into()));
    }
    if t.chars().count() > 1500 {
        return Err(AppError::Message("群消息过长，请精简到 1500 字以内".into()));
    }

    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let t2 = t.clone();

    let chat_title = tauri::async_runtime::spawn_blocking(move || {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("grouppost_{stamp}.txt"));
        std::fs::write(&p, &t2).map_err(|e| AppError::Message(format!("写临时文件: {e}")))?;
        let r = crate::wechat::run_bridge_public(&a, &["send".into(), p.to_string_lossy().to_string()], 30);
        let _ = std::fs::remove_file(&p);
        r
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let title = chat_title.get("chatTitle").and_then(|x| x.as_str()).unwrap_or("").to_string();
    crate::wechat::record_sent(&history, &title, &t, "群发");

    Ok(serde_json::json!({ "ok": true, "chatTitle": title, "message": "已发到群里" }))
}

/// 朋友圈策划：生成未来 7 天的朋友圈内容排期
#[tauri::command]
pub async fn moments_plan(
    app: tauri::AppHandle,
    days: Option<usize>,
) -> AppResult<Value> {
    use tauri::Manager;
    let n = days.unwrap_or(7).clamp(1, 14);

    // 知识库提供业务事实
    let kb_state = app.state::<crate::kb::KbStore>();
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, "东方决策思维 老板 经营", 900);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("【业务背景（不要直接抄，只用来保证内容真实）】\n{kb_block}\n")
    };

    let today = chrono::Local::now().format("%Y年%m月%d日").to_string();

    let system = format!(
        "你是老板的私人朋友圈策划。老板做东方决策思维顾问，客户是中小老板。\n\
         {kb_part}\n\
         今天是 {today}。请安排未来 {n} 天的朋友圈内容。\n\n\
         要求：\n\
         1. 每天 1 条，类型轮流搭配：\n\
           干货 / 案例（脱敏）/ 生活 / 观点 / 互动提问 / 客户反馈\n\
         2. 每条 40-120 字，口语，像自己随手写的，不要公众号腔\n\
         3. 不要每条都提业务；生活类可以完全不提\n\
         4. 禁止：感恩、共勉、赋能、欢迎大家交流、有需要的老板私信我\n\
         5. 禁止承诺效果、报价格、玄学术语\n\
         6. 每条给一个 type 和一个 title（10字内概括）\n\n\
         只输出 JSON 数组：\n\
         [{{\"type\":\"干货\",\"title\":\"账上没钱先看三处\",\"text\":\"正文…\"}}]"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(format!("安排未来 {n} 天")),
    ], None).await?;

    let raw = outcome.content;
    let arr = {
        let t = raw.trim();
        if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
    };
    let parsed: Vec<Value> = serde_json::from_str(arr).unwrap_or_default();

    let mut out: Vec<Value> = Vec::new();
    for (i, it) in parsed.iter().take(n).enumerate() {
        let date = (chrono::Local::now() + chrono::Duration::days(i as i64))
            .format("%m-%d").to_string();
        out.push(serde_json::json!({
            "date": date,
            "type": it.get("type").and_then(|x| x.as_str()).unwrap_or("干货"),
            "title": it.get("title").and_then(|x| x.as_str()).unwrap_or(""),
            "text": it.get("text").and_then(|x| x.as_str()).unwrap_or(""),
        }));
    }

    Ok(serde_json::json!({ "ok": true, "items": out }))
}
