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
    /// 客户阶段：stranger/known/trust/intent/deal/repurchase（空=未诊断）
    #[serde(default)]
    pub stage: String,
    /// 语气体裁：elder（长辈）/ peer（平辈）/ female（女性朋友）/ formal（正式客户）/ friend（普通朋友）
    #[serde(default = "default_group")]
    pub tone_group: String,
    /// 是否启用
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: String,
}

fn default_true() -> bool { true }
fn default_convert_days() -> i64 { 3 }
fn default_group() -> String { "friend".into() }

/// 每个标签的问候策略
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagPolicy {
    pub tag: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 多少天没联系就提醒
    #[serde(default = "default_days")]
    pub interval_days: i64,
    /// 每天最多提醒几人
    #[serde(default = "default_max")]
    pub daily_max: usize,
    /// 默认语气
    #[serde(default = "default_group")]
    pub tone_group: String,
}

/// 默认策略：客户 7 天/3 人，朋友 14 天/2 人，家人 7 天/2 人，同行 30 天/1 人；
/// 服务商/其他/未分类 默认不问候，避免打扰。
pub fn default_policies() -> Vec<TagPolicy> {
    vec![
        TagPolicy { tag: "客户".into(), enabled: true, interval_days: 7, daily_max: 3, tone_group: "formal".into() },
        TagPolicy { tag: "朋友".into(), enabled: true, interval_days: 14, daily_max: 2, tone_group: "friend".into() },
        TagPolicy { tag: "家人".into(), enabled: true, interval_days: 7, daily_max: 2, tone_group: "elder".into() },
        TagPolicy { tag: "同行".into(), enabled: true, interval_days: 30, daily_max: 1, tone_group: "peer".into() },
        TagPolicy { tag: "服务商".into(), enabled: false, interval_days: 30, daily_max: 0, tone_group: "formal".into() },
        TagPolicy { tag: "其他".into(), enabled: false, interval_days: 30, daily_max: 0, tone_group: "friend".into() },
        TagPolicy { tag: "未分类".into(), enabled: false, interval_days: 30, daily_max: 0, tone_group: "friend".into() },
    ]
}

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
    /// 按标签的策略；为空则用默认
    #[serde(default)]
    pub policies: Vec<TagPolicy>,
    /// 朋友圈每日提醒开关
    #[serde(default)]
    pub moments_enabled: bool,
    /// 朋友圈提醒时间 HH:MM
    #[serde(default = "default_moments_time")]
    pub moments_time: String,
    /// 转化跟进提醒开关
    #[serde(default = "default_true")]
    pub convert_remind_enabled: bool,
    /// 标了卡点后，隔几天没联系就提醒
    #[serde(default = "default_convert_days")]
    pub convert_remind_days: i64,
}


fn default_moments_time() -> String { "09:30".into() }

fn default_time() -> String { "09:00".into() }
fn default_days() -> i64 { 7 }
fn default_max() -> usize { 3 }
fn default_weekly() -> usize { 3 }

impl Default for GreetConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            time: default_time(),
            interval_days: default_days(),
            daily_max: default_max(),
            weekly_max: default_weekly(),
            policies: default_policies(),
            moments_enabled: false,
            moments_time: default_moments_time(),
            convert_remind_enabled: true,
            convert_remind_days: default_convert_days(),
        }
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
    /// 朋友圈今天是否已提醒
    #[serde(default)]
    pub last_moments_day: String,
    /// 朋友圈是否每天自动发布
    #[serde(default)]
    pub moments_auto: bool,
    /// 朋友圈自动发布时间 HH:MM
    #[serde(default = "default_moments_time")]
    pub moments_auto_time: String,
    /// 上次自动发布日期
    #[serde(default)]
    pub last_moments_auto_day: String,
    /// 上次转化跟进提醒日期
    #[serde(default)]
    pub last_convert_remind_day: String,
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
            if d.config.policies.is_empty() { d.config.policies = default_policies(); }
            d
        })
        .unwrap_or_else(|| GreetData { config: GreetConfig::default(), ..Default::default() })
}

/// 供其他模块持久化用
pub fn save_public(d: &GreetData) -> AppResult<()> {
    save(d)
}

fn save(d: &GreetData) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    std::fs::write(data_path(), serde_json::to_string_pretty(d)?)?;
    Ok(())
}

/// 不同人群的语气规则
fn group_style(group: &str) -> &'static str {
    match group {
        "elder" => "对方是长辈或年纪比你大的人：用「您」，语气尊敬但不谄媚，别用网络词，别开玩笑，称呼后可以加一句关心身体的话。",
        "peer" => "对方是平辈兄弟/姐妹：随便点，可以开玩笑，可以用「哈哈」「呗」，不用「您」。",
        "female" => "对方是女性朋友：温和、有分寸，夸赞要落在具体事情上（别夸外貌），不要暧昧，不要过度热情。",
        "formal" => "对方是正式客户或领导：用「您」，用词稳，不用表情符号，不套近乎，但要有人情味，别写成公文。",
        "friend" => "普通朋友：像平时聊天一样，自然随意，不用「您」。",
        _ => "普通朋友：像平时聊天一样，自然随意。",
    }
}

/// 节日 / 节气表（2026 年，按公历月日）
/// 说明：节气日期按 2026 年核实；其他年份需更新本表。
const EVENTS: &[(u32, u32, &str, &str)] = &[
    // 公历节日（每年不变）
    (1, 1, "元旦", "festival"),
    (2, 14, "情人节", "festival"),
    (3, 8, "妇女节", "festival"),
    (5, 1, "劳动节", "festival"),
    (5, 4, "青年节", "festival"),
    (6, 1, "儿童节", "festival"),
    (9, 10, "教师节", "festival"),
    (10, 1, "国庆节", "festival"),
    (12, 24, "平安夜", "festival"),
    (12, 25, "圣诞节", "festival"),
    // 农历节日（2026 年）
    (2, 17, "春节", "festival"),
    (3, 3, "元宵节", "festival"),
    (4, 5, "清明节", "festival"),
    (6, 19, "端午节", "festival"),
    (9, 25, "中秋节", "festival"),
    (10, 29, "重阳节", "festival"),
    // 二十四节气（2026 年核实值）
    (1, 5, "小寒", "term"),
    (1, 20, "大寒", "term"),
    (2, 4, "立春", "term"),
    (2, 19, "雨水", "term"),
    (3, 5, "惊蛰", "term"),
    (3, 20, "春分", "term"),
    (4, 20, "谷雨", "term"),
    (5, 5, "立夏", "term"),
    (5, 21, "小满", "term"),
    (6, 5, "芒种", "term"),
    (6, 21, "夏至", "term"),
    (7, 7, "小暑", "term"),
    (7, 22, "大暑", "term"),
    (8, 7, "立秋", "term"),
    (8, 23, "处暑", "term"),
    (9, 7, "白露", "term"),
    (9, 23, "秋分", "term"),
    (10, 8, "寒露", "term"),
    (10, 23, "霜降", "term"),
    (11, 7, "立冬", "term"),
    (11, 22, "小雪", "term"),
    (12, 7, "大雪", "term"),
    (12, 21, "冬至", "term"),
];

/// 今天是什么节日/节气（今天及前后 1 天都算「临近」，便于提前问候）
#[tauri::command]
pub fn today_event() -> AppResult<Value> {
    let today = chrono::Local::now().date_naive();
    let (m, d) = (
        chrono::Datelike::month(&today) as u32,
        chrono::Datelike::day(&today) as u32,
    );
    let mut hits: Vec<Value> = Vec::new();
    for (em, ed, name, kind) in EVENTS {
        // 计算与今天的日期差（按同一年比较）
        let target = chrono::NaiveDate::from_ymd_opt(chrono::Datelike::year(&today), *em, *ed);
        if let Some(t) = target {
            let diff = (t - today).num_days();
            if (-1..=2).contains(&diff) {
                hits.push(serde_json::json!({
                    "name": name,
                    "kind": kind,
                    "date": format!("{:02}-{:02}", em, ed),
                    "daysAway": diff,
                }));
            }
        }
    }
    hits.sort_by_key(|v| v["daysAway"].as_i64().unwrap_or(9));
    Ok(serde_json::json!({
        "ok": true,
        "today": today.format("%Y-%m-%d").to_string(),
        "events": hits,
    }))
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
            stage: String::new(),
            tone_group: default_group(),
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

/// 今天该问候谁（按标签策略：每个标签各自的间隔与每日上限）
#[tauri::command]
pub fn greet_pending(store: tauri::State<'_, GreetStore>) -> AppResult<Value> {
    let d = store.0.lock().unwrap();
    let cfg = &d.config;
    let policies = if cfg.policies.is_empty() { default_policies() } else { cfg.policies.clone() };

    let mut due: Vec<Value> = Vec::new();
    let mut total_due = 0usize;

    for pol in &policies {
        if !pol.enabled || pol.daily_max == 0 { continue; }
        // 该标签下所有到期的
        let mut bucket: Vec<(i64, &Friend)> = d
            .friends
            .iter()
            .filter(|f| f.enabled)
            .filter(|f| {
                let t = f.tags.first().cloned().unwrap_or_else(|| "未分类".into());
                t == pol.tag
            })
            .filter_map(|f| {
                let days = days_since(&f.last_greet_at);
                if days >= pol.interval_days { Some((days, f)) } else { None }
            })
            .collect();

        total_due += bucket.len();
        // 从未问候的优先，其次按天数降序
        bucket.sort_by(|a, b| {
            let an = a.1.last_greet_at.trim().is_empty();
            let bn = b.1.last_greet_at.trim().is_empty();
            bn.cmp(&an).then(b.0.cmp(&a.0))
        });
        bucket.truncate(pol.daily_max);

        for (days, f) in bucket {
            let honorific = if f.honorific.trim().is_empty() {
                infer_honorific(&f.name).unwrap_or_else(|| f.name.clone())
            } else { f.honorific.clone() };
            due.push(serde_json::json!({
                "id": f.id,
                "name": f.name,
                "honorific": honorific,
                "note": f.note,
                "tags": f.tags,
                "tag": pol.tag,
                "toneGroup": if f.tone_group.is_empty() { pol.tone_group.clone() } else { f.tone_group.clone() },
                "daysSince": if days > 9000 { -1 } else { days },
                "neverGreeted": f.last_greet_at.trim().is_empty(),
            }));
        }
    }

    // 排序：从未问候优先，然后按天数降序
    due.sort_by(|a, b| {
        let an = a["neverGreeted"].as_bool().unwrap_or(false);
        let bn = b["neverGreeted"].as_bool().unwrap_or(false);
        bn.cmp(&an).then(
            b["daysSince"].as_i64().unwrap_or(0).cmp(&a["daysSince"].as_i64().unwrap_or(0)),
        )
    });

    Ok(serde_json::json!({
        "ok": true,
        "pending": due,
        "totalDue": total_due,
        "promptedToday": d.last_prompt_day == chrono::Local::now().format("%Y-%m-%d").to_string(),
        "weekCount": if d.week_key == week_key() { d.week_count } else { 0 },
        "weeklyMax": cfg.weekly_max,
        "policies": policies,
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

/// 一键发送：自动打开与该朋友的会话，写入并发送
/// 这是**用户点击触发**的半自动发送，不是定时群发。
#[tauri::command]
pub async fn greet_send(
    app: tauri::AppHandle,
    lock: tauri::State<'_, crate::wechat::WxLock>,
    history: tauri::State<'_, crate::wechat::HistoryStore>,
    id: String,
    text: String,
) -> AppResult<Value> {
    use tauri::Manager;

    let t = text.trim().to_string();
    if t.is_empty() {
        return Err(AppError::Message("问候内容为空".into()));
    }

    // 取朋友信息 + 防重复发送（一个人一天只发一条）
    let (name, honorific, already_today) = {
        let st = app.state::<GreetStore>();
        let d = st.0.lock().unwrap();
        let f = d.friends.iter().find(|x| x.id == id).cloned()
            .ok_or_else(|| AppError::Message("找不到该联系人".into()))?;
        let h = if f.honorific.trim().is_empty() {
            infer_honorific(&f.name).unwrap_or_else(|| f.name.clone())
        } else { f.honorific.clone() };
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let already = f.last_greet_at.len() >= 10 && f.last_greet_at.starts_with(&today);
        (f.name, h, already)
    };

    if already_today {
        return Ok(serde_json::json!({
            "ok": false,
            "needOpen": false,
            "alreadySent": true,
            "honorific": honorific,
            "message": format!("今天已经问候过「{}」了。同一个人一天只发一条，避免打扰。", honorific),
        }));
    }

    // 0) 先看当前打开的是不是就是他（用户自己点开过，就不用再切换）
    {
        let a0 = lock.0.clone();
        let cur0 = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
            crate::wechat::run_bridge_public(&a0, &["current".into()], 12)
        }).await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?;
        let t0 = cur0.as_ref().ok()
            .and_then(|v| v.get("chatTitle").and_then(|x| x.as_str()).map(String::from))
            .unwrap_or_default();
        let same0 = !t0.is_empty() && (
            t0 == name || t0.contains(name.trim()) || name.contains(t0.trim())
            || (!honorific.is_empty() && t0.contains(&honorific))
        );
        if same0 {
            return greet_do_send(app, lock, history, name, honorific, t).await;
        }
    }

    // 1) 先尝试在会话列表里打开他
    let a = lock.0.clone();
    let name_for_select = name.clone();
    let sel = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("greetsel_{stamp}.txt"));
        std::fs::write(&p, &name_for_select).map_err(|e| AppError::Message(format!("写临时文件: {e}")))?;
        let r = crate::wechat::run_bridge_public(&a, &["select".into(), p.to_string_lossy().to_string()], 20);
        let _ = std::fs::remove_file(&p);
        r
    }).await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?;

    let select_ok = sel.as_ref().map(|v| v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false)).unwrap_or(false);

    if !select_ok {
        return Ok(serde_json::json!({
            "ok": false,
            "needOpen": true,
            "honorific": honorific,
            "message": format!("「{}」不在微信最近的会话里。请在微信搜索打开和他的对话，再点一次发送。", name),
        }));
    }

    // 2) 确认右侧真的是这个人（防发错）
    let a2 = lock.0.clone();
    let cur = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        crate::wechat::run_bridge_public(&a2, &["current".into()], 15)
    }).await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?;

    let cur_title = cur.as_ref().ok()
        .and_then(|v| v.get("chatTitle").and_then(|t| t.as_str()).map(String::from))
        .unwrap_or_default();

    let same = !cur_title.is_empty() && (
        cur_title == name
        || cur_title.contains(name.trim())
        || name.contains(cur_title.trim())
        || (!honorific.is_empty() && cur_title.contains(&honorific))
    );
    if !same {
        return Ok(serde_json::json!({
            "ok": false,
            "needOpen": true,
            "honorific": honorific,
            "currentChat": cur_title,
            "message": format!("请在微信里点开「{}」，打开后会自动发送（不用再点按钮）。", name),
        }));
    }

    // 3) 发送（复用统一发送逻辑）
    let a3 = lock.0.clone();
    let t2 = t.clone();
    let sent = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("greetsend_{stamp}.txt"));
        std::fs::write(&p, &t2).map_err(|e| AppError::Message(format!("写临时文件: {e}")))?;
        let r = crate::wechat::run_bridge_public(&a3, &["send".into(), p.to_string_lossy().to_string()], 25);
        let _ = std::fs::remove_file(&p);
        r
    }).await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?;

    if sent.is_err() {
        return Ok(serde_json::json!({
            "ok": false,
            "needOpen": false,
            "message": "发送失败，请到微信确认",
        }));
    }

    // 4) 记历史 + 标记已问候
    crate::wechat::record_sent(&history, &name, &t, "问候");
    {
        let st = app.state::<GreetStore>();
        let mut d = st.0.lock().unwrap();
        if let Some(f) = d.friends.iter_mut().find(|x| x.id == id) {
            f.last_greet_at = now();
        }
        let _ = save(&d);
    }

    Ok(serde_json::json!({
        "ok": true,
        "honorific": honorific,
        "chatTitle": cur_title,
        "message": format!("已发送给「{}」", cur_title),
    }))
}

/// 生成问候候选（3 条：应景 / 承接 / 关心）
#[tauri::command]
pub async fn greet_suggest(
    app: tauri::AppHandle,
    id: String,
    style: Option<String>,
    stuck: Option<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    // 转化卡点：有值时切换成"推进成交"话术，不再是问候
    let stuck_reason = stuck.unwrap_or_default();
    let stuck_hint = match stuck_reason.as_str() {
        "price_no_reply" =>
            "\n【本次场景：转化推进 · 问了价没回】\n\
             他问过价格之后就没动静了。不要追问「考虑得怎么样」，也不要降价。\n\
             话术要做到：把价格问题转成「值不值」的问题，或者给一个不尴尬的台阶让他回应。\n\
             给三条，分别走：① 换一个具体价值点 ② 降低决策压力（拆小一步）③ 直接给个时间点问他方不方便\n",
        "need_think" =>
            "\n【本次场景：转化推进 · 说要考虑】\n\
             他说要考虑，现在你要推进但不能催。\n\
             话术要做到：给他一个「可以被考虑的抓手」——一个具体信息、一个同类案例、一个明确的选择题。\n\
             给三条，分别走：① 补一条他没听过的信息 ② 问他在权衡什么（把卡点问出来）③ 给一个最小起步动作\n",
        "delaying" =>
            "\n【本次场景：转化推进 · 一直拖】\n\
             他一拖再拖，说忙、说过段时间。不能再顺着他拖。\n\
             话术要做到：温和但明确地设一个时间锚，或者把「做不做」变成「什么时候做」。\n\
             给三条，分别走：① 给一个具体时间点收口 ② 说出拖着不做的代价（不吓人，就事论事）③ 主动缩小范围让他容易答应\n",
        "no_response" =>
            "\n【本次场景：转化推进 · 消息不回】\n\
             他之前聊过但最近不回消息了。不要连发、不要问「在吗」。\n\
             话术要做到：给一个「不回也不尴尬」的理由重新开口，内容本身要有价值（不是来催的）。\n\
             给三条，分别走：① 分享一个跟他有关的信息 ② 一个具体的、只需回一个字的问题 ③ 给个收尾台阶（到期就不打扰了）\n",
        "budget" =>
            "\n【本次场景：转化推进 · 预算不够】\n\
             他觉得贵或者预算紧。不要降价，也不要硬推。\n\
             话术要做到：给他更低门槛的起步方式，或者让他自己算出这笔钱的价值。\n\
             给三条，分别走：① 提供更小的起步选项 ② 帮他把投入和产出算一算 ③ 建议他先放着、给个明确的再联系时间\n",
        _ => "",
    };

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

    let group = if friend.tone_group.is_empty() { "friend".to_string() } else { friend.tone_group.clone() };
    let group_rule = group_style(&group);

    // 今天有什么节日/节气
    let today_ev = {
        let today = chrono::Local::now().date_naive();
        let (m, d) = (chrono::Datelike::month(&today) as u32, chrono::Datelike::day(&today) as u32);
        EVENTS.iter().find(|(em, ed, _, _)| *em == m && *ed == d)
            .map(|(_, _, name, _)| name.to_string())
    };
    let event_hint = match &today_ev {
        Some(n) => format!("今天是「{n}」，应景那条可以自然带一下，但不要生硬拜年式。"),
        None => "今天没有特别节日，别硬编节日。".to_string(),
    };

    let style_hint = match style.as_deref() {
        Some("festival") => "偏应景（节气/天气/节日）",
        Some("followup") => "偏承接（上次聊过的事）",
        Some("care") => "偏关心（对方行业/处境）",
        _ => "三条各一条：应景 / 承接 / 关心",
    };

    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("你帮老板给朋友发微信问候。今天是 {}（{}）。", today, weekday));
    lines.push(format!("对方：{}（备注名：{}）", honorific, friend.name));
    lines.push(format!("备注：{}", if friend.note.trim().is_empty() { "（无）" } else { friend.note.as_str() }));
    lines.push(format!("上次联系：{}", gap));
    lines.push(String::new());
    lines.push(format!("【本次风格】{}", style_hint));
    lines.push(format!("【对方身份】{}", group_rule));
    lines.push(format!("【今日提示】{}", event_hint));
    lines.push(String::new());
    lines.push("【硬性规则，违反即失败】".into());
    lines.push(format!("1. 必须称呼对方的尊称「{}」，但只在一句话里用一次，不要每句都叫", honorific));
    lines.push("2. 不推销、不介绍产品、不提价格、不问「在吗」、不要求回复".into());
    lines.push("3. 不肉麻、不用「充满正能量」「元气满满」「愿你」这类词".into());
    lines.push("4. 每条 15-40 字，一句到两句".into());
    lines.push("5. 具体：要有时间、天气、节气、行业或上次的话题做锚点；没依据就不要编具体数字".into());
    lines.push("6. 允许省略主语、用语气词，像随手打的".into());
    lines.push(String::new());
    lines.push(crate::wechat::HUMAN_RULES.to_string());
    lines.push("【输出格式，严格照此】".into());
    lines.push("【应景】".into());
    lines.push("（一句，结合今天的时间/天气/节气）".into());
    lines.push("【承接】".into());
    lines.push("（一句，承接备注里上次的话题；备注为空就写最近可能忙的事）".into());
    lines.push("【关心】".into());
    lines.push("（一句，结合对方行业或处境）".into());
    let mut system = lines.join("\n");
    let mut user_msg = format!("给「{honorific}」写问候");
    let titles: Vec<&str> = vec!["应景", "承接", "关心"];

    // 转化推进：卡点已知时，换一套提示词写到成交
    if !stuck_hint.is_empty() {
        let mut sl: Vec<String> = Vec::new();
        sl.push(format!("你帮老板推进一个已经聊过、但卡住的客户。今天是 {}。", today));
        sl.push(format!("对方：{}（备注名：{}）", honorific, friend.name));
        sl.push(format!("备注：{}", if friend.note.trim().is_empty() { "（无）" } else { friend.note.as_str() }));
        sl.push(format!("上次联系：{}", gap));
        sl.push(format!("客户阶段：意向（已表达过兴趣，但还没成交）"));
        sl.push(stuck_hint.to_string());
        sl.push(String::new());
        sl.push("【硬性规则，违反即失败】".into());
        sl.push(format!("1. 称呼用「{}」，最多出现一次", honorific));
        sl.push("2. 不催单、不制造紧迫感、不说「最后一天」「名额有限」".into());
        sl.push("3. 不降价、不给折扣、不承诺效果".into());
        sl.push("4. 每条 25-60 字，一到两句，口语".into());
        sl.push("5. 不写「考虑得怎么样」「方便的话回我」这类空话".into());
        sl.push("6. 每条都要有一个具体的东西：一个信息、一个动作、一个时间点或一个问题".into());
        sl.push(String::new());
        sl.push(crate::wechat::HUMAN_RULES.to_string());
        sl.push("【输出格式，严格照此】".into());
        sl.push("【应景】".into());
        sl.push("（第一条推进说法）".into());
        sl.push("【承接】".into());
        sl.push("（第二条，换一个角度）".into());
        sl.push("【关心】".into());
        sl.push("（第三条，换一个角度）".into());
        system = sl.join("\n");
        user_msg = format!("推进「{honorific}」这一步");
    }

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(user_msg),
    ], None).await?;

    let cands = crate::replyassist::parse_titled_pub(&outcome.content, &titles);
    if cands.is_empty() {
        return Err(AppError::Message("没有生成出问候，请重试".into()));
    }

    Ok(serde_json::json!({
        "ok": true,
        "honorific": honorific,
        "candidates": cands,
    }))
}

/// AI 自动分类通讯录：从名字推断 类别 / 行业 / 关系类型 / 尊称
#[tauri::command]
pub async fn friend_classify(
    app: tauri::AppHandle,
    names: Vec<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    if names.is_empty() {
        return Err(AppError::Message("没有要分类的联系人".into()));
    }

    // 分批，每批 30 个，避免单次输出过长
    let mut result: Vec<Value> = Vec::new();
    for chunk in names.chunks(30) {
        let list = chunk.join("\n");
        let system = "你是微信通讯录整理助手。根据联系人备注名，推断这个人的身份。\n\
            只输出 JSON 数组，每个元素对应一个输入，顺序一致，不要其他文字。\n\
            字段说明：\n\
            - name：原样返回\n\
            - category：从 [客户, 同行, 朋友, 家人, 服务商, 其他] 里选一个\n\
                客户=在谈或有业务往来；同行=同业伙伴；朋友=纯社交；\n\
                家人=亲属；服务商=快递/外卖/中介/保险/维修等；其他=判断不了\n\
            - industry：行业或职业，10 字以内，判断不了就空字符串\n\
            - honorific：合适的称呼，例如 王总/李姐/陈律师；\n\
                能从「总、哥、姐、老师、律师、经理、工」等后缀推出来的就用；\n\
                推不出来就留空字符串，不要硬编\n\
            - relation：语气对象，从 [friend, elder, peer, female, formal] 里选一个\n\
                formal=客户或领导；elder=明显是长辈；female=可判断为女性；\n\
                peer=平辈兄弟；friend=普通朋友\n\
            - note：一句话备注，20 字以内，写你推断的依据，例如「律所，王小磊」\n\n\
            输出示例：\n\
            [{\"name\":\"北京环赢律所李文娟\",\"category\":\"客户\",\"industry\":\"律所\",\"honorific\":\"李律师\",\"relation\":\"formal\",\"note\":\"律所客户\"}]";

        let settings_state = app.state::<crate::store::SettingsStore>();
        let settings = settings_state.0.lock().unwrap().clone();
        let outcome = crate::llm::complete(&settings, &[
            crate::llm::LlmMessage::system(system.to_string()),
            crate::llm::LlmMessage::user(format!("待分类的联系人：\n{list}")),
        ], None).await?;

        let raw = outcome.content;
        let arr = {
            let t = raw.trim();
            if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
        };
        if let Ok(v) = serde_json::from_str::<Vec<Value>>(arr) {
            for item in v {
                let name = item.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                if name.is_empty() { continue; }
                result.push(serde_json::json!({
                    "name": name,
                    "category": item.get("category").and_then(|x| x.as_str()).unwrap_or("其他"),
                    "industry": item.get("industry").and_then(|x| x.as_str()).unwrap_or(""),
                    "honorific": item.get("honorific").and_then(|x| x.as_str()).unwrap_or(""),
                    "relation": item.get("relation").and_then(|x| x.as_str()).unwrap_or("friend"),
                    "note": item.get("note").and_then(|x| x.as_str()).unwrap_or(""),
                }));
            }
        }
    }

    Ok(serde_json::json!({ "ok": true, "items": result }))
}

/// 批量把分类结果写入朋友表（不存在的新增）
#[tauri::command]
pub fn friend_import_classified(
    store: tauri::State<'_, GreetStore>,
    items: Vec<Value>,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    let mut added = 0;
    let mut updated = 0;

    for it in items {
        let name = it.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() { continue; }
        let honorific = it.get("honorific").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let industry = it.get("industry").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        let category = it.get("category").and_then(|x| x.as_str()).unwrap_or("其他").trim().to_string();
        let relation = it.get("relation").and_then(|x| x.as_str()).unwrap_or("friend").trim().to_string();
        let note = it.get("note").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();

        let tags = vec![category.clone()];
        let note_final = if industry.is_empty() { note } else if note.is_empty() { industry.clone() } else { format!("{industry}，{note}") };

        if let Some(f) = d.friends.iter_mut().find(|x| x.name == name) {
            if f.honorific.trim().is_empty() && !honorific.is_empty() { f.honorific = honorific; }
            if !tags.is_empty() { f.tags = tags; }
            if f.note.trim().is_empty() && !note_final.is_empty() { f.note = note_final; }
            if !relation.is_empty() { f.tone_group = relation; }
            updated += 1;
        } else {
            d.friends.push(Friend {
                id: format!("fr-{}", uuid::Uuid::new_v4().simple()),
                name: name.clone(),
                honorific: if honorific.is_empty() { infer_honorific(&name).unwrap_or_default() } else { honorific },
                tags,
                note: note_final,
                last_greet_at: String::new(),
                stage: String::new(),
                tone_group: relation,
                enabled: true,
                created_at: now(),
            });
            added += 1;
        }
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "updated": updated, "total": d.friends.len() }))
}

/// 提取后直接入库（标签=未分类），保证不丢；随后 AI 分类会更新标签
#[tauri::command]
pub fn friend_import_raw(
    store: tauri::State<'_, GreetStore>,
    names: Vec<String>,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    let mut added = 0;
    for n in names {
        let name = n.trim().to_string();
        if name.is_empty() { continue; }
        if d.friends.iter().any(|x| x.name == name) { continue; }
        d.friends.push(Friend {
            id: format!("fr-{}", uuid::Uuid::new_v4().simple()),
            honorific: infer_honorific(&name).unwrap_or_default(),
            name,
            tags: vec!["未分类".into()],
            note: String::new(),
            last_greet_at: String::new(),
            stage: String::new(),
            tone_group: default_group(),
            enabled: true,
            created_at: now(),
        });
        added += 1;
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true, "added": added, "total": d.friends.len() }))
}

/// 按类别筛选朋友（供界面分组）
#[tauri::command]
pub fn friend_by_category(store: tauri::State<'_, GreetStore>) -> AppResult<Value> {
    let d = store.0.lock().unwrap();
    let mut map: std::collections::BTreeMap<String, Vec<Value>> = std::collections::BTreeMap::new();
    for f in &d.friends {
        let cat = f.tags.first().cloned().unwrap_or_else(|| "其他".into());
        map.entry(cat).or_default().push(serde_json::json!({
            "id": f.id, "name": f.name, "honorific": f.honorific, "note": f.note,
        }));
    }
    Ok(serde_json::json!({ "ok": true, "groups": map }))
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
                // 朋友圈每日提醒
                {
                    let st3 = app.state::<GreetStore>();
                    let (me, mt, day_ok) = {
                        let d = st3.0.lock().unwrap();
                        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
                        let now_hm = chrono::Local::now().format("%H:%M").to_string();
                        (d.config.moments_enabled, d.config.moments_time.clone(),
                         d.last_moments_day != today && now_hm >= d.config.moments_time.clone())
                    };
                    let _ = (me, mt);
                    if day_ok {
                        let mut d = st3.0.lock().unwrap();
                        d.last_moments_day = chrono::Local::now().format("%Y-%m-%d").to_string();
                        let _ = save(&d);
                        drop(d);
                        let _ = tauri::Emitter::emit(&app, "moments-due", serde_json::json!({ "at": now() }));
                    }
                }

                // 每天提醒一次「该推进的客户」
                {
                    let st4 = app.state::<GreetStore>();
                    let due = {
                        let d = st4.0.lock().unwrap();
                        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
                        if !d.config.convert_remind_enabled || d.last_convert_remind_day == today {
                            0
                        } else {
                            let rd = if d.config.convert_remind_days > 0 { d.config.convert_remind_days } else { 3 };
                            // 用 extras 判断哪些标了卡点
                            let es = app.state::<crate::contacts_extra::ExtraStore>();
                            let ex = es.0.lock().unwrap().clone();
                            d.friends.iter().filter(|f| {
                                f.stage == "intent"
                                    && ex.get(&f.id).map(|e| !e.stuck_reason.is_empty()).unwrap_or(false)
                                    && { let ds = days_since(&f.last_greet_at); ds < 0 || ds >= rd }
                            }).count()
                        }
                    };
                    if due > 0 {
                        let mut d = st4.0.lock().unwrap();
                        d.last_convert_remind_day = chrono::Local::now().format("%Y-%m-%d").to_string();
                        let _ = save(&d);
                        drop(d);
                        let _ = tauri::Emitter::emit(&app, "convert-due", serde_json::json!({ "count": due }));
                    }
                }

                // 每天定时自动发朋友圈
                if crate::group::moments_auto_check(&app) {
                    let _ = tauri::Emitter::emit(&app, "moments-auto-due", serde_json::json!({ "at": now() }));
                }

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

// ==================== P2：客户阶段诊断 + 今日作战清单 ====================

/// 阶段中文名
pub fn stage_label(s: &str) -> &'static str {
    match s {
        "stranger" => "陌生",
        "known" => "认识",
        "trust" => "信任",
        "intent" => "意向",
        "deal" => "成交",
        "repurchase" => "复购",
        _ => "未诊断",
    }
}

/// AI 诊断客户阶段（批量）
#[tauri::command]
pub async fn friend_diagnose(
    app: tauri::AppHandle,
    ids: Vec<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    // 只挑「还没诊断过」的人，每批 25 个；点多次会继续往下走
    let (targets, remaining, skipped_done) = {
        let st = app.state::<GreetStore>();
        let d = st.0.lock().unwrap();
        let pool: Vec<&Friend> = d.friends
            .iter()
            .filter(|f| {
                if !ids.is_empty() {
                    ids.contains(&f.id)
                } else {
                    f.stage.trim().is_empty() && f.enabled
                }
            })
            .collect();
        let total = pool.len();
        let batch: Vec<(String, String, String, String)> = pool
            .iter()
            .take(25)
            .map(|f| (f.id.clone(), f.name.clone(), f.tags.first().cloned().unwrap_or_default(), f.note.clone()))
            .collect();
        let left = total.saturating_sub(batch.len());
        (batch, left, d.friends.iter().filter(|f| !f.stage.trim().is_empty()).count())
    };
    if targets.is_empty() {
        return Ok(serde_json::json!({
            "ok": true,
            "updated": 0,
            "items": [],
            "remaining": 0,
            "diagnosedTotal": skipped_done,
            "message": "所有联系人都已诊断完",
        }));
    }

    let list = targets
        .iter()
        .map(|(_, n, t, note)| format!("- {n}｜标签:{t}｜备注:{}", if note.is_empty() { "无" } else { note }))
        .collect::<Vec<_>>()
        .join("\n");

    let system = "你是销售流程诊断师。根据联系人的名字、标签、备注，判断他在销售漏斗的哪个阶段。\n\
        阶段定义：\n\
        - stranger 陌生：只是加上了，没聊过\n\
        - known 认识：聊过几次，知道彼此做什么\n\
        - trust 信任：有过具体交流，对方认可你的专业\n\
        - intent 意向：问过价格、服务细节，或表达过想合作\n\
        - deal 成交：已经付过费/合作过\n\
        - repurchase 复购：合作过多次或在续费\n\n\
        只输出 JSON 数组，顺序与输入一致：\n\
        [{\"name\":\"...\",\"stage\":\"known\",\"reason\":\"一句话依据（20字内）\",\"next\":\"下一步具体动作（20字内），例如 约10分钟电话聊具体场景\"}]";

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system.to_string()),
        crate::llm::LlmMessage::user(format!("待诊断的联系人：\n{list}")),
    ], None).await?;

    let raw = outcome.content;
    let arr = {
        let t = raw.trim();
        if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
    };
    let parsed: Vec<Value> = serde_json::from_str(arr).unwrap_or_default();

    // 写回 stage
    let mut updated = 0;
    {
        let st = app.state::<GreetStore>();
        let mut d = st.0.lock().unwrap();
        for item in &parsed {
            let name = item.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
            let raw = item.get("stage").and_then(|x| x.as_str()).unwrap_or("").trim();
            // 模型偶尔返回不合法值（friend/client/vip），统一映射，避免污染阶段
            let stage = match raw {
                "stranger" | "known" | "trust" | "intent" | "deal" | "repurchase" => raw.to_string(),
                "friend" | "acquaintance" => "known".to_string(),
                "client" | "customer" => "trust".to_string(),
                "vip" => "deal".to_string(),
                "new" | "unknown" | "lead" => "stranger".to_string(),
                _ => String::new(),
            };
            if name.is_empty() || stage.is_empty() { continue; }
            if let Some(f) = d.friends.iter_mut().find(|x| x.name == name) {
                f.stage = stage.clone();
                updated += 1;
            }
        }
        let _ = save(&d);
    }

    let items: Vec<Value> = parsed.iter().map(|it| {
        let stage = it.get("stage").and_then(|x| x.as_str()).unwrap_or("");
        serde_json::json!({
            "name": it.get("name").and_then(|x| x.as_str()).unwrap_or(""),
            "stage": stage,
            "stageLabel": stage_label(stage),
            "reason": it.get("reason").and_then(|x| x.as_str()).unwrap_or(""),
            "next": it.get("next").and_then(|x| x.as_str()).unwrap_or(""),
        })
    }).collect();

    Ok(serde_json::json!({
        "ok": true,
        "updated": updated,
        "items": items,
        "remaining": remaining,
        "diagnosedTotal": skipped_done + updated,
    }))
}

/// 今日作战清单：把「该跟进」和「该推进」汇总成一张待办
#[tauri::command]
pub fn daily_plan(
    app: tauri::AppHandle,
    store: tauri::State<'_, GreetStore>,
) -> AppResult<Value> {
    use tauri::Manager;
    let extras = {
        let es = app.state::<crate::contacts_extra::ExtraStore>();
        let m = es.0.lock().unwrap();
        m.clone()
    };
    let d = store.0.lock().unwrap();
    let cfg = &d.config;
    let policies = if cfg.policies.is_empty() { default_policies() } else { cfg.policies.clone() };

    let mut follow: Vec<Value> = Vec::new();
    let mut convert: Vec<Value> = Vec::new();
    let mut total_due = 0usize;

    for pol in &policies {
        if !pol.enabled || pol.daily_max == 0 { continue; }
        let mut bucket: Vec<(i64, &Friend)> = d.friends.iter()
            .filter(|f| f.enabled)
            .filter(|f| f.tags.first().cloned().unwrap_or_else(|| "未分类".into()) == pol.tag)
            .filter_map(|f| {
                let days = days_since(&f.last_greet_at);
                if days >= pol.interval_days { Some((days, f)) } else { None }
            })
            .collect();
        total_due += bucket.len();
        bucket.sort_by(|a, b| {
            let an = a.1.last_greet_at.trim().is_empty();
            let bn = b.1.last_greet_at.trim().is_empty();
            bn.cmp(&an).then(b.0.cmp(&a.0))
        });
        // 作战台展示全部到期的人，不再按每日上限截断
        // （每日上限只在「每日问候」页生效，避免一天打扰太多人）
        for (days, f) in bucket {
            let honorific = if f.honorific.trim().is_empty() {
                infer_honorific(&f.name).unwrap_or_else(|| f.name.clone())
            } else { f.honorific.clone() };
            follow.push(serde_json::json!({
                "kind": "follow",
                "friendId": f.id,
                "name": f.name,
                "honorific": honorific,
                "tag": pol.tag,
                "reason": if f.last_greet_at.trim().is_empty() {
                    "还没联系过".to_string()
                } else if days > 9000 { "很久没联系".to_string() } else { format!("{days} 天没联系") },
                "daysSince": if days > 9000 { -1 } else { days },
            }));
        }
    }

    // 转化：意向阶段的人，每人给一条推进建议
    for f in d.friends.iter().filter(|f| f.stage == "intent") {
        let honorific = if f.honorific.trim().is_empty() {
            infer_honorific(&f.name).unwrap_or_else(|| f.name.clone())
        } else { f.honorific.clone() };
        let ds = { let x = days_since(&f.last_greet_at); if x > 9000 { -1i64 } else { x } };
        let stuck = extras.get(&f.id).map(|e| e.stuck_reason.clone()).unwrap_or_default();
        // 标了卡点 + 超过提醒天数没联系 → 该推了
        let remind_days = if cfg.convert_remind_days > 0 { cfg.convert_remind_days } else { 3 };
        let needs_followup = cfg.convert_remind_enabled
            && !stuck.is_empty()
            && (ds < 0 || ds >= remind_days);
        convert.push(serde_json::json!({
            "kind": "convert",
            "friendId": f.id,
            "name": f.name,
            "honorific": honorific,
            "tag": f.tags.first().cloned().unwrap_or_default(),
            "reason": if f.note.is_empty() { "已表达意向".to_string() } else { f.note.clone() },
            "daysSince": ds,
            "stuckReason": stuck,
            "needsFollowUp": needs_followup,
        }));
    }

    Ok(serde_json::json!({
        "ok": true,
        "followCount": follow.len(),
        "convertCount": convert.len(),
        "follow": follow,
        "convert": convert,
        "acquire": [],
        "totalDue": total_due,
    }))
}

/// 设置某个联系人的阶段
#[tauri::command]
pub fn friend_set_stage(
    store: tauri::State<'_, GreetStore>,
    id: String,
    stage: String,
) -> AppResult<Value> {
    let mut d = store.0.lock().unwrap();
    if let Some(f) = d.friends.iter_mut().find(|x| x.id == id) {
        f.stage = stage;
    } else {
        return Err(AppError::Message("找不到该联系人".into()));
    }
    save(&d)?;
    Ok(serde_json::json!({ "ok": true }))
}


/// 统一的发送+记账（前提：微信当前打开的已经是这个人）
async fn greet_do_send(
    app: tauri::AppHandle,
    lock: tauri::State<'_, crate::wechat::WxLock>,
    history: tauri::State<'_, crate::wechat::HistoryStore>,
    name: String,
    honorific: String,
    text: String,
) -> AppResult<Value> {
    use tauri::Manager;
    let a3 = lock.0.clone();
    let t2 = text.clone();
    let sent = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("greetsend_{stamp}.txt"));
        std::fs::write(&p, &t2).map_err(|e| AppError::Message(format!("写临时文件: {e}")))?;
        let r = crate::wechat::run_bridge_public(&a3, &["send".into(), p.to_string_lossy().to_string()], 25);
        let _ = std::fs::remove_file(&p);
        r
    }).await.map_err(|e| AppError::Message(format!("任务失败: {e}")))?;

    let ok = sent.as_ref().map(|v| v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false)).unwrap_or(false);
    if !ok {
        let msg = sent.as_ref().ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| "发送失败".into());
        return Ok(serde_json::json!({ "ok": false, "honorific": honorific, "message": msg }));
    }

    // 记账：更新最后问候时间 + 写发送历史
    {
        let st = app.state::<GreetStore>();
        let mut d = st.0.lock().unwrap();
        if let Some(f) = d.friends.iter_mut().find(|x| x.name == name) {
            f.last_greet_at = chrono::Local::now().to_rfc3339();
        }
        let _ = save(&d);
    }
    // 发送历史由 bridge send 内部统一记录，这里不再重复写
    let _ = &history;
    Ok(serde_json::json!({ "ok": true, "honorific": honorific, "message": format!("已发给「{}」", honorific) }))
}
