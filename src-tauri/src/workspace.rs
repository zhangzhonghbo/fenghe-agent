use serde_json::Value;
use std::path::Path;

use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::sandbox;
use crate::store::{self, SettingsStore};
use crate::types::{AgentWorkspaceInfo, WorkspaceEntry};

fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{bytes} B")
    } else {
        format!("{v:.1} {}", UNITS[i])
    }
}

#[tauri::command]
pub fn get_agent_workspace_info(app: AppHandle) -> AppResult<AgentWorkspaceInfo> {
    let root = store::workspace_root_from(&app);
    let exists = root.exists();
    if exists {
        let _ = paths::ensure_dirs(&root);
    }
    let skill_count = crate::skills::read_all_skills(&root).map(|v| v.len()).unwrap_or(0);
    Ok(AgentWorkspaceInfo {
        root: root.to_string_lossy().to_string(),
        outputs_dir: paths::outputs_dir(&root).to_string_lossy().to_string(),
        dev_projects_dir: paths::dev_projects_dir(&root).to_string_lossy().to_string(),
        skills_dir: paths::skills_dir(&root).to_string_lossy().to_string(),
        skill_count,
        exists,
    })
}

#[tauri::command]
pub fn list_workspace_files(app: AppHandle, subpath: Option<String>) -> AppResult<Vec<WorkspaceEntry>> {
    let root = store::workspace_root_from(&app);
    paths::ensure_dirs(&root)?;
    let dir = sandbox::resolve_in_workspace(&root, subpath.as_deref().unwrap_or(""))?;
    if !dir.is_dir() {
        return Err(AppError::Message(format!("不是目录：{}", dir.display())));
    }
    let mut out: Vec<WorkspaceEntry> = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        let meta = entry.metadata()?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" {
            continue;
        }
        let is_dir = meta.is_dir();
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| {
                chrono::DateTime::<chrono::Local>::from(
                    std::time::UNIX_EPOCH + std::time::Duration::from_secs(d.as_secs()),
                )
                .format("%Y-%m-%d %H:%M")
                .to_string()
            })
            .unwrap_or_default();
        out.push(WorkspaceEntry {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            size_bytes: if is_dir { 0 } else { meta.len() },
            modified_at,
        });
    }
    out.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(out)
}

#[tauri::command]
pub fn read_workspace_file(app: AppHandle, path: String) -> AppResult<String> {
    let root = store::workspace_root_from(&app);
    let target = sandbox::resolve_in_workspace(&root, &path)?;
    if let Some(reason) = sandbox::is_protected(&root, &target) {
        return Err(AppError::Message(format!("安全拦截：{reason}")));
    }
    let meta = std::fs::metadata(&target)?;
    if meta.len() > 2 * 1024 * 1024 {
        return Err(AppError::Message("文件过大（超过 2MB），请使用其他方式读取".into()));
    }
    Ok(std::fs::read_to_string(&target)?)
}

#[tauri::command]
pub fn save_workspace_file(app: AppHandle, path: String, content: String) -> AppResult<WorkspaceEntry> {
    let root = store::workspace_root_from(&app);
    let target = sandbox::resolve_in_workspace(&root, &path)?;
    if let Some(reason) = sandbox::is_protected(&root, &target) {
        return Err(AppError::Message(format!("安全拦截：{reason}")));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&target, &content)?;
    let meta = std::fs::metadata(&target)?;
    Ok(WorkspaceEntry {
        name: target.file_name().unwrap_or_default().to_string_lossy().to_string(),
        path: target.to_string_lossy().to_string(),
        is_dir: false,
        size_bytes: meta.len(),
        modified_at: chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(),
    })
}

#[tauri::command]
pub fn delete_workspace_file(app: AppHandle, path: String) -> AppResult<()> {
    let root = store::workspace_root_from(&app);
    let target = sandbox::resolve_in_workspace(&root, &path)?;
    if target == root {
        return Err(AppError::Message("不能删除工作区根目录".into()));
    }
    if let Some(reason) = sandbox::is_protected(&root, &target) {
        return Err(AppError::Message(format!("安全拦截：{reason}")));
    }
    if target.is_dir() {
        std::fs::remove_dir_all(&target)?;
    } else {
        std::fs::remove_file(&target)?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_agent_workspace_dir(state: State<'_, SettingsStore>, dir: String) -> AppResult<String> {
    let mut s = state.0.lock().unwrap();
    let root = paths::workspace_root(Some(&dir));
    std::fs::create_dir_all(&root)?;
    paths::ensure_dirs(&root)?;
    s.workspace_dir = root.to_string_lossy().to_string();
    store::persist_settings(&s)?;
    Ok(s.workspace_dir.clone())
}

#[tauri::command]
pub fn humanize_size(bytes: u64) -> String {
    human_size(bytes)
}

/// 供 agent 工具复用：写入文本文件
pub fn write_text(root: &Path, rel: &str, content: &str) -> AppResult<String> {
    let target = sandbox::resolve_in_workspace(root, rel)?;
    if let Some(reason) = sandbox::is_protected(root, &target) {
        return Err(AppError::Message(format!("安全拦截：{reason}")));
    }
    if let Some(p) = target.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::write(&target, content)?;
    Ok(target.to_string_lossy().to_string())
}

pub fn read_text(root: &Path, rel: &str) -> AppResult<String> {
    let target = sandbox::resolve_in_workspace(root, rel)?;
    if let Some(reason) = sandbox::is_protected(root, &target) {
        return Err(AppError::Message(format!("安全拦截：{reason}")));
    }
    Ok(std::fs::read_to_string(&target)?)
}

/// 供 agent 工具复用：列出目录
pub fn list_dir(root: &Path, rel: &str) -> AppResult<String> {
    let dir = sandbox::resolve_in_workspace(root, rel)?;
    let mut lines = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" {
            continue;
        }
        let meta = entry.metadata()?;
        if meta.is_dir() {
            lines.push(format!("{name}/"));
        } else {
            lines.push(format!("{name}  ({} )", human_size(meta.len())));
        }
    }
    lines.sort();
    Ok(if lines.is_empty() { "（空目录）".to_string() } else { lines.join("\n") })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root(tag: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("fenghe-ws-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn write_read_roundtrip() {
        let root = tmp_root("roundtrip");
        let saved = write_text(&root, "outputs/报告.md", "# 标题\n正文").unwrap();
        assert!(saved.ends_with("报告.md"));
        let back = read_text(&root, "outputs/报告.md").unwrap();
        assert_eq!(back, "# 标题\n正文");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn write_outside_workspace_rejected() {
        let root = tmp_root("outside");
        assert!(write_text(&root, "../../etc/passwd", "x").is_err());
        assert!(write_text(&root, "/tmp/evil.txt", "x").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn protected_paths_are_not_writable() {
        let root = tmp_root("protected");
        assert!(write_text(&root, "src/main.rs", "fn main() {}").is_err());
        assert!(write_text(&root, "outputs/lib.rs", "fn x() {}").is_err());
        assert!(write_text(&root, "outputs/ok.md", "ok").is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_dir_skips_ds_store_and_marks_dirs() {
        let root = tmp_root("listdir");
        std::fs::create_dir_all(root.join("outputs")).unwrap();
        std::fs::write(root.join("a.txt"), "1").unwrap();
        std::fs::write(root.join(".DS_Store"), "junk").unwrap();
        let listing = list_dir(&root, "").unwrap();
        assert!(listing.contains("outputs/"));
        assert!(listing.contains("a.txt"));
        assert!(!listing.contains(".DS_Store"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn humanize_sizes() {
        assert_eq!(human_size(0), "0 B");
        assert_eq!(human_size(512), "512 B");
        assert!(human_size(2048).starts_with("2.0 KB"));
        assert!(human_size(5 * 1024 * 1024).starts_with("5.0 MB"));
    }
}

/// 工作区概览：开发项目 + 最近的 AI 生成物（供工作区页顶部卡片区用）
#[tauri::command]
pub fn workspace_overview(app: AppHandle) -> AppResult<Value> {
    use serde_json::json;
    let root = store::workspace_root_from(&app);
    let mut projects: Vec<Value> = Vec::new();
    let mut generated: Vec<Value> = Vec::new();

    // 开发项目
    let dp = root.join("dev_projects");
    if dp.is_dir() {
        if let Ok(rd) = std::fs::read_dir(&dp) {
            for e in rd.flatten() {
                let p = e.path();
                if !p.is_dir() { continue; }
                let name = e.file_name().to_string_lossy().to_string();
                let mut files = 0;
                let mut kind = "其他";
                if let Ok(inner) = std::fs::read_dir(&p) {
                    for f in inner.flatten() {
                        let fp = f.path();
                        if fp.is_file() { files += 1; }
                        match fp.extension().and_then(|x| x.to_str()).unwrap_or("") {
                            "html" => kind = "网页",
                            "py" => kind = "Python",
                            "js" | "ts" | "tsx" => kind = "前端",
                            "rs" => kind = "Rust",
                            _ => {}
                        }
                    }
                }
                projects.push(json!({ "name": name, "path": p.to_string_lossy(), "files": files, "kind": kind }));
            }
        }
        projects.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    }

    // AI 生成物：扫描 outputs / generated / 根目录，取最近 20 个媒体/网页文件
    fn scan(dir: &std::path::Path, root: &std::path::Path, out: &mut Vec<(u64, Value)>, depth: usize) {
        if depth > 3 || out.len() >= 200 { return; }
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                let n = p.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                if n == "node_modules" || n == ".git" { continue; }
                scan(&p, root, out, depth + 1);
                continue;
            }
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            let kind = match ext.as_str() {
                "mp4" | "mov" | "m4v" | "webm" => "视频",
                "html" => "网页",
                "png" | "jpg" | "jpeg" | "webp" => "图片",
                "pdf" => "PDF",
                "pptx" => "PPT",
                "csv" => "表格",
                "md" => "文档",
                _ => continue,
            };
            let Ok(meta) = e.metadata() else { continue };
            if meta.len() > 200 * 1024 * 1024 { continue; }
            let mtime = meta.modified().ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs()).unwrap_or(0);
            let rel = p.strip_prefix(root).unwrap_or(&p).to_string_lossy().to_string();
            out.push((mtime, json!({
                "path": p.to_string_lossy(),
                "rel": rel,
                "name": p.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default(),
                "kind": kind,
                "sizeMb": (meta.len() as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
                "mtime": mtime,
            })));
        }
    }
    let mut acc: Vec<(u64, Value)> = Vec::new();
    for sub in ["generated", "outputs"] {
        let d = root.join(sub);
        if d.is_dir() { scan(&d, &root, &mut acc, 0); }
    }
    scan(&root, &root, &mut acc, 0);
    acc.sort_by(|a, b| b.0.cmp(&a.0));
    acc.truncate(20);
    for (_, v) in acc { generated.push(v); }

    Ok(json!({ "ok": true, "projects": projects, "generated": generated, "root": root.to_string_lossy() }))
}
