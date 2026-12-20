//! 每日问候：朋友通讯录 + 尊称 + 定时提醒 + 问候生成
//!
//! 设计原则：**只提醒、只生成，绝不自动发送**。
//! 自动群发是微信判定营销号的头号特征，会给客户带来封号风险。

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub id: String,
    /// 微信备注名 / 显示名
    pub name: String,
    /// 尊称（王总 / 李哥 / 陈律师）
    #[serde(default)]
    pub honorific: String,
    /// 标签（朋友 / 客户 / 同行…）
    #[serde(default)]
    pub tags: Vec<String>,
    /// 备注：行业、上次聊了什么
    #[serde(default)]
    pub note: String,
    /// 上次问候时间（RFC3339，空=从未）
    #[serde(default)]
    pub last_greet_at: String,
    /// 是否启用
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: String,
}

fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GreetConfig {
    /// 总开关
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 提醒时间 HH:MM
    #[serde(default = "default_time")]
    pub time: String,
    /// 多少天没联系就提醒
    #[serde(default = "default_days")]
    pub interval_days: i64,
    /// 每次最多提醒几个人
    #[serde(default = "default_max")]
    pub daily_max: usize,
    /// 一周最多提醒几次（防止打扰）
    #[serde(default = "default_weekly")]
    pub weekly_max: usize,
}

fn default_time() -> String { "09:00".into() }
fn default_days() -> i64 { 7 }
fn default_max() -> usize { 3 }
fn default_weekly() -> usize { 3 }

impl Default for GreetConfig {
    fn default() -> Self {
        Self { enabled: true, time: default_time(), interval_days: default_days(), daily_max: default_max(), weekly_max: default_weekly() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GreetData {
    #[serde(default)]
    pub friends: Vec<Friend>,
    #[serde(default)]
    pub config: GreetConfig,
    /// 本周已提醒次数 + 周标识（2026-W51）
    #[serde(default)]
    pub week_key: String,
    #[serde(default)]
    pub week_count: usize,
    /// 今天是否已经提醒过
    #[serde(default)]
    pub last_prompt_day: String,
}

pub struct GreetStore(pub Mutex<GreetData>);

impl Default for GreetStore {
    fn default() -> Self {
        Self(Mutex::new(load()))
    }
}

fn data_path() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("greet.json")
}

fn load() -> GreetData {
    std::fs::read_to_string(data_path())
        .ok()
        .and_then(|t| serde_json::from_str::<GreetData>(&t).ok())
        .map(|mut d| {
            if d.config.time.is_empty() { d.config = GreetConfig::default(); }
            d
        })
        .unwrap_or_else(|| GreetData { config: GreetConfig::default(), ..Default::default() })
}

fn save(d: &GreetData) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    std::fs::write(data_path(), serde_json::to_string_pretty(d)?)?;
    Ok(())
}

/// 从备注名推断尊称：取最后一个尊称后缀 + 它前面一个字
pub fn infer_honorific(name: &str) -> Option<String> {
    // 长的后缀优先，避免「律师」被「师」截断
    const SUFFIXES: &[&str] = &[
        "老师", "律师", "医生", "经理", "主任", "总监", "教授", "老板",
        "总", "哥", "姐", "工", "董", "局", "处", "兄", "叔", "姨",
    ];
    // 去掉括号和分隔符后的部分
    for suf in SUFFIXES {
        if let Some(pos) = name.find(suf) {
            let before = &name[..pos];
            if let Some(ch) = before.chars().last() {
                if is_cjk(ch) {
                    return Some(format!("{ch}{suf}"));
                }
            }
        }
    }
    None
}

fn is_cjk(c: char) -> bool {
    (0x4E00..=0x9FFF).contains(&(c as u32))
}

fn now() -> String { chrono::Local::now().to_rfc3339() }

fn week_key() -> String {
    let n = chrono::Local::now();
    format!("{}-W{:02}", n.format("%Y"), n.format("%V").to_string().parse::<u32>().unwrap_or(0))
}

fn days_since(rfc: &str) -> i64 {
    if rfc.trim().is_empty() { return i64::MAX; }
    chrono::DateTime::parse_from_rfc3339(rfc)
        .map(|t| (chrono::Local::now() - t.with_timezone(&chrono::Local)).num_days())
        .unwrap_or(i64::MAX)
}

// ==================== 命令 ====================

#[tauri::command]
pub fn friend_list(store: tauri::State<'_, GreetStore>) -> AppResult<Value> {
    let d = store.0.lock().unwrap();
    let mut list = d.friends.clone();
    // 按「最久没联系」排序，从未问候的排最前
    list.sort_by_key(|f| -days_since(&f.last_greet_at).min(9999));
    Ok(serde_json::json!({ "ok": true, "friends": list, "config": d.config }))
}

#[tauri::command]
pub fn friend_save(
    store: tauri::State<'_, GreetStore>,
    friend: Friend,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    let mut f = friend;
    if f.name.trim().is_empty() {
        return Err(AppError::Message("姓名不能为空".into()));
    }
    if f.honorific.trim().is_empty() {
        f.honorific = infer_honorific(&f.name).unwrap_or_default();
    }
    if f.id.trim().is_empty() {
        f.id = format!("fr-{}", uuid::Uuid::new_v4().simple());
        f.created_at = now();
        d.friends.push(f);
    } else if let Some(pos) = d.friends.iter().position(|x| x.id == f.id) {
        f.created_at = d.friends[pos].created_at.clone();
        d.friends[pos] = f;
    } else {
        return Err(AppError::Message("找不到该联系人".into()));
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "friends": d.friends }))
}

#[tauri::command]
pub fn friend_delete(store: tauri::State<'_, GreetStore>, id: String) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    d.friends.retain(|x| x.id != id);
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "friends": d.friends }))
}

/// 批量导入（从会话名列表），自动推断尊称
#[tauri::command]
pub fn friend_import(
    store: tauri::State<'_, GreetStore>,
    names: Vec<String>,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    let existing: Vec<String> = d.friends.iter().map(|f| f.name.clone()).collect();
    let mut added = 0;
    for n in names {
        let name = n.trim().to_string();
        if name.is_empty() || existing.contains(&name) { continue; }
        d.friends.push(Friend {
            id: format!("fr-{}", uuid::Uuid::new_v4().simple()),
            honorific: infer_honorific(&name).unwrap_or_default(),
            name,
            tags: vec!["朋友".into()],
            note: String::new(),
            last_greet_at: String::new(),
            enabled: true,
            created_at: now(),
        });
        added += 1;
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "friends": d.friends }))
}

#[tauri::command]
pub fn greet_config_save(
    store: tauri::State<'_, GreetStore>,
    config: GreetConfig,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    d.config = config;
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "config": d.config }))
}

/// 今天该问候谁（超过 N 天没联系的人）
#[tauri::command]
pub fn greet_pending(store: tauri::State<'_, GreetStore>) -> AppResult<Value> {
    let d = store.0.lock().unwrap();
    let cfg = &d.config;
    let mut due: Vec<Value> = d
        .friends
        .iter()
        .filter(|f| f.enabled)
        .filter(|f| days_since(&f.last_greet_at) >= cfg.interval_days)
        .map(|f| {
            let days = days_since(&f.last_greet_at);
            serde_json::json!({
                "id": f.id,
                "name": f.name,
                "honorific": if f.honorific.is_empty() {
                    infer_honorific(&f.name).unwrap_or_else(|| f.name.clone())
                } else { f.honorific.clone() },
                "note": f.note,
                "tags": f.tags,
                "daysSince": if days > 9000 { -1 } else { days },
                "neverGreeted": f.last_greet_at.trim().is_empty(),
            })
        })
        .collect();

    // 从未问候的排前面，其次按天数降序
    due.sort_by(|a, b| {
        let an = a["neverGreeted"].as_bool().unwrap_or(false);
        let bn = b["neverGreeted"].as_bool().unwrap_or(false);
        bn.cmp(&an).then(
            b["daysSince"].as_i64().unwrap_or(0).cmp(&a["daysSince"].as_i64().unwrap_or(0)),
        )
    });
    due.truncate(cfg.daily_max);

    Ok(serde_json::json!({
        "ok": true,
        "pending": due,
        "totalDue": d.friends.iter().filter(|f| f.enabled && days_since(&f.last_greet_at) >= cfg.interval_days).count(),
        "promptedToday": d.last_prompt_day == chrono::Local::now().format("%Y-%m-%d").to_string(),
        "weekCount": if d.week_key == week_key() { d.week_count } else { 0 },
        "weeklyMax": cfg.weekly_max,
    }))
}

/// 标记某位朋友已问候
#[tauri::command]
pub fn greet_mark(
    store: tauri::State<'_, GreetStore>,
    id: String,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    if let Some(f) = d.friends.iter_mut().find(|x| x.id == id) {
        f.last_greet_at = now();
    } else {
        return Err(AppError::Message("找不到该联系人".into()));
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true }))
}

/// 生成问候候选（3 条：应景 / 承接 / 关心）
#[tauri::command]
pub async fn greet_suggest(
    app: tauri::AppHandle,
    id: String,
    style: Option<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    let (friend, days) = {
        let st = app.state::<GreetStore>();
        let d = st.0.lock().unwrap();
        let f = d.friends.iter().find(|x| x.id == id).cloned()
            .ok_or_else(|| AppError::Message("找不到该联系人".into()))?;
        let days = days_since(&f.last_greet_at);
        (f, days)
    };

    let honorific = if friend.honorific.trim().is_empty() {
        infer_honorific(&friend.name).unwrap_or_else(|| friend.name.clone())
    } else {
        friend.honorific.clone()
    };
    let today = chrono::Local::now().format("%Y年%m月%d日").to_string();
    let weekday = chrono::Local::now().format("%A").to_string();
    let gap = if days > 9000 { "很久没联系了".to_string() } else { format!("{days} 天没联系了") };

    let style_hint = match style.as_deref() {
        Some("festival") => "偏应景（节气/天气/节日）",
        Some("followup") => "偏承接（上次聊过的事）",
        Some("care") => "偏关心（对方行业/处境）",
        _ => "三条各一条：应景 / 承接 / 关心",
    };

    let system = format!(
        "你帮老板给朋友发微信问候。今天是 {today}（{weekday}）。\\n\\
         对方：{honorific}（备注名：{name}）\\n\\
         备注：{note}\\n\\
         上次联系：{gap}\\n\\n\\
         【本次风格】{style_hint}\\n\\n\\
         【硬性规则，违反即失败】\\n\\
         1. 必须称呼对方的尊称「{honorific}」，但只在一句话里用一次，不要每句都叫\\n\\
         2. 不推销、不介绍产品、不提价格、不问「在吗」、不要求回复\\n\\
         3. 不肉麻、不用「充满正能量」「元气满满」「愿你」这类词\\n\\
         4. 每条 15-40 字，一句到两句\\n\\
         5. 具体：要有时间、天气、节气、行业或上次的话题做锚点；没依据就不要编具体数字\\n\\
         6. 允许省略主语、用语气词，像随手打的\\n\\n\\
         {rules}\\n\\
         【输出格式，严格照此】\\n\\
         【应景】\\n（一句，结合今天的时间/天气/节气）\\n\\
         【承接】\\n（一句，承接备注里上次的话题；备注为空就写最近可能忙的事）\\n\\
         【关心】\\n（一句，结合对方行业或处境）",
        today = today,
        weekday = weekday,
        honorific = honorific,
        name = friend.name,
        note = if friend.note.trim().is_empty() { "（无）" } else { friend.note.as_str() },
        gap = gap,
        style_hint = style_hint,
        rules = crate::wechat::HUMAN_RULES,
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(format!("给「{honorific}」写问候")),
    ], None).await?;

    let cands = crate::replyassist::parse_candidates_pub(&outcome.content);
    if cands.is_empty() {
        return Err(AppError::Message("没有生成出问候，请重试".into()));
    }

    Ok(serde_json::json!({
        "ok": true,
        "honorific": honorific,
        "candidates": cands,
    }))
}

/// 启动每日提醒调度（精简版也要跑）
pub fn spawn_reminder(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        // 启动后先等 20 秒，避免和界面初始化抢资源
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        loop {
            {
                use tauri::Manager;
                let st = app.state::<GreetStore>();
                let (enabled, time, should) = {
                    let d = st.0.lock().unwrap();
                    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
                    let now_hm = chrono::Local::now().format("%H:%M").to_string();
                    let cfg = &d.config;
                    let week_ok = d.week_key != week_key() || d.week_count < cfg.weekly_max;
                    let should = cfg.enabled
                        && now_hm >= cfg.time
                        && d.last_prompt_day != today
                        && week_ok;
                    (cfg.enabled, cfg.time.clone(), should)
                };
                let _ = enabled;
                let _ = time;
                if should {
                    // 先落盘「今天已提醒」，避免每 30 秒重复弹
                    {
                        let st2 = app.state::<GreetStore>();
                        let mut d = st2.0.lock().unwrap();
                        d.last_prompt_day = chrono::Local::now().format("%Y-%m-%d").to_string();
                        let wk = week_key();
                        if d.week_key != wk { d.week_key = wk; d.week_count = 0; }
                        let _ = save(&d);
                    }
                    let _ = tauri::Emitter::emit(&app, "greet-due", serde_json::json!({ "at": now() }));
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_infer_honorific() {
        assert_eq!(infer_honorific("王总 · 律所").as_deref(), Some("王总"));
        assert_eq!(infer_honorific("李姐 · 餐饮连锁").as_deref(), Some("李姐"));
        assert_eq!(infer_honorific("陈工 · 制造").as_deref(), Some("陈工"));
        assert_eq!(infer_honorific("哆惠佳李哥").as_deref(), Some("李哥"));
        assert_eq!(infer_honorific("张律师").as_deref(), Some("张律师"));
        assert_eq!(infer_honorific("周老师-教育").as_deref(), Some("周老师"));
        // 没有尊称后缀 → None（交给用户手填）
        assert_eq!(infer_honorific("尹東亮"), None);
        assert_eq!(infer_honorific("Alice"), None);
    }

    #[test]
    fn test_days_since() {
        assert_eq!(days_since(""), i64::MAX);
        let today = chrono::Local::now().to_rfc3339();
        assert_eq!(days_since(&today), 0);
    }
}
