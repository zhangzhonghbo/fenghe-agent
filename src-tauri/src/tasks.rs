//! 任务中枢：统一任务模型（办公/开发/问AI 的产物与状态归集）
use crate::error::AppResult;
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskStep {
    /// 步骤描述（工具名或阶段）
    pub stage: String,
    pub detail: String,
    pub ok: bool,
    pub at: String,
}

impl Default for TaskStep {
    fn default() -> Self {
        Self { stage: String::new(), detail: String::new(), ok: true, at: String::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    /// office | devenv | ask | chat
    pub kind: String,
    /// running | done | failed | cancelled
    pub status: String,
    /// 使用引擎描述（网页中继 · DeepSeek 等）
    pub engine: String,
    /// 用户的原始指令
    pub prompt: String,
    /// 最终回答摘要
    pub summary: String,
    /// 执行步骤时间线
    pub steps: Vec<TaskStep>,
    /// 工作区产出文件（相对 outputs/ 或工作区路径）
    pub artifacts: Vec<String>,
    /// 关联会话 id（用于「继续」时恢复上下文）
    pub session_id: String,
    pub created_at: String,
    pub updated_at: String,
}

impl Default for TaskItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            kind: String::new(),
            status: String::new(),
            engine: String::new(),
            prompt: String::new(),
            summary: String::new(),
            steps: vec![],
            artifacts: vec![],
            session_id: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

pub struct TaskStore(pub Mutex<Vec<TaskItem>>);

pub fn task_file() -> std::path::PathBuf {
    app_data_dir().join("tasks.json")
}

fn load_from_disk() -> Vec<TaskItem> {
    std::fs::read_to_string(task_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_to_disk(items: &[TaskItem]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(task_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

/// 启动时加载；running 状态的任务因进程退出已中断，标记为 failed
pub fn load_all() -> Vec<TaskItem> {
    let mut items = load_from_disk();
    for t in items.iter_mut() {
        if t.status == "running" {
            t.status = "failed".into();
            t.summary = "应用退出导致任务中断，可点「继续」恢复".into();
            t.updated_at = now();
        }
    }
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    items
}

#[tauri::command]
pub fn task_list(state: State<'_, TaskStore>) -> AppResult<Vec<TaskItem>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn task_save(state: State<'_, TaskStore>, item: TaskItem) -> AppResult<TaskItem> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    let ts = now();
    if item.id.is_empty() {
        item.id = format!("task-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = ts.clone();
    }
    item.updated_at = ts;
    if let Some(pos) = items.iter().position(|t| t.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.insert(0, item.clone());
    }
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    save_to_disk(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn task_delete(state: State<'_, TaskStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|t| t.id != id);
    save_to_disk(&items)?;
    Ok(())
}

/// 追加一条步骤（智能体执行过程中调用；按 session_id 定位任务）
#[tauri::command]
pub fn task_append_step(
    state: State<'_, TaskStore>,
    session_id: String,
    stage: String,
    detail: String,
    ok: bool,
) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    if let Some(t) = items.iter_mut().find(|t| t.session_id == session_id) {
        t.steps.push(TaskStep { stage, detail, ok, at: now() });
        t.updated_at = now();
        save_to_disk(&items)?;
    }
    Ok(())
}

/// 从文本中提取 outputs/ 产物引用（保存任务时后端兜底扫描）
pub fn extract_artifacts(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let marker = "outputs/";
    let mut search_from = 0;
    while let Some(rel) = text[search_from..].find(marker) {
        let start = search_from + rel;
        // 从 start 起逐字符（char 边界安全）扫描可属文件名的字符
        let mut end = start;
        for (off, c) in text[start..].char_indices() {
            // 中文（CJK 统一表意 0x4E00-0x9FFF 及扩展）合法；但 CJK 标点（，。；："" 等 0x3000-0x303F / 0xFF00-0xFFEF）是分隔符
            let cp = c as u32;
            let is_cjk_idea = (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp);
            let is_name_char = c.is_alphanumeric() || "._-/".contains(c) || is_cjk_idea;
            if is_name_char {
                end = start + off + c.len_utf8();
            } else {
                break;
            }
        }
        let token = text[start..end].trim_end_matches(|c: char| "。，,.；;）)】》\"" .contains(c)).to_string();
        if token.len() > marker.len() && !out.contains(&token) {
            out.push(token);
        }
        search_from = end.max(start + marker.len());
        if out.len() >= 12 {
            break;
        }
    }
    out
}

#[tauri::command]
pub fn task_extract_artifacts(text: String) -> AppResult<Vec<String>> {
    Ok(extract_artifacts(&text))
}

#[cfg(test)]
mod artifact_tests {
    use super::extract_artifacts;

    #[test]
    fn test_simple_path() {
        let text = "已写入 outputs/report.md 完成";
        assert_eq!(extract_artifacts(text), vec!["outputs/report.md"]);
    }

    #[test]
    fn test_chinese_directory_and_subdirs() {
        let text = "成片在 outputs/口播/laoban-10-books/renders/video-vertical.mp4 里";
        assert_eq!(
            extract_artifacts(text),
            vec!["outputs/口播/laoban-10-books/renders/video-vertical.mp4"]
        );
    }

    #[test]
    fn test_cjk_punctuation_stops_path() {
        // 中文标点必须截断路径（之前 CJK 标点被误当文件名字符）
        let text = "outputs/，跑完会生成实体基线、JSON-LD、llms.txt、robots";
        let arts = extract_artifacts(text);
        // 中文标点「，」立即截断路径；"llms.txt" 前无 outputs/ 前缀，不应提取
        assert!(arts.is_empty(), "中文标点后的垃圾不该混入，实际={:?}", arts);
    }

    #[test]
    fn test_multiple_unique_paths() {
        let text = "outputs/a.md 和 outputs/口播/b.mp4，还有 outputs/a.md 重复";
        let arts = extract_artifacts(text);
        assert_eq!(arts.len(), 2, "重复路径应去重");
        assert!(arts.contains(&"outputs/a.md".to_string()));
        assert!(arts.contains(&"outputs/口播/b.mp4".to_string()));
    }

    #[test]
    fn test_no_artifacts() {
        assert!(extract_artifacts("普通文本没有产物").is_empty());
    }
}
