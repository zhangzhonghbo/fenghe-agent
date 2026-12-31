use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::store::SettingsStore;
use crate::types::{LlmSettings, Settings};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmMessage {
    pub role: String,
    pub content: String,
}

impl LlmMessage {
    pub fn system(c: impl Into<String>) -> Self {
        Self { role: "system".into(), content: c.into() }
    }
    pub fn user(c: impl Into<String>) -> Self {
        Self { role: "user".into(), content: c.into() }
    }
    pub fn assistant(c: impl Into<String>) -> Self {
        Self { role: "assistant".into(), content: c.into() }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmOutcome {
    pub content: String,
    pub reasoning: String,
    pub model: String,
    pub usage: Value,
    pub raw_finish_reason: String,
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(AppError::from)
}

fn trim_endpoint(ep: &str) -> String {
    ep.trim().trim_end_matches('/').to_string()
}

/// OpenAI 兼容的非流式对话
pub async fn openai_chat(
    endpoint: &str,
    api_key: &str,
    model: &str,
    messages: &[LlmMessage],
    temperature: f32,
    extra: Option<Value>,
) -> AppResult<LlmOutcome> {
    let url = format!("{}/chat/completions", trim_endpoint(endpoint));
    let mut body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "stream": false,
    });
    if let Some(Value::Object(map)) = extra {
        if let Some(obj) = body.as_object_mut() {
            for (k, v) in map {
                obj.insert(k, v);
            }
        }
    }

    let mut req = client()?.post(&url).json(&body);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req.send().await.map_err(AppError::from)?;
    let status = resp.status();
    let text = resp.text().await.map_err(AppError::from)?;
    if !status.is_success() {
        return Err(AppError::Message(format!("模型 API 返回错误 ({status}): {}", truncate(&text, 400))));
    }
    let v: Value = serde_json::from_str(&text)
        .map_err(|_| AppError::Message("解析模型 API 响应失败".into()))?;
    let choice = v
        .get("choices")
        .and_then(|c| c.get(0))
        .ok_or_else(|| AppError::Message(format!("模型响应缺少 choices: {}", truncate(&text, 300))))?;
    let msg = choice.get("message").cloned().unwrap_or_else(|| json!({}));
    let content = extract_text_content(&msg);
    let reasoning = msg
        .get("reasoning_content")
        .or_else(|| msg.get("reasoning"))
        .and_then(|r| r.as_str())
        .unwrap_or("")
        .to_string();
    let finish = choice.get("finish_reason").and_then(|f| f.as_str()).unwrap_or("").to_string();
    Ok(LlmOutcome {
        content,
        reasoning,
        model: v.get("model").and_then(|m| m.as_str()).unwrap_or(model).to_string(),
        usage: v.get("usage").cloned().unwrap_or_else(|| json!({})),
        raw_finish_reason: finish,
    })
}

/// Ollama 原生非流式对话
pub async fn ollama_chat(endpoint: &str, model: &str, messages: &[LlmMessage], temperature: f32) -> AppResult<LlmOutcome> {
    let url = format!("{}/api/chat", trim_endpoint(endpoint));
    let body = json!({
        "model": model,
        "messages": messages,
        "stream": false,
        "options": { "temperature": temperature },
    });
    let resp = client()?.post(&url).json(&body).send().await?;
    let status = resp.status();
    let text = resp.text().await?;
    if !status.is_success() {
        return Err(AppError::Message(format!("请求 Ollama 失败 ({status}): {}", truncate(&text, 300))));
    }
    let v: Value = serde_json::from_str(&text)
        .map_err(|_| AppError::Message("解析 Ollama 响应失败".into()))?;
    let content = v
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    Ok(LlmOutcome {
        content,
        reasoning: String::new(),
        model: v.get("model").and_then(|m| m.as_str()).unwrap_or(model).to_string(),
        usage: json!({
            "prompt_tokens": v.get("prompt_eval_count").and_then(|x| x.as_u64()).unwrap_or(0),
            "completion_tokens": v.get("eval_count").and_then(|x| x.as_u64()).unwrap_or(0),
        }),
        raw_finish_reason: v.get("done_reason").and_then(|x| x.as_str()).unwrap_or("").to_string(),
    })
}

fn extract_text_content(msg: &Value) -> String {
    match msg.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

/// 统一入口：按设置选择 BYOK 或 Ollama
pub async fn complete(settings: &Settings, messages: &[LlmMessage], model_override: Option<String>) -> AppResult<LlmOutcome> {
    let llm: &LlmSettings = &settings.llm;
    let model = model_override.unwrap_or_else(|| {
        if llm.mode == "ollama" { llm.ollama_model.clone() } else { llm.byok_model.clone() }
    });
    match llm.mode.as_str() {
        "ollama" => ollama_chat(&llm.ollama_endpoint, &model, messages, llm.temperature).await,
        _ => {
            let key = llm.byok_api_key.clone();
            if key.is_empty() {
                return Err(AppError::Message(
                    "尚未配置模型 API Key。请在「设置 · 模型」中填写 BYOK 密钥，或切换到本地 Ollama。".into(),
                ));
            }
            let first = openai_chat(&llm.byok_endpoint, &key, &model, messages, llm.temperature, None).await;
            match first {
                Ok(v) => Ok(v),
                Err(e) => {
                    // 主模型失败（限流/不可用）→ 自动重试备用模型一次
                    let fb = llm.byok_model_fallback.trim().to_string();
                    if fb.is_empty() || model_override_used(&model, &fb) {
                        return Err(e);
                    }
                    match openai_chat(&llm.byok_endpoint, &key, &fb, messages, llm.temperature, None).await {
                        Ok(v) => Ok(v),
                        Err(_) => Err(e),
                    }
                }
            }
        }
    }
}

/// 备用模型与主模型相同（避免重复请求同一个）
fn model_override_used(main: &str, fb: &str) -> bool {
    main.trim().eq_ignore_ascii_case(fb.trim())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPayload {
    pub messages: Vec<LlmMessage>,
    pub model: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    pub model: String,
}

#[tauri::command]
pub async fn call_external_llm(state: State<'_, SettingsStore>, payload: ChatPayload) -> AppResult<LlmOutcome> {
    let settings = state.0.lock().unwrap().clone();
    complete(&settings, &payload.messages, payload.model).await
}

#[tauri::command]
pub async fn test_llm_connection(state: State<'_, SettingsStore>) -> AppResult<ConnectionTest> {
    let settings = state.0.lock().unwrap().clone();
    let model = if settings.llm.mode == "ollama" {
        settings.llm.ollama_model.clone()
    } else {
        settings.llm.byok_model.clone()
    };
    let started = std::time::Instant::now();
    let messages = vec![LlmMessage::user("请只回复两个字：可用")];
    match complete(&settings, &messages, None).await {
        Ok(o) => Ok(ConnectionTest {
            ok: true,
            latency_ms: started.elapsed().as_millis() as u64,
            message: if o.content.trim().is_empty() {
                "连接成功（模型返回空内容）".into()
            } else {
                format!("连接成功：{}", truncate(o.content.trim(), 60))
            },
            model,
        }),
        Err(e) => Ok(ConnectionTest {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            message: e.to_string(),
            model,
        }),
    }
}

/// 流式对话：通过事件把增量推给前端
#[tauri::command]
pub async fn stream_external_llm(
    app: AppHandle,
    state: State<'_, SettingsStore>,
    payload: ChatPayload,
) -> AppResult<()> {
    let settings = state.0.lock().unwrap().clone();
    let llm = settings.llm.clone();
    let session_id = payload.session_id.clone().unwrap_or_default();
    let model = payload
        .model
        .unwrap_or_else(|| if llm.mode == "ollama" { llm.ollama_model.clone() } else { llm.byok_model.clone() });

    let emit = |evt: &str, v: Value| {
        let _ = app.emit(evt, v);
    };

    if llm.mode == "ollama" {
        let url = format!("{}/api/chat", trim_endpoint(&llm.ollama_endpoint));
        let body = json!({
            "model": model, "messages": payload.messages, "stream": true,
            "options": { "temperature": llm.temperature }
        });
        let resp = client()?.post(&url).json(&body).send().await?;
        if !resp.status().is_success() {
            let t = resp.text().await.unwrap_or_default();
            emit("llm-error", json!({"sessionId": session_id, "error": truncate(&t, 300)}));
            return Ok(());
        }
        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(AppError::from)?;
            buf.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(pos) = buf.find('\n') {
                let line: String = buf.drain(..=pos).collect();
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<Value>(line) {
                    if let Some(delta) = v.get("message").and_then(|m| m.get("content")).and_then(|c| c.as_str()) {
                        emit("llm-chunk", json!({"sessionId": session_id, "delta": delta}));
                    }
                    if v.get("done").and_then(|d| d.as_bool()).unwrap_or(false) {
                        emit("llm-done", json!({"sessionId": session_id}));
                        return Ok(());
                    }
                }
            }
        }
        emit("llm-done", json!({"sessionId": session_id}));
        return Ok(());
    }

    // OpenAI 兼容流式
    let key = llm.byok_api_key.clone();
    if key.is_empty() {
        return Err(AppError::Message(
            "尚未配置模型 API Key。请在「设置 · 模型」中填写 BYOK 密钥，或切换到本地 Ollama。".into(),
        ));
    }
    let url = format!("{}/chat/completions", trim_endpoint(&llm.byok_endpoint));
    let body = json!({
        "model": model,
        "messages": payload.messages,
        "temperature": llm.temperature,
        "stream": true,
    });
    let resp = client()?.post(&url).bearer_auth(key).json(&body).send().await?;
    if !resp.status().is_success() {
        let t = resp.text().await.unwrap_or_default();
        emit("llm-error", json!({"sessionId": session_id, "error": truncate(&t, 300)}));
        return Ok(());
    }
    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(AppError::from)?;
        buf.push_str(&String::from_utf8_lossy(&bytes));
        while let Some(pos) = buf.find('\n') {
            let line: String = buf.drain(..=pos).collect();
            let line = line.trim();
            if !line.starts_with("data:") {
                continue;
            }
            let data = line[5..].trim();
            if data == "[DONE]" {
                emit("llm-done", json!({"sessionId": session_id}));
                return Ok(());
            }
            if let Ok(v) = serde_json::from_str::<Value>(data) {
                if let Some(delta) = v
                    .get("choices")
                    .and_then(|c| c.get(0))
                    .and_then(|c| c.get("delta"))
                {
                    if let Some(c) = delta.get("content").and_then(|x| x.as_str()) {
                        if !c.is_empty() {
                            emit("llm-chunk", json!({"sessionId": session_id, "delta": c}));
                        }
                    }
                    if let Some(r) = delta.get("reasoning_content").and_then(|x| x.as_str()) {
                        if !r.is_empty() {
                            emit("llm-reasoning", json!({"sessionId": session_id, "delta": r}));
                        }
                    }
                }
            }
        }
    }
    emit("llm-done", json!({"sessionId": session_id}));
    Ok(())
}
