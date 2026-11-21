use std::path::{Path, PathBuf};

/// 应用数据目录：~/Library/Application Support/com.fenghe.desktop
pub fn app_data_dir() -> PathBuf {
    let base = dirs::data_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")));
    base.join("com.fenghe.desktop")
}

/// 默认工作区目录：~/FengheWorkspace
pub fn default_workspace_root() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("FengheWorkspace")
}

/// 解析工作区根目录：settings 覆盖优先，否则使用默认值
pub fn workspace_root(override_path: Option<&str>) -> PathBuf {
    match override_path {
        Some(p) if !p.trim().is_empty() => {
            let pb = PathBuf::from(p);
            if pb.is_absolute() {
                pb
            } else {
                default_workspace_root().join(pb)
            }
        }
        _ => default_workspace_root(),
    }
}

pub fn outputs_dir(root: &Path) -> PathBuf {
    root.join("outputs")
}

pub fn dev_projects_dir(root: &Path) -> PathBuf {
    root.join("dev_projects")
}

pub fn skills_dir(root: &Path) -> PathBuf {
    root.join("skills")
}

/// 内置技能目录（随应用数据目录释放）
pub fn builtin_skills_dir() -> PathBuf {
    app_data_dir().join("builtin_skills")
}

pub fn settings_file() -> PathBuf {
    app_data_dir().join("settings.json")
}

pub fn app_state_file() -> PathBuf {
    app_data_dir().join("app_state.json")
}

pub fn auth_session_file() -> PathBuf {
    app_data_dir().join("auth_session.json")
}

pub fn device_id_file() -> PathBuf {
    app_data_dir().join("device_id.txt")
}

pub fn office_script_file() -> PathBuf {
    app_data_dir().join("office_tool.py")
}

pub fn logs_dir() -> PathBuf {
    app_data_dir().join("logs")
}

/// 确保所有基础目录存在
pub fn ensure_dirs(root: &Path) -> std::io::Result<()> {
    for d in [
        app_data_dir(),
        root.to_path_buf(),
        outputs_dir(root),
        dev_projects_dir(root),
        skills_dir(root),
        app_data_dir().join("custom_skills"),
        logs_dir(),
        builtin_skills_dir(),
    ] {
        std::fs::create_dir_all(d)?;
    }
    Ok(())
}

/// 生成/读取中继鉴权 token（本机扩展与桌面端共享密钥）
pub fn relay_token() -> String {
    let f = app_data_dir().join("relay_token");
    if let Ok(s) = std::fs::read_to_string(&f) {
        let t = s.trim();
        if t.len() >= 32 {
            return t.to_string();
        }
    }
    let tok = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let _ = std::fs::create_dir_all(app_data_dir());
    let _ = std::fs::write(&f, &tok);
    tok
}

/// 生成/读取持久化设备 ID
pub fn device_id() -> String {
    let f = device_id_file();
    if let Ok(s) = std::fs::read_to_string(&f) {
        let t = s.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let id = format!(
        "fh-{}-{}",
        uuid::Uuid::new_v4().simple(),
        chrono::Local::now().format("%Y%m%d")
    );
    let _ = std::fs::create_dir_all(app_data_dir());
    let _ = std::fs::write(&f, &id);
    id
}

pub fn device_name() -> String {
    std::env::var("USER").unwrap_or_else(|_| "fenghe-user".to_string())
}
