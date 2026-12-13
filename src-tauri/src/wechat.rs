//! 微信桥接：通过 macOS 辅助功能读写"当前打开的聊天"
//!
//! 重要设计约束（勿改）：
//! 1. **只操作当前聊天**——绝不自动切换会话，避免误标已读、打扰用户。
//! 2. **半自动**：AI 只生成草稿，发送必须由用户点击触发。
//! 3. 桥接程序必须用 `open -a` 启动（TCC 权限归属 launchd，否则会被算到父进程头上导致无权限）。

use crate::error::{AppError, AppResult};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 串行化桥接调用：桥接程序是单实例 CLI，并发会互相干扰
pub struct WxLock(pub Mutex<()>);

impl Default for WxLock {
    fn default() -> Self {
        Self(Mutex::new(()))
    }
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

/// 桥接 App 路径：优先内置（App 包内），其次工作区（POC 阶段）
fn bridge_app() -> Option<PathBuf> {
    let candidates = [
        home().join("FengheWorkspace/poc/WxBridge.app"),
        home().join("Applications/WxBridge.app"),
        PathBuf::from("/Applications/WxBridge.app"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

fn run_bridge(lock: &WxLock, args: &[String], timeout_secs: u64) -> AppResult<Value> {
    let _guard = lock.0.lock().map_err(|_| AppError::Message("桥接锁异常".into()))?;

    let app = bridge_app().ok_or_else(|| {
        AppError::Message("未找到微信桥接组件（WxBridge）。请重新安装或联系技术支持。".into())
    })?;

    // 每次用独立输出文件，避免并发覆盖
    let stamp = chrono::Local::now().timestamp_micros();
    let out_path = std::env::temp_dir().join(format!("wxbridge_{stamp}.json"));
    let _ = std::fs::remove_file(&out_path);

    let mut cmd = Command::new("open");
    cmd.arg("-W").arg("-n").arg("-a").arg(&app).arg("--args");
    for a in args {
        cmd.arg(a);
    }
    cmd.arg(out_path.to_string_lossy().to_string());

    let child = cmd
        .spawn()
        .map_err(|e| AppError::Message(format!("启动微信桥接失败: {e}")))?;

    // 等待 open -W 返回（子进程退出）
    let start = Instant::now();
    let mut pid = child.id();
    loop {
        if start.elapsed() > Duration::from_secs(timeout_secs) {
            // 超时：尽量清理
            let _ = Command::new("kill").arg("-9").arg(pid.to_string()).output();
            return Err(AppError::Message(
                "微信桥接响应超时。请确认微信已打开并允许辅助功能权限。".into(),
            ));
        }
        // 检查输出是否已生成
        if out_path.exists() {
            if let Ok(txt) = std::fs::read_to_string(&out_path) {
                let line = txt.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("");
                if !line.trim().is_empty() {
                    let _ = std::fs::remove_file(&out_path);
                    let v: Value = serde_json::from_str(line)
                        .map_err(|e| AppError::Message(format!("桥接返回格式错误: {e}")))?;
                    if v.get("ok").and_then(|b| b.as_bool()) == Some(false) {
                        let msg = v.get("error").and_then(|e| e.as_str()).unwrap_or("未知错误");
                        return Err(AppError::Message(friendly(msg)));
                    }
                    return Ok(v);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(120));
        pid = pid; // 保持变量使用，避免未使用告警
    }
}

fn friendly(msg: &str) -> String {
    if msg.contains("辅助功能") {
        return "还没有授权「辅助功能」权限。请到 系统设置 → 隐私与安全性 → 辅助功能 里勾选 WxBridge。"
            .into();
    }
    if msg.contains("没有打开的聊天") {
        return "请先在微信里点开一个对话，再回到这里刷新。".into();
    }
    if msg.contains("微信未运行") {
        return "微信没有在运行，请先打开微信。".into();
    }
    msg.to_string()
}

/// 检查桥接与微信状态
#[tauri::command]
pub fn wx_status(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    run_bridge(&lock, &["status".into()], 15)
}

/// 读取当前打开的聊天（标题 + 消息列表）
#[tauri::command]
pub fn wx_current(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    run_bridge(&lock, &["current".into()], 20)
}

/// 读取会话列表（只读，不切换）
#[tauri::command]
pub fn wx_chats(lock: tauri::State<'_, WxLock>) -> AppResult<Value> {
    run_bridge(&lock, &["list".into()], 20)
}

/// 向当前聊天发送文本（半自动：必须先由用户确认）
#[tauri::command]
pub fn wx_send(lock: tauri::State<'_, WxLock>, text: String) -> AppResult<Value> {
    let t = text.trim();
    if t.is_empty() {
        return Err(AppError::Message("发送内容为空".into()));
    }
    if t.chars().count() > 2000 {
        return Err(AppError::Message("消息过长（超过 2000 字），请拆分".into()));
    }

    // 文本走临时文件，避免中文/换行在命令行里转义出问题
    let stamp = chrono::Local::now().timestamp_micros();
    let text_path = std::env::temp_dir().join(format!("wxbridge_text_{stamp}.txt"));
    std::fs::write(&text_path, t)
        .map_err(|e| AppError::Message(format!("写入临时文件失败: {e}")))?;

    let result = run_bridge(
        &lock,
        &["send".into(), text_path.to_string_lossy().to_string()],
        25,
    );
    let _ = std::fs::remove_file(&text_path);
    result
}

/// 把聊天记录拼成给模型的上下文
fn build_chat_context(current: &Value, max_msgs: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(msgs) = current.get("messages").and_then(|m| m.as_array()) {
        let start = msgs.len().saturating_sub(max_msgs);
        for m in &msgs[start..] {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("text");
            let text = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
            match kind {
                "time" => lines.push(format!("—— {text} ——")),
                "media" => lines.push(format!("[对方发来{text}]")),
                _ => lines.push(text.to_string()),
            }
        }
    }
    lines.join("\n")
}

/// 基于当前聊天内容生成 3 条候选回复（不发送）
#[tauri::command]
pub async fn wx_suggest(
    lock: tauri::State<'_, WxLock>,
    settings_state: tauri::State<'_, crate::store::SettingsStore>,
    kb_state: tauri::State<'_, crate::kb::KbStore>,
    extra_context: Option<String>,
) -> AppResult<Value> {
    // 1) 读当前聊天
    let current = run_bridge(&lock, &["current".into()], 20)?;
    let chat_title = current
        .get("chatTitle")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();
    let context = build_chat_context(&current, 30);

    if context.trim().is_empty() {
        return Err(AppError::Message(
            "当前聊天还没有消息内容，请先在微信里打开一个有对话的聊天。".into(),
        ));
    }

    // 2) 最后一条"对方说的话"作为待回复内容（跳过时间和媒体）
    let last_text = current
        .get("messages")
        .and_then(|m| m.as_array())
        .and_then(|arr| {
            arr.iter().rev().find_map(|m| {
                let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
                let t = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
                if kind == "text" && !t.trim().is_empty() {
                    Some(t.to_string())
                } else {
                    None
                }
            })
        })
        .unwrap_or_default();

    // 3) 知识库检索
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let query = if last_text.is_empty() { context.clone() } else { last_text.clone() };
    let kb_block = crate::kb::build_context_block(&items, &query, 1400);

    // 4) 组装提示词
    let kb_part = if kb_block.trim().is_empty() {
        "（知识库里没有匹配资料。这种情况一律不要编，按「我确认一下」处理。）".to_string()
    } else {
        format!("【可以用的事实资料】\n{kb_block}\n\n以上是唯一可信的信息来源。")
    };

    let system = format!(
        "你是老板的私人回复助手。下面是老板和一个聊天对象的微信对话记录，你要帮老板起草**下一条**要发出去的消息。\n\n\
         {kb_part}\n\n\
         【硬性规则，违反即失败】\n\
         1. 只能用资料里明确写到的信息。资料没写的一律回答「我确认下，稍后回复您」，绝不编造价格、时间、效果、案例。\n\
         2. 不承诺效果、不保证结果、不透露底价、不贬低同行、不提法律赔偿。\n\
         3. 像真人在微信打字：短句、口语、可以不用句号。\n\
         4. 禁止「首先/其次/最后」「感谢您的咨询」「很高兴为您服务」「如有疑问请随时联系」等客服腔。\n\
         5. 禁止出现「AI」「机器人」「智能助手」「自动回复」字样。\n\
         6. 禁止分点、编号、markdown、加粗。\n\n\
         【输出格式，严格照此，三条缺一不可】\n\
         【简洁】\n（20-40 字，直接给结论或下一步）\n\
         【详细】\n（60-100 字，给理由 + 具体下一步）\n\
         【安抚】\n（先共情再给方案，适合对方有情绪时）"
    );

    let user_content = format!(
        "聊天对象：{chat_title}\n\n【最近的对话】\n{context}\n\n【对方最后说的话】\n{last_text}{}",
        extra_context
            .as_ref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!("\n\n【老板补充的背景】\n{s}"))
            .unwrap_or_default()
    );

    // 5) 调模型
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(user_content),
        ],
        None,
    )
    .await?;

    // 6) 复用 replyassist 的解析器
    let candidates = crate::replyassist::parse_candidates_pub(&outcome.content);

    Ok(serde_json::json!({
        "chatTitle": chat_title,
        "lastMessage": last_text,
        "context": context,
        "candidates": candidates,
    }))
}
