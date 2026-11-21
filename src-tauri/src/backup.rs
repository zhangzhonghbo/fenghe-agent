//! 数据备份：一键导出/导入平台全部本地数据（JSON 快照包）
use crate::error::{AppError, AppResult};
use crate::paths::app_data_dir;
use serde_json::json;
use tauri::AppHandle;

/// 导出：把核心数据 JSON 打包为一个 .fenghe-backup.json 文件
#[tauri::command]
pub fn backup_export(app: AppHandle, target_dir: Option<String>) -> AppResult<String> {
    let dir = app_data_dir();
    let mut bundle = serde_json::Map::new();
    bundle.insert("version".into(), json!(crate::types::APP_VERSION));
    bundle.insert("exportedAt".into(), json!(chrono::Local::now().to_rfc3339()));
    for (name, file) in [
        ("settings", "app_state.json"),
        ("tasks", "tasks.json"),
        ("memo", "memo.json"),
        ("kb", "knowledge.json"),
        ("agents", "agents.json"),
        ("schedules", "schedules.json"),
        ("pipelines", "pipelines.json"),
        ("accounts", "accounts.json"),
        ("ghSubscriptions", "gh_subscriptions.json"),
    ] {
        let p = dir.join(file);
        if let Ok(txt) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                bundle.insert(name.into(), v);
            }
        }
    }
    let out_name = format!(
        "风合备份_{}.json",
        chrono::Local::now().format("%Y%m%d_%H%M")
    );
    let out_path = match target_dir {
        Some(d) => std::path::PathBuf::from(d).join(&out_name),
        None => dirs_home()?.join("Downloads").join(&out_name),
    };
    std::fs::write(&out_path, serde_json::to_string_pretty(&bundle)?)?;
    let _ = app;
    Ok(out_path.to_string_lossy().to_string())
}

fn dirs_home() -> AppResult<std::path::PathBuf> {
    std::env::var("HOME")
        .map(std::path::PathBuf::from)
        .map_err(|_| AppError::Message("无法定位主目录".into()))
}

/// 导入：从备份包恢复（覆盖现有）
#[tauri::command]
pub fn backup_import(app: AppHandle, path: String) -> AppResult<String> {
    let txt = std::fs::read_to_string(&path)?;
    let v: serde_json::Value = serde_json::from_str(&txt)
        .map_err(|e| AppError::Message(format!("备份文件格式错误: {e}")))?;
    let dir = app_data_dir();
    let mut restored = 0usize;
    for (name, file) in [
        ("settings", "app_state.json"),
        ("tasks", "tasks.json"),
        ("memo", "memo.json"),
        ("kb", "knowledge.json"),
        ("agents", "agents.json"),
        ("schedules", "schedules.json"),
        ("pipelines", "pipelines.json"),
        ("accounts", "accounts.json"),
        ("ghSubscriptions", "gh_subscriptions.json"),
    ] {
        if let Some(data) = v.get(name) {
            std::fs::write(dir.join(file), serde_json::to_string_pretty(data)?)?;
            restored += 1;
        }
    }
    let _ = app;
    Ok(format!("已恢复 {restored} 类数据，重启应用后生效"))
}

/// 应用内版本检查：请求 GitHub Releases 最新版，与本地 APP_VERSION 比较
/// 未配置仓库（OWNER/REPO 环境变量）时返回提示
#[tauri::command]
pub async fn update_check() -> AppResult<serde_json::Value> {
    let owner = std::env::var("FENGHE_REPO_OWNER").unwrap_or_default();
    let repo = std::env::var("FENGHE_REPO").unwrap_or_default();
    if owner.is_empty() || repo.is_empty() {
        return Ok(json!({
            "current": crate::types::APP_VERSION,
            "latest": crate::types::APP_VERSION,
            "hasUpdate": false,
            "note": "未配置发布仓库（FENGHE_REPO_OWNER / FENGHE_REPO），当前为本地版"
        }));
    }
    let client = reqwest::Client::builder()
        .user_agent("fenghe-agent")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Message(e.to_string()))?;
    let url = format!("https://api.github.com/repos/{owner}/{repo}/releases/latest");
    let resp = client.get(&url).send().await.map_err(|e| AppError::Message(e.to_string()))?;
    if !resp.status().is_success() {
        return Ok(json!({ "current": crate::types::APP_VERSION, "latest": crate::types::APP_VERSION, "hasUpdate": false, "note": format!("检查失败 HTTP {}", resp.status()) }));
    }
    let v: serde_json::Value = resp.json().await.map_err(|e| AppError::Message(e.to_string()))?;
    let latest = v["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    let current = crate::types::APP_VERSION;
    let has_update = !latest.is_empty() && latest != current;
    Ok(json!({
        "current": current,
        "latest": latest,
        "hasUpdate": has_update,
        "downloadUrl": v["html_url"].as_str().unwrap_or_default(),
        "notes": v["body"].as_str().unwrap_or_default().chars().take(300).collect::<String>()
    }))
}
