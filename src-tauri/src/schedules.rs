//! 定时任务：到点自动执行智能体任务（本地调度器）
use chrono::Datelike;
use crate::error::AppResult;
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScheduleItem {
    pub id: String,
    pub name: String,
    /// cron 风格简化：daily HH:MM 或 interval N 分钟
    /// kind: "daily" | "interval"
    pub kind: String,
    /// daily 的 HH:MM（本地时区）
    pub daily_time: String,
    /// weekly 的星期几（1=周一 … 7=周日，ISO 编号），仅 kind=weekly 时有效
    #[serde(default, rename = "weeklyDay")]
    pub weekly_day: u32,
    /// daily/weekly 共用：HH:MM（weekly 也用 daily_time 字段存时刻）
    #[serde(default)]
    pub _unused_weekly_time: String,
    /// interval 的间隔分钟
    pub interval_mins: u64,
    /// 执行内容（作为 prompt 发给智能体）
    pub prompt: String,
    /// 执行工作台：office | devenv | chat
    pub workspace: String,
    /// 使用引擎（web 固定走中继）
    pub engine: String,
    pub web_provider: String,
    /// enabled | disabled
    pub status: String,
    pub last_run_at: String,
    pub last_result: String,
    pub created_at: String,
    /// idle | running | cancelling（运行时状态，不持久化意义但简单起见持久化）
    pub run_state: String,
    /// 上次运行的产物摘要（如 "备忘：xxx" / "文件：outputs/a.md"）
    #[serde(default)]
    pub last_artifacts: Vec<String>,
}

impl Default for ScheduleItem {
    fn default() -> Self {
        Self {
            weekly_day: 1,
            _unused_weekly_time: String::new(),
            id: String::new(),
            name: String::new(),
            kind: "daily".into(),
            daily_time: "08:00".into(),
            interval_mins: 60,
            prompt: String::new(),
            workspace: "chat".into(),
            engine: "web".into(),
            web_provider: "deepseek".into(),
            status: "enabled".into(),
            last_run_at: String::new(),
            last_result: String::new(),
            created_at: String::new(),
            run_state: "idle".into(),
            last_artifacts: vec![],
        }
    }
}

pub struct ScheduleStore(pub Mutex<Vec<ScheduleItem>>);

/// 运行中任务的取消标志：schedule_id -> AtomicBool
pub struct CancelFlags(pub Mutex<std::collections::HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>>);

fn file_path() -> std::path::PathBuf {
    app_data_dir().join("schedules.json")
}

fn load_from_disk() -> Vec<ScheduleItem> {
    std::fs::read_to_string(file_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_to_disk(items: &[ScheduleItem]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(file_path(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn load_all() -> Vec<ScheduleItem> {
    load_from_disk()
}

#[tauri::command]
pub fn schedule_list(state: State<'_, ScheduleStore>) -> AppResult<Vec<ScheduleItem>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn schedule_save(state: State<'_, ScheduleStore>, item: ScheduleItem) -> AppResult<ScheduleItem> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    if item.id.is_empty() {
        item.id = format!("sch-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = now();
    }
    if let Some(pos) = items.iter().position(|s| s.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.push(item.clone());
    }
    save_to_disk(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn schedule_delete(state: State<'_, ScheduleStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|s| s.id != id);
    save_to_disk(&items)?;
    Ok(())
}

/// 手动立即执行
#[tauri::command]
pub async fn schedule_run_now(app: AppHandle, state: State<'_, ScheduleStore>, id: String) -> AppResult<()> {
    let item = {
        let items = state.0.lock().unwrap();
        items.iter().find(|x| x.id == id).cloned()
    };
    let Some(item) = item else {
        return Err(crate::error::AppError::Message("任务不存在".into()));
    };
    if item.run_state == "running" {
        return Err(crate::error::AppError::Message("任务正在执行中".into()));
    }
    tauri::async_runtime::spawn(async move {
        run_scheduled(app, item).await;
    });
    Ok(())
}

/// 中止运行中的任务（当前步骤结束后停止）
#[tauri::command]
pub fn schedule_cancel(app: AppHandle, state: State<'_, ScheduleStore>, id: String) -> AppResult<()> {
    use std::sync::atomic::AtomicBool;
    // 置取消标志
    let flags = app.state::<CancelFlags>();
    if let Some(flag) = flags.0.lock().unwrap().get(&id) {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    // 标记 cancelling
    let mut items = state.0.lock().unwrap();
    if let Some(x) = items.iter_mut().find(|x| x.id == id) {
        if x.run_state == "running" {
            x.run_state = "cancelling".into();
        }
    }
    Ok(())
}

/// 下次执行时间（ISO，供前端倒计时）
#[tauri::command]
pub fn schedule_next_run(state: State<'_, ScheduleStore>, id: String) -> AppResult<String> {
    let items = state.0.lock().unwrap();
    let Some(x) = items.iter().find(|x| x.id == id) else {
        return Err(crate::error::AppError::Message("任务不存在".into()));
    };
    Ok(next_run_time(x))
}

fn next_run_time(x: &ScheduleItem) -> String {
    let now_l = chrono::Local::now();
    match x.kind.as_str() {
        "daily" => {
            let parts: Vec<&str> = x.daily_time.split(':').collect();
            let (h, m) = (parts.first().and_then(|v| v.parse().ok()).unwrap_or(8), parts.get(1).and_then(|v| v.parse().ok()).unwrap_or(0));
            let today_target = now_l.date_naive().and_hms_opt(h, m, 0).unwrap();
            let target = if now_l.naive_local() < today_target { today_target } else { now_l.date_naive().succ_opt().unwrap_or(now_l.date_naive()).and_hms_opt(h, m, 0).unwrap() };
            format!("{}+08:00", target.format("%Y-%m-%dT%H:%M:%S"))
        }
        "interval" => {
            let mins = x.interval_mins.max(1);
            let next = match chrono::DateTime::parse_from_rfc3339(&x.last_run_at) {
                Ok(t) => t.with_timezone(&chrono::Local) + chrono::Duration::minutes(mins as i64),
                Err(_) => now_l,
            };
            next.to_rfc3339()
        }
        _ => String::new(),
    }
}

#[tauri::command]
pub fn schedule_toggle(state: State<'_, ScheduleStore>, id: String) -> AppResult<Vec<ScheduleItem>> {
    let mut items = state.0.lock().unwrap();
    if let Some(s) = items.iter_mut().find(|s| s.id == id) {
        s.status = if s.status == "enabled" { "disabled".into() } else { "enabled".into() };
    }
    save_to_disk(&items)?;
    Ok(items.clone())
}

/// 跨平台系统通知：macOS osascript / Windows PowerShell Toast / Linux notify-send
pub fn notify_system(title: &str, body: &str) {
    let esc = |t: &str| t.replace('\\', "\\\\").replace('"', "\\\"");
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display notification \"{}\" with title \"{}\" sound name \"Glass\"",
            esc(body),
            esc(title)
        );
        std::process::Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .spawn()
            .ok();
    }
    #[cfg(target_os = "windows")]
    {
        // PowerShell Toast（BurntToast 不依赖；用系统 API 最简方式）
        let ps = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('风合智能体平台').Show([Windows.UI.Notifications.ToastNotification]::new([Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02).CreateTextChild('{}','{}')))",
            esc(title),
            esc(body)
        );
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &ps])
            .spawn()
            .ok();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("notify-send")
            .arg(title)
            .arg(body)
            .spawn()
            .ok();
    }
}

/// daily_time HH:MM 是否到了当次窗口（上次运行不在今天的该时刻之后 且 现在已过该时刻）
fn daily_due(item: &ScheduleItem, now_t: chrono::NaiveTime) -> bool {
    let parts: Vec<&str> = item.daily_time.split(':').collect();
    if parts.len() != 2 {
        return false;
    }
    let h: u32 = parts[0].parse().unwrap_or(99);
    let m: u32 = parts[1].parse().unwrap_or(99);
    let (ok_h, ok_m) = match (h, m) {
        (hh, mm) if hh < 24 && mm < 60 => (hh, mm),
        _ => return false,
    };
    let target = chrono::NaiveTime::from_hms_opt(ok_h, ok_m, 0).unwrap();
    now_t >= target
}

/// 调度循环：每 30 秒检查一次到期任务，到点后端直接执行（结果写任务台 + schedule.last_result）
pub fn spawn_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let now_t = chrono::Local::now().time();
            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
            let state = app.state::<ScheduleStore>();
            let due: Vec<ScheduleItem> = {
                let items = state.0.lock().unwrap();
                items
                    .iter()
                    .filter(|s| {
                        if s.status != "enabled" {
                            return false;
                        }
                        match s.kind.as_str() {
                            "daily" => {
                                // 今天该时刻后未跑过
                                daily_due(s, now_t) && !s.last_run_at.starts_with(&today)
                            }
                            "weekly" => {
                                // ISO：周一=1…周日=7
                                let iso = chrono::Local::now().weekday().number_from_monday();
                                iso == s.weekly_day.clamp(1, 7) && daily_due(s, now_t) && !s.last_run_at.starts_with(&today)
                            }
                            "interval" => {
                                if s.last_run_at.is_empty() {
                                    true
                                } else {
                                    match chrono::DateTime::parse_from_rfc3339(&s.last_run_at) {
                                        Ok(t) => {
                                            (chrono::Local::now() - t.with_timezone(&chrono::Local)).num_minutes() >= s.interval_mins as i64
                                        }
                                        Err(_) => true,
                                    }
                                }
                            }
                            _ => false,
                        }
                    })
                    .cloned()
                    .collect()
            };
            drop(state);
            for item in due {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    run_scheduled(app, item).await;
                });
            }
        }
    });
}

/// 执行一个到点的定时任务：走 web 引擎跑一轮 agent，结果写任务台
async fn run_scheduled(app: AppHandle, item: ScheduleItem) {
    // 记录运行前快照（memo ids + outputs 文件），完成后对比得出本次产物
    let memo_before: std::collections::HashSet<String> = {
        let store = app.state::<crate::memo::MemoStore>();
        let guard = store.0.lock().unwrap();
        guard.iter().map(|m| m.id.clone()).collect()
    };
    let outputs_dir = crate::paths::workspace_root(None).join("outputs");
    let files_before: std::collections::HashSet<String> = std::fs::read_dir(&outputs_dir)
        .map(|rd| rd.flatten().filter(|e| e.path().is_file()).map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();

    // 注册取消标志 + 标记运行
    {
        let flags = app.state::<CancelFlags>();
        flags.0.lock().unwrap().insert(item.id.clone(), std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
        let state = app.state::<ScheduleStore>();
        let mut items = state.0.lock().unwrap();
        if let Some(s) = items.iter_mut().find(|s| s.id == item.id) {
            s.last_run_at = now();
            s.run_state = "running".into();
        }
        let _ = save_to_disk(&items);
    }
    let session_id = format!("{}-sch-{}", item.workspace, chrono::Local::now().timestamp_millis());
    let prompt = format!(
        "【定时任务 {}】请执行：{}\n完成后把关键结论写入工作备忘（memo_write）。",
        item.name, item.prompt
    );
    // 注册任务台追踪（任务卡在"任务"页可见）
    crate::agent::register_task_track_pub(
        &app,
        &format!("⏰ {}", item.name),
        &item.prompt,
        "schedule",
        &session_id,
        &item.engine,
    );
    let req = crate::types::AgentTurnRequest {
        prompt,
        session_id: session_id.clone(),
        model: String::new(),
        history: vec![],
        attachments: vec![],
        skills: vec![],
        workspace_dir: String::new(),
        llm_mode: item.engine.clone(),
        web_providers: vec![item.web_provider.clone()],
        agent_extra: String::new(),
    };
    // 取消检查：已请求中止则跳过执行
    let cancelled = {
        let flags = app.state::<CancelFlags>();
        let guard = flags.0.lock().unwrap();
        guard.get(&item.id).map(|f| f.load(std::sync::atomic::Ordering::Relaxed)).unwrap_or(false)
    };
    let result = if cancelled {
        Ok(crate::agent::AgentTurnResult { content: "（已中止）".into(), reasoning: String::new(), tool_calls: vec![], steps: 0, cancelled: true })
    } else {
        crate::agent::run_agent_turn(app.clone(), app.state::<crate::store::SettingsStore>(), app.state::<crate::agent::AgentRuntime>(), req).await
    };
    // 产物差集：memo 新增 + outputs 新文件
    let mut artifacts: Vec<String> = Vec::new();
    {
        let store = app.state::<crate::memo::MemoStore>();
        let memos = store.0.lock().unwrap();
        for m in memos.iter() {
            if !memo_before.contains(&m.id) {
                let title = if m.title.is_empty() { m.content.chars().take(24).collect() } else { m.title.clone() };
                artifacts.push(format!("memo:{}|{}", m.id, title));
            }
        }
    }
    if let Ok(rd) = std::fs::read_dir(&outputs_dir) {
        for e in rd.flatten() {
            if e.path().is_file() {
                let name = e.file_name().to_string_lossy().to_string();
                if !files_before.contains(&name) {
                    artifacts.push(format!("file:outputs/{}|{}", name, name));
                }
            }
        }
    }

    let state = app.state::<ScheduleStore>();
    let mut items = state.0.lock().unwrap();
    if let Some(s) = items.iter_mut().find(|s| s.id == item.id) {
        if !artifacts.is_empty() {
            s.last_artifacts = artifacts;
        }
        s.last_result = match &result {
            Ok(r) if r.cancelled => "⏹ 已中止".to_string(),
            Ok(r) => {
                let head: String = r.content.chars().take(80).collect();
                format!("✅ {head}")
            }
            Err(e) => format!("❌ {e}"),
        };
        s.run_state = "idle".into();
    }
    let (arts, digest) = {
        let this = items.iter().find(|x| x.id == item.id);
        (
            this.map(|x| x.last_artifacts.clone()).unwrap_or_default(),
            this.map(|x| x.last_result.clone()).unwrap_or_default(),
        )
    };
    let digest_for_track = digest.clone();
    // 任务台收尾（摘要/产物写入任务卡）
    crate::agent::finish_task_track_by_session(
        &app,
        &session_id,
        &digest_for_track,
        if digest_for_track.starts_with('✅') { "done" } else if digest_for_track.starts_with('❌') { "failed" } else { "done" },
    );
    let _ = save_to_disk(&items);
    drop(items);
    let _ = app.emit("schedule-ran", serde_json::json!({ "id": item.id, "name": item.name, "artifacts": arts }));
    {
        let flags = app.state::<CancelFlags>();
        flags.0.lock().unwrap().remove(&item.id);
    }
    // 系统通知
    if digest.starts_with('✅') {
        notify_system("定时任务完成", &format!("{}：{}", item.name, digest.chars().skip(2).take(60).collect::<String>()));
    } else if digest.starts_with('❌') {
        notify_system("定时任务失败", &format!("{}：{}", item.name, digest.chars().skip(2).take(60).collect::<String>()));
    }
}

#[cfg(test)]
mod daily_due_tests {
    use super::*;

    fn item(time: &str) -> ScheduleItem {
        let mut i = ScheduleItem::default();
        i.daily_time = time.to_string();
        i
    }

    fn t(h: u32, m: u32) -> chrono::NaiveTime {
        chrono::NaiveTime::from_hms_opt(h, m, 0).unwrap()
    }

    #[test]
    fn test_before_target_not_due() {
        assert!(!daily_due(&item("08:00"), t(7, 59)));
    }

    #[test]
    fn test_at_and_after_target_due() {
        assert!(daily_due(&item("08:00"), t(8, 0)));
        assert!(daily_due(&item("08:00"), t(15, 30)));
    }

    #[test]
    fn test_invalid_time_not_due() {
        assert!(!daily_due(&item("25:99"), t(23, 59)));
        assert!(!daily_due(&item("bad"), t(8, 0)));
        assert!(!daily_due(&item("8"), t(8, 0)));
    }

    #[test]
    fn test_midnight_edge() {
        assert!(daily_due(&item("00:00"), t(0, 0)));
        assert!(!daily_due(&item("00:00"), t(23, 59)) == false); // 00:00 全天都 >=
    }
}
