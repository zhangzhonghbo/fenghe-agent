use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::types::{AppStateData, AuthSession, Settings};

pub struct SettingsStore(pub Mutex<Settings>);
pub struct AuthStore(pub Mutex<Option<AuthSession>>);
pub struct AppStateStore(pub Mutex<AppStateData>);

pub fn load_settings_from_disk() -> Settings {
    let f = paths::settings_file();
    match std::fs::read_to_string(&f) {
        Ok(s) => serde_json::from_str::<Settings>(&s).unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

pub fn load_auth_from_disk() -> Option<AuthSession> {
    let f = paths::auth_session_file();
    let s = std::fs::read_to_string(f).ok()?;
    serde_json::from_str::<AuthSession>(&s).ok()
}

pub fn load_app_state_from_disk() -> AppStateData {
    let f = paths::app_state_file();
    match std::fs::read_to_string(&f) {
        Ok(s) => serde_json::from_str::<AppStateData>(&s).unwrap_or_default(),
        Err(_) => AppStateData::default(),
    }
}

pub fn persist_settings(s: &Settings) -> AppResult<()> {
    std::fs::create_dir_all(paths::app_data_dir())?;
    std::fs::write(paths::settings_file(), serde_json::to_string_pretty(s)?)?;
    Ok(())
}

pub fn persist_auth(session: Option<&AuthSession>) -> AppResult<()> {
    std::fs::create_dir_all(paths::app_data_dir())?;
    match session {
        Some(s) => std::fs::write(paths::auth_session_file(), serde_json::to_string_pretty(s)?)?,
        None => {
            let _ = std::fs::remove_file(paths::auth_session_file());
        }
    }
    Ok(())
}

pub fn current_settings<R>(state: &State<'_, SettingsStore>, f: impl FnOnce(&Settings) -> R) -> R {
    let guard = state.0.lock().unwrap();
    f(&guard)
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn load_settings(state: State<'_, SettingsStore>) -> AppResult<Settings> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn save_settings(app: AppHandle, state: State<'_, SettingsStore>, settings: Settings) -> AppResult<Settings> {
    let root = paths::workspace_root(Some(&settings.workspace_dir));
    paths::ensure_dirs(&root)?;
    persist_settings(&settings)?;
    *state.0.lock().unwrap() = settings.clone();
    let _ = app.emit_settings_changed(&settings);
    Ok(settings)
}

#[tauri::command]
pub fn get_app_paths(state: State<'_, SettingsStore>) -> AppResult<serde_json::Value> {
    let settings = state.0.lock().unwrap().clone();
    let root = paths::workspace_root(Some(&settings.workspace_dir));
    Ok(serde_json::json!({
        "appDataDir": paths::app_data_dir().to_string_lossy(),
        "workspaceRoot": root.to_string_lossy(),
        "outputsDir": paths::outputs_dir(&root).to_string_lossy(),
        "devProjectsDir": paths::dev_projects_dir(&root).to_string_lossy(),
        "skillsDir": paths::skills_dir(&root).to_string_lossy(),
        "logsDir": paths::logs_dir().to_string_lossy(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "deviceId": paths::device_id(),
        "deviceName": paths::device_name(),
        "version": crate::types::APP_VERSION,
    }))
}

#[tauri::command]
pub fn load_app_state_file(state: State<'_, AppStateStore>) -> AppResult<AppStateData> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn save_app_state_file(state: State<'_, AppStateStore>, data: AppStateData) -> AppResult<()> {
    std::fs::create_dir_all(paths::app_data_dir())?;
    std::fs::write(paths::app_state_file(), serde_json::to_string(&data)?)?;
    *state.0.lock().unwrap() = data;
    Ok(())
}

#[tauri::command]
pub fn export_report_file(content: String, filename: String) -> AppResult<String> {
    let safe = filename.replace(['/', '\\'], "_");
    let safe = if safe.trim().is_empty() { "fenghe-report.md".to_string() } else { safe };
    let dir = dirs::download_dir().unwrap_or_else(|| paths::app_data_dir());
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        safe
    ));
    std::fs::write(&path, content)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_session(state: State<'_, AuthStore>) -> AppResult<Option<AuthSession>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn clear_session(state: State<'_, AuthStore>) -> AppResult<()> {
    *state.0.lock().unwrap() = None;
    persist_auth(None)?;
    Ok(())
}

pub trait EmitSettingsChanged {
    fn emit_settings_changed(&self, settings: &Settings) -> Result<(), String>;
}

impl EmitSettingsChanged for AppHandle {
    fn emit_settings_changed(&self, settings: &Settings) -> Result<(), String> {
        use tauri::Emitter;
        self.emit("settings-changed", settings.clone()).map_err(|e| e.to_string())
    }
}

/// 供其他模块使用：读取当前工作区根目录
pub fn workspace_root_from(app: &AppHandle) -> std::path::PathBuf {
    let state = app.state::<SettingsStore>();
    let guard = state.0.lock().unwrap();
    paths::workspace_root(Some(&guard.workspace_dir))
}

pub fn push_error(msg: impl Into<String>) -> AppError {
    AppError::Message(msg.into())
}
