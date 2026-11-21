//! 全局搜索：任务 / 备忘 / 知识库 / 会话历史一站式检索
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalHit {
    /// 类型：task | memo | kb | session
    pub kind: String,
    pub id: String,
    pub title: String,
    pub snippet: String,
    /// 跳转路由（前端 hash）
    pub route: String,
    /// 时间戳（排序）
    pub updated_at: String,
}

fn snippet_around(text: &str, query: &str, radius: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    let q: Vec<char> = query.chars().take(12).collect();
    // 找第一个命中的字符子序列位置
    let mut pos = None;
    'outer: for i in 0..chars.len().saturating_sub(q.len()) {
        for (j, qc) in q.iter().enumerate() {
            if chars[i + j] != *qc {
                continue 'outer;
            }
        }
        pos = Some(i);
        break;
    }
    match pos {
        Some(p) => {
            let s = p.saturating_sub(radius);
            let e = (p + q.len() + radius).min(chars.len());
            let mut out: String = chars[s..e].iter().collect();
            if s > 0 {
                out = format!("…{}", out);
            }
            if e < chars.len() {
                out = format!("{}…", out);
            }
            out
        }
        None => chars.iter().take(radius * 2).collect::<String>() + "…",
    }
}

#[tauri::command]
pub fn global_search(
    app: AppHandle,
    tasks: State<'_, crate::tasks::TaskStore>,
    memos: State<'_, crate::memo::MemoStore>,
    kb: State<'_, crate::kb::KbStore>,
    query: String,
) -> AppResult<Vec<GlobalHit>> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let mut hits: Vec<GlobalHit> = Vec::new();
    let lower_q = q.to_lowercase();

    // 任务
    {
        let items = tasks.0.lock().unwrap();
        for t in items.iter() {
            if t.title.to_lowercase().contains(&lower_q) || t.prompt.to_lowercase().contains(&lower_q) || t.summary.to_lowercase().contains(&lower_q) {
                hits.push(GlobalHit {
                    kind: "task".into(),
                    id: t.id.clone(),
                    title: t.title.clone(),
                    snippet: snippet_around(if t.summary.is_empty() { &t.prompt } else { &t.summary }, &q, 40),
                    route: "dashboard".into(),
                    updated_at: t.updated_at.clone(),
                });
            }
        }
    }
    // 备忘
    {
        let items = memos.0.lock().unwrap();
        for m in items.iter() {
            if m.title.to_lowercase().contains(&lower_q) || m.content.to_lowercase().contains(&lower_q) {
                hits.push(GlobalHit {
                    kind: "memo".into(),
                    id: m.id.clone(),
                    title: if m.title.is_empty() { "无标题备忘".into() } else { m.title.clone() },
                    snippet: snippet_around(&m.content, &q, 40),
                    route: "memo".into(),
                    updated_at: m.updated_at.clone(),
                });
            }
        }
    }
    // 知识库
    {
        let items = kb.0.lock().unwrap();
        for k in items.iter() {
            if k.title.to_lowercase().contains(&lower_q) || k.content.to_lowercase().contains(&lower_q) {
                hits.push(GlobalHit {
                    kind: "kb".into(),
                    id: k.id.clone(),
                    title: k.title.clone(),
                    snippet: snippet_around(&k.content, &q, 40),
                    route: "knowledge".into(),
                    updated_at: k.updated_at.clone(),
                });
            }
        }
    }
    // 会话历史（app_state 里的 sessions json）
    if let Ok(txt) = std::fs::read_to_string(crate::paths::app_data_dir().join("app_state.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(sessions) = v["llm"]["sessions"].as_array().or_else(|| v["sessions"].as_array()) {
                for sess in sessions {
                    let sid = sess["id"].as_str().unwrap_or_default().to_string();
                    let title = sess["title"].as_str().unwrap_or("未命名会话").to_string();
                    let mut body = String::new();
                    if let Some(turns) = sess["turns"].as_array() {
                        for t in turns {
                            body.push_str(t["question"].as_str().unwrap_or(""));
                            body.push(' ');
                            body.push_str(t["answer"].as_str().unwrap_or(""));
                            body.push('\n');
                        }
                    }
                    if title.to_lowercase().contains(&lower_q) || body.to_lowercase().contains(&lower_q) {
                        hits.push(GlobalHit {
                            kind: "session".into(),
                            id: sid.clone(),
                            title,
                            snippet: snippet_around(&body, &q, 40),
                            route: if sid.starts_with("office-") { "office".into() } else if sid.starts_with("dev-") { "devenv".into() } else { "chat".into() },
                            updated_at: sess["updatedAt"].as_str().unwrap_or_default().to_string(),
                        });
                    }
                }
            }
        }
    }
    let _ = app;
    // 去重（同 kind+id）+ 每类限量 + 按时间排
    hits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let mut seen = std::collections::HashSet::new();
    hits.retain(|h| seen.insert(format!("{}:{}", h.kind, h.id)));
    hits.truncate(30);
    Ok(hits)
}
