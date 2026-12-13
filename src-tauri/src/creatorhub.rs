//! CreatorHub 集成：把成片发布到抖音/小红书/视频号
//!
//! 安全设计（重要）：
//! - **一次只发一个平台、一条内容**，绝不批量并发
//! - 发布之间强制间隔，模拟人工节奏
//! - 任何失败立即停止并报错，不重试轰炸
//! - 默认「只创建任务不执行」，用户明确点「现在发布」才真正跑

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::State;

/// 默认 CreatorHub 地址
const DEFAULT_BASE: &str = "http://127.0.0.1:8000";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChAccount {
    pub id: i64,
    pub platform: String,
    pub nickname: String,
    pub logged_in: bool,
}

/// 用 tokio Mutex：async fn 里跨 await 持有锁必须是 Send 的
/// CreatorHub 会话 cookie 缓存（登录后复用，避免每次请求都登）
pub struct ChSession(pub tokio::sync::Mutex<Option<String>>);

impl Default for ChSession {
    fn default() -> Self {
        Self(tokio::sync::Mutex::new(None))
    }
}

pub struct PublishLock(pub tokio::sync::Mutex<()>);

impl Default for PublishLock {
    fn default() -> Self {
        Self(tokio::sync::Mutex::new(()))
    }
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::Message(format!("HTTP 客户端创建失败: {e}")))
}

fn base_url(override_url: Option<String>) -> String {
    override_url
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BASE.to_string())
}

/// 从 Set-Cookie 响应头里抠出 fh_session
fn extract_cookie(headers: &reqwest::header::HeaderMap) -> Option<String> {
    for v in headers.get_all(reqwest::header::SET_COOKIE).iter() {
        if let Ok(s) = v.to_str() {
            if let Some(part) = s.split(';').next() {
                if part.starts_with("fh_session=") {
                    return Some(part.to_string());
                }
            }
        }
    }
    None
}

/// 登录 CreatorHub，成功后缓存会话
#[tauri::command]
pub async fn ch_login(
    session: State<'_, ChSession>,
    base: Option<String>,
    email: String,
    password: String,
) -> AppResult<Value> {
    let b = base_url(base);
    let resp = client()?
        .post(format!("{b}/api/auth/login"))
        .json(&serde_json::json!({ "email": email.trim(), "password": password }))
        .send()
        .await
        .map_err(|e| AppError::Message(format!("连不上 CreatorHub：{e}")))?;

    let status = resp.status();
    let cookie = extract_cookie(resp.headers());
    let text = resp.text().await.unwrap_or_default();

    if !status.is_success() {
        // 401 → 密码错；400 → 未启用认证
        if status.as_u16() == 400 {
            return Ok(serde_json::json!({
                "ok": true,
                "authDisabled": true,
                "message": "CreatorHub 未启用登录，无需账号密码",
            }));
        }
        return Err(AppError::Message(format!(
            "登录失败：{}",
            text.chars().take(200).collect::<String>()
        )));
    }
    if let Some(c) = cookie {
        *session.0.lock().await = Some(c);
    }
    Ok(serde_json::json!({
        "ok": true,
        "authDisabled": false,
        "message": "登录成功",
    }))
}

/// 清空会话
#[tauri::command]
pub async fn ch_logout(session: State<'_, ChSession>) -> AppResult<()> {
    *session.0.lock().await = None;
    Ok(())
}

/// 检查 CreatorHub 是否在运行
#[tauri::command]
pub async fn ch_health(base: Option<String>) -> AppResult<Value> {
    let b = base_url(base);
    let url = format!("{b}/api/accounts");
    match client()?.get(&url).send().await {
        Ok(resp) => {
            let status = resp.status();
            Ok(serde_json::json!({
                "running": status.is_success(),
                "status": status.as_u16(),
                "base": b,
            }))
        }
        Err(e) => Ok(serde_json::json!({
            "running": false,
            "status": 0,
            "base": b,
            "error": format!("连不上 CreatorHub：{e}。请先启动 CreatorHub（~/creatorhub/start-mac.sh）"),
        })),
    }
}

/// 列出已登录账号（按平台）
#[tauri::command]
pub async fn ch_accounts(
    session: State<'_, ChSession>,
    base: Option<String>,
) -> AppResult<Vec<ChAccount>> {
    let b = base_url(base);
    let url = format!("{b}/api/accounts");
    let cookie = session.0.lock().await.clone();
    let mut req = client()?.get(&url);
    if let Some(c) = cookie { req = req.header(reqwest::header::COOKIE, c); }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Message(format!("连不上 CreatorHub：{e}。请先启动它。")))?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::Message("CreatorHub 需要登录。请在分发台填写 CreatorHub 的邮箱和密码。".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::Message(format!("CreatorHub 返回 {}", resp.status())));
    }
    let v: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Message(format!("解析账号列表失败：{e}")))?;

    let arr = v.as_array().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for a in arr {
        let id = a.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
        let platform = a.get("platform").and_then(|p| p.as_str()).unwrap_or("").to_string();
        let nickname = a
            .get("nickname")
            .or_else(|| a.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or("")
            .to_string();
        // 有 storage_state 或 creator_storage_state 说明登录过
        let logged = a.get("storage_state").map(|s| !s.is_null()).unwrap_or(false)
            || a.get("creator_storage_state").map(|s| !s.is_null()).unwrap_or(false)
            || a.get("logged_in").and_then(|l| l.as_bool()).unwrap_or(false);
        if platform.is_empty() { continue; }
        out.push(ChAccount { id, platform, nickname, logged_in: logged });
    }
    Ok(out)
}

/// 发布一条成片到指定平台
/// 安全策略：单平台单条，间隔 8-20 秒随机，失败即停
#[tauri::command]
pub async fn ch_publish(
    lock: State<'_, PublishLock>,
    session: State<'_, ChSession>,
    base: Option<String>,
    account_id: i64,
    platform: String,
    title: String,
    desc: String,
    video_path: String,
    topics: Option<String>,
    run_now: Option<bool>,
) -> AppResult<Value> {
    // 串行化：同一时刻只允许一个发布
    let _g = lock.0.lock().await;

    let vp = std::path::Path::new(&video_path);
    if !vp.exists() {
        return Err(AppError::Message(format!("视频文件不存在：{video_path}")));
    }
    let ext = vp.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if ext != "mp4" && ext != "mov" {
        return Err(AppError::Message("只支持 mp4 / mov 视频".into()));
    }

    let b = base_url(base);
    let body = serde_json::json!({
        "account_id": account_id,
        "media_type": "video",
        "title": title.chars().take(30).collect::<String>(),
        "desc": desc,
        "topics": topics.unwrap_or_default(),
        "media_paths": [video_path],
        "visibility": "public",
        "scheduled_at": null,
    });

    let cookie = session.0.lock().await.clone();

    // 1) 创建发布任务
    let mut req = client()?.post(format!("{b}/api/publish")).json(&body);
    if let Some(c) = &cookie { req = req.header(reqwest::header::COOKIE, c); }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Message(format!("创建发布任务失败：{e}")))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Message(format!(
            "CreatorHub 拒绝发布（{status}）：{}",
            text.chars().take(300).collect::<String>()
        )));
    }
    let created: Value = serde_json::from_str(&text)
        .map_err(|_| AppError::Message("解析发布结果失败".into()))?;
    let tid = created.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
    if tid == 0 {
        return Err(AppError::Message("CreatorHub 未返回任务 ID".into()));
    }

    // 2) 未要求立即执行就返回（默认先建任务，让用户在 CreatorHub 里确认）
    if !run_now.unwrap_or(false) {
        return Ok(serde_json::json!({
            "ok": true,
            "taskId": tid,
            "platform": platform,
            "executed": false,
            "message": "已创建发布任务，在 CreatorHub 里确认后执行",
        }));
    }

    // 3) 立即执行（模拟人工间隔，避免连续操作）
    let jitter_ms = 8000 + (chrono::Local::now().timestamp_millis() as u64 % 12000);
    tokio::time::sleep(Duration::from_millis(jitter_ms)).await;

    let mut rreq = client()?.post(format!("{b}/api/publish/{tid}/run-now"));
    if let Some(c) = &cookie { rreq = rreq.header(reqwest::header::COOKIE, c); }
    let run_resp = rreq
        .send()
        .await
        .map_err(|e| AppError::Message(format!("执行发布失败：{e}")))?;

    let run_status = run_resp.status();
    let run_text = run_resp.text().await.unwrap_or_default();

    if !run_status.is_success() {
        return Err(AppError::Message(format!(
            "发布执行失败（{run_status}）：{}",
            run_text.chars().take(300).collect::<String>()
        )));
    }

    Ok(serde_json::json!({
        "ok": true,
        "taskId": tid,
        "platform": platform,
        "executed": true,
        "result": run_text.chars().take(500).collect::<String>(),
        "message": "已提交发布",
    }))
}

/// 查询发布任务状态
#[tauri::command]
pub async fn ch_publish_status(
    session: State<'_, ChSession>,
    base: Option<String>,
    platform: Option<String>,
) -> AppResult<Value> {
    let b = base_url(base);
    let mut url = format!("{b}/api/publish");
    if let Some(p) = platform {
        if !p.trim().is_empty() {
            url = format!("{url}?platform={p}");
        }
    }
    let cookie = session.0.lock().await.clone();
    let mut req = client()?.get(&url);
    if let Some(c) = cookie { req = req.header(reqwest::header::COOKIE, c); }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::Message(format!("查询发布状态失败：{e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::Message(format!("CreatorHub 返回 {}", resp.status())));
    }
    let v: Value = resp.json().await.unwrap_or(serde_json::json!([]));
    Ok(v)
}

/// 平台中文名
pub fn platform_label(p: &str) -> &'static str {
    match p {
        "douyin" => "抖音",
        "xhs" => "小红书",
        "shipinhao" => "视频号",
        "kuaishou" => "快手",
        "toutiao" => "头条",
        _ => "未知",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_platform_labels() {
        assert_eq!(platform_label("douyin"), "抖音");
        assert_eq!(platform_label("xhs"), "小红书");
        assert_eq!(platform_label("shipinhao"), "视频号");
        assert_eq!(platform_label("zzz"), "未知");
    }

    #[test]
    fn test_base_url_default() {
        assert_eq!(base_url(None), DEFAULT_BASE);
        assert_eq!(base_url(Some("".into())), DEFAULT_BASE);
        assert_eq!(base_url(Some("http://x:9000/".into())), "http://x:9000");
    }
}
