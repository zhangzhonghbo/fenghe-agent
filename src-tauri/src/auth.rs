use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::store::{self, AuthStore, SettingsStore};
use crate::types::{AuthSession, UserProfile};

#[derive(Debug, Deserialize)]
struct ApiEnvelope {
    #[serde(default)]
    code: i64,
    #[serde(default)]
    message: String,
    #[serde(default)]
    data: Value,
    #[serde(default)]
    success: bool,
}

fn server(state: &State<'_, SettingsStore>) -> String {
    let s = state.0.lock().unwrap();
    s.server_base_url.trim().trim_end_matches('/').to_string()
}

async fn post(path: &str, base: &str, token: Option<&str>, body: Value) -> AppResult<Value> {
    if base.trim().is_empty() {
        return Err(AppError::Message("尚未配置服务端地址".into()));
    }
    let url = format!("{base}{path}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .build()?;
    let mut req = client.post(&url).json(&body);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await.map_err(|e| {
        AppError::Message(format!("请求服务端失败（{url}）：{e}。若为自建服务，请在设置中填写正确的服务端地址。"))
    })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let env: ApiEnvelope = serde_json::from_str(&text).unwrap_or(ApiEnvelope {
        code: if status.is_success() { 0 } else { status.as_u16() as i64 },
        message: String::new(),
        data: Value::Null,
        success: status.is_success(),
    });
    let ok = env.success || env.code == 0 || (200..300).contains(&status.as_u16());
    if !ok {
        let msg = if env.message.is_empty() { format!("服务端返回 {status}") } else { env.message };
        return Err(AppError::Message(msg));
    }
    Ok(if env.data.is_null() {
        serde_json::from_str(&text).unwrap_or(Value::Null)
    } else {
        env.data
    })
}

fn build_session(data: &Value) -> AuthSession {
    let token = data
        .get("token")
        .or_else(|| data.get("accessToken"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let account_id = data
        .get("accountId")
        .or_else(|| data.get("userId"))
        .or_else(|| data.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let profile_obj = data.get("profile").or_else(|| data.get("user")).cloned().unwrap_or_else(|| data.clone());
    let profile = UserProfile {
        id: account_id.clone(),
        phone: profile_obj.get("phone").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        name: profile_obj.get("name").and_then(|v| v.as_str()).unwrap_or("风合用户").to_string(),
        avatar: profile_obj.get("avatar").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        plan: profile_obj.get("plan").and_then(|v| v.as_str()).unwrap_or("体验版").to_string(),
        service_start_at: profile_obj.get("serviceStartAt").and_then(|v| v.as_str()).map(|s| s.to_string()),
        service_end_at: profile_obj.get("serviceEndAt").and_then(|v| v.as_str()).map(|s| s.to_string()),
        is_expired: profile_obj.get("isExpired").and_then(|v| v.as_bool()).unwrap_or(false),
    };
    AuthSession {
        token,
        account_id,
        device_id: paths::device_id(),
        device_name: paths::device_name(),
        expires_at: chrono::Utc::now().timestamp_millis() + 7 * 24 * 3600 * 1000,
        profile,
    }
}

fn finish_login(state: &State<'_, AuthStore>, session: AuthSession) -> AppResult<AuthSession> {
    if session.token.trim().is_empty() {
        return Err(AppError::Message("登录响应缺少 token 字段".into()));
    }
    store::persist_auth(Some(&session))?;
    *state.0.lock().unwrap() = Some(session.clone());
    Ok(session)
}

#[tauri::command]
pub async fn auth_send_code(state: State<'_, SettingsStore>, phone: String) -> AppResult<Value> {
    if phone.trim().is_empty() {
        return Err(AppError::Message("手机号不能为空".into()));
    }
    let base = server(&state);
    post("/api/auth/send-code", &base, None, json!({ "phone": phone })).await
}

#[tauri::command]
pub async fn auth_login_by_password(
    store_state: State<'_, SettingsStore>,
    auth: State<'_, AuthStore>,
    phone: String,
    password: String,
) -> AppResult<AuthSession> {
    if phone.trim().is_empty() {
        return Err(AppError::Message("手机号不能为空".into()));
    }
    if password.is_empty() {
        return Err(AppError::Message("密码不能为空".into()));
    }
    let base = server(&store_state);
    let data = post(
        "/api/auth/login",
        &base,
        None,
        json!({
            "phone": phone,
            "password": password,
            "deviceId": paths::device_id(),
            "deviceName": paths::device_name(),
            "grantType": "password"
        }),
    )
    .await?;
    finish_login(&auth, build_session(&data))
}

#[tauri::command]
pub async fn auth_login_by_code(
    store_state: State<'_, SettingsStore>,
    auth: State<'_, AuthStore>,
    phone: String,
    code: String,
) -> AppResult<AuthSession> {
    if phone.trim().is_empty() {
        return Err(AppError::Message("手机号不能为空".into()));
    }
    if code.trim().is_empty() {
        return Err(AppError::Message("验证码不能为空".into()));
    }
    let base = server(&store_state);
    let data = post(
        "/api/auth/login",
        &base,
        None,
        json!({
            "phone": phone,
            "code": code,
            "deviceId": paths::device_id(),
            "deviceName": paths::device_name(),
            "grantType": "code"
        }),
    )
    .await?;
    finish_login(&auth, build_session(&data))
}

/// 离线/本地模式：不依赖服务端，直接建立本地会话
#[tauri::command]
pub fn auth_login_local(auth: State<'_, AuthStore>, nickname: Option<String>) -> AppResult<AuthSession> {
    let session = AuthSession {
        token: format!("local-{}", uuid::Uuid::new_v4().simple()),
        account_id: format!("local-{}", paths::device_id()),
        device_id: paths::device_id(),
        device_name: paths::device_name(),
        expires_at: chrono::Utc::now().timestamp_millis() + 3650 * 24 * 3600 * 1000,
        profile: UserProfile {
            id: format!("local-{}", paths::device_id()),
            phone: "本地模式".into(),
            name: nickname.unwrap_or_else(|| "风合用户".into()),
            avatar: String::new(),
            plan: "本地版".into(),
            service_start_at: Some(chrono::Local::now().format("%Y-%m-%d").to_string()),
            service_end_at: None,
            is_expired: false,
        },
    };
    finish_login(&auth, session)
}

#[tauri::command]
pub async fn auth_get_me(store_state: State<'_, SettingsStore>, auth: State<'_, AuthStore>) -> AppResult<UserProfile> {
    let current = auth.0.lock().unwrap().clone();
    let session = current.ok_or_else(|| AppError::Message("当前未登录".into()))?;
    if session.token.starts_with("local-") {
        return Ok(session.profile.clone());
    }
    let base = server(&store_state);
    let data = post("/api/auth/me", &base, Some(&session.token), json!({})).await?;
    let profile = build_session(&data).profile;
    let mut s = session;
    s.profile = profile.clone();
    store::persist_auth(Some(&s))?;
    *auth.0.lock().unwrap() = Some(s);
    Ok(profile)
}

#[tauri::command]
pub async fn auth_verify_session(store_state: State<'_, SettingsStore>, auth: State<'_, AuthStore>) -> AppResult<AuthSession> {
    let current = auth.0.lock().unwrap().clone();
    let session = current.ok_or_else(|| AppError::Message("当前未登录".into()))?;
    if session.token.starts_with("local-") {
        return Ok(session);
    }
    let base = server(&store_state);
    match post("/api/auth/verify", &base, Some(&session.token), json!({})).await {
        Ok(data) => {
            let mut s = session;
            let fresh = build_session(&data);
            if !fresh.token.is_empty() {
                s.token = fresh.token;
            }
            if !fresh.profile.phone.is_empty() {
                s.profile = fresh.profile;
            }
            store::persist_auth(Some(&s))?;
            *auth.0.lock().unwrap() = Some(s.clone());
            Ok(s)
        }
        Err(e) => Err(AppError::Message(format!("登录凭证无效或已过期，请重新登录：{e}"))),
    }
}
