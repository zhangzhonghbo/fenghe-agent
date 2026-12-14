//! 内容工厂：选题 → 口播稿 → 成片 → 发布 → 数据
//!
//! 核心差异：选题来自**真实客户提问**（微信对话），不是从热榜抄。
//! 视频生产复用 ~/FengheWorkspace/video_factory.py（已在生产环境验证）。

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::State;

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

fn store_file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("content.json")
}

// ==================== 数据模型 ====================

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub id: String,
    /// 选题标题（一句话）
    pub title: String,
    /// 来源：customer（客户提问）/ hot（热榜）/ manual（手动）
    pub source: String,
    /// 客户问了几次（决定优先级，热榜/手动为 0）
    pub frequency: u32,
    /// 客户原话或热点描述
    pub detail: String,
    /// new | scripted | producing | produced | published
    pub status: String,
    /// 关联的项目目录名（出片后填）
    pub slug: String,
    /// 成片路径
    pub video_path: String,
    /// 已发布平台
    pub platforms: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContentProject {
    pub id: String,
    pub topic_id: String,
    pub slug: String,
    pub title: String,
    /// 4 段口播稿
    pub lines: Vec<String>,
    /// 4 帧 × 4 卡：head / sub / cards[[name,desc]] / note
    pub frames: serde_json::Value,
    pub video_path: String,
    pub duration: f64,
    /// ready | producing | failed
    pub status: String,
    pub platforms: Vec<String>,
    pub created_at: String,
    /// 视频形式：avatar（数字人，默认）| handdrawn（手绘）
    #[serde(default)]
    pub form: String,
    /// 手绘分镜（scenes 数组）
    #[serde(default)]
    pub hd_storyboard: serde_json::Value,
    /// 手绘素材目录（绝对路径）
    #[serde(default)]
    pub hd_asset_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ContentStoreData {
    pub topics: Vec<Topic>,
    pub projects: Vec<ContentProject>,
}

pub struct ContentStore(pub Mutex<ContentStoreData>);

impl Default for ContentStore {
    fn default() -> Self {
        Self(Mutex::new(ContentStoreData::default()))
    }
}

pub fn load_all() -> ContentStoreData {
    std::fs::read_to_string(store_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// 供 handdrawn 模块复用
pub fn save_store(d: &ContentStoreData) -> AppResult<()> {
    save_all(d)
}

fn save_all(d: &ContentStoreData) -> AppResult<()> {
    std::fs::create_dir_all(crate::paths::app_data_dir())?;
    std::fs::write(store_file(), serde_json::to_string_pretty(d)?)?;
    Ok(())
}

// ==================== 选题池 ====================

#[tauri::command]
pub fn content_topics(state: State<'_, ContentStore>) -> AppResult<Vec<Topic>> {
    Ok(state.0.lock().unwrap().topics.clone())
}

#[tauri::command]
pub fn content_topic_save(state: State<'_, ContentStore>, topic: Topic) -> AppResult<Vec<Topic>> {
    let mut d = state.0.lock().unwrap();
    let mut t = topic;
    if t.title.trim().is_empty() {
        return Err(AppError::Message("选题标题不能为空".into()));
    }
    if t.id.trim().is_empty() {
        t.id = format!("tp-{}", uuid::Uuid::new_v4().simple());
        t.created_at = now();
        if t.status.is_empty() { t.status = "new".into(); }
        if t.source.is_empty() { t.source = "manual".into(); }
        d.topics.insert(0, t);
    } else if let Some(pos) = d.topics.iter().position(|x| x.id == t.id) {
        d.topics[pos] = t;
    }
    save_all(&d)?;
    Ok(d.topics.clone())
}

#[tauri::command]
pub fn content_topic_delete(state: State<'_, ContentStore>, id: String) -> AppResult<Vec<Topic>> {
    let mut d = state.0.lock().unwrap();
    d.topics.retain(|x| x.id != id);
    save_all(&d)?;
    Ok(d.topics.clone())
}

// ==================== 成片项目 ====================

#[tauri::command]
pub fn content_projects(state: State<'_, ContentStore>) -> AppResult<Vec<ContentProject>> {
    Ok(state.0.lock().unwrap().projects.clone())
}

#[tauri::command]
pub fn content_project_save(
    state: State<'_, ContentStore>,
    project: ContentProject,
) -> AppResult<Vec<ContentProject>> {
    let mut d = state.0.lock().unwrap();
    let mut p = project;
    if p.id.trim().is_empty() {
        p.id = format!("cp-{}", uuid::Uuid::new_v4().simple());
        p.created_at = now();
        if p.status.is_empty() { p.status = "ready".into(); }
        d.projects.insert(0, p);
    } else if let Some(pos) = d.projects.iter().position(|x| x.id == p.id) {
        d.projects[pos] = p;
    }
    save_all(&d)?;
    Ok(d.projects.clone())
}

#[tauri::command]
pub fn content_project_delete(state: State<'_, ContentStore>, id: String) -> AppResult<Vec<ContentProject>> {
    let mut d = state.0.lock().unwrap();
    d.projects.retain(|x| x.id != id);
    save_all(&d)?;
    Ok(d.projects.clone())
}

// ==================== 导出 JSON（给高级客户手工改）====================

#[tauri::command]
pub fn content_export_json(state: State<'_, ContentStore>, projectId: String) -> AppResult<String> {
    let d = state.0.lock().unwrap();
    let p = d
        .projects
        .iter()
        .find(|x| x.id == projectId)
        .ok_or_else(|| AppError::Message("找不到这个项目".into()))?;

    let frames: Vec<serde_json::Value> = p
        .frames
        .as_array()
        .map(|a| a.clone())
        .unwrap_or_default();

    let cfg = serde_json::json!({
        "slug": p.slug,
        "title": p.title,
        "lines": p.lines,
        "cover": [
            p.title.chars().take(8).collect::<String>(),
            p.lines.first().map(|l| l.chars().take(10).collect::<String>()).unwrap_or_default(),
            "内容工厂",
            "时位势人",
            "先观天",
            "看清局势再动手"
        ],
        "end_sub": p.lines.last().map(|l| l.chars().take(20).collect::<String>()).unwrap_or_default(),
        "frames": frames,
    });

    let out_dir = home_workspace().join("video_template");
    std::fs::create_dir_all(&out_dir)?;
    let path = out_dir.join(format!("{}.json", p.slug.replace('/', "-")));
    std::fs::write(&path, serde_json::to_string_pretty(&cfg)?)?;
    Ok(path.to_string_lossy().to_string())
}

// ==================== 辅助 ====================

fn home_workspace() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
        .join("FengheWorkspace")
}

// ==================== 测试 ====================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_topic_defaults() {
        let t = Topic::default();
        assert!(t.status.is_empty());
        assert!(t.platforms.is_empty());
    }

    #[test]
    fn test_serialize_roundtrip() {
        let d = ContentStoreData {
            topics: vec![Topic {
                id: "tp-1".into(),
                title: "账上没钱怎么办".into(),
                source: "customer".into(),
                frequency: 5,
                ..Default::default()
            }],
            projects: vec![],
        };
        let s = serde_json::to_string(&d).unwrap();
        let back: ContentStoreData = serde_json::from_str(&s).unwrap();
        assert_eq!(back.topics.len(), 1);
        assert_eq!(back.topics[0].frequency, 5);
    }
}

// ==================== 从微信提取选题（核心差异化）====================

/// 从近 30 天的微信会话里提取客户高频问题，转成选题
/// chatNames 为空则只读当前打开的会话
#[tauri::command]
pub async fn content_extract_topics(
    app: tauri::AppHandle,
    new_only: Option<bool>,
) -> AppResult<serde_json::Value> {
    use tauri::Manager;

    let content_state = app.state::<ContentStore>();
    let existing_titles: Vec<String> = {
        let d = content_state.0.lock().unwrap();
        d.topics.iter().map(|t| t.title.clone()).collect()
    };

    // 1) 读当前会话的消息（避遍历全部会话：太慢且会打扰用户）
    let lock = app.state::<crate::wechat::WxLock>();
    let lock_arc = lock.0.clone();
    let cur = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&lock_arc, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("读取失败: {e}")))??;

    let chat_title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("当前会话").to_string();
    let mut texts: Vec<String> = Vec::new();
    if let Some(msgs) = cur.get("messages").and_then(|m| m.as_array()) {
        for m in msgs {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
            let t = m.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
            if kind == "text" && t.chars().count() >= 4 && !t.starts_with('[') {
                texts.push(t.to_string());
            }
        }
    }

    if texts.is_empty() {
        return Err(AppError::Message(
            "当前会话没有可用的文字消息。请先在微信里点开一个有客户咨询的对话，再来提取。".into(),
        ));
    }

    // 2) 交给模型归纳成选题
    let joined = texts.join("\n");
    let existing_hint = if existing_titles.is_empty() {
        String::new()
    } else {
        format!("\n\n已经做过的选题（不要重复）：\n{}", existing_titles.join("\n"))
    };

    let system = format!(
        "你是内容选题分析师。下面是老板和客户在微信上的真实对话。\n\
         任务：从中提炼出**客户真正困惑的问题**，变成可以直接做短视频的选题。\n\n\
         要求：\n\
         1. 每个选题必须对应客户真实说过的困惑，不要编造\n\
         2. 标题要具体、有痛点，不要空泛（「现金流管理」是差的，「账上没钱先别借钱」是好的）\n\
         3. 按出现频率和痛点强度排序，最多 6 个\n\
         4. 每个选题给出：标题（≤14字）、客户原话摘要（≤30字）、强度（1-5）\n\
         {existing_hint}\n\n\
         输出严格的 JSON 数组，不要任何其他文字：\n\
         [{{\"title\":\"...\",\"detail\":\"...\",\"strength\":4}}]"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(format!("会话：{chat_title}\n\n对话内容：\n{joined}")),
        ],
        None,
    )
    .await?;

    // 3) 解析 JSON（容错：截取第一个 [ 到最后一个 ]）
    let raw = outcome.content;
    let parsed = extract_json_array(&raw);

    let mut created = Vec::new();
    {
        let mut d = content_state.0.lock().unwrap();
        for item in parsed {
            let title = item.get("title").and_then(|t| t.as_str()).unwrap_or("").trim().to_string();
            if title.is_empty() { continue; }
            if title.chars().count() > 30 { continue; }
            // 去重（标题高度相似就跳过）
            if d.topics.iter().any(|t| similar_title(&t.title, &title)) { continue; }
            let strength = item.get("strength").and_then(|s| s.as_u64()).unwrap_or(3) as u32;
            let t = Topic {
                id: format!("tp-{}", uuid::Uuid::new_v4().simple()),
                title: title.clone(),
                source: "customer".into(),
                frequency: strength,
                detail: item.get("detail").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                status: "new".into(),
                created_at: now(),
                ..Default::default()
            };
            d.topics.insert(0, t);
            created.push(title);
        }
        if !created.is_empty() { save_all(&d)?; }
    }

    Ok(serde_json::json!({
        "chatTitle": chat_title,
        "messageCount": texts.len(),
        "created": created.len(),
        "titles": created,
    }))
}

/// 从模型输出里尽量抠出 JSON 数组
fn extract_json_array(s: &str) -> Vec<serde_json::Value> {
    if let Ok(v) = serde_json::from_str::<Vec<serde_json::Value>>(s.trim()) {
        return v;
    }
    if let (Some(a), Some(b)) = (s.find('['), s.rfind(']')) {
        if b > a {
            if let Ok(v) = serde_json::from_str::<Vec<serde_json::Value>>(&s[a..=b]) {
                return v;
            }
        }
    }
    Vec::new()
}

/// 标题相似判断：共同前缀 ≥ 4 字，或短标题被长标题包含
fn similar_title(a: &str, b: &str) -> bool {
    let a: String = a.chars().filter(|c| !c.is_whitespace()).collect();
    let b: String = b.chars().filter(|c| !c.is_whitespace()).collect();
    if a.is_empty() || b.is_empty() { return false; }
    if a == b { return true; }
    // 共同前缀
    let common = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
    if common >= 4 { return true; }
    // 包含关系（短的要够长才判重，避免「钱」这种单字误判）
    let (short, long) = if a.chars().count() <= b.chars().count() { (&a, &b) } else { (&b, &a) };
    short.chars().count() >= 5 && long.contains(short.as_str())
}

#[cfg(test)]
mod extract_tests {
    use super::*;

    #[test]
    fn test_extract_json_plain() {
        let v = extract_json_array(r#"[{"title":"a"},{"title":"b"}]"#);
        assert_eq!(v.len(), 2);
    }

    #[test]
    fn test_extract_json_with_noise() {
        let v = extract_json_array("好的，这是结果：\n[{\"title\":\"x\"}]\n希望有帮助");
        assert_eq!(v.len(), 1);
    }

    #[test]
    fn test_extract_json_invalid() {
        assert!(extract_json_array("没有数组").is_empty());
    }

    #[test]
    fn test_similar_title() {
        assert!(similar_title("账上没钱先别借钱", "账上没钱怎么办"));
        assert!(!similar_title("账上没钱", "年度目标怎么定"));
    }
}

// ==================== 出片（调 video_factory.py）====================

/// 生成完整项目配置（口播稿 + 16卡），供出片使用
fn build_project_config(p: &ContentProject) -> serde_json::Value {
    let frames: Vec<serde_json::Value> = p.frames.as_array().cloned().unwrap_or_default();
    let cover_main: String = p.lines.first().and_then(|l| l.split(['。', '，', '！', '？']).next()).unwrap_or("").chars().take(8).collect();
    let cover_sub: String = p.lines.first()
        .and_then(|l| l.split(['。', '，', '！', '？']).nth(1))
        .unwrap_or("").chars().take(10).collect();

    serde_json::json!({
        "slug": p.slug,
        "title": p.title,
        "force": true,
        "lines": p.lines,
        "cover": [cover_main, cover_sub, "内容工厂", "时位势人", "先观天", "看清局势再动手"],
        "end_sub": p.lines.last().map(|l| l.chars().take(20).collect::<String>()).unwrap_or_default(),
        "frames": frames,
    })
}

/// 调 video_factory 出片（后台执行，进度走 content-progress 事件）
#[tauri::command]
pub fn content_produce(
    app: tauri::AppHandle,
    project_id: String,
) -> AppResult<serde_json::Value> {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use tauri::{Emitter, Manager};

    let state = app.state::<ContentStore>();
    let project = {
        let d = state.0.lock().unwrap();
        d.projects.iter().find(|x| x.id == project_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到该项目".into()))?;

    if project.lines.len() != 4 {
        return Err(AppError::Message("口播稿必须正好 4 段".into()));
    }
    if project.slug.trim().is_empty() {
        return Err(AppError::Message("项目 slug 为空".into()));
    }

    let ws = home_workspace();
    let factory = ws.join("video_factory.py");
    if !factory.exists() {
        return Err(AppError::Message("视频工厂脚本不存在，请检查安装".into()));
    }

    // 写配置到 video_template/
    let cfg = build_project_config(&project);
    let tpl_dir = ws.join("video_template");
    std::fs::create_dir_all(&tpl_dir)?;
    let cfg_path = tpl_dir.join(format!("factory_{}.json", project.slug));
    std::fs::write(&cfg_path, serde_json::to_string_pretty(&cfg)?)?;

    // 标记 producing
    {
        let mut d = state.0.lock().unwrap();
        if let Some(p) = d.projects.iter_mut().find(|x| x.id == project_id) {
            p.status = "producing".into();
        }
        let _ = save_all(&d);
    }

    let pid = project_id.clone();
    let slug = project.slug.clone();
    std::thread::spawn(move || {
        let app2 = app.clone();

        let mut cmd = Command::new("python3");
        cmd.arg(&factory)
            .arg(&cfg_path)
            .current_dir(&ws)
            .env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
            .env("HF_ENDPOINT", "https://hf-mirror.com")
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app2.emit("content-progress", serde_json::json!({
                    "projectId": pid, "level": "error", "message": format!("无法启动出片: {e}")
                }));
                return;
            }
        };

        let stderr = child.stderr.take();
        let app_err = app2.clone();
        let pid_err = pid.clone();
        let err_t = stderr.map(|se| {
            std::thread::spawn(move || {
                for line in BufReader::new(se).lines().flatten() {
                    if line.trim().is_empty() { continue; }
                    let _ = app_err.emit("content-progress", serde_json::json!({
                        "projectId": pid_err, "level": "info", "message": humanize(&line)
                    }));
                }
            })
        });

        if let Some(so) = child.stdout.take() {
            for line in BufReader::new(so).lines().flatten() {
                if line.trim().is_empty() { continue; }
                let _ = app2.emit("content-progress", serde_json::json!({
                    "projectId": pid, "level": "info", "message": humanize(&line)
                }));
            }
        }
        if let Some(t) = err_t { let _ = t.join(); }
        let status = child.wait().ok();
        let success = status.map(|s| s.success()).unwrap_or(false);

        // 找产物
        let video = ws.join("outputs/口播").join(&slug).join("renders/video-vertical.mp4");
        let st = app2.state::<ContentStore>();
        {
            let mut d = st.0.lock().unwrap();
            if let Some(p) = d.projects.iter_mut().find(|x| x.id == pid) {
                if success && video.exists() {
                    p.status = "ready".into();
                    p.video_path = video.to_string_lossy().to_string();
                    p.duration = 0.0;
                } else {
                    p.status = "failed".into();
                }
            }
            let _ = save_all(&d);
        }

        let _ = app2.emit("content-progress", serde_json::json!({
            "projectId": pid,
            "level": if success { "done" } else { "error" },
            "message": if success { "出片完成".to_string() } else { "出片失败，请查看日志".to_string() },
            "videoPath": if success { Some(video.to_string_lossy().to_string()) } else { None }
        }));
    });

    Ok(serde_json::json!({ "ok": true, "projectId": project_id }))
}

/// 把流水线日志翻译成客户能懂的话
fn humanize(line: &str) -> String {
    let t = line.trim();
    if let Some(rest) = t.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let msg = rest[end + 1..].trim();
            if msg.contains("克隆配音") { return "正在用你的声音配音（约 5-10 分钟）".into(); }
            if msg.contains("渲染画面") { return "正在渲染视频（约 5-8 分钟）".into(); }
            if msg.contains("生成 4 卡") { return "正在生成画面卡片…".into(); }
            if msg.contains("混音") { return "正在混音…".into(); }
            if msg.contains("导出封面") { return "正在导出封面…".into(); }
            if msg.contains("建立项目") { return "准备项目…".into(); }
            if msg.contains("BGM") { return "处理背景音乐…".into(); }
            if msg.contains("结构检查") { return "检查画面…".into(); }
            if msg.contains("完成") { return "出片完成".into(); }
            return msg.to_string();
        }
    }
    t.chars().take(90).collect()
}

// ==================== 生成口播稿 + 卡片 ====================

/// 基于选题生成 4 段口播稿 + 16 张卡（可再编辑）
#[tauri::command]
pub async fn content_generate_script(
    app: tauri::AppHandle,
    topic_id: String,
) -> AppResult<ContentProject> {
    use tauri::Manager;

    let state = app.state::<ContentStore>();
    let topic = {
        let d = state.0.lock().unwrap();
        d.topics.iter().find(|x| x.id == topic_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到该选题".into()))?;

    // 知识库注入（保证事实准确）
    let kb_state = app.state::<crate::kb::KbStore>();
    let items = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &topic.title, 900);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("\n【你的业务事实资料（必须遵守）】\n{kb_block}\n")
    };

    let system = format!(
        "你是短视频口播稿编剧。老板做的是东方决策思维（时位势人框架），讲给中小老板听。\n\
         {kb_part}\n\
         写一份 60-70 秒的口播稿，正好 4 段，每段 40-55 字。\n\n\
         结构要求：\n\
         段1 = 钩子+破认知（一句反常识的话，让人停下来）\n\
         段2 = 展开痛点（说中他的处境）\n\
         段3 = 给方法或比喻（让他觉得有收获）\n\
         段4 = 立坐标+一个今晚就能做的动作\n\n\
         语言要求：口语、短句、像跟人聊天。禁止「首先/其次」「众所周知」「在这个时代」。\n\
         禁止承诺效果、禁止报价格、禁止出现「算命/占卜/吉凶」这类词。\n\n\
         同时为每段配 4 张卡片（2×2 布局），每张卡 = 名称(≤6字) + 说明(≤10字)。\n\n\
         输出严格 JSON，不要其他文字：\n\
         {{\"lines\":[\"段1\",\"段2\",\"段3\",\"段4\"],\n\
          \"frames\":[\n\
           {{\"head\":\"标题带高亮\",\"sub\":\"副标题\",\"cards\":[[\"名1\",\"说明1\"],[\"名2\",\"说明2\"],[\"名3\",\"说明3\"],[\"名4\",\"说明4\"]],\"note\":\"收束句\"}},\n\
           ...共4个\n\
          ]}}"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(format!(
                "选题：{}\n客户原话参考：{}",
                topic.title, topic.detail
            )),
        ],
        None,
    )
    .await?;

    // 解析
    let raw = outcome.content;
    let json_str = {
        let s = raw.trim();
        if let (Some(a), Some(b)) = (s.find('{'), s.rfind('}')) {
            &s[a..=b]
        } else {
            s
        }
    };
    let parsed: serde_json::Value = serde_json::from_str(json_str)
        .map_err(|e| AppError::Message(format!("模型返回格式不对：{e}")))?;

    let lines: Vec<String> = parsed
        .get("lines")
        .and_then(|l| l.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    if lines.len() != 4 {
        return Err(AppError::Message("生成的文案不是 4 段，请重试".into()));
    }
    let frames = parsed.get("frames").cloned().unwrap_or(serde_json::json!([]));

    // slug：用时间戳 + 简化标题
    let slug_core: String = topic
        .title
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_ascii())
        .take(20)
        .collect();
    let slug = if slug_core.is_empty() {
        format!("content-{}", chrono::Local::now().timestamp())
    } else {
        format!("c-{}", slug_core)
    };

    let project = ContentProject {
        id: format!("cp-{}", uuid::Uuid::new_v4().simple()),
        topic_id: topic.id.clone(),
        slug,
        title: topic.title.clone(),
        lines,
        frames,
        video_path: String::new(),
        duration: 0.0,
        status: "ready".into(),
        platforms: vec![],
        created_at: now(),
        form: "avatar".into(),
        hd_storyboard: serde_json::json!(null),
        hd_asset_dir: String::new(),
    };

    // 存起来并更新选题状态
    {
        let mut d = state.0.lock().unwrap();
        d.projects.insert(0, project.clone());
        if let Some(t) = d.topics.iter_mut().find(|x| x.id == topic.id) {
            t.status = "scripted".into();
            t.slug = project.slug.clone();
        }
        save_all(&d)?;
    }

    Ok(project)
}

// ==================== 发布包（推荐路径：零风险）====================

/// 生成发布包：按平台切好的标题 + 描述 + 话题标签
#[tauri::command]
pub async fn content_publish_pack(
    app: tauri::AppHandle,
    project_id: String,
) -> AppResult<serde_json::Value> {
    use tauri::Manager;

    let state = app.state::<ContentStore>();
    let project = {
        let d = state.0.lock().unwrap();
        d.projects.iter().find(|x| x.id == project_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到该项目".into()))?;

    // 文案可能缺失（老项目没存）→ 用标题兜底，保证发布包永远可用
    let lines: Vec<String> = if project.lines.len() == 4 {
        project.lines.clone()
    } else if project.lines.is_empty() {
        vec![project.title.clone(), String::new(), String::new(), String::new()]
    } else {
        let mut l = project.lines.clone();
        while l.len() < 4 { l.push(String::new()); }
        l.truncate(4);
        l
    };

    let full_text = lines.iter().filter(|x| !x.is_empty()).cloned().collect::<Vec<_>>().join("");
    let first_sentence = full_text
        .split(['。', '！', '？', '，'])
        .next()
        .unwrap_or(&project.title)
        .to_string();

    // 标题：直接用选题标题（一般已经够短）
    let base_title = if project.title.chars().count() <= 16 {
        project.title.clone()
    } else {
        first_sentence.clone()
    };

    // 各平台标题长度限制（超了平台会截断，这里主动切好）
    let cut = |s: &str, n: usize| -> String { s.chars().take(n).collect() };

    // 描述 = 完整口播稿（分段换行，手机上更好读）
    let desc = lines
        .iter()
        .filter(|x| !x.trim().is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("\n\n");

    // 话题标签：从标题+选题里提词，再加固定池
    let mut tags: Vec<String> = Vec::new();
    for kw in ["现金流", "决策", "老板", "经营", "创业", "管理", "战略", "危机"] {
        if full_text.contains(kw) || project.title.contains(kw) {
            tags.push(format!("#{kw}"));
        }
    }
    for t in ["#老板必看", "#经营决策", "#东方智慧"] {
        if !tags.iter().any(|x| x == t) { tags.push(t.to_string()); }
        if tags.len() >= 6 { break; }
    }

    // 视频与封面
    let video = if project.video_path.is_empty() {
        home_workspace()
            .join("outputs/口播")
            .join(&project.slug)
            .join("renders/video-vertical.mp4")
    } else {
        std::path::PathBuf::from(&project.video_path)
    };
    let cover = home_workspace()
        .join("outputs/口播")
        .join(&project.slug)
        .join("cover.png");

    // 时长、体积
    let (duration, size_mb) = probe_media(&video);

    Ok(serde_json::json!({
        "projectId": project.id,
        "slug": project.slug,
        "title": project.title,
        "videoPath": video.to_string_lossy(),
        "videoExists": video.exists(),
        "coverPath": if cover.exists() { Some(cover.to_string_lossy().to_string()) } else { None },
        "duration": duration,
        "sizeMb": size_mb,
        "titles": {
            "douyin": cut(&base_title, 30),
            "xhs": cut(&base_title, 20),
            "shipinhao": cut(&base_title, 16),
            "kuaishou": cut(&base_title, 30),
        },
        "desc": desc,
        "topics": tags.join(" "),
        "clipboardText": format!("{}\n\n{}\n\n{}", cut(&base_title, 30), desc, tags.join(" ")),
    }))
}

fn probe_media(p: &std::path::Path) -> (f64, f64) {
    let size_mb = p
        .metadata()
        .map(|m| (m.len() as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0)
        .unwrap_or(0.0);
    let duration = std::process::Command::new("/opt/homebrew/bin/ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"])
        .arg(p)
        .output()
        .ok()
        .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().ok())
        .unwrap_or(0.0);
    (duration, size_mb)
}

/// 把发布包里的视频/封面/文案打包成一个文件夹，方便 AirDrop 到手机
#[tauri::command]
pub fn content_export_pack(project_id: String) -> AppResult<String> {
    let data = load_all();
    let p = data
        .projects
        .iter()
        .find(|x| x.id == project_id)
        .ok_or_else(|| AppError::Message("找不到该项目".into()))?;

    let src_video = if p.video_path.is_empty() {
        home_workspace().join("outputs/口播").join(&p.slug).join("renders/video-vertical.mp4")
    } else {
        std::path::PathBuf::from(&p.video_path)
    };
    if !src_video.exists() {
        return Err(AppError::Message("视频文件不存在，请先出片".into()));
    }

    let out_dir = home_workspace().join("发布包").join(&p.slug);
    std::fs::create_dir_all(&out_dir)?;

    // 视频
    let dst_video = out_dir.join(format!("{}.mp4", sanitize(&p.title)));
    std::fs::copy(&src_video, &dst_video)?;

    // 封面
    let src_cover = home_workspace().join("outputs/口播").join(&p.slug).join("cover.png");
    if src_cover.exists() {
        let _ = std::fs::copy(&src_cover, out_dir.join(format!("{}_封面.png", sanitize(&p.title))));
    }

    // 文案（老项目可能没存，用标题兜底）
    let safe_lines: Vec<String> = if p.lines.is_empty() {
        vec![p.title.clone()]
    } else {
        p.lines.clone()
    };
    let full = safe_lines.join("");
    let first = full.split(['。', '！', '？', '，']).next().unwrap_or(&p.title).to_string();
    let title = if p.title.chars().count() <= 16 { p.title.clone() } else { first };
    let desc = safe_lines.join("\n\n");
    let mut tags = Vec::new();
    for kw in ["现金流", "决策", "老板", "经营", "创业", "管理", "战略", "危机"] {
        if full.contains(kw) || p.title.contains(kw) { tags.push(format!("#{kw}")); }
    }
    for t in ["#老板必看", "#经营决策", "#东方智慧"] { tags.push(t.into()); }
    tags.truncate(6);

    let txt = format!(
        "========== 发布文案 ==========\n\n\
         【抖音标题】（≤30字）\n{}\n\n\
         【小红书标题】（≤20字）\n{}\n\n\
         【视频号标题】（≤16字）\n{}\n\n\
         【描述文案】\n{}\n\n\
         【话题标签】\n{}\n\n\
         ========== 发布步骤 ==========\n\
         1. 视频传到手机（AirDrop / 微信文件传输助手）\n\
         2. 打开抖音 App → 发布 → 选这个视频\n\
         3. 粘贴上面的标题和文案\n\
         4. 手机端发布，流量比网页端更好\n",
        title.chars().take(30).collect::<String>(),
        title.chars().take(20).collect::<String>(),
        title.chars().take(16).collect::<String>(),
        desc,
        tags.join(" ")
    );
    std::fs::write(out_dir.join("发布文案.txt"), txt)?;

    Ok(out_dir.to_string_lossy().to_string())
}

/// 文件名净化：去掉路径分隔符和特殊字符
fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| if "/\\:*?\"<>|".contains(c) { '-' } else { c })
        .take(40)
        .collect()
}

/// 在访达中显示发布包
#[tauri::command]
pub fn content_reveal_path(path: String) -> AppResult<()> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(AppError::Message("路径不存在".into()));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&p)
            .status()
            .map_err(|e| AppError::Message(format!("打开访达失败: {e}")))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", p.display()))
            .status()
            .map_err(|e| AppError::Message(format!("打开资源管理器失败: {e}")))?;
    }
    Ok(())
}

#[cfg(test)]
mod pack_tests {
    use super::*;

    #[test]
    fn test_sanitize() {
        assert_eq!(sanitize("账上/没钱:先别\"借钱\""), "账上-没钱-先别-借钱-");
        assert!(sanitize(&"长".repeat(100)).chars().count() <= 40);
    }
}

// ==================== 扫描并导入已有成片 ====================

/// 扫描 ~/FengheWorkspace/outputs/口播/ 下已有的成片，导入内容工厂
/// 用于把手工/脚本做的历史成片纳入管理
#[tauri::command]
pub fn content_scan_existing(state: State<'_, ContentStore>) -> AppResult<serde_json::Value> {
    let root = home_workspace().join("outputs/口播");
    if !root.exists() {
        return Err(AppError::Message("找不到成片目录".into()));
    }

    let mut d = state.0.lock().unwrap();
    let existing_slugs: Vec<String> = d.projects.iter().map(|p| p.slug.clone()).collect();
    let mut imported: Vec<String> = Vec::new();
    let mut updated: usize = 0;

    let rd = std::fs::read_dir(&root).map_err(|e| AppError::Message(format!("读取目录失败: {e}")))?;
    for entry in rd.flatten() {
        if !entry.path().is_dir() { continue; }
        let slug = entry.file_name().to_string_lossy().to_string();

        // 已存在：只补全缺失的字段（老项目当初没存文案）
        if existing_slugs.contains(&slug) {
            let video = entry.path().join("renders/video-vertical.mp4");
            if !video.exists() { continue; }
            let lines = read_project_lines(&entry.path());
            if let Some(existing) = d.projects.iter_mut().find(|x| x.slug == slug) {
                let mut changed = false;
                if existing.lines.is_empty() && !lines.is_empty() {
                    existing.lines = lines;
                    changed = true;
                }
                if existing.video_path.is_empty() {
                    existing.video_path = video.to_string_lossy().to_string();
                    changed = true;
                }
                if existing.status != "ready" && video.exists() {
                    existing.status = "ready".into();
                    changed = true;
                }
                if existing.duration <= 0.0 {
                    let (dur, _) = probe_media(&video);
                    if dur > 0.0 { existing.duration = dur; changed = true; }
                }
                if changed { updated += 1; }
            }
            continue;
        }

        let video = entry.path().join("renders/video-vertical.mp4");
        if !video.exists() { continue; }

        // 尝试从 script.md 或 brand.json 里读标题
        let title = read_project_title(&entry.path()).unwrap_or_else(|| slug.clone());
        let (dur, _) = probe_media(&video);
        // 关键：把口播稿也读进来，否则发布包拿不到文案
        let lines = read_project_lines(&entry.path());

        d.projects.push(ContentProject {
            id: format!("cp-{}", uuid::Uuid::new_v4().simple()),
            topic_id: String::new(),
            slug: slug.clone(),
            title,
            lines,
            frames: serde_json::json!([]),
            video_path: video.to_string_lossy().to_string(),
            duration: dur,
            status: "ready".into(),
            platforms: vec![],
            created_at: now(),
            form: "avatar".into(),
            hd_storyboard: serde_json::json!(null),
            hd_asset_dir: String::new(),
        });
        imported.push(slug);
    }

    // 顺手修复卡在 producing 但没有产物的项目
    let mut fixed = 0;
    for p in d.projects.iter_mut() {
        if p.status == "producing" && (p.video_path.is_empty() || !std::path::Path::new(&p.video_path).exists()) {
            // 检查磁盘上是否有产物（可能出片成功但状态没回写）
            let v = home_workspace().join("outputs/口播").join(&p.slug).join("renders/video-vertical.mp4");
            if v.exists() {
                p.status = "ready".into();
                p.video_path = v.to_string_lossy().to_string();
                let (dur, _) = probe_media(&v);
                p.duration = dur;
            } else {
                p.status = "failed".into();
            }
            fixed += 1;
        }
    }

    if !imported.is_empty() || fixed > 0 || updated > 0 {
        save_all(&d)?;
    }

    Ok(serde_json::json!({
        "imported": imported.len(),
        "slugs": imported,
        "fixedStuck": fixed,
        "updated": updated,
    }))
}

/// 从项目目录读 4 段口播稿（brand.json 优先，其次 script.md）
fn read_project_lines(dir: &std::path::Path) -> Vec<String> {
    // 1) brand.json 的 script.lines
    if let Ok(txt) = std::fs::read_to_string(dir.join("brand.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(arr) = v.pointer("/script/lines").and_then(|x| x.as_array()) {
                let lines: Vec<String> = arr
                    .iter()
                    .filter_map(|l| l.get("text").and_then(|t| t.as_str()).map(String::from))
                    .collect();
                if !lines.is_empty() {
                    return lines;
                }
            }
        }
    }
    // 2) script.md：取正文段落（跳过标题/加粗行）
    if let Ok(txt) = std::fs::read_to_string(dir.join("script.md")) {
        let mut out: Vec<String> = Vec::new();
        for line in txt.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') || t.starts_with('>') || t.starts_with('|')
                || t.starts_with('-') || t.starts_with('*') || t.starts_with("**") {
                continue;
            }
            if t.chars().count() >= 20 {
                out.push(t.to_string());
                if out.len() == 4 { break; }
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    Vec::new()
}

/// 从项目目录推断标题
fn read_project_title(dir: &std::path::Path) -> Option<String> {
    // 优先 brand.json 的 name
    if let Ok(txt) = std::fs::read_to_string(dir.join("brand.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(n) = v.get("name").and_then(|x| x.as_str()) {
                if !n.trim().is_empty() { return Some(n.to_string()); }
            }
        }
    }
    // 其次 script.md 的第一行标题
    if let Ok(txt) = std::fs::read_to_string(dir.join("script.md")) {
        for line in txt.lines().take(5) {
            let l = line.trim_start_matches('#').trim();
            if !l.is_empty() && l.chars().count() > 3 {
                return Some(l.chars().take(40).collect());
            }
        }
    }
    None
}


/// 用系统默认播放器打开视频
#[tauri::command]
pub fn content_open_video(path: String) -> AppResult<()> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(AppError::Message(format!("视频文件不存在：{path}")));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&p)
            .status()
            .map_err(|e| AppError::Message(format!("打开视频失败: {e}")))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .status()
            .map_err(|e| AppError::Message(format!("打开视频失败: {e}")))?;
    }
    Ok(())
}

// ==================== 智能体优化（选题 / 文案）====================

/// 读岗位指令（agent 当提示词模板用，不跑完整 agent 循环）
fn agent_persona(app: &tauri::AppHandle, agent_id: &str) -> String {
    use tauri::Manager;
    let st = app.state::<crate::agents::AgentCardStore>();
    let cards = st.0.lock().unwrap().clone();
    cards
        .iter()
        .find(|a| a.id == agent_id)
        .filter(|a| !a.system_extra.trim().is_empty())
        .map(|a| format!("\n【岗位设定：{}】\n{}\n", a.name, a.system_extra))
        .unwrap_or_default()
}

/// 优化方向 → (用于选题的 agent, 选题侧指令, 用于文案的 agent, 文案侧指令)
fn direction_spec(dir: &str) -> (&'static str, &'static str, &'static str, &'static str) {
    match dir {
        "sharper" => (
            "ct-hook", "往痛处打：让目标客户一眼觉得「说的就是我」。可以加具体处境，但不要夸张。",
            "ct-hook", "只改第一段，让开头更抓人。其余三段保持原样。",
        ),
        "concrete" => (
            "ct-topic", "加具体锚点：时间、金额、比例、数量。把抽象的换成看得见的。",
            "ct-polish", "把抽象表述换成具体场景或数字，但绝不许编造事实。",
        ),
        "contrarian" => (
            "ct-hook", "反常识切入：说出跟行业共识相反的一句话，然后能自圆其说。",
            "ct-hook", "把第一段改成反常识开头，让人停下来。",
        ),
        "shorter" => (
            "ct-topic", "砍短：去掉修饰词，保留主干，控制在 10 字内。",
            "ct-polish", "全文砍短约 15%，去掉可有可无的字，事实一个不能少。",
        ),
        "casual" => (
            "ct-topic", "更像老板自己会说的话，少用书面词。",
            "ct-polish", "全改口语：拆长句、删书面词、加自然停顿。",
        ),
        _ => (
            "ct-topic", "综合优化：更准、更有力。",
            "ct-polish", "综合润色：更顺、更口语。",
        ),
    }
}

/// 抽取文本中的阿拉伯数字与中文数字串，用于一致性校验
fn extract_numbers(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let cn_digits = "零一二三四五六七八九十百千万亿两";

    // 阿拉伯数字
    let mut cur = String::new();
    for c in &chars {
        if c.is_ascii_digit() {
            cur.push(*c);
        } else if !cur.is_empty() {
            out.push(cur.clone());
            cur.clear();
        }
    }
    if !cur.is_empty() { out.push(cur); }

    // 中文数字串（连续的中文数字字符合并）
    let mut cur2 = String::new();
    for c in &chars {
        if cn_digits.contains(*c) {
            cur2.push(*c);
        } else if !cur2.is_empty() {
            if cur2.chars().count() >= 2 { out.push(cur2.clone()); }
            cur2.clear();
        }
    }
    if cur2.chars().count() >= 2 { out.push(cur2); }

    out.sort();
    out.dedup();
    out
}

/// 校验优化后的文案是否丢失/篡改了原文的数字
fn number_consistency(original: &str, optimized: &str) -> Option<String> {
    let o = extract_numbers(original);
    let n = extract_numbers(optimized);
    let missing: Vec<&String> = o.iter().filter(|x| !n.contains(x)).collect();
    if missing.is_empty() {
        None
    } else {
        Some(format!(
            "原文的数字在优化后丢失或被改：{}",
            missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("、")
        ))
    }
}

/// 合规自检：优化后不能出现诱导/承诺词
fn compliance_check(text: &str) -> Option<String> {
    const BANNED: &[&str] = &[
        "必成", "包赚", "保证有效", "稳赚", "一定成功", "百分百",
        "震惊", "必看", "不看后悔", "扣1", "领取", "免费送",
    ];
    for b in BANNED {
        if text.contains(b) {
            return Some(format!("含违规词「{b}」"));
        }
    }
    None
}

/// 优化选题：返回 3 个候选（不落盘，由用户选择后再 apply）
#[tauri::command]
pub async fn content_optimize_topic(
    app: tauri::AppHandle,
    topic_id: String,
    direction: String,
) -> AppResult<serde_json::Value> {
    use tauri::Manager;

    let state = app.state::<ContentStore>();
    let topic = {
        let d = state.0.lock().unwrap();
        d.topics.iter().find(|x| x.id == topic_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到该选题".into()))?;

    let (agent_id, dir_hint, _, _) = direction_spec(&direction);
    let persona = agent_persona(&app, agent_id);

    // 知识库注入
    let kb_state = app.state::<crate::kb::KbStore>();
    let items = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &topic.title, 600);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("\n【业务背景】\n{kb_block}\n")
    };

    let system = format!(
        "{persona}\n\
         你是短视频选题优化师。老板做东方决策思维，面向中小老板。\n\
         {kb_part}\n\
         【本次优化方向】{dir_hint}\n\n\
         要求：\n\
         1. 必须保留原选题的核心意思，不能换成另一个话题\n\
         2. 标题 ≤14 字，直接说人话\n\
         3. 禁止标题党、禁止承诺效果、禁止玄学术语\n\
         4. 每个候选写明用了什么手法（一句话）\n\n\
         输出严格 JSON 数组，3 个候选，不要其他文字：\n\
         [{{\"title\":\"...\",\"reason\":\"...\"}}]"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(format!(
                "原选题：{}\n客户原话：{}",
                topic.title,
                if topic.detail.is_empty() { "（无）" } else { &topic.detail }
            )),
        ],
        None,
    ).await?;

    let raw = outcome.content;
    let arr = {
        let s = raw.trim();
        if let (Some(a), Some(b)) = (s.find('['), s.rfind(']')) { &s[a..=b] } else { s }
    };
    let parsed: Vec<Value> = serde_json::from_str(arr).unwrap_or_default();

    let mut candidates = Vec::new();
    for v in parsed.into_iter().take(3) {
        let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("").trim().to_string();
        if title.is_empty() || title.chars().count() > 20 { continue; }
        let reason = v.get("reason").and_then(|r| r.as_str()).unwrap_or("").to_string();
        let warn = compliance_check(&title);
        candidates.push(json!({
            "title": title,
            "reason": reason,
            "warning": warn,
        }));
    }
    if candidates.is_empty() {
        return Err(AppError::Message("没有生成出可用候选，请换个方向再试".into()));
    }

    Ok(json!({
        "ok": true,
        "original": { "title": topic.title, "detail": topic.detail },
        "direction": direction,
        "candidates": candidates,
    }))
}

/// 采纳某个选题候选
#[tauri::command]
pub fn content_apply_topic(
    state: State<'_, ContentStore>,
    topic_id: String,
    title: String,
) -> AppResult<Vec<Topic>> {
    let t = title.trim();
    if t.is_empty() {
        return Err(AppError::Message("标题不能为空".into()));
    }
    let mut d = state.0.lock().unwrap();
    if let Some(topic) = d.topics.iter_mut().find(|x| x.id == topic_id) {
        topic.title = t.to_string();
    } else {
        return Err(AppError::Message("找不到该选题".into()));
    }
    save_all(&d)?;
    Ok(d.topics.clone())
}

/// 优化文案：返回优化后的 4 段 + 说明
#[tauri::command]
pub async fn content_optimize_script(
    app: tauri::AppHandle,
    project_id: String,
    direction: String,
) -> AppResult<serde_json::Value> {
    use tauri::Manager;

    let state = app.state::<ContentStore>();
    let project = {
        let d = state.0.lock().unwrap();
        d.projects.iter().find(|x| x.id == project_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到项目".into()))?;

    if project.lines.len() != 4 {
        return Err(AppError::Message("需要先有 4 段口播稿".into()));
    }

    let (_, _, agent_id, dir_hint) = direction_spec(&direction);
    let persona = agent_persona(&app, agent_id);

    let kb_state = app.state::<crate::kb::KbStore>();
    let items = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &project.title, 600);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("\n【业务事实（不能改错）】\n{kb_block}\n")
    };

    let system = format!(
        "{persona}\n\
         {kb_part}\n\
         【本次优化方向】{dir_hint}\n\n\
         硬性规则（违反即失败）：\n\
         1. 必须输出 4 段，**每段的主题内容和顺序都不能变**：\n\
            段1 只保留原段1的内容，段2 只保留原段2，以此类推。\n\
            禁止把段2的内容挪到段3，禁止合并或拆分段落。\n\
         2. **所有数字必须一字不差保留**（九十天就是九十天，不能写成九天；三倍就是三倍）\n\
         3. 每段 35-60 字\n\
         4. 事实、承诺口径一个字都不能改；只改说法，不改信息\n\
         5. 禁止标题党、禁止承诺效果、禁止玄学术语\n\n\
         输出严格 JSON，不要其他文字：\n\
         {{\"lines\":[\"段1\",\"段2\",\"段3\",\"段4\"],\"note\":\"一句话说明改了什么\"}}"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(format!(
                "标题：{}\n\n原口播稿：\n{}",
                project.title,
                project.lines.join("\n")
            )),
        ],
        None,
    ).await?;

    let raw = outcome.content;
    let json_str = {
        let s = raw.trim();
        if let (Some(a), Some(b)) = (s.find('{'), s.rfind('}')) { &s[a..=b] } else { s }
    };
    let parsed: Value = serde_json::from_str(json_str)
        .map_err(|e| AppError::Message(format!("模型返回格式不对：{e}")))?;

    let lines: Vec<String> = parsed.get("lines").and_then(|l| l.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    if lines.len() != 4 {
        return Err(AppError::Message("优化结果不是 4 段，请重试".into()));
    }

    let note = parsed.get("note").and_then(|n| n.as_str()).unwrap_or("").to_string();

    // 双重校验：合规词 + 数字一致性
    let original_text = project.lines.join("");
    let optimized_text = lines.join("");
    let mut warns: Vec<String> = Vec::new();
    if let Some(w) = compliance_check(&optimized_text) { warns.push(w); }
    if let Some(w) = number_consistency(&original_text, &optimized_text) { warns.push(w); }

    Ok(json!({
        "ok": true,
        "original": project.lines,
        "optimized": lines,
        "note": note,
        "warning": if warns.is_empty() { None } else { Some(warns.join("；")) },
        "direction": direction,
    }))
}

/// 采纳优化后的文案
#[tauri::command]
pub fn content_apply_script(
    state: State<'_, ContentStore>,
    project_id: String,
    lines: Vec<String>,
) -> AppResult<Vec<ContentProject>> {
    if lines.len() != 4 {
        return Err(AppError::Message("必须是 4 段".into()));
    }
    let mut d = state.0.lock().unwrap();
    if let Some(p) = d.projects.iter_mut().find(|x| x.id == project_id) {
        p.lines = lines;
    } else {
        return Err(AppError::Message("找不到项目".into()));
    }
    save_all(&d)?;
    Ok(d.projects.clone())
}

#[cfg(test)]
mod optimize_tests {
    use super::*;

    #[test]
    fn test_direction_spec_all() {
        for d in ["sharper", "concrete", "contrarian", "shorter", "casual", "unknown"] {
            let (a1, h1, a2, h2) = direction_spec(d);
            assert!(!a1.is_empty() && !h1.is_empty() && !a2.is_empty() && !h2.is_empty());
        }
    }

    #[test]
    fn test_extract_numbers() {
        let v = extract_numbers("超过九十天的应收，占比三倍，还有 90 天的账期");
        assert!(v.contains(&"九十".to_string()), "应提取中文数字: {v:?}");
        assert!(v.contains(&"90".to_string()), "应提取阿拉伯数字: {v:?}");
    }

    #[test]
    fn test_number_consistency_catches_loss() {
        // 九十天被改成九天 → 必须报出问题
        let orig = "超过九十天的应收";
        let bad = "超过九天的应收";
        assert!(number_consistency(orig, bad).is_some(), "丢失中文数字应报警");

        // 数字保留 → 无问题
        let good = "账龄超过九十天的应收款";
        assert!(number_consistency(orig, good).is_none());
    }

    #[test]
    fn test_number_consistency_arabic() {
        assert!(number_consistency("账龄超过 90 天", "账龄超过 9 天").is_some());
        assert!(number_consistency("账龄超过 90 天", "账龄超过 90 天").is_none());
    }

    #[test]
    fn test_compliance_blocks_banned() {
        assert!(compliance_check("这个办法必成").is_some());
        assert!(compliance_check("扣1领资料").is_some());
        assert!(compliance_check("账上没钱先别借钱").is_none());
    }
}
