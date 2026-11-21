//! 工作备忘：重要信息备档（本地 memo.json，永不上传）
use crate::error::AppResult;
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoItem {
    pub id: String,
    pub title: String,
    /// Markdown 正文
    pub content: String,
    /// 置顶
    pub pinned: bool,
    pub tags: Vec<String>,
    /// 来源描述（如「任务：头条助手开发」「问AI：白发如何变黑」）
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

impl Default for MemoItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            content: String::new(),
            pinned: false,
            tags: vec![],
            source: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

pub struct MemoStore(pub Mutex<Vec<MemoItem>>);

fn memo_file() -> std::path::PathBuf {
    app_data_dir().join("memo.json")
}

fn load_from_disk() -> Vec<MemoItem> {
    std::fs::read_to_string(memo_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_to_disk(items: &[MemoItem]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(memo_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

/// 启动时从磁盘加载（供 manage 初始化）
pub fn load_all() -> Vec<MemoItem> {
    let mut items = load_from_disk();
    items.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.updated_at.cmp(&a.updated_at)));
    items
}

#[tauri::command]
pub fn memo_list(state: State<'_, MemoStore>) -> AppResult<Vec<MemoItem>> {
    Ok(state.0.lock().unwrap().clone())
}

/// 供智能体工具调用的内部保存接口
pub fn memo_save_inner(_app: &tauri::AppHandle, item: &serde_json::Value) -> AppResult<()> {
    let mut items = load_from_disk();
    let mut m: MemoItem = serde_json::from_value(item.clone())
        .map_err(|e| crate::error::AppError::Message(format!("参数错误: {e}")))?;
    let ts = now();
    if m.id.is_empty() {
        m.id = format!("memo-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        m.created_at = ts.clone();
    }
    m.updated_at = ts;
    if let Some(pos) = items.iter().position(|x| x.id == m.id) {
        items[pos] = m;
    } else {
        items.insert(0, m);
    }
    save_to_disk(&items)
}

#[tauri::command]
pub fn memo_save(state: State<'_, MemoStore>, item: MemoItem) -> AppResult<MemoItem> {
    let mut items = state.0.lock().unwrap();
    // 防御：以磁盘为真相源合并，防止内存旧快照覆盖他人写入（如定时任务的 memo_write）
    let disk = load_from_disk();
    let mut seen: std::collections::HashSet<String> = disk.iter().map(|m| m.id.clone()).collect();
    for m in disk {
        if !items.iter().any(|x| x.id == m.id) {
            items.push(m);
        }
        let _ = &mut seen;
    }
    items.retain(|m| seen.contains(&m.id) || true);
    let mut item = item;
    let ts = now();
    if item.id.is_empty() {
        item.id = format!("memo-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = ts.clone();
    }
    item.updated_at = ts;
    if let Some(pos) = items.iter().position(|m| m.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.insert(0, item.clone());
    }
    save_to_disk(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn memo_delete(state: State<'_, MemoStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    // 防御：合并磁盘后再删（避免内存旧快照把定时任务写入的备忘抹掉）
    for m in load_from_disk() {
        if !items.iter().any(|x| x.id == m.id) {
            items.push(m);
        }
    }
    items.retain(|m| m.id != id);
    save_to_disk(&items)?;
    Ok(())
}

#[tauri::command]
pub fn memo_toggle_pin(state: State<'_, MemoStore>, id: String) -> AppResult<Vec<MemoItem>> {
    let mut items = state.0.lock().unwrap();
    if let Some(m) = items.iter_mut().find(|m| m.id == id) {
        m.pinned = !m.pinned;
        m.updated_at = now();
    }
    // 置顶的排前面
    items.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.updated_at.cmp(&a.updated_at)));
    save_to_disk(&items)?;
    Ok(items.clone())
}
