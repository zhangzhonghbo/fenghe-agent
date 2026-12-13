//! 知识库：本地资料库 + bigram 倒排全文检索（零外部依赖，中文友好）
use crate::error::AppResult;
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;
use std::sync::Mutex;
use tauri::{AppHandle, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct KbItem {
    pub id: String,
    pub title: String,
    /// 正文（全文存储，检索按片段返回）
    pub content: String,
    /// 来源描述（文件名 / 备忘 / 任务 / 手动粘贴）
    pub source: String,
    pub tags: Vec<String>,
    /// 是否参与智能体检索注入
    pub enabled: bool,
    /// 字符数
    pub size: usize,
    pub created_at: String,
    pub updated_at: String,
}

impl Default for KbItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            content: String::new(),
            source: String::new(),
            tags: vec![],
            enabled: true,
            size: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

/// 检索单条结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbHit {
    pub id: String,
    pub title: String,
    pub source: String,
    /// 命中片段（约 400 字，含前后文）
    pub snippet: String,
    /// 相关度评分
    pub score: f64,
}

pub struct KbStore(pub Mutex<Vec<KbItem>>);

fn kb_file() -> std::path::PathBuf {
    app_data_dir().join("knowledge.json")
}

fn load_from_disk() -> Vec<KbItem> {
    std::fs::read_to_string(kb_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_to_disk(items: &[KbItem]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(kb_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn load_all() -> Vec<KbItem> {
    load_from_disk()
}

/* ---------------- bigram 切分与检索 ---------------- */

/// 中文 bigram + 英文/数字词元的混合切分
pub fn tokenize(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::with_capacity(chars.len());
    let mut buf = String::new();
    let mut flush = |buf: &mut String, out: &mut Vec<String>| {
        if !buf.is_empty() {
            out.push(std::mem::take(buf));
        }
    };
    for i in 0..chars.len() {
        let c = chars[i];
        if c.is_alphanumeric() || (c == '_' || c == '-') && !buf.is_empty() && buf.chars().all(|x| x.is_ascii()) {
            // ASCII 连续序列（含 _/- 连接）作为完整词元
            if c.is_ascii() {
                buf.push(c);
            } else {
                flush(&mut buf, &mut out);
                // CJK：与下一个字符组 bigram
                if i + 1 < chars.len() && chars[i + 1] != ' ' {
                    out.push(format!("{}{}", c, chars[i + 1]));
                }
                out.push(c.to_string());
            }
        } else {
            flush(&mut buf, &mut out);
        }
    }
    flush(&mut buf, &mut out);
    out
}

fn score_item(item: &KbItem, query_terms: &HashSet<String>) -> (f64, Option<(usize, usize)>) {
    // 在正文中滑动窗口评分：窗口 600 字符，步长 300
    let content = &item.content;
    let chars: Vec<char> = content.chars().collect();
    if chars.is_empty() || query_terms.is_empty() {
        return (0.0, None);
    }
    let win = 600usize;
    let step = 300usize;
    let mut best: f64 = 0.0;
    let mut best_range: Option<(usize, usize)> = None;
    let mut start = 0usize;
    loop {
        let end = (start + win).min(chars.len());
        let window: String = chars[start..end].iter().collect();
        let w_terms: HashSet<String> = tokenize(&window).into_iter().collect();
        let mut hits = 0u32;
        for q in query_terms {
            if w_terms.contains(q) {
                hits += 1;
            }
        }
        let score = hits as f64 / query_terms.len() as f64;
        if score > best {
            best = score;
            best_range = Some((start, end));
        }
        if end >= chars.len() {
            break;
        }
        start += step;
    }
    (best, best_range)
}

fn snippet_of(content: &str, range: Option<(usize, usize)>) -> String {
    let chars: Vec<char> = content.chars().collect();
    match range {
        Some((s, e)) => {
            let mut out: String = chars[s..e].iter().collect();
            if s > 0 {
                out = format!("…{}", out);
            }
            if e < chars.len() {
                out = format!("{}…", out);
            }
            out
        }
        None => {
            // 无窗口命中：返回开头
            let head: String = chars.iter().take(300).collect();
            if chars.len() > 300 {
                format!("{}…", head)
            } else {
                head
            }
        }
    }
    .trim()
    .to_string()
}

/// Ollama 语义相似度（可选增强）：返回 (query_vec, items 的 embedding 缓存映射)
/// 若 Ollama 不可用返回 None（自动降级到纯 bigram）
async fn semantic_scores(query: &str, items: &[KbItem]) -> Option<Vec<(usize, f64)>> {
    let base = std::env::var("OLLAMA_HOST").unwrap_or_else(|_| "http://127.0.0.1:11434".into());
    let client = reqwest::Client::builder().timeout(Duration::from_secs(8)).build().ok()?;
    // 查询向量
    let qv: Vec<f64> = client
        .post(format!("{base}/api/embeddings"))
        .json(&serde_json::json!({ "model": "nomic-embed-text", "prompt": query.chars().take(400).collect::<String>() }))
        .send()
        .await
        .ok()?
        .json::<serde_json::Value>()
        .await
        .ok()?
        .get("embedding")?
        .as_array()?
        .iter()
        .filter_map(|x| x.as_f64())
        .collect();
    if qv.is_empty() {
        return None;
    }
    let mut out = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        if !item.enabled || item.content.trim().is_empty() {
            continue;
        }
        // 每 item 只取向量的头部匹配（全文太长）；嵌入按 800 字符块均值
        let chunk: String = item.content.chars().take(800).collect();
        let iv: Vec<f64> = client
            .post(format!("{base}/api/embeddings"))
            .json(&serde_json::json!({ "model": "nomic-embed-text", "prompt": chunk }))
            .send()
            .await
            .ok()?
            .json::<serde_json::Value>()
            .await
            .ok()?
            .get("embedding")?
            .as_array()?
            .iter()
            .filter_map(|x| x.as_f64())
            .collect();
        if iv.is_empty() || iv.len() != qv.len() {
            continue;
        }
        let dot: f64 = qv.iter().zip(iv.iter()).map(|(a, b)| a * b).sum();
        let nq: f64 = qv.iter().map(|a| a * a).sum::<f64>().sqrt();
        let ni: f64 = iv.iter().map(|a| a * a).sum::<f64>().sqrt();
        if nq > 0.0 && ni > 0.0 {
            out.push((idx, dot / (nq * ni)));
        }
    }
    Some(out)
}

/// 核心检索：返回 top-k 命中（供命令与智能体工具共用）；有 Ollama 时混合语义分
pub fn search_internal(items: &[KbItem], query: &str, top_k: usize) -> Vec<KbHit> {
    let terms: HashSet<String> = tokenize(query).into_iter().collect();
    if terms.is_empty() {
        return vec![];
    }
    let mut hits: Vec<KbHit> = items
        .iter()
        .filter(|i| i.enabled && !i.content.trim().is_empty())
        .map(|item| {
            let (score, range) = score_item(item, &terms);
            KbHit {
                id: item.id.clone(),
                title: item.title.clone(),
                source: item.source.clone(),
                snippet: snippet_of(&item.content, range),
                score,
            }
        })
        .filter(|h| h.score > 0.0)
        .collect();
    hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    hits.truncate(top_k);
    hits
}

/// 供智能体注入：把检索结果拼成提示词块（空库/无命中返回空串）
pub fn build_context_block(items: &[KbItem], query: &str, max_chars: usize) -> String {
    let hits = search_internal(items, query, 5);
    if hits.is_empty() {
        return String::new();
    }
    let mut budget = max_chars;
    let mut parts = Vec::new();
    for h in hits {
        if budget <= 0 {
            break;
        }
        let mut snip = h.snippet.clone();
        if snip.chars().count() > budget {
            snip = snip.chars().take(budget).collect();
        }
        budget -= snip.chars().count();
        parts.push(format!("【{}】（{}）\n{}", h.title, h.source, snip));
    }
    if parts.is_empty() {
        return String::new();
    }
    format!(
        "\n\n【来自用户知识库的相关资料（供参考，优先采用与任务直接相关的内容）】\n{}\n",
        parts.join("\n---\n")
    )
}

/// 上下文块（混合版）
pub async fn build_context_block_hybrid(items: &[KbItem], query: &str, max_chars: usize) -> String {
    let hits = search_hybrid(items, query, 5).await;
    if hits.is_empty() {
        return String::new();
    }
    let mut budget = max_chars;
    let mut parts = Vec::new();
    for h in hits {
        if budget <= 0 {
            break;
        }
        let mut snip = h.snippet.clone();
        if snip.chars().count() > budget {
            snip = snip.chars().take(budget).collect();
        }
        budget -= snip.chars().count();
        parts.push(format!("【{}】（{}）\n{}", h.title, h.source, snip));
    }
    if parts.is_empty() {
        return String::new();
    }
    format!(
        "\n\n【来自用户知识库的相关资料（供参考，优先采用与任务直接相关的内容）】\n{}\n",
        parts.join("\n---\n")
    )
}

/// 混合检索（async）：bigram 60% + Ollama 语义 40%（Ollama 不可用时自动纯 bigram）
pub async fn search_hybrid(items: &[KbItem], query: &str, top_k: usize) -> Vec<KbHit> {
    let mut hits = search_internal(items, query, top_k.max(8));
    if let Some(sem) = semantic_scores(query, items).await {
        // 把语义分合并进 hits（按 id 对齐）
        for h in hits.iter_mut() {
            if let Some((_, score)) = sem.iter().find(|(idx, _)| items[*idx].id == h.id) {
                h.score = h.score * 0.6 + score * 0.4;
            }
        }
        // 语义命中但 bigram 未命中的也要进来
        for (idx, score) in sem {
            let item = &items[idx];
            if score > 0.35 && !hits.iter().any(|h| h.id == item.id) {
                hits.push(KbHit {
                    id: item.id.clone(),
                    title: item.title.clone(),
                    source: item.source.clone(),
                    snippet: snippet_of(&item.content, None),
                    score: score * 0.4,
                });
            }
        }
        hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        hits.truncate(top_k);
    }
    hits
}

/* ---------------- Tauri 命令 ---------------- */

/// 供智能体工具直接入库（不走 Tauri State）
pub fn kb_save_inner(item: &KbItem) -> AppResult<()> {
    let mut items = load_from_disk();
    let mut item = item.clone();
    let ts = now();
    if item.id.is_empty() {
        item.id = format!("kb-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = ts.clone();
    }
    item.size = item.content.chars().count();
    item.updated_at = ts;
    items.insert(0, item);
    save_to_disk(&items)
}

#[tauri::command]
pub fn kb_list(state: State<'_, KbStore>) -> AppResult<Vec<KbItem>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn kb_save(state: State<'_, KbStore>, item: KbItem) -> AppResult<KbItem> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    let ts = now();
    if item.id.is_empty() {
        item.id = format!("kb-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = ts.clone();
    }
    item.size = item.content.chars().count();
    item.updated_at = ts;
    if let Some(pos) = items.iter().position(|x| x.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.insert(0, item.clone());
    }
    save_to_disk(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn kb_delete(state: State<'_, KbStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|x| x.id != id);
    save_to_disk(&items)?;
    Ok(())
}

#[tauri::command]
pub fn kb_toggle(state: State<'_, KbStore>, id: String) -> AppResult<Vec<KbItem>> {
    let mut items = state.0.lock().unwrap();
    if let Some(x) = items.iter_mut().find(|x| x.id == id) {
        x.enabled = !x.enabled;
        x.updated_at = now();
    }
    save_to_disk(&items)?;
    Ok(items.clone())
}

#[tauri::command]
pub async fn kb_search(state: State<'_, KbStore>, query: String, top_k: Option<usize>) -> AppResult<Vec<KbHit>> {
    let items = state.0.lock().unwrap().clone();
    Ok(search_hybrid(&items, &query, top_k.unwrap_or(8)).await)
}

/// 文件入库：txt/md 直读；docx/pdf 走 office_tool 解析
#[tauri::command]
pub async fn kb_ingest_file(
    app: AppHandle,
    state: State<'_, KbStore>,
    path: String,
    tags: Option<Vec<String>>,
) -> AppResult<KbItem> {
    let p = std::path::Path::new(&path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let title = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名")
        .to_string();
    let content = match ext.as_str() {
        "txt" | "md" | "markdown" => std::fs::read_to_string(p)?,
        "docx" | "pdf" => {
            // 走内置办公工具解析（输出为文本）
            let tmp_out = app_data_dir().join(format!("kb-tmp-{}.txt", chrono::Local::now().timestamp_millis()));
            let action = if ext == "docx" { "read-word" } else { "read-pdf" };
            let r = crate::office::office_tool(
                app.clone(),
                action.to_string(),
                Some(path.clone()),
                Some(tmp_out.to_string_lossy().to_string()),
                None,
                None,
                Some(false),
            )
            .await?;
            let text = std::fs::read_to_string(&tmp_out).unwrap_or_default();
            let _ = std::fs::remove_file(&tmp_out);
            if !r.ok {
                return Err(crate::error::AppError::Message(format!("解析失败: {}", r.raw)));
            }
            text
        }
        other => return Err(crate::error::AppError::Message(format!("暂不支持 .{other}，请用 txt/md/docx/pdf"))),
    };
    let item = KbItem {
        id: String::new(),
        title,
        content,
        source: format!("文件：{}", p.display()),
        tags: tags.unwrap_or_default(),
        enabled: true,
        ..Default::default()
    };
    kb_save(state, item)
}

/// 从备忘/任务结论一键收编
#[tauri::command]
pub fn kb_collect_internal(
    state: State<'_, KbStore>,
    memo_ids: Option<Vec<String>>,
    task_ids: Option<Vec<String>>,
) -> AppResult<usize> {
    let mut count = 0usize;
    let mut kb = state.0.lock().unwrap();
    if let Some(ids) = memo_ids {
        let memo_path = app_data_dir().join("memo.json");
        if let Ok(txt) = std::fs::read_to_string(&memo_path) {
            if let Ok(memos) = serde_json::from_str::<Vec<crate::memo::MemoItem>>(&txt) {
                for m in memos {
                    if ids.contains(&m.id) && !m.content.trim().is_empty() {
                        kb.insert(
                            0,
                            KbItem {
                                title: if m.title.is_empty() { "备忘摘录".into() } else { m.title.clone() },
                                content: m.content.clone(),
                                source: format!("备忘：{}", m.title),
                                tags: m.tags.clone(),
                                ..Default::default()
                            }
                            .with_new_id(),
                        );
                        count += 1;
                    }
                }
            }
        }
    }
    if let Some(ids) = task_ids {
        let task_path = app_data_dir().join("tasks.json");
        if let Ok(txt) = std::fs::read_to_string(&task_path) {
            if let Ok(tasks) = serde_json::from_str::<Vec<crate::tasks::TaskItem>>(&txt) {
                for t in tasks {
                    if ids.contains(&t.id) && !t.summary.trim().is_empty() {
                        kb.insert(
                            0,
                            KbItem {
                                title: t.title.clone(),
                                content: format!("任务：{}\n\n{}", t.prompt, t.summary),
                                source: format!("任务：{}", t.title),
                                tags: vec![],
                                ..Default::default()
                            }
                            .with_new_id(),
                        );
                        count += 1;
                    }
                }
            }
        }
    }
    if count > 0 {
        save_to_disk(&kb)?;
    }
    Ok(count)
}

impl KbItem {
    fn with_new_id(mut self) -> Self {
        self.id = format!("kb-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        self.created_at = now();
        self.updated_at = self.created_at.clone();
        self.size = self.content.chars().count();
        self
    }
}

#[cfg(test)]
mod kb_tests {
    use super::*;

    fn item(id: &str, title: &str, content: &str) -> KbItem {
        KbItem { id: id.into(), title: title.into(), content: content.into(), enabled: true, ..Default::default() }
    }

    #[test]
    fn tokenize_bigram() {
        let t = tokenize("合同审查要点");
        assert!(t.contains(&"合同".to_string()), "got {t:?}");
        assert!(t.contains(&"审查".to_string()));
        let t2 = tokenize("run_shell 命令");
        assert!(t2.contains(&"run_shell".to_string()), "got {t2:?}");
    }

    #[test]
    fn search_hits_and_ranks() {
        let items = vec![
            item("a", "文风规范", "本账号文风要求：真诚有温度，短段落，金句加粗，禁止油腻标题党。"),
            item("b", "服务器配置", "发布服务器地址 127.0.0.1:8080，API 密钥见备忘。"),
            item("c", "无关内容", "今天天气不错适合出门散步。"),
        ];
        let hits = search_internal(&items, "文风要求 标题党", 5);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].id, "a", "top 应命中文风规范");
        let hits2 = search_internal(&items, "服务器 API 密钥", 5);
        assert_eq!(hits2[0].id, "b");
        // 无命中返回空
        assert!(search_internal(&items, "量子力学", 5).is_empty());
    }

    #[test]
    fn context_block_injection() {
        let items = vec![item("a", "文风规范", "短段落，金句加粗，真诚有温度。")];
        let block = build_context_block(&items, "写一篇文风真诚的文章", 1200);
        assert!(block.contains("文风规范"));
        assert!(block.contains("知识库"));
    }
}

// ==================== 客户知识库对接：批量导入 + 智能切片 ====================

/// 把长文档切成知识块（每块独立可检索）
/// 策略：优先按 Markdown 标题切；无标题则按空行分段聚合，控制每块 200-900 字
fn chunk_document(text: &str, max_chars: usize) -> Vec<(String, String)> {
    let max_chars = max_chars.clamp(200, 2000);
    let lines: Vec<&str> = text.lines().collect();

    // 1) 尝试按 Markdown 标题切
    let has_heading = lines.iter().take(200).any(|l| {
        let t = l.trim_start();
        t.starts_with('#') && t.trim_start_matches('#').starts_with(' ')
    });

    let mut chunks: Vec<(String, String)> = Vec::new();

    if has_heading {
        let mut cur_title = String::new();
        let mut cur_body: Vec<String> = Vec::new();
        let flush = |title: &str, body: &[String], out: &mut Vec<(String, String)>| {
            let b = body.join("\n").trim().to_string();
            if b.chars().count() < 10 { return; }
            let t = if title.is_empty() { "（无标题段落）".to_string() } else { title.to_string() };
            out.push((t, b));
        };
        for l in &lines {
            let t = l.trim_start();
            if t.starts_with('#') && t.trim_start_matches('#').starts_with(' ') {
                flush(&cur_title, &cur_body, &mut chunks);
                cur_title = t.trim_start_matches('#').trim().to_string();
                cur_body.clear();
            } else {
                cur_body.push((*l).to_string());
            }
        }
        flush(&cur_title, &cur_body, &mut chunks);
    }

    // 2) 没有标题，或切出来的块太少 → 按段落聚合
    if chunks.is_empty() {
        let paras: Vec<String> = text
            .split("\n\n")
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
        let src: Vec<String> = if paras.len() > 1 { paras } else {
            text.split('\n').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
        };
        let mut buf = String::new();
        for p in src {
            if buf.chars().count() + p.chars().count() > max_chars && !buf.is_empty() {
                chunks.push((String::new(), buf.trim().to_string()));
                buf.clear();
            }
            if !buf.is_empty() { buf.push('\n'); }
            buf.push_str(&p);
        }
        if !buf.trim().is_empty() {
            chunks.push((String::new(), buf.trim().to_string()));
        }
    }

    // 3) 单块过长再硬切
    let mut final_chunks: Vec<(String, String)> = Vec::new();
    for (t, b) in chunks {
        if b.chars().count() <= max_chars * 2 {
            final_chunks.push((t, b));
        } else {
            let chars: Vec<char> = b.chars().collect();
            for (i, seg) in chars.chunks(max_chars).enumerate() {
                let s: String = seg.iter().collect();
                let title = if t.is_empty() { format!("第{}段", i + 1) } else { format!("{}（{}）", t, i + 1) };
                final_chunks.push((title, s));
            }
        }
    }
    final_chunks
}

/// 批量导入文件到知识库（自动切片，一份文档可生成多张知识卡）
#[tauri::command]
pub async fn kb_ingest_batch(
    app: AppHandle,
    state: State<'_, KbStore>,
    paths: Vec<String>,
    tags: Option<Vec<String>>,
    max_chars: Option<usize>,
) -> AppResult<serde_json::Value> {
    let mut created: Vec<String> = Vec::new();
    let mut failed: Vec<serde_json::Value> = Vec::new();
    let mut total_chunks = 0usize;

    for path in &paths {
        let p = std::path::Path::new(path);
        if !p.exists() {
            failed.push(serde_json::json!({ "path": path, "error": "文件不存在" }));
            continue;
        }
        let file_stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("未命名").to_string();

        // 复用单文件解析（docx/pdf 走办公工具）
        match ingest_one_text(&app, path).await {
            Ok(text) => {
                if text.trim().is_empty() {
                    failed.push(serde_json::json!({ "path": path, "error": "内容为空" }));
                    continue;
                }
                let chunks = chunk_document(&text, max_chars.unwrap_or(700));
                if chunks.is_empty() {
                    failed.push(serde_json::json!({ "path": path, "error": "无法切分内容" }));
                    continue;
                }
                let n = chunks.len();
                let mut kb = state.0.lock().unwrap();
                for (i, (title, body)) in chunks.into_iter().enumerate() {
                    let card_title = if n == 1 {
                        file_stem.clone()
                    } else if title.is_empty() {
                        format!("{}（{}）", file_stem, i + 1)
                    } else {
                        format!("{} · {}", file_stem, title)
                    };
                    let item = KbItem {
                        title: card_title.clone(),
                        content: body,
                        source: format!("文件：{}", p.file_name().and_then(|s| s.to_str()).unwrap_or(path)),
                        tags: tags.clone().unwrap_or_default(),
                        ..Default::default()
                    }
                    .with_new_id();
                    kb.insert(0, item);
                    created.push(card_title);
                    total_chunks += 1;
                }
                save_to_disk(&kb)?;
            }
            Err(e) => {
                failed.push(serde_json::json!({ "path": path, "error": format!("{e}") }));
            }
        }
    }

    Ok(serde_json::json!({
        "created": created.len(),
        "chunks": total_chunks,
        "titles": created,
        "failed": failed,
    }))
}

/// 解析单个文件为文本
async fn ingest_one_text(app: &AppHandle, path: &str) -> AppResult<String> {
    let p = std::path::Path::new(path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    match ext.as_str() {
        "txt" | "md" | "markdown" | "csv" | "json" => Ok(std::fs::read_to_string(p)?),
        "docx" | "pdf" => {
            let tmp = app_data_dir().join(format!("kb-batch-{}.txt", chrono::Local::now().timestamp_millis()));
            let action = if ext == "docx" { "read-word" } else { "read-pdf" };
            crate::office::office_tool(
                app.clone(),
                action.to_string(),
                Some(path.to_string()),
                Some(tmp.to_string_lossy().to_string()),
                None,
                None,
                Some(false),
            )
            .await?;
            let text = std::fs::read_to_string(&tmp).unwrap_or_default();
            let _ = std::fs::remove_file(&tmp);
            Ok(text)
        }
        _ => Err(crate::error::AppError::Message(format!("不支持的文件类型：.{ext}"))),
    }
}

/// 客服问答自测：给定客户问题，返回会命中哪些知识卡（验证导入效果）
#[tauri::command]
pub fn kb_test_reply(state: State<'_, KbStore>, question: String) -> AppResult<serde_json::Value> {
    let q = question.trim().to_string();
    if q.is_empty() {
        return Err(crate::error::AppError::Message("请输入一个客户可能会问的问题".into()));
    }
    let items: Vec<KbItem> = state.0.lock().unwrap().clone();
    let hits = search_internal(&items, &q, 5);

    let details: Vec<serde_json::Value> = hits
        .iter()
        .map(|h| {
            serde_json::json!({
                "title": h.title,
                "score": (h.score * 100.0).round() / 100.0,
                "snippet": h.snippet,
            })
        })
        .collect();

    let verdict = if hits.is_empty() {
        "没命中任何资料 —— AI 遇到这类问题只会回答「我确认下」，建议补充对应知识卡"
    } else if hits[0].score >= 3.0 {
        "命中良好 —— AI 能基于这些资料作答"
    } else {
        "命中偏弱 —— 建议给这条资料补充客户常用的说法/同义词"
    };

    Ok(serde_json::json!({
        "question": q,
        "hitCount": hits.len(),
        "topTitle": hits.first().map(|h| h.title.clone()).unwrap_or_default(),
        "hits": details,
        "verdict": verdict,
    }))
}
