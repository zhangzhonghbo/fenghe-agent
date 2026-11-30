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

/// 纯合并逻辑：把 disk 条目并入 memory（按 id 去重，磁盘条目补充内存缺失项）
/// 提取为纯函数便于回归测试——这是备忘被清空 bug 的核心防御
fn merge_items(memory: &mut Vec<MemoItem>, disk: Vec<MemoItem>) {
    for m in disk {
        if !memory.iter().any(|x| x.id == m.id) {
            memory.push(m);
        }
    }
}

/// 把磁盘内容合并进内存 items（防内存旧快照覆盖：磁盘是真相源，双端条目都保留）
fn merge_from_disk(items: &mut Vec<MemoItem>) {
    merge_items(items, load_from_disk());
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
    merge_from_disk(&mut items);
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
    merge_from_disk(&mut items);
    items.retain(|m| m.id != id);
    save_to_disk(&items)?;
    Ok(())
}

#[tauri::command]
pub fn memo_toggle_pin(state: State<'_, MemoStore>, id: String) -> AppResult<Vec<MemoItem>> {
    let mut items = state.0.lock().unwrap();
    // 防御：先合并磁盘（修复置顶操作抹掉其他来源写入的备忘）
    merge_from_disk(&mut items);
    if let Some(m) = items.iter_mut().find(|m| m.id == id) {
        m.pinned = !m.pinned;
        m.updated_at = now();
    }
    // 置顶的排前面
    items.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.updated_at.cmp(&a.updated_at)));
    save_to_disk(&items)?;
    Ok(items.clone())
}

#[cfg(test)]
mod memo_merge_tests {
    use super::*;

    fn memo(id: &str, title: &str) -> MemoItem {
        MemoItem {
            id: id.to_string(), title: title.to_string(), content: String::new(),
            pinned: false, tags: vec![], source: String::new(),
            created_at: String::new(), updated_at: String::new(),
        }
    }

    #[test]
    fn test_disk_items_resurrect_when_memory_empty() {
        // 核心回归：内存空快照不能抹掉磁盘已有备忘（用户“备忘消失”bug 的根因）
        let mut memory = vec![];
        let disk = vec![memo("m1", "重要备忘"), memo("m2", "另一条")];
        merge_items(&mut memory, disk);
        assert_eq!(memory.len(), 2);
        assert_eq!(memory[0].title, "重要备忘");
    }

    #[test]
    fn test_no_duplicate_ids() {
        let mut memory = vec![memo("m1", "内存版")];
        let disk = vec![memo("m1", "磁盘版"), memo("m2", "新增")];
        merge_items(&mut memory, disk);
        assert_eq!(memory.len(), 2, "相同 id 不重复插入");
        assert_eq!(memory[0].title, "内存版", "内存已有条目不被磁盘覆盖");
    }

    #[test]
    fn test_empty_disk_keeps_memory() {
        let mut memory = vec![memo("m1", "新写的")];
        merge_items(&mut memory, vec![]);
        assert_eq!(memory.len(), 1);
    }
}
