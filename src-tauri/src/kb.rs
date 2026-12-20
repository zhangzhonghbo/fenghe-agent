//! 知识库：本地资料库 + bigram 倒排全文检索（零外部依赖，中文友好）
use serde_json::Value;
use crate::error::{AppError, AppResult};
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
    /// 失效日期（YYYY-MM-DD，空=长期有效）。过期后 AI 会改口「我确认下」
    #[serde(default)]
    pub expires_at: String,
    /// 分身分类：know/believe/speak（空=通用）
    #[serde(default)]
    pub layer: String,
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
            expires_at: String::new(),
            layer: String::new(),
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
/// 同义词组：查询命中任意一个，就把整组都加进检索词
const SYNONYMS: &[&[&str]] = &[
    &["价格", "多少钱", "费用", "收费", "报价", "价钱", "几块", "贵"],
    &["服务", "做什么", "干什么", "能帮", "业务", "内容"],
    &["咨询", "顾问", "陪跑", "指导", "帮忙"],
    &["合作", "对接", "签约", "成交", "付款", "付钱"],
    &["案例", "例子", "效果", "结果", "成果", "证明"],
    &["流程", "怎么走", "步骤", "怎么开始", "多久"],
    &["退", "退款", "不满意", "不行", "取消"],
    &["身份", "你是谁", "介绍", "背景", "资质"],
    &["痛点", "困难", "卡住", "问题", "焦虑", "麻烦"],
];

/// 把查询词按同义词组扩展开
pub fn expand_terms(terms: &std::collections::HashSet<String>) -> std::collections::HashSet<String> {
    let mut out = terms.clone();
    for group in SYNONYMS {
        let hit = group.iter().any(|w| {
            // 组内任一词被命中（作子串或 bigram 重叠）就算这组命中
            terms.iter().any(|t| w.contains(t.as_str()) || t.contains(*w))
        });
        if hit {
            for w in group.iter() {
                for t in tokenize(w) {
                    out.insert(t);
                }
            }
        }
    }
    out
}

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
    let base: HashSet<String> = tokenize(query).into_iter().collect();
    if base.is_empty() {
        return vec![];
    }
    // 同义词扩展：客户问「多少钱」也能找到「价格口径」
    let terms = expand_terms(&base);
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
/// 必须常驻注入的卡片（标题包含这些词的）：价格口径、拒绝清单
/// 原因：客户一问价格/一砍价，如果没检索到这两张，AI 就会含糊其辞或用错口径。
const ALWAYS_ON: &[&str] = &["价格", "拒绝清单"];

pub fn build_context_block(items: &[KbItem], query: &str, max_chars: usize) -> String {
    let mut hits = search_internal(items, query, 5);

    // 把「必带卡」插到最前面（已在 hits 里的不重复）
    let mut forced: Vec<KbHit> = Vec::new();
    for key in ALWAYS_ON {
        for it in items.iter().filter(|x| x.enabled && x.title.contains(key)) {
            if hits.iter().any(|h| h.id == it.id) || forced.iter().any(|h| h.id == it.id) { continue; }
            let snip: String = it.content.chars().take(500).collect();
            forced.push(KbHit { id: it.id.clone(), title: it.title.clone(), source: it.source.clone(), snippet: snip, score: 99.0 });
        }
    }
    forced.extend(hits);
    let hits = forced;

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

// ==================== 数字分身：9 类模板 + 语言指纹 ====================

/// 一键生成 9 张分身模板卡（已有同名卡则跳过，不覆盖）
#[tauri::command]
pub fn kb_seed_templates(state: tauri::State<'_, KbStore>) -> AppResult<Value> {
    let templates: &[(&str, &str, &str, &str)] = &[
        ("① 身份与定位", "know", "身份,定位,你是谁,背景,资质",
         "【怎么填】用自己的话写清楚：\n・我做这行几年了，之前是做什么的\n・我主要帮什么人解决什么问题\n・凭什么听我的（经历、方法论、结果）\n\n【示例】\n我做了 12 年企业顾问，服务过 200 多家中小公司。我不算命、不讲吉凶，只帮老板把局面看清楚：现在该进还是该守，往哪个方向使劲，需要先解决哪一件事。"),
        ("② 服务与交付", "know", "服务,交付,做什么,周期,形式",
         "【怎么填】\n・具体提供什么（咨询/陪跑/课程）\n・怎么进行（线上/线下、一次多久、几次）\n・交付什么（结论报告/行动清单/复盘）\n\n【示例】\n单次咨询 90 分钟，线上视频。开始前你把情况写给我，我提前看。\n咨询中我拆你的局面，最后给你 3 条能马上做的事。\n咨询后 3 天内可以再问一次细节。"),
        ("③ 价格与口径", "know", "价格,多少钱,费用,收费,报价,贵,优惠,打折",
         "【怎么填】\n・各档价格\n・怎么付款\n・能不能便宜（以及为什么不能）\n\n【示例】\n单次咨询 98 元，年度顾问 998 元（一年内不限次）。\n不议价，也不做活动。价格定在这儿，是因为我一年只接固定数量的客户，多了服务不过来。"),
        ("④ 案例库", "know", "案例,例子,效果,结果,证明,做过",
         "【怎么填】脱敏写 2-3 个：他遇到什么 → 本能想怎么做 → 我们怎么做 → 结果\n\n【示例】\n一个做建材的老板，三家店两家亏，第一反应是关店止损。\n聊完发现不是选址问题，是人效。砍掉两个冗余岗位，第二个月就回正。\n（脱敏：行业可换、数字可模糊）"),
        ("⑤ 常见问题", "know", "FAQ,常见问题,怎么,为什么,多久",
         "【怎么填】把客户问过你最多的 10-20 个问题，配上你的标准答案。\n每条一行，问题 → 答案。\n\n【示例】\n问：要准备什么？→ 把最近 3 个月的情况简单写一下，越具体越好。\n问：能保证效果吗？→ 不能。我只保证帮你把问题看清楚，做不做、怎么做你自己定。"),
        ("⑥ 判断标准", "believe", "判断,标准,建议,该不该,值不值",
         "【怎么填】你在什么情况下会建议客户做、什么情况下会劝他别做。\n\n【示例】\n能接的：他自己已经想清楚要解决问题，只需要有人帮他看清路径。\n劝退的：还在找救命稻草的、指望花钱就能翻盘的、不愿意说实话的。"),
        ("⑦ 反常识观点", "believe", "观点,看法,不一样,反常识",
         "【怎么填】你跟同行最不一样的地方，写 3-5 条。\n\n【示例】\n・多数公司不是缺机会，是缺敢不做的决断\n・现金流紧张时最该做的不是找钱，是找出漏点\n・战略不是定目标，是定不做什么"),
        ("⑧ 拒绝清单", "believe", "拒绝,不接,禁区,不做,不承诺",
         "【保留你已有的「沟通禁区」，并补上：】\n・不接什么单\n・不承诺什么\n・不碰什么话题\n\n【示例】\n不承诺效果、不保证收益、不谈吉凶命理、不贬低同行、不报价外折扣。"),
        ("⑨ 语言指纹", "speak", "语言,说话,风格,口头禅,语气",
         "【这张卡由「学习我说话」自动生成，也可以手写】\n\n【示例】\n・句子短，平均 12-18 字，很少超过 30 字\n・常用「你那边」「先说」「说白了」「就是」\n・喜欢用比喻：卡住、淤堵、盘活、气血\n・很少用「您好」「非常感谢」，不用「哈」\n・从不说：赋能、闭环、抓手、落地、共情"),
    ];

    let mut items = state.0.lock().unwrap();
    let mut added = 0;
    let now_s = chrono::Local::now().to_rfc3339();
    for (title, layer, tags, body) in templates {
        if items.iter().any(|x| x.title == *title) { continue; }
        let id = format!("kb-{}", uuid::Uuid::new_v4().simple());
        let content = (*body).to_string();
        items.push(KbItem {
            id,
            title: (*title).to_string(),
            size: content.chars().count(),
            content,
            source: "分身模板".into(),
            tags: tags.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            enabled: true,
            created_at: now_s.clone(),
            updated_at: now_s.clone(),
            expires_at: String::new(),
            layer: (*layer).to_string(),
        });
        added += 1;
    }
    save_to_disk(&items)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "total": items.len() }))
}

/// 分身完善度：9 类卡片的完成情况
#[tauri::command]
pub fn kb_profile_status(state: tauri::State<'_, KbStore>) -> AppResult<Value> {
    let items = state.0.lock().unwrap();
    let keys = ["身份与定位","服务与交付","价格与口径","案例库","常见问题","判断标准","反常识观点","拒绝清单","语言指纹"];
    let mut filled = 0;
    let mut list: Vec<Value> = Vec::new();
    for k in keys {
        let found = items.iter().find(|x| x.title.contains(k) && x.enabled);
        let ok = found.map(|x| {
            // 模板原文（含【怎么填】）不算填完
            let is_template = x.content.contains("【怎么填】") || x.content.contains("【示例】");
            x.size > 60 && !is_template
        }).unwrap_or(false);
        if ok { filled += 1; }
        list.push(serde_json::json!({
            "name": k,
            "filled": ok,
            "id": found.map(|x| x.id.clone()),
            "size": found.map(|x| x.size).unwrap_or(0),
        }));
    }
    // 过期卡片
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let stale: Vec<Value> = items.iter()
        .filter(|x| !x.expires_at.trim().is_empty() && x.expires_at.as_str() < today.as_str())
        .map(|x| serde_json::json!({ "id": x.id, "title": x.title, "expiresAt": x.expires_at }))
        .collect();

    Ok(serde_json::json!({
        "ok": true,
        "filled": filled,
        "total": keys.len(),
        "percent": filled * 100 / keys.len(),
        "items": list,
        "stale": stale,
    }))
}

// ==================== 语言指纹：从真实聊天学习"你说话" ====================

fn style_file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("style_samples.json")
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StyleSamples {
    /// 我自己发出去的消息（去重后最多 800 条）
    pub mine: Vec<String>,
    pub scanned_chats: Vec<String>,
    pub updated_at: String,
}

fn load_style() -> StyleSamples {
    std::fs::read_to_string(style_file())
        .ok()
        .and_then(|t| serde_json::from_str::<StyleSamples>(&t).ok())
        .unwrap_or_default()
}

fn save_style(s: &StyleSamples) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    std::fs::write(style_file(), serde_json::to_string_pretty(s)?)?;
    Ok(())
}

/// 列出当前对话的消息，供用户勾选「哪些是我发的」
/// 说明：微信 4.x 的 AX 树不提供消息方向，只能让用户挑（最准）
#[tauri::command]
pub async fn style_candidates(
    app: tauri::AppHandle,
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    let _ = app;
    let a = lock.0.clone();
    let cur = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&a, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let msgs = cur.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();

    let existing: Vec<String> = load_style().mine;
    let mut out: Vec<Value> = Vec::new();
    for m in msgs {
        let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        if kind != "text" { continue; }
        let t = m.get("text").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if t.chars().count() < 4 || t.starts_with('[') || t.starts_with("http") { continue; }
        if t.contains("撤回") || t.contains("加入了群聊") { continue; }
        out.push(serde_json::json!({
            "text": t,
            "already": existing.contains(&t),
        }));
    }

    Ok(serde_json::json!({
        "ok": true,
        "chatTitle": title,
        "messages": out,
        "totalSamples": existing.len(),
    }))
}

/// 把用户勾选的消息加入语言样本
#[tauri::command]
pub fn style_add_samples(texts: Vec<String>) -> AppResult<Value> {
    let mut st = load_style();
    let before = st.mine.len();
    for t in texts {
        let s2 = t.trim().to_string();
        if s2.chars().count() < 4 { continue; }
        if !st.mine.contains(&s2) { st.mine.push(s2); }
    }
    if st.mine.len() > 800 {
        let cut = st.mine.len() - 800;
        st.mine.drain(0..cut);
    }
    st.updated_at = chrono::Local::now().to_rfc3339();
    let added = st.mine.len() - before;
    save_style(&st)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "total": st.mine.len() }))
}

/// 手动粘贴一段自己写的文字，按句拆开当样本
#[tauri::command]
pub fn style_add_text(block: String) -> AppResult<Value> {
    let mut st = load_style();
    let before = st.mine.len();
    for part in block.split(|c| c == '\n' || c == '。' || c == '！' || c == '？') {
        let t = part.trim();
        if t.chars().count() >= 4 && !st.mine.contains(&t.to_string()) {
            st.mine.push(t.to_string());
        }
    }
    if st.mine.len() > 800 {
        let cut = st.mine.len() - 800;
        st.mine.drain(0..cut);
    }
    st.updated_at = chrono::Local::now().to_rfc3339();
    let added = st.mine.len() - before;
    save_style(&st)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "total": st.mine.len() }))
}

/// 用收集到的样本生成「语言指纹」卡片
#[tauri::command]
pub async fn style_build(
    app: tauri::AppHandle,
    state: tauri::State<'_, KbStore>,
) -> AppResult<Value> {
    use tauri::Manager;
    let st = load_style();
    if st.mine.len() < 8 {
        return Err(AppError::Message(format!(
            "样本太少（现在 {} 条，至少 8 条）。请在微信里多打开几个你常聊的对话，点几次「学习这个对话」。",
            st.mine.len()
        )));
    }

    // 统计事实
    let n = st.mine.len();
    let total_chars: usize = st.mine.iter().map(|m| m.chars().count()).sum();
    let avg_len = total_chars / n.max(1);
    let with_period = st.mine.iter().filter(|m| m.contains('。')).count() * 100 / n;
    let with_comma = st.mine.iter().filter(|m| m.contains('，')).count() * 100 / n;
    let with_question = st.mine.iter().filter(|m| m.contains('？') || m.contains('?')).count() * 100 / n;
    let with_excl = st.mine.iter().filter(|m| m.contains('！') || m.contains('!')).count() * 100 / n;
    let with_emoji = st.mine.iter().filter(|m| m.chars().any(|c| (c as u32) > 0x1F000)).count() * 100 / n;
    let short = st.mine.iter().filter(|m| m.chars().count() <= 12).count() * 100 / n;

    let sample: Vec<String> = st.mine.iter().rev().take(60).cloned().collect();

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();

    let system = "你是语言风格分析师。下面是一个人（老板）在微信里真实发出去的消息样本。\n\
        任务：写出这个人的「语言指纹」，用于让 AI 模仿他说话。\n\n\
        输出 6-10 条要点，每条一行，写清楚：\n\
        · 句子长度和节奏\n\
        · 高频用词、口头禅（要具体举例）\n\
        · 常用比喻或意象\n\
        · 标点习惯（爱不爱用句号、逗号、感叹号）\n\
        · 语气词（啊/呢/吧/呗 用不用，用得多不多）\n\
        · 称呼习惯\n\
        · 绝不说的话（书面语、客套话）\n\n\
        只输出要点，不要开场白，不要总结。每条以「・」开头。";

    let stat_line = format!(
        "样本 {} 条，平均每句 {} 字，短句(≤12字)占 {}%，\n用句号 {}%，用逗号 {}%，用问号 {}%，用感叹号 {}%，用表情 {}%。",
        n, avg_len, short, with_period, with_comma, with_question, with_excl, with_emoji
    );

    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system.to_string()),
        crate::llm::LlmMessage::user(format!(
            "【统计】\n{stat_line}\n\n【真实消息样本】\n{}",
            sample.join("\n")
        )),
    ], None).await?;

    let profile = outcome.content.trim().to_string();

    // 写入/更新「语言指纹」卡
    let mut items = state.0.lock().unwrap();
    let now_s = chrono::Local::now().to_rfc3339();
    let content = format!("{}\n\n（基于 {} 条真实消息自动学习，{}）", profile, n, now_s.split('T').next().unwrap_or(""));
    if let Some(card) = items.iter_mut().find(|x| x.title.contains("语言指纹")) {
        card.content = content.clone();
        card.size = content.chars().count();
        card.updated_at = now_s;
        card.enabled = true;
    } else {
        let id = format!("kb-{}", uuid::Uuid::new_v4().simple());
        items.push(KbItem {
            id,
            title: "⑨ 语言指纹".into(),
            size: content.chars().count(),
            content,
            source: "自动学习".into(),
            tags: vec!["语言".into(), "说话".into(), "风格".into()],
            enabled: true,
            created_at: now_s.clone(),
            updated_at: now_s.clone(),
            expires_at: String::new(),
            layer: "speak".into(),
        });
    }
    save_to_disk(&items)?;

    Ok(serde_json::json!({
        "ok": true,
        "profile": profile,
        "samples": n,
        "avgLen": avg_len,
        "stats": {
            "short": short, "period": with_period, "comma": with_comma,
            "question": with_question, "excl": with_excl, "emoji": with_emoji
        }
    }))
}

/// 语言样本状态
#[tauri::command]
pub fn style_status() -> AppResult<Value> {
    let st = load_style();
    Ok(serde_json::json!({
        "ok": true,
        "samples": st.mine.len(),
        "chats": st.scanned_chats.len(),
        "updatedAt": st.updated_at,
    }))
}


/// 一键写入「AI 搭建师 · 中小企业服务」版分身内容（可反复执行，会覆盖同名卡）
#[tauri::command]
pub fn kb_fill_preset(state: tauri::State<'_, KbStore>) -> AppResult<Value> {
    let cards: &[(&str, &str, &str, &str)] = &[
        ("① 身份与定位", "know", "身份,定位,你是谁,背景,资质,AI搭建师",
         "我是 AI 搭建师，专门帮中小企业把 AI 真正用起来。\n\n不是卖工具的。工具谁都能买，难的是买了用不上、没人用、用两天就扔那儿。\n我做的事：看你的业务，把 AI 搭成能干活的样子——客服能回话、内容能产出、资料能查、流程能走。\n\n我自己搭过并每天在用的：\n・微信智能客服：读客户对话、生成回复、人点一下就发出去\n・内容工厂：选题 → 文案 → 出片 → 发布，一条流水线\n・企业知识库：把你脑子里的经验，变成 AI 能调用的东西\n\n凭什么听我的：这些不是纸上谈兵，是我自己每天在用的工具。\n我知道哪里会卡、哪里会翻车、哪个功能看起来高级其实白花钱。\n我不卖概念，只交能跑起来的东西。"),
        ("② 服务与交付", "know", "服务,交付,做什么,周期,形式,陪跑,一对一",
         "两种方式，按你的情况选：\n\n【一对一】99 元 / 次\n一次深入，解决一个具体问题。你把现在的情况说清楚，我当场给方案和操作步骤。\n适合：卡在一个点上、想先试试水、不想一次投太多。\n\n【陪跑】998 元 / 期\n一段时间我跟着你做，边做边教。从选场景、搭工具、调到能用，一步步带着走。\n适合：想系统上一个台阶、不想自己踩坑浪费时间。\n\n交付什么（两种都有）：\n・能跑起来的智能体 / 工作流，不是 PPT\n・操作手册，你或员工能照着做\n・教到你自己会改，下次不用再找我\n\n不交付什么：\n・不做给你一套发展战略那种报告\n・不做帮你全自动赚钱那种承诺\n・交完就走，不搞续费捆绑"),
        ("③ 价格与口径", "know", "价格,多少钱,费用,收费,报价,价钱,贵,优惠,打折,付款",
         "一对一：99 元 / 次\n陪跑：998 元 / 期\n\n为什么这个价：\n・我一年只接固定数量的客户，多了就服务不过来\n・价格定在这儿，是为了每次都有足够时间认真给你做\n・没有隐藏费用，谈好多少就是多少\n\n为什么不议价、不做活动：\n・降价意味着要么减少时间、要么多接人，两个我都不愿意\n・我的价格已经是最低档，再低就只能糊弄，那不如不做\n\n怎么付：确认要做之前一次性付清。\n开始前改变主意可以退；开始后按已做的部分结算，不拖。"),
        ("④ 案例库", "know", "案例,例子,效果,结果,证明,做过",
         "（以下是我自己实战过的；你问的时候我会挑最像你情况的讲）\n\n案例一｜微信回不过来\n谁：做建材的老板，微信一天两三百条，晚上十一点还在回客户\n他本能想做的：招个助理\n实际怎么做的：没招人，先搭了个微信回复助手——读当前对话、出三条候选、他点一下就发\n结果：晚上不用回消息了，客户回复从几小时后变成几分钟内\n\n案例二｜想做内容但没时间\n谁：做企业服务的老板，知道要发抖音，但没空写文案\n他本能想做的：招个运营\n实际怎么做的：内容工厂——从客户真实提问里提选题，自动出 4 段口播稿，再出片\n结果：一天能出 3-5 条，他自己只负责看一眼和发\n\n案例三｜知识全在老板脑子里\n谁：带团队的老板，员工问什么都要问他\n实际怎么做的：把他的经验整理成知识库，配上话术规则\n结果：新人也能答得八九不离十，他只处理真正难的\n\n（如果你要我讲跟你同行业的，直接说行业，我挑最接近的说）"),
        ("⑤ 常见问题", "know", "FAQ,常见问题,怎么,为什么,多久,能保证,效果",
         "问：我什么都不懂，能做吗？\n答：能。我做的就是你不懂也能用起来。你要做的是把业务说清楚，技术我来。\n\n问：要花多少时间？\n答：一对一 1 次约 1 小时。陪跑看你想做到什么程度，一般 2-4 周能跑起来。\n\n问：能保证效果吗？\n答：不保证。我只保证帮你把问题看清楚、把工具搭到能用。\n能不能见效，还看你愿不愿意按步骤做。\n\n问：我自己有 ChatGPT / DeepSeek，为什么还要找你？\n答：工具你有，但怎么把它接到你的业务上是另一件事。\n我用同样的工具，能让它读你的客户对话、按你的价格口径说话、发到微信里。\n\n问：会不会很难维护？\n答：我会教到你自己会改。改个话术、换个提示词，你自己动手就行。\n\n问：数据安全吗？\n答：数据都在你自己电脑上，不上传我的服务器。模型走你自己的 Key。\n\n问：适合什么规模的公司？\n答：3-200 人的中小企业最合适。太大了要定制开发，太小了先把流程跑顺更值。"),
        ("⑥ 判断标准", "believe", "判断,标准,建议,该不该,值不值,适合",
         "我建议你做的：\n・你已经知道自己哪件事最耗时间，只是不知道怎么让 AI 接过去\n・你愿意花 1-2 周按步骤做，不是想一键搞定\n・你有具体场景：客户咨询、内容产出、资料查询、报价、回访\n・你接受先做一个点、跑通了再扩\n\n我会劝你先别做的：\n・你还在找能自动赚钱的东西——AI 不是印钞机\n・你连自己最痛的那件事都说不清楚\n・你想一次性把所有流程都 AI 化\n・你只是想买套工具放着，不打算改工作方式\n・你指望 AI 替你承担决策责任\n\n我会直接说的话：\n如果只是图新鲜，别花这钱。等你有一件具体的事卡在那儿，再来找我，那时候才值。"),
        ("⑦ 反常识观点", "believe", "观点,看法,不一样,反常识",
         "我几个跟大多数人不一致的看法：\n\n・中小企业不需要 AI 战略，需要先把一条具体流程修好。\n　战略是等你有 20 个人以上才用的词。\n\n・买工具不等于会用。\n　八成冤枉钱花在买了没人用，不是买错了。\n\n・先做减法，不是加功能。\n　不是给你加十个 AI 功能，是砍掉你最耗时间的那一件事。\n\n・AI 的第一个价值不是降本，是让你腾出时间。\n　时间才是老板最缺的东西，钱不是。\n\n・能用起来的方案都很土。\n　真正管用的往往就是读对话、出三条、你点一下，不炫。"),
        ("⑧ 拒绝清单", "believe", "拒绝,不接,禁区,不做,不承诺,不能说",
         "不做的：\n・不做我做不到的事——能做的说能做，不能做的当场告诉你\n・不承诺具体收益数字\n・不接给我做个全自动赚钱系统——不存在这个东西\n・不接没有具体业务场景的需求——说不清场景就做不成\n・不承诺平台不会被封——自动化都有风险，我会提前讲清楚\n\n不说的：\n・不贩焦虑（再不拥抱 AI 就被淘汰这种话）\n・不贬低同行\n・不谈玄学、不改命理、不讲吉凶\n・不用赋能、闭环、抓手这类词\n\n最后一条：如果你只想让我出一份报告，别找我。我只交付能跑的东西。"),
    ];

    let mut items = state.0.lock().unwrap();
    let now_s = chrono::Local::now().to_rfc3339();
    let mut added = 0usize;
    let mut updated = 0usize;
    for (title, layer, tags, body) in cards {
        let content = (*body).to_string();
        let size = content.chars().count();
        let key = title.chars().skip(2).collect::<String>();
        let key = key.trim().to_string();
        if let Some(card) = items.iter_mut().find(|x| x.title.contains(&key)) {
            card.content = content;
            card.size = size;
            card.updated_at = now_s.clone();
            card.enabled = true;
            if card.layer.is_empty() { card.layer = (*layer).to_string(); }
            updated += 1;
        } else {
            items.push(KbItem {
                id: format!("kb-{}", uuid::Uuid::new_v4().simple()),
                title: (*title).to_string(),
                size,
                content,
                source: "分身预置".into(),
                tags: tags.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
                enabled: true,
                created_at: now_s.clone(),
                updated_at: now_s.clone(),
                expires_at: String::new(),
                layer: (*layer).to_string(),
            });
            added += 1;
        }
    }
    save_to_disk(&items)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "updated": updated, "total": items.len() }))
}
