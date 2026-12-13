//! 异议库：把客户真实刁难问题和已验证的标准答案攒起来
//!
//! 和知识库的区别：
//! - 知识库 = 产品事实（价格、服务、流程）
//! - 异议库 = 应对策略（客户说什么，我们怎么回）
//!
//! 检索命中后注入到客服提示词里，AI 会优先参考"上次这种问题是怎么回的"。

use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Objection {
    pub id: String,
    /// 客户的话（刁难/质疑）
    pub question: String,
    /// 我们验证过有效的回复
    pub answer: String,
    /// 分类：价格/信任/效果/时机/对比/其他
    pub category: String,
    /// 命中次数（实际用过几次）
    pub hits: u32,
    pub created_at: String,
}

pub struct ObjectionStore(pub Mutex<Vec<Objection>>);

impl Default for ObjectionStore {
    fn default() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}

fn store_file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("objections.json")
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn load_all() -> Vec<Objection> {
    std::fs::read_to_string(store_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_all(items: &[Objection]) -> AppResult<()> {
    std::fs::create_dir_all(crate::paths::app_data_dir())?;
    std::fs::write(store_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

/// 预置几条最常见的异议（用户可自行增删改）
fn builtin_objections() -> Vec<Objection> {
    let mk = |q: &str, a: &str, cat: &str| Objection {
        id: format!("obj-{}", uuid::Uuid::new_v4().simple()),
        question: q.into(),
        answer: a.into(),
        category: cat.into(),
        hits: 0,
        created_at: now(),
    };
    vec![
        mk(
            "太贵了 / 有点贵 / 能不能便宜点",
            "998 是一整年，摊下来一天 2.7 块。您先花 9.9 听听框架，觉得对得上再聊，不为推销花钱。",
            "价格",
        ),
        mk(
            "我再想想 / 考虑一下",
            "行。您先想想，您现在是缺方法，还是缺决心？这俩对应的东西不一样。",
            "时机",
        ),
        mk(
            "你们这个是不是算命 / 玄学 / 迷信",
            "不是。我们是把一件事拆成时间、资源、大势几个维度来看，帮您自己看清局面。不做预测，判断还是您自己下。",
            "信任",
        ),
        mk(
            "能保证效果吗 / 包有效果吗",
            "不承诺结果。给您的是拆问题的框架和路径，具体怎么走、走不走得通，得看您的实际情况。",
            "效果",
        ),
        mk(
            "别家比你们便宜",
            "可能有。我们这边主要是把您自己的局拆清楚，不太一样。您要不先看看 9.9 的内容？",
            "对比",
        ),
        mk(
            "你是干嘛的 / 你们靠谱吗",
            "我做东方决策思维这块，主要帮中小老板拆解决策问题。您有什么具体卡住的事，可以说说看。",
            "信任",
        ),
    ]
}

#[tauri::command]
pub fn objection_list(state: State<'_, ObjectionStore>) -> AppResult<Vec<Objection>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn objection_save(state: State<'_, ObjectionStore>, item: Objection) -> AppResult<Vec<Objection>> {
    let mut items = state.0.lock().unwrap();
    if item.question.trim().is_empty() {
        return Err(crate::error::AppError::Message("客户的话不能为空".into()));
    }
    let mut it = item;
    if it.id.trim().is_empty() {
        it.id = format!("obj-{}", uuid::Uuid::new_v4().simple());
        it.created_at = now();
        it.hits = 0;
    }
    if let Some(pos) = items.iter().position(|x| x.id == it.id) {
        items[pos] = it;
    } else {
        items.insert(0, it);
    }
    save_all(&items)?;
    Ok(items.clone())
}

#[tauri::command]
pub fn objection_delete(state: State<'_, ObjectionStore>, id: String) -> AppResult<Vec<Objection>> {
    let mut items = state.0.lock().unwrap();
    items.retain(|x| x.id != id);
    save_all(&items)?;
    Ok(items.clone())
}

/// 启动时加载并播种
pub fn load_and_seed() -> Vec<Objection> {
    let mut items = load_all();
    if items.is_empty() {
        items = builtin_objections();
        let _ = save_all(&items);
    }
    items
}

/// 给客服提示词用的检索：找到与客户这句话最像的异议
/// 注意：这里用简单的中文二元组重叠度，够用且无需外部依赖
pub fn match_objections(items: &[Objection], query: &str, top_k: usize) -> Vec<(i64, String, String)> {
    let q = strip_stop_phrases(&query.chars().filter(|c| !c.is_whitespace()).collect::<String>());
    if q.chars().count() < 2 { return vec![]; }
    let q_bigrams = bigrams(&q);

    let mut scored: Vec<(i64, String, String)> = items
        .iter()
        .map(|o| {
            let k = strip_stop_phrases(&format!("{}{}", o.question, o.category));
            let k_bigrams = bigrams(&k);
            let overlap = q_bigrams.iter().filter(|b| k_bigrams.contains(b)).count() as i64;
            (overlap, o.question.clone(), o.answer.clone())
        })
        .filter(|(s, _, _)| *s >= 2)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.truncate(top_k);
    scored
}

/// 高频开场词/虚词：去掉后再比对，避免「你们这个」这类前缀造成误命中
const STOP_PHRASES: &[&str] = &[
    "你们", "这个", "我们", "请问", "一下", "就是", "可以", "什么", "怎么",
    "是不是", "有没有", "能不能", "要不要", "吧", "呢", "啊", "呀", "的",
];

fn strip_stop_phrases(s: &str) -> String {
    let mut out = s.to_string();
    for p in STOP_PHRASES {
        out = out.replace(p, "");
    }
    out
}

fn bigrams(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() < 2 { return vec![]; }
    chars.windows(2).map(|w| w.iter().collect()).collect()
}

/// 供微信回复注入：把匹配到的异议拼成提示块
pub fn build_objection_block(items: &[Objection], query: &str) -> String {
    let hits = match_objections(items, query, 2);
    if hits.is_empty() { return String::new(); }
    let mut out = String::from("【客户以前问过类似的问题，我们这样回过，参考这个思路】\n");
    for (_, q, a) in hits {
        out.push_str(&format!("客户：{}\n我们的回复：{}\n\n", q, a));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bigrams() {
        assert_eq!(bigrams("太贵了"), vec!["太贵", "贵了"]);
        assert!(bigrams("a").is_empty());
    }

    #[test]
    fn test_match_price_objection() {
        let items = builtin_objections();
        let r = match_objections(&items, "你们这个太贵了吧", 2);
        assert!(!r.is_empty(), "应该能匹配到价格异议");
        assert!(r[0].1.contains("贵"), "命中的应该是价格类，实际={:?}", r[0].1);
    }

    #[test]
    fn test_match_no_hit() {
        let items = builtin_objections();
        assert!(match_objections(&items, "zzz", 2).is_empty());
    }

    #[test]
    fn test_build_block() {
        let items = builtin_objections();
        let b = build_objection_block(&items, "太贵了吧");
        assert!(b.contains("客户以前问过"));
        assert!(b.contains("客户："));
    }
}
