//! 情报中心：热榜聚合 + 网页正文 + 对标账号 + GitHub Trending（纯公开接口，免 key）
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedEntry {
    pub title: String,
    pub url: String,
    /// 热度值/星数/阅读数（展示用字符串）
    pub metric: String,
    /// 摘要（web_read 时才有）
    pub extra: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedResult {
    pub source: String,
    pub updated_at: String,
    pub entries: Vec<FeedEntry>,
    pub error: String,
}

/// 缓存：避免频繁抓取（10 分钟有效）
pub struct IntelCache(pub Mutex<HashMap<String, (std::time::Instant, FeedResult)>>);

fn cache_get(cache: &IntelCache, key: &str) -> Option<FeedResult> {
    let map = cache.0.lock().unwrap();
    map.get(key)
        .filter(|(t, _)| t.elapsed() < Duration::from_secs(600))
        .map(|(_, r)| r.clone())
}

fn cache_put(cache: &IntelCache, key: &str, r: FeedResult) {
    let mut map = cache.0.lock().unwrap();
    map.insert(key.to_string(), (std::time::Instant::now(), r));
}

async fn http_get(url: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent(UA)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(url)
        .header("Accept", "application/json, text/plain, */*")
        .send()
        .await
        .map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取失败: {e}"))?;
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    Ok(text)
}

/* ---------------- 1. 热榜聚合 ---------------- */

async fn fetch_weibo() -> FeedResult {
    let mut r = FeedResult { source: "微博热搜".into(), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    match http_get("https://weibo.com/ajax/side/hotSearch").await {
        Ok(txt) => {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(list) = v["data"]["realtime"].as_array() {
                    for item in list.iter().take(30) {
                        let word = item["word"].as_str().unwrap_or("").to_string();
                        if word.is_empty() {
                            continue;
                        }
                        let hot = item["raw_hot"].as_u64().unwrap_or(0);
                        r.entries.push(FeedEntry {
                            url: {
                                let q = urlencoding_lite(&word);
                                format!("https://s.weibo.com/weibo?q=%23{q}%23")
                            },
                            title: word,
                            metric: format!("🔥{hot}"),
                            extra: item["note"].as_str().unwrap_or("").to_string(),
                        });
                    }
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

async fn fetch_zhihu() -> FeedResult {
    let mut r = FeedResult { source: "知乎热榜".into(), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    match http_get("https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30").await {
        Ok(txt) => {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(list) = v["data"].as_array() {
                    for item in list.iter().take(30) {
                        let target = &item["target"];
                        let title = target["title"].as_str().unwrap_or("").to_string();
                        if title.is_empty() {
                            continue;
                        }
                        r.entries.push(FeedEntry {
                            title,
                            url: target["url"].as_str().unwrap_or_default().replace("api.zhihu.com/questions", "www.zhihu.com/questions"),
                            metric: format!("🔥{}", item["detail_text"].as_str().unwrap_or("")),
                            extra: target["excerpt"].as_str().unwrap_or("").chars().take(80).collect(),
                        });
                    }
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

async fn fetch_toutiao() -> FeedResult {
    let mut r = FeedResult { source: "头条热榜".into(), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    match http_get("https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc").await {
        Ok(txt) => {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(list) = v["data"].as_array() {
                    for item in list.iter().take(30) {
                        let title = item["Title"].as_str().unwrap_or("").to_string();
                        if title.is_empty() {
                            continue;
                        }
                        r.entries.push(FeedEntry {
                            title,
                            url: item["Url"].as_str().unwrap_or_default().to_string(),
                            metric: format!("🔥{}", item["HotValue"].as_u64().unwrap_or(0)),
                            extra: String::new(),
                        });
                    }
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

async fn fetch_baidu() -> FeedResult {
    let mut r = FeedResult { source: "百度热点".into(), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    match http_get("https://top.baidu.com/api/board?platform=wise&tab=realtime").await {
        Ok(txt) => {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(cards) = v["data"]["cards"].as_array() {
                    for card in cards {
                        if let Some(list) = card["content"].as_array() {
                            for item in list.iter().take(30) {
                                let title = item["word"].as_str().unwrap_or("").to_string();
                                if title.is_empty() {
                                    continue;
                                }
                                r.entries.push(FeedEntry {
                                    title,
                                    url: item["url"].as_str().unwrap_or_default().to_string(),
                                    metric: format!("🔥{}", item["hotScore"].as_u64().unwrap_or(0)),
                                    extra: item["desc"].as_str().unwrap_or("").chars().take(80).collect(),
                                });
                            }
                        }
                    }
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

/// GitHub 关键词搜索（订阅用：按近 N 天创建/更新，匹配关键词，star 排序）
pub async fn gh_keyword_search(keywords: &str, since: &str, min_stars: u64) -> FeedResult {
    let mut r = FeedResult { source: format!("GitHub 订阅：{keywords}"), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    let date = match since {
        "monthly" => (chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d"),
        "quarter" => (chrono::Local::now() - chrono::Duration::days(90)).format("%Y-%m-%d"),
        _ => (chrono::Local::now() - chrono::Duration::days(7)).format("%Y-%m-%d"),
    };
    let kw = keywords.split(&[',', '，', ' '][..]).map(str::trim).filter(|k| !k.is_empty()).collect::<Vec<_>>().join("+");
    let url = format!(
        "https://api.github.com/search/repositories?q={}+created:>+{}+stars:>{}&sort=stars&order=desc&per_page=20",
        kw, date, min_stars
    );
    match http_get(&url).await {
        Ok(txt) => {
            #[derive(Deserialize)]
            struct GhSearch { items: Vec<GhRepo> }
            #[derive(Deserialize)]
            struct GhRepo {
                full_name: String,
                html_url: String,
                description: Option<String>,
                stargazers_count: u64,
                language: Option<String>,
                created_at: Option<String>,
                topics: Option<Vec<String>>,
            }
            if let Ok(v) = serde_json::from_str::<GhSearch>(&txt) {
                for repo in v.items {
                    r.entries.push(FeedEntry {
                        title: repo.full_name,
                        url: repo.html_url,
                        metric: format!("⭐{}", repo.stargazers_count),
                        extra: format!(
                            "{}{}{}",
                            repo.language.clone().unwrap_or_default(),
                            if repo.created_at.is_some() { format!(" · 创建于 {}", repo.created_at.unwrap().get(..10).unwrap_or("")) } else { String::new() },
                            repo.topics.map(|t| if t.is_empty() { String::new() } else { format!(" · #{}", t.join(" #")) }).unwrap_or_default(),
                        )
                        .chars()
                        .take(200)
                        .collect(),
                    });
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

/// 订阅项
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GhSubscription {
    pub id: String,
    pub name: String,
    /// 空格/逗号分隔的关键词
    pub keywords: String,
    /// weekly | monthly | quarter
    pub since: String,
    pub min_stars: u64,
    /// enabled | disabled
    pub status: String,
    /// 最近一次结果摘要（时间 + top3）
    pub last_digest: String,
    pub last_run_at: String,
    pub created_at: String,
}

pub struct GhSubStore(pub Mutex<Vec<GhSubscription>>);

fn subs_file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("gh_subscriptions.json")
}

pub fn load_subs() -> Vec<GhSubscription> {
    std::fs::read_to_string(subs_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_subs(items: &[GhSubscription]) -> AppResult<()> {
    std::fs::create_dir_all(crate::paths::app_data_dir())?;
    std::fs::write(subs_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

#[tauri::command]
pub fn gh_sub_list(state: State<'_, GhSubStore>) -> AppResult<Vec<GhSubscription>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn gh_sub_save(state: State<'_, GhSubStore>, item: GhSubscription) -> AppResult<GhSubscription> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    if item.id.is_empty() {
        item.id = format!("ghs-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = chrono::Local::now().to_rfc3339();
    }
    if item.since.is_empty() { item.since = "weekly".into(); }
    if item.status.is_empty() { item.status = "enabled".into(); }
    if let Some(pos) = items.iter().position(|x| x.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.push(item.clone());
    }
    save_subs(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn gh_sub_delete(state: State<'_, GhSubStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|x| x.id != id);
    save_subs(&items)?;
    Ok(())
}

/// 手动跑一次订阅：抓取 + 更新摘要 + 可存知识库
#[tauri::command]
pub async fn gh_sub_check(state: State<'_, GhSubStore>, id: String, into_kb: Option<bool>) -> AppResult<FeedResult> {
    let sub = {
        let items = state.0.lock().unwrap();
        items.iter().find(|x| x.id == id).cloned()
    };
    let Some(sub) = sub else {
        return Err(crate::error::AppError::Message("订阅不存在".into()));
    };
    let r = gh_keyword_search(&sub.keywords, &sub.since, sub.min_stars).await;
    // 更新摘要
    {
        let mut items = state.0.lock().unwrap();
        if let Some(x) = items.iter_mut().find(|x| x.id == id) {
            x.last_run_at = chrono::Local::now().to_rfc3339();
            if r.entries.is_empty() {
                x.last_digest = format!("⚠ {}", r.error);
            } else {
                let top3: Vec<String> = r.entries.iter().take(3).map(|e| format!("{} {}", e.title, e.metric)).collect();
                x.last_digest = format!("{} 条 · {}", r.entries.len(), top3.join(" / "));
            }
        }
        let snapshot = items.clone();
        let _ = save_subs(&snapshot);
    }
    // 存知识库
    if into_kb.unwrap_or(false) && !r.entries.is_empty() {
        let text = r.entries.iter().map(|e| format!("{} {} — {}", e.title, e.metric, e.extra)).collect::<Vec<_>>().join("\n");
        let item = crate::kb::KbItem {
            id: String::new(),
            title: format!("GitHub 订阅：{}", sub.name),
            content: format!("关键词「{}」近 {} 新兴热门项目（{}）：\n\n{}", sub.keywords, match sub.since.as_str() { "monthly" => "30 天", "quarter" => "90 天", _ => "7 天" }, chrono::Local::now().format("%Y-%m-%d"), text),
            source: format!("GitHub 订阅：{}", sub.name),
            tags: vec!["github".into(), "情报".into()],
            enabled: true,
            ..Default::default()
        };
        let _ = crate::kb::kb_save_inner(&item);
    }
    Ok(r)
}

/// 极简 URL 编码（中文→%XX）
fn urlencoding_lite(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b"-_." .contains(b) {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/* ---------------- 2. GitHub Trending ---------------- */

async fn fetch_github(lang: &str, since: &str) -> FeedResult {
    let mut r = FeedResult { source: "GitHub Trending".into(), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    // GitHub Search API：按 star 数排序的近期热门仓库（免 key，60 次/时）
    let date = match since {
        "weekly" => (chrono::Local::now() - chrono::Duration::days(7)).format("%Y-%m-%d"),
        "monthly" => (chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d"),
        _ => (chrono::Local::now() - chrono::Duration::days(1)).format("%Y-%m-%d"),
    };
    let lang_q = if lang.is_empty() { String::new() } else { format!("language:{}+", lang) };
    let url = format!(
        "https://api.github.com/search/repositories?q=created:>{}+{}&sort=stars&order=desc&per_page=25",
        date, lang_q
    );
    match http_get(&url).await {
        Ok(txt) => {
            #[derive(Deserialize)]
            struct GhSearch {
                items: Vec<GhRepo>,
            }
            #[derive(Deserialize)]
            struct GhRepo {
                full_name: String,
                html_url: String,
                description: Option<String>,
                stargazers_count: u64,
                language: Option<String>,
            }
            if let Ok(v) = serde_json::from_str::<GhSearch>(&txt) {
                for repo in v.items {
                    r.entries.push(FeedEntry {
                        title: repo.full_name,
                        url: repo.html_url,
                        metric: format!("⭐{}", repo.stargazers_count),
                        extra: format!(
                            "{}{}",
                            repo.language.unwrap_or_default(),
                            if repo.description.is_some() { format!(" · {}", repo.description.unwrap()) } else { String::new() }
                        )
                        .chars()
                        .take(160)
                        .collect(),
                    });
                }
            }
        }
        Err(e) => r.error = e,
    }
    r
}

/* ---------------- 3. 网页正文 ---------------- */

/// 剥 HTML 标签 → 纯文本（够用的快译版；去 script/style/nav）
fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut skip_tags = ["script", "style", "noscript", "nav", "footer", "header", "aside"];
    let mut tag_stack: Vec<String> = vec![];
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some(end) = html[i..].find('>') {
                let tag_raw = &html[i + 1..i + end];
                let tag_clean = tag_raw.trim().to_lowercase();
                let is_close = tag_clean.starts_with('/');
                let tag_name: String = tag_clean
                    .trim_start_matches('/')
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric())
                    .collect();
                let is_skip = skip_tags.contains(&tag_name.as_str());
                let is_block = ["p", "div", "br", "h1", "h2", "h3", "h4", "li", "tr", "section", "article"].contains(&tag_name.as_str());
                if is_skip {
                    if is_close {
                        tag_stack.retain(|t| t != &tag_name);
                    } else if !tag_raw.ends_with('/') {
                        tag_stack.push(tag_name);
                    }
                }
                if is_block {
                    out.push('\n');
                }
                i += end + 1;
                continue;
            }
        }
        let ch_len = utf8_len(bytes[i]);
        let seg = &html[i..(i + ch_len).min(html.len())];
        if tag_stack.is_empty() {
            // HTML 实体
            if seg == "&" && html[i..].starts_with("&amp;") {
                out.push('&');
                i += 5;
                continue;
            }
            if seg == "<" && html[i..].starts_with("&lt;") {
                out.push('<');
                i += 4;
                continue;
            }
            if seg == ">" && html[i..].starts_with("&gt;") {
                out.push('>');
                i += 4;
                continue;
            }
            out.push_str(seg);
        }
        i += ch_len;
    }
    // 压缩空白
    let mut compact = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        let t = line.trim();
        if t.is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        compact.push_str(t);
        compact.push('\n');
    }
    compact
}

fn utf8_len(b: u8) -> usize {
    match b {
        0x00..=0x7F => 1,
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        _ => 4,
    }
}

async fn fetch_page_text(url: &str, max_chars: usize) -> Result<String, String> {
    let html = http_get(url).await?;
    let text = html_to_text(&html);
    Ok(text.chars().take(max_chars).collect())
}

/* ---------------- 4. 对标账号 ---------------- */

/// 对标账号注册表（本地 accounts.json：平台 + 名称/ID + 首页 URL）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WatchAccount {
    pub id: String,
    pub name: String,
    /// toutiao | gzh | weibo | zhihu | custom
    pub platform: String,
    /// 主页/文章列表页 URL
    pub url: String,
    pub note: String,
    pub added_at: String,
}

pub struct AccountStore(pub Mutex<Vec<WatchAccount>>);

fn accounts_file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("accounts.json")
}

pub fn load_accounts() -> Vec<WatchAccount> {
    std::fs::read_to_string(accounts_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_accounts(items: &[WatchAccount]) -> AppResult<()> {
    std::fs::create_dir_all(crate::paths::app_data_dir())?;
    std::fs::write(accounts_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

#[tauri::command]
pub fn account_list(state: State<'_, AccountStore>) -> AppResult<Vec<WatchAccount>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn account_save(state: State<'_, AccountStore>, item: WatchAccount) -> AppResult<WatchAccount> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    if item.id.is_empty() {
        item.id = format!("acc-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.added_at = chrono::Local::now().to_rfc3339();
    }
    if let Some(pos) = items.iter().position(|x| x.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.push(item.clone());
    }
    save_accounts(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn account_delete(state: State<'_, AccountStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|x| x.id != id);
    save_accounts(&items)?;
    Ok(())
}

/// 采集对标账号主页：抓正文 → 抽取文章标题行（启发式：含标题特征的行）
#[tauri::command]
pub async fn account_fetch(app: tauri::AppHandle, state: State<'_, AccountStore>, id: String) -> AppResult<FeedResult> {
    let acc = {
        let items = state.0.lock().unwrap();
        items.iter().find(|x| x.id == id).cloned()
    };
    let Some(acc) = acc else {
        return Err(crate::error::AppError::Message("账号不存在".into()));
    };
    let mut r = FeedResult { source: format!("对标：{}", acc.name), updated_at: chrono::Local::now().to_rfc3339(), ..Default::default() };
    match fetch_page_text(&acc.url, 20000).await {
        Ok(text) => {
            // 启发式抽标题：非空行、长度 8-60、不含"登录/首页/关于"等导航词
            let nav_words = ["登录", "注册", "首页", "关于我们", "联系", "下载", "客户端", "版权", "备案", "导航", "搜索", "评论", "赞", "分享", "关注", "粉丝"];
            for line in text.lines() {
                let t = line.trim();
                let n = t.chars().count();
                if n < 8 || n > 64 {
                    continue;
                }
                if nav_words.iter().any(|w| t.contains(w)) {
                    continue;
                }
                if r.entries.iter().any(|e| e.title == t) {
                    continue;
                }
                r.entries.push(FeedEntry {
                    title: t.to_string(),
                    url: acc.url.clone(),
                    metric: String::new(),
                    extra: String::new(),
                });
                if r.entries.len() >= 30 {
                    break;
                }
            }
            if r.entries.is_empty() {
                r.error = "未提取到文章标题（该页面可能是动态渲染）——建议在浏览器打开确认后换文章列表页 URL".into();
            }
        }
        Err(e) => r.error = format!("抓取失败：{e}"),
    }
    let _ = app;
    Ok(r)
}

/* ---------------- Tauri 命令 ---------------- */

/// 供智能体工具的公开包装
pub async fn fetch_github_pub(lang: &str, since: &str) -> FeedResult {
    fetch_github(lang, since).await
}

/// 供智能体工具的账号主页抓取（返回纯文本）
pub async fn account_fetch_sync(url: &str) -> String {
    fetch_page_text(url, 6000).await.unwrap_or_else(|e| format!("（抓取失败：{e}）"))
}

#[tauri::command]
pub async fn intel_hot(state: State<'_, IntelCache>, sources: Option<Vec<String>>) -> AppResult<Vec<FeedResult>> {
    let srcs = sources.unwrap_or_else(|| vec!["weibo".into(), "zhihu".into(), "toutiao".into(), "baidu".into()]);
    let mut out = Vec::new();
    for s in srcs {
        let key = format!("hot:{s}");
        if let Some(c) = cache_get(&state, &key) {
            out.push(c);
            continue;
        }
        let r = match s.as_str() {
            "weibo" => fetch_weibo().await,
            "zhihu" => fetch_zhihu().await,
            "toutiao" => fetch_toutiao().await,
            "baidu" => fetch_baidu().await,
            _ => continue,
        };
        cache_put(&state, &key, r.clone());
        out.push(r);
    }
    Ok(out)
}

#[tauri::command]
pub async fn intel_github(state: State<'_, IntelCache>, lang: Option<String>, since: Option<String>) -> AppResult<FeedResult> {
    let lang = lang.unwrap_or_default();
    let since = since.unwrap_or_else(|| "weekly".into());
    let key = format!("gh:{lang}:{since}");
    if let Some(c) = cache_get(&state, &key) {
        return Ok(c);
    }
    let r = fetch_github(&lang, &since).await;
    cache_put(&state, &key, r.clone());
    Ok(r)
}

#[tauri::command]
pub async fn intel_web_read(url: String, max_chars: Option<usize>) -> AppResult<String> {
    fetch_page_text(&url, max_chars.unwrap_or(8000))
        .await
        .map_err(crate::error::AppError::Message)
}

/// 智能体情报简报：热榜 + GitHub 一站式（供工具与定时任务直接用）
pub async fn intel_brief(topics: Option<Vec<String>>, gh_lang: Option<String>) -> String {
    let mut parts = Vec::new();
    if !topics.as_ref().map(|t| t.is_empty()).unwrap_or(false) {
        let sources = topics.clone().unwrap_or_default();
        if let Ok(hots) = intel_hot_sync(&sources).await {
            for h in hots {
                if h.entries.is_empty() {
                    continue;
                }
                let lines: Vec<String> = h
                    .entries
                    .iter()
                    .take(15)
                    .enumerate()
                    .map(|(i, e)| format!("{}. {} {}", i + 1, e.title, e.metric))
                    .collect();
                parts.push(format!("【{}】\n{}", h.source, lines.join("\n")));
            }
        }
    }
    {
        let gh = fetch_github(gh_lang.as_deref().unwrap_or(""), "weekly").await;
        if !gh.entries.is_empty() {
            let lines: Vec<String> = gh
                .entries
                .iter()
                .take(10)
                .enumerate()
                .map(|(i, e)| format!("{}. {} {} — {}", i + 1, e.title, e.metric, e.extra))
                .collect();
            parts.push(format!("【GitHub 本周热门】\n{}", lines.join("\n")));
        }
    }
    parts.join("\n\n")
}

/// 无缓存的同步聚合（intel_hot 的内部便捷版）
async fn intel_hot_sync(sources: &[String]) -> Result<Vec<FeedResult>, String> {
    let mut out = Vec::new();
    for s in sources {
        let r = match s.as_str() {
            "weibo" => fetch_weibo().await,
            "zhihu" => fetch_zhihu().await,
            "toutiao" => fetch_toutiao().await,
            "baidu" => fetch_baidu().await,
            _ => continue,
        };
        out.push(r);
    }
    Ok(out)
}
