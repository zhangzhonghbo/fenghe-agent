use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::store::SettingsStore;
use crate::types::{RemoteConfig, RemoteLinkStatus};

#[derive(Default)]
pub struct RemoteState {
    pub status: Mutex<RemoteLinkStatus>,
    pub config: Mutex<RemoteConfig>,
    pub shutdown: Mutex<Option<watch::Sender<bool>>>,
}

fn config_file() -> std::path::PathBuf {
    paths::app_data_dir().join("remote_link_config.json")
}

pub fn load_config() -> RemoteConfig {
    std::fs::read_to_string(config_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_config(c: &RemoteConfig) -> AppResult<()> {
    std::fs::create_dir_all(paths::app_data_dir())?;
    std::fs::write(config_file(), serde_json::to_string_pretty(c)?)?;
    Ok(())
}

#[tauri::command]
pub fn remote_get_status(state: State<'_, RemoteState>) -> AppResult<RemoteLinkStatus> {
    Ok(state.status.lock().unwrap().clone())
}

#[tauri::command]
pub fn remote_get_remote_config(state: State<'_, RemoteState>) -> AppResult<RemoteConfig> {
    Ok(state.config.lock().unwrap().clone())
}

#[tauri::command]
pub fn remote_set_remote_config(state: State<'_, RemoteState>, config: RemoteConfig) -> AppResult<RemoteConfig> {
    save_config(&config)?;
    *state.config.lock().unwrap() = config.clone();
    Ok(config)
}

/// 从服务端获取绑定二维码（SVG 或图片 URL）。未配置服务端时返回明确提示。
#[tauri::command]
pub async fn remote_get_qrcode(settings: State<'_, SettingsStore>) -> AppResult<Value> {
    let base = settings.0.lock().unwrap().server_base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return Err(AppError::Message(
            "尚未配置服务端地址。远程接入需要自建服务端支持，请在「设置 · 服务端」中填写其地址。".into(),
        ));
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).build()?;
    let resp = client
        .post(format!("{base}/api/remote/qrcode"))
        .json(&json!({ "deviceId": paths::device_id(), "deviceName": paths::device_name() }))
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::Message(format!("获取绑定二维码失败: {}", resp.status())));
    }
    Ok(resp.json::<Value>().await.unwrap_or(Value::Null))
}

#[tauri::command]
pub fn remote_bind(
    state: State<'_, RemoteState>,
    token: String,
    account_id: String,
    base_url: Option<String>,
) -> AppResult<RemoteLinkStatus> {
    if token.trim().is_empty() || account_id.trim().is_empty() {
        return Err(AppError::Message("token 和 accountId 不能为空".into()));
    }
    {
        let mut s = state.status.lock().unwrap();
        s.bound = true;
        s.configured = true;
        s.account_id = account_id;
        s.bound_at = Some(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        s.expires_at = Some((chrono::Local::now() + chrono::Duration::days(30)).format("%Y-%m-%d %H:%M:%S").to_string());
        s.last_error.clear();
        s.qr_svg.clear();
    }
    {
        let mut c = state.config.lock().unwrap();
        c.enabled = true;
        if let Some(b) = base_url {
            c.server_domain = b;
        }
        let _ = save_config(&c);
    }
    Ok(state.status.lock().unwrap().clone())
}

#[tauri::command]
pub fn remote_unbind(state: State<'_, RemoteState>) -> AppResult<RemoteLinkStatus> {
    let mut s = state.status.lock().unwrap();
    s.bound = false;
    s.connected = false;
    s.account_id.clear();
    s.bound_at = None;
    s.expires_at = None;
    Ok(s.clone())
}

/// 启动远程接入的 WebSocket 连接（后台任务，断线自动重连）。
/// 未配置服务端时保持未连接状态并给出提示。
#[tauri::command]
pub fn remote_connect(app: AppHandle, state: State<'_, RemoteState>, settings: State<'_, SettingsStore>) -> AppResult<RemoteLinkStatus> {
    let base = settings.0.lock().unwrap().server_base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        let mut s = state.status.lock().unwrap();
        s.last_error = "尚未配置服务端地址，无法建立远程接入".into();
        return Ok(s.clone());
    }

    // 停止旧任务
    if let Some(tx) = state.shutdown.lock().unwrap().take() {
        let _ = tx.send(true);
    }
    let (tx, rx) = watch::channel(false);
    *state.shutdown.lock().unwrap() = Some(tx);

    let ws_url = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}/ws/remote")
    } else if let Some(rest) = base.strip_prefix("http://") {
        format!("ws://{rest}/ws/remote")
    } else {
        format!("wss://{base}/ws/remote")
    };

    let status = Arc::new(state.status.lock().unwrap().clone());
    let _ = status;
    let app2 = app.clone();

    {
        let mut s = state.status.lock().unwrap();
        s.configured = true;
        s.last_error.clear();
    }

    tauri::async_runtime::spawn(async move {
        let mut rx = rx;
        let mut attempt = 0u32;
        loop {
            if *rx.borrow() {
                break;
            }
            {
                let emit = |s: &str| {
                    let _ = app2.emit("remote-status", json!({ "state": s }));
                };
                emit("connecting");
            }
            match tokio_tungstenite::connect_async(&ws_url).await {
                Ok((mut ws, _)) => {
                    attempt = 0;
                    {
                        let st = app2.state::<RemoteState>();
                        let mut s = st.status.lock().unwrap();
                        s.connected = true;
                        s.last_error.clear();
                    }
                    let _ = app2.emit("remote-status", json!({ "state": "connected" }));
                    let hello = json!({ "type": "hello", "deviceId": paths::device_id(), "deviceName": paths::device_name() });
                    let _ = ws.send(Message::Text(hello.to_string().into())).await;
                    loop {
                        tokio::select! {
                            _ = rx.changed() => {
                                if *rx.borrow() { break; }
                            }
                            msg = ws.next() => {
                                match msg {
                                    Some(Ok(Message::Text(t))) => {
                                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                                            let _ = app2.emit("remote-message", v);
                                        }
                                    }
                                    Some(Ok(Message::Ping(p))) => { let _ = ws.send(Message::Pong(p)).await; }
                                    Some(Ok(_)) => {}
                                    _ => break,
                                }
                            }
                        }
                    }
                    {
                        let st = app2.state::<RemoteState>();
                        let mut s = st.status.lock().unwrap();
                        s.connected = false;
                    }
                    let _ = app2.emit("remote-status", json!({ "state": "disconnected" }));
                }
                Err(e) => {
                    {
                        let st = app2.state::<RemoteState>();
                        let mut s = st.status.lock().unwrap();
                        s.connected = false;
                        s.last_error = format!("远程接入连接失败: {e}");
                    }
                    let _ = app2.emit("remote-status", json!({ "state": "error", "error": e.to_string() }));
                }
            }
            if *rx.borrow() {
                break;
            }
            attempt = attempt.saturating_add(1);
            let delay = Duration::from_millis(1500 * (attempt.min(8) as u64));
            tokio::time::sleep(delay).await;
        }
    });

    Ok(state.status.lock().unwrap().clone())
}

/// 远程回复：通过已建立的通道发送
#[tauri::command]
pub fn remote_send_reply(message: String) -> AppResult<()> {
    if message.trim().is_empty() {
        return Err(AppError::Message("回复内容不能为空".into()));
    }
    Err(AppError::Message(
        "当前渠道未建立可写连接，请先确认服务端已就绪并完成绑定".into(),
    ))
}
