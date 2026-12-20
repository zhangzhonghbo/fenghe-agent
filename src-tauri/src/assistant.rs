//! 浮动 AI 助手：任何页面随时可问，带数字分身（知识库）上下文

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMsg {
    pub role: String,   // "user" | "assistant"
    pub content: String,
}

/// 问 AI 助手（单轮，带知识库 + 最近的岗位设定）
#[tauri::command]
pub async fn assistant_ask(
    app: tauri::AppHandle,
    question: String,
    history: Option<Vec<ChatMsg>>,
) -> AppResult<Value> {
    let q = question.trim().to_string();
    if q.is_empty() {
        return Err(AppError::Message("问题不能为空".into()));
    }

    // 数字分身（知识库）
    let kb_state = app.state::<crate::kb::KbStore>();
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &q, 1200);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("\n【老板的真实资料（回答时以此为准）】\n{kb_block}\n")
    };

    let system = format!(
        "你是老板的随身助理，随时回答他的问题。\n\
         老板做东方决策思维顾问（时位势人框架），客户是中小老板。\n\
         {kb_part}\n\
         要求：\n\
         1. 直接回答，先给结论，再给理由。不要客套开场。\n\
         2. 资料里有的事实必须照资料；资料没有的，明确说「这个我不确定」。\n\
         3. 可以用「时位势人」拆解问题，但不要每条都硬套框架。\n\
         4. 不超过 200 字，除非老板要求详细。\n\
         5. 禁止：感恩、共勉、希望对你有帮助、赋能、闭环。\n\
         6. 如果老板问的是怎么给某人回消息，直接给可发送的话术。"
    );

    let mut msgs: Vec<crate::llm::LlmMessage> = vec![crate::llm::LlmMessage::system(system)];
    if let Some(h) = history {
        for m in h.iter().rev().take(8).rev() {
            if m.content.trim().is_empty() { continue; }
            msgs.push(if m.role == "assistant" {
                crate::llm::LlmMessage::assistant(m.content.clone())
            } else {
                crate::llm::LlmMessage::user(m.content.clone())
            });
        }
    }
    msgs.push(crate::llm::LlmMessage::user(q));

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &msgs, None).await?;

    Ok(serde_json::json!({
        "ok": true,
        "answer": outcome.content.trim(),
    }))
}
