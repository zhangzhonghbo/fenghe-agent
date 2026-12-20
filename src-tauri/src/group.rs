//! 群运营：读当前群聊 → 话题捕手找机会 + 群主助理拟发言
//!
//! 安全设计：AI 只在**人工确认后**往群里发；不做群发、不主动加人。

use crate::error::{AppError, AppResult};
use serde_json::Value;
use tauri::Manager;

/// 分析当前打开的群：找出机会点 + 拟一条可发的群消息
#[tauri::command]
pub async fn group_analyze(app: tauri::AppHandle) -> AppResult<Value> {
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();

    // 读当前会话
    let cur = tauri::async_runtime::spawn_blocking(move || {
        crate::wechat::run_bridge_public(&a, &["current".into()], 20)
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let chat_title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let msgs = cur.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();
    if msgs.is_empty() {
        return Err(AppError::Message("当前会话没有消息。请先在微信里点开一个群".into()));
    }

    // 拼对话文本（最多 40 条）
    let start = msgs.len().saturating_sub(40);
    let dialogue = msgs[start..]
        .iter()
        .map(|m| {
            let kind = m.get("kind").and_then(|k| k.as_str()).unwrap_or("");
            let text = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
            if kind == "out" { format!("我：{text}") } else { format!("对方：{text}") }
        })
        .collect::<Vec<_>>()
        .join("\n");

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();

    // ① 话题捕手：找机会点
    let system1 = "你是社群营销顾问。下面是一个微信群最近的聊天记录。\n\
        任务：找出其中**值得接话的机会点**——有人问具体问题、有人抱怨痛点、有人提到需求。\n\n\
        对每个机会给出：\n\
        - quote：对方说的原话（10-30 字，照抄）\n\
        - why：为什么这是机会（15 字内）\n\
        - reply：一句可以接的话（20-40 字，口语、像群友搭话、不推销、不自我介绍）\n\
        - strength：1-5，越高越值得接\n\n\
        只输出 JSON 数组，最多 4 条，按 strength 降序：\n\
        [{\"quote\":\"...\",\"why\":\"...\",\"reply\":\"...\",\"strength\":4}]\n\
        如果确实没有机会，输出 []";

    let outcome1 = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system1.to_string()),
        crate::llm::LlmMessage::user(format!("群名：{chat_title}\n\n聊天记录：\n{dialogue}")),
    ], None).await?;

    let raw1 = outcome1.content;
    let arr1 = {
        let t = raw1.trim();
        if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
    };
    let opportunities: Vec<Value> = serde_json::from_str(arr1).unwrap_or_default();

    // ② 群主助理：拟一条有价值的群消息
    let system2 = "你是社群运营。根据这个群最近的聊天，写一条**值得发到群里**的消息。\n\
        要求：\n\
        1. 对群友有价值：回答问题、给方法、给资源，不要广告\n\
        2. 不提自己的产品，不报价，不要求加好友\n\
        3. 60-120 字，口语，可以分 2-3 段\n\
        4. 和群里正在聊的话题相关\n\
        5. 禁止：各位老板好、感谢大家、希望对大家有帮助 这类套话\n\n\
        只输出消息正文，不要解释，不要加引号。";

    let outcome2 = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system2.to_string()),
        crate::llm::LlmMessage::user(format!("群名：{chat_title}\n\n最近聊天：\n{dialogue}")),
    ], None).await?;

    let post = outcome2.content.trim().to_string();

    Ok(serde_json::json!({
        "ok": true,
        "chatTitle": chat_title,
        "messageCount": msgs.len(),
        "opportunities": opportunities,
        "suggestedPost": post,
    }))
}

/// 发消息到当前群（人工确认后调用）
#[tauri::command]
pub async fn group_post(
    app: tauri::AppHandle,
    history: tauri::State<'_, crate::wechat::HistoryStore>,
    text: String,
) -> AppResult<Value> {
    let t = text.trim().to_string();
    if t.is_empty() {
        return Err(AppError::Message("消息内容为空".into()));
    }
    if t.chars().count() > 1500 {
        return Err(AppError::Message("群消息过长，请精简到 1500 字以内".into()));
    }

    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let t2 = t.clone();

    let chat_title = tauri::async_runtime::spawn_blocking(move || {
        let stamp = chrono::Local::now().timestamp_micros();
        let p = std::env::temp_dir().join(format!("grouppost_{stamp}.txt"));
        std::fs::write(&p, &t2).map_err(|e| AppError::Message(format!("写临时文件: {e}")))?;
        let r = crate::wechat::run_bridge_public(&a, &["send".into(), p.to_string_lossy().to_string()], 30);
        let _ = std::fs::remove_file(&p);
        r
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    let title = chat_title.get("chatTitle").and_then(|x| x.as_str()).unwrap_or("").to_string();
    crate::wechat::record_sent(&history, &title, &t, "群发");

    Ok(serde_json::json!({ "ok": true, "chatTitle": title, "message": "已发到群里" }))
}

/// 朋友圈策划：生成未来 7 天的朋友圈内容排期
#[tauri::command]
pub async fn moments_plan(
    app: tauri::AppHandle,
    days: Option<usize>,
) -> AppResult<Value> {
    use tauri::Manager;
    let n = days.unwrap_or(7).clamp(1, 14);

    // 知识库提供业务事实
    let kb_state = app.state::<crate::kb::KbStore>();
    let items: Vec<crate::kb::KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, "东方决策思维 老板 经营", 900);
    let kb_part = if kb_block.trim().is_empty() {
        String::new()
    } else {
        format!("【业务背景（不要直接抄，只用来保证内容真实）】\n{kb_block}\n")
    };

    let today = chrono::Local::now().format("%Y年%m月%d日").to_string();

    let system = format!(
        "你是老板的私人朋友圈策划。老板做东方决策思维顾问，客户是中小老板。\n\
         {kb_part}\n\
         今天是 {today}。请安排未来 {n} 天的朋友圈内容。\n\n\
         【内容基调 · 最重要】\n\
         1. **正能量**：每一条读完要让人觉得有劲、有希望、被理解。\n\
            不抱怨、不焦虑营销、不贩卖恐慌、不写「再不改变就完了」这种话。\n\
         2. **要共鸣**：写中小老板真实的心事——\n\
            钱紧、招人难、家人不理解、半夜睡不着、做成一件小事的高兴、\n\
            员工的一句话、客户的一句谢谢。要具体，不要空喊。\n\
         3. **像一个真人**：有细节、有画面、有情绪，不要像公众号。\n\
         4. 允许示弱，允许说不容易，但结尾要落在「还行、能扛、值得」上。\n\n\
         【硬性规则】\n\
         - 每条 40-120 字，口语\n\
         - 不要每条都提业务，生活类完全不提\n\
         - 禁止：感恩、共勉、赋能、闭环、欢迎交流、需要的老板私信我\n\
         - 禁止承诺效果、报价格、玄学术语\n\
         - 每条给：type（干货/案例/生活/观点/互动/心情）、title（10字内）、text（正文）、image（一句配图描述）\n\n\
         image 要写成**画面描述**，用于 AI 出图：\n\
         - 温暖、有光、有生活感，适合中年老板看了会心一笑\n\
         - 例：「清晨的办公室，一杯冒热气的茶放在账本旁，窗外刚亮」\n\
         - 不要出现文字、不要出现人脸特写\n\n\
         只输出 JSON 数组：\n\
         [{{\"type\":\"心情\",\"title\":\"账本翻到最后一页\",\"text\":\"正文…\",\"image\":\"画面描述…\"}}]"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(format!("安排未来 {n} 天")),
    ], None).await?;

    let raw = outcome.content;
    let arr = {
        let t = raw.trim();
        if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) { &t[a..=b] } else { t }
    };
    let parsed: Vec<Value> = serde_json::from_str(arr).unwrap_or_default();

    let mut out: Vec<Value> = Vec::new();
    for (i, it) in parsed.iter().take(n).enumerate() {
        let date = (chrono::Local::now() + chrono::Duration::days(i as i64))
            .format("%m-%d").to_string();
        out.push(serde_json::json!({
            "date": date,
            "type": it.get("type").and_then(|x| x.as_str()).unwrap_or("干货"),
            "title": it.get("title").and_then(|x| x.as_str()).unwrap_or(""),
            "text": it.get("text").and_then(|x| x.as_str()).unwrap_or(""),
            "image": it.get("image").and_then(|x| x.as_str()).unwrap_or(""),
        }));
    }

    Ok(serde_json::json!({ "ok": true, "items": out }))
}

/// 用配置的模型 key 生成配图，返回 data URL（前端直接显示）
#[tauri::command]
pub async fn image_generate(
    app: tauri::AppHandle,
    prompt: String,
    size: Option<String>,
) -> AppResult<Value> {
    use base64::Engine;
    use tauri::Manager;

    let (key, base) = {
        let st = app.state::<crate::store::SettingsStore>();
        let s = st.0.lock().unwrap().clone();
        let k = s.llm.byok_api_key.clone();
        let b = if s.llm.byok_endpoint.trim().is_empty() {
            "https://apihub.agnes-ai.cn/v1".to_string()
        } else {
            s.llm.byok_endpoint.clone()
        };
        (k, b.trim_end_matches('/').to_string())
    };
    if key.trim().is_empty() {
        return Err(AppError::Message("还没有配置模型 Key，请先到「设置」填写".into()));
    }

    let body = serde_json::json!({
        "model": "agnes-image-2.5-flash",
        "prompt": prompt,
        "size": size.unwrap_or_else(|| "1024x1024".into()),
        "n": 1,
        "response_format": "url",
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::Message(format!("HTTP 客户端失败: {e}")))?;

    let resp = client
        .post(format!("{base}/images/generations"))
        .header("Authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Message(format!("图片接口请求失败: {e}")))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Message(format!(
            "图片生成失败（{status}）：{}",
            text.chars().take(200).collect::<String>()
        )));
    }

    let v: Value = serde_json::from_str(&text)
        .map_err(|e| AppError::Message(format!("解析失败: {e}")))?;
    let url = v
        .get("data")
        .and_then(|d| d.get(0))
        .and_then(|d| d.get("url"))
        .and_then(|u| u.as_str())
        .ok_or_else(|| AppError::Message("接口没有返回图片地址".into()))?
        .to_string();

    // 下载图片转 base64，前端可直接显示
    let bytes = client
        .get(&url)
        .send()
        .await
        .map_err(|e| AppError::Message(format!("下载图片失败: {e}")))?
        .bytes()
        .await
        .map_err(|e| AppError::Message(format!("读取图片失败: {e}")))?;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({
        "ok": true,
        "url": url,
        "dataUrl": format!("data:image/png;base64,{b64}"),
    }))
}

/// 把生成的配图保存到本地（朋友圈发图用）
#[tauri::command]
pub fn image_save(
    url: Option<String>,
    data_url: Option<String>,
    filename: String,
) -> AppResult<Value> {
    use base64::Engine;

    let dir = crate::paths::workspace_root(None).join("outputs/朋友圈配图");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::Message(format!("建目录失败: {e}")))?;

    // 文件名净化
    let safe: String = filename
        .chars()
        .map(|c| if c.is_alphanumeric() || "-_年月日".contains(c) { c } else { '_' })
        .take(60)
        .collect();
    let stem = if safe.trim_matches('_').is_empty() { "配图".to_string() } else { safe };
    let mut path = dir.join(format!("{stem}.png"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem}_{n}.png"));
        n += 1;
        if n > 200 { break; }
    }

    if let Some(d) = data_url {
        let b64 = d.split(',').nth(1).unwrap_or("");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| AppError::Message(format!("图片解码失败: {e}")))?;
        std::fs::write(&path, bytes).map_err(|e| AppError::Message(format!("写文件失败: {e}")))?;
    } else if let Some(u) = url {
        if u.starts_with("http") {
            let out = std::process::Command::new("curl")
                .args(["-sSL", "--max-time", "60", "-o"])
                .arg(&path)
                .arg(&u)
                .status()
                .map_err(|e| AppError::Message(format!("下载失败: {e}")))?;
            if !out.success() {
                return Err(AppError::Message("下载图片失败".into()));
            }
        } else {
            return Err(AppError::Message("没有可保存的图片".into()));
        }
    } else {
        return Err(AppError::Message("没有可保存的图片".into()));
    }

    Ok(serde_json::json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "dir": dir.to_string_lossy(),
    }))
}

/// 在访达中显示文件
#[tauri::command]
pub fn reveal_file(path: String) -> AppResult<()> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(AppError::Message("文件不存在".into()));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(&p).status().ok();
    }
    Ok(())
}

/// 生成短视频（Agnes 免费档 agnes-video-2.5-flash，5 秒 720P 免费）
/// 免费队列经常满，会自动排队重试；完成后下载到本地
#[tauri::command]
pub async fn video_generate(
    app: tauri::AppHandle,
    prompt: String,
    seconds: Option<u32>,
    aspect: Option<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    let (key, base) = {
        let st = app.state::<crate::store::SettingsStore>();
        let s = st.0.lock().unwrap().clone();
        let b = if s.llm.byok_endpoint.trim().is_empty() {
            "https://apihub.agnes-ai.cn/v1".to_string()
        } else {
            s.llm.byok_endpoint.clone()
        };
        (s.llm.byok_api_key.clone(), b.trim_end_matches('/').to_string())
    };
    if key.trim().is_empty() {
        return Err(AppError::Message("还没有配置模型 Key".into()));
    }

    let secs = seconds.unwrap_or(5).clamp(4, 12);
    let ar = aspect.unwrap_or_else(|| "9:16".into());

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| AppError::Message(format!("HTTP 客户端失败: {e}")))?;

    let body = serde_json::json!({
        "model": "agnes-video-2.5-flash",
        "mode": "text",
        "prompt": prompt,
        "seconds": secs,
        "aspect_ratio": ar,
    });

    // 1) 创建任务（503 队列满 → 每 15 秒重试，最多 5 分钟）
    let mut task_id: Option<String> = None;
    let mut last_err = String::new();
    for attempt in 0..20 {
        let resp = client
            .post(format!("{base}/videos"))
            .header("Authorization", format!("Bearer {key}"))
            .json(&body)
            .send()
            .await;

        match resp {
            Ok(r) => {
                let status = r.status();
                let txt = r.text().await.unwrap_or_default();
                if status.is_success() {
                    let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);
                    let id = v.get("id").and_then(|x| x.as_str())
                        .or_else(|| v.pointer("/data/id").and_then(|x| x.as_str()))
                        .or_else(|| v.get("video_id").and_then(|x| x.as_str()))
                        .or_else(|| v.get("task_id").and_then(|x| x.as_str()))
                        .map(String::from);
                    if let Some(i) = id { task_id = Some(i); break; }
                    last_err = format!("接口没返回任务ID：{}", txt.chars().take(160).collect::<String>());
                    break;
                }
                if status.as_u16() == 503 {
                    last_err = "视频队列已满，正在排队…".into();
                    tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                    continue;
                }
                return Err(AppError::Message(format!(
                    "创建视频任务失败（{status}）：{}",
                    txt.chars().take(200).collect::<String>()
                )));
            }
            Err(e) => {
                last_err = format!("网络错误: {e}");
                if attempt < 3 {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    continue;
                }
                return Err(AppError::Message(last_err));
            }
        }
    }
    let id = task_id.ok_or_else(|| AppError::Message(
        if last_err.is_empty() { "没能创建视频任务".into() } else { last_err }
    ))?;

    // 2) 轮询（每 5 秒，最多 6 分钟）
    let mut video_url: Option<String> = None;
    for _ in 0..72 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let r = client
            .get(format!("{base}/videos/{id}"))
            .header("Authorization", format!("Bearer {key}"))
            .send()
            .await;
        let Ok(r) = r else { continue };
        let txt = r.text().await.unwrap_or_default();
        let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);

        let status = v.get("status").and_then(|s| s.as_str())
            .or_else(|| v.pointer("/data/status").and_then(|s| s.as_str()))
            .unwrap_or("");

        if matches!(status, "failed" | "error" | "cancelled") {
            return Err(AppError::Message(format!("视频生成失败：{}", txt.chars().take(160).collect::<String>())));
        }
        if matches!(status, "succeeded" | "completed" | "success" | "done") {
            video_url = v.pointer("/data/0/url").and_then(|u| u.as_str())
                .or_else(|| v.get("url").and_then(|u| u.as_str()))
                .or_else(|| v.get("video_url").and_then(|u| u.as_str()))
                .or_else(|| v.pointer("/data/video_url").and_then(|u| u.as_str()))
                .or_else(|| v.pointer("/data/output/url").and_then(|u| u.as_str()))
                .map(String::from);
            break;
        }
    }
    let url = video_url.ok_or_else(|| AppError::Message(
        "视频还在生成中（免费档通常 1-3 分钟）。稍后重试，或到 Agnes 官网查看任务。".into()
    ))?;

    // 3) 下载
    let dir = crate::paths::workspace_root(None).join("outputs/短视频");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::Message(format!("建目录失败: {e}")))?;
    let stamp = chrono::Local::now().format("%m%d-%H%M%S");
    let path = dir.join(format!("视频_{stamp}.mp4"));
    let bytes = client.get(&url).send().await
        .map_err(|e| AppError::Message(format!("下载视频失败: {e}")))?
        .bytes().await
        .map_err(|e| AppError::Message(format!("读取视频失败: {e}")))?;
    std::fs::write(&path, &bytes).map_err(|e| AppError::Message(format!("写文件失败: {e}")))?;

    Ok(serde_json::json!({
        "ok": true,
        "url": url,
        "path": path.to_string_lossy(),
        "sizeMb": (bytes.len() as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
    }))
}

/// 打开微信朋友圈窗口（发现 → 朋友圈），并复制文案 + 图片路径到剪贴板
#[tauri::command]
pub async fn moments_prepare(
    app: tauri::AppHandle,
    text: String,
    image_path: Option<String>,
) -> AppResult<Value> {
    use tauri::Manager;

    // 1) 复制文案到剪贴板
    let copy_ok = std::process::Command::new("osascript")
        .arg("-e")
        .arg(format!("set the clipboard to (\"{}\" as text)", text.replace('"', "\\\"")))
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    // 2) 打开微信朋友圈窗口
    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let opened = tauri::async_runtime::spawn_blocking(move || -> bool {
        let r1 = crate::wechat::run_bridge2(&a, "axclick", serde_json::json!({ "title": "发现" }), 20);
        if r1.is_err() { return false; }
        std::thread::sleep(std::time::Duration::from_millis(1200));
        let r2 = crate::wechat::run_bridge2(&a, "axclick", serde_json::json!({ "title": "朋友圈" }), 20);
        r2.is_ok()
    })
    .await
    .unwrap_or(false);

    Ok(serde_json::json!({
        "ok": true,
        "opened": opened,
        "copied": copy_ok,
        "imagePath": image_path.unwrap_or_default(),
        "message": if opened {
            "朋友圈已打开，文案已复制。在朋友圈点「发表」，选好图片后 ⌘V 粘贴文案即可。"
        } else {
            "文案已复制。请手动打开微信朋友圈（发现 → 朋友圈）"
        },
    }))
}

/// 后台监控视频队列：一有空位就提交，生成完成发事件通知
#[tauri::command]
pub async fn video_watch_start(
    app: tauri::AppHandle,
    prompt: String,
    seconds: Option<u32>,
    aspect: Option<String>,
) -> AppResult<Value> {
    let secs = seconds.unwrap_or(5).clamp(4, 12);
    let ar = aspect.unwrap_or_else(|| "9:16".into());
    let app2 = app.clone();

    tauri::async_runtime::spawn(async move {
        let emit = |level: &str, msg: &str| {
            let _ = tauri::Emitter::emit(&app2, "video-progress", serde_json::json!({
                "level": level, "message": msg
            }));
        };
        emit("info", "已开始排队，队列一空就会自动提交…");

        for _round in 0..120 {
            // 每 30 秒试一次
            match group_video_try(&app2, &prompt, secs, &ar).await {
                Ok(Some(path)) => {
                    emit("done", &path);
                    return;
                }
                Ok(None) => {
                    // 队列满，继续等
                }
                Err(e) => {
                    // 网络类错误也继续重试几次
                    let _ = e;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        }
        emit("error", "排队超时（1 小时），请稍后再试");
    });

    Ok(serde_json::json!({ "ok": true, "message": "已在后台排队，队列空时自动生成并通知你" }))
}

/// 尝试一次提交；队列满返回 Ok(None)
async fn group_video_try(
    app: &tauri::AppHandle,
    prompt: &str,
    seconds: u32,
    aspect: &str,
) -> AppResult<Option<String>> {
    use tauri::Manager;
    let (key, base) = {
        let st = app.state::<crate::store::SettingsStore>();
        let s = st.0.lock().unwrap().clone();
        let b = if s.llm.byok_endpoint.trim().is_empty() {
            "https://apihub.agnes-ai.cn/v1".to_string()
        } else {
            s.llm.byok_endpoint.clone()
        };
        (s.llm.byok_api_key.clone(), b.trim_end_matches('/').to_string())
    };
    if key.trim().is_empty() {
        return Err(AppError::Message("没有配置模型 Key".into()));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::Message(format!("HTTP: {e}")))?;

    let body = serde_json::json!({
        "model": "agnes-video-2.5-flash", "mode": "text",
        "prompt": prompt, "seconds": seconds, "aspect_ratio": aspect,
    });
    let resp = client.post(format!("{base}/videos"))
        .header("Authorization", format!("Bearer {key}"))
        .json(&body).send().await
        .map_err(|e| AppError::Message(format!("{e}")))?;
    let status = resp.status();
    let txt = resp.text().await.unwrap_or_default();
    if status.as_u16() == 503 {
        return Ok(None); // 队列满
    }
    if !status.is_success() {
        return Ok(None); // 其他错误也继续等
    }
    let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);
    let id = v.get("id").and_then(|x| x.as_str())
        .or_else(|| v.pointer("/data/id").and_then(|x| x.as_str()))
        .or_else(|| v.get("task_id").and_then(|x| x.as_str()))
        .map(String::from);
    let Some(id) = id else { return Ok(None) };

    // 轮询
    for _ in 0..72 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let r = client.get(format!("{base}/videos/{id}"))
            .header("Authorization", format!("Bearer {key}"))
            .send().await;
        let Ok(r) = r else { continue };
        let t = r.text().await.unwrap_or_default();
        let d: Value = serde_json::from_str(&t).unwrap_or(Value::Null);
        let st = d.get("status").and_then(|s| s.as_str())
            .or_else(|| d.pointer("/data/status").and_then(|s| s.as_str()))
            .unwrap_or("");
        if matches!(st, "succeeded" | "completed" | "success" | "done") {
            let url = d.pointer("/data/0/url").and_then(|u| u.as_str())
                .or_else(|| d.get("url").and_then(|u| u.as_str()))
                .or_else(|| d.get("video_url").and_then(|u| u.as_str()))
                .or_else(|| d.pointer("/data/video_url").and_then(|u| u.as_str()));
            if let Some(u) = url {
                let dir = crate::paths::workspace_root(None).join("outputs/短视频");
                std::fs::create_dir_all(&dir).ok();
                let stamp = chrono::Local::now().format("%m%d-%H%M%S");
                let path = dir.join(format!("视频_{stamp}.mp4"));
                if let Ok(b) = client.get(u).send().await {
                    if let Ok(bytes) = b.bytes().await {
                        let _ = std::fs::write(&path, &bytes);
                        return Ok(Some(path.to_string_lossy().to_string()));
                    }
                }
            }
        }
        if matches!(st, "failed" | "error" | "cancelled") {
            return Ok(None);
        }
    }
    Ok(None)
}

/// 全自动发朋友圈：打开朋友圈 → 发表 → 选图 → 输入文案 → 发表
/// 实测可行（微信 4.2.1 / macOS）。图片先存到 ~/Downloads/朋友圈配图/ 便于选图框定位。
#[tauri::command]
pub async fn moments_publish(
    app: tauri::AppHandle,
    text: String,
    image_path: Option<String>,
    image_url: Option<String>,
    image_data: Option<String>,
) -> AppResult<Value> {
    use base64::Engine;

    let txt = text.trim().to_string();
    if txt.is_empty() {
        return Err(AppError::Message("朋友圈内容为空".into()));
    }

    // 1) 准备图片：存到 ~/Downloads/朋友圈配图/
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let dir = std::path::Path::new(&home).join("Downloads/朋友圈配图");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::Message(format!("建目录失败: {e}")))?;
    let stamp = chrono::Local::now().format("%m%d-%H%M%S");
    let fname = format!("朋友圈_{stamp}.png");
    let fpath = dir.join(&fname);

    if let Some(d) = image_data {
        let b64 = d.split(',').nth(1).unwrap_or("");
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64)
            .map_err(|e| AppError::Message(format!("图片解码失败: {e}")))?;
        std::fs::write(&fpath, bytes).map_err(|e| AppError::Message(format!("写图失败: {e}")))?;
    } else if let Some(p) = image_path.filter(|p| !p.trim().is_empty()) {
        std::fs::copy(&p, &fpath).map_err(|e| AppError::Message(format!("复制图失败: {e}")))?;
    } else if let Some(u) = image_url.filter(|u| !u.trim().is_empty()) {
        let st = std::process::Command::new("curl")
            .args(["-sSL", "--max-time", "60", "-o"]).arg(&fpath).arg(&u)
            .status().map_err(|e| AppError::Message(format!("下载失败: {e}")))?;
        if !st.success() { return Err(AppError::Message("图片下载失败".into())); }
    } else {
        return Err(AppError::Message("需要一张配图（朋友圈发表必须带图）".into()));
    }

    let lock = app.state::<crate::wechat::WxLock>();
    let a = lock.0.clone();
    let fname2 = fname.clone();

    let result = tauri::async_runtime::spawn_blocking(move || -> AppResult<serde_json::Value> {
        let bridge = |cmd: &str, extra: serde_json::Value| -> AppResult<Value> {
            crate::wechat::run_bridge2(&a, cmd, extra, 25)
        };
        let wait = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));

        // ① 发现 → 朋友圈
        bridge("axclick", serde_json::json!({ "title": "发现" }))?;
        wait(1400);
        bridge("axclick", serde_json::json!({ "title": "朋友圈" }))?;
        wait(3000);

        // ② 点工具栏「发表」（第一个匹配的就是它）
        bridge("axclick", serde_json::json!({ "title": "发表" }))?;
        wait(3000);

        // ③ 选文件框：左栏「下载」
        bridge("axclick", serde_json::json!({ "title": "下载" }))?;
        wait(2200);

        // 进「朋友圈配图」文件夹
        bridge("axclick", serde_json::json!({ "title": "朋友圈配图" }))?;
        wait(600);
        bridge("axclick", serde_json::json!({ "title": "打开" }))?;
        wait(1800);

        // 选刚存的图
        bridge("axclick", serde_json::json!({ "title": fname2 }))?;
        wait(600);
        bridge("axclick", serde_json::json!({ "title": "打开" }))?;
        wait(3000);

        // ④ 找输入框并点击
        let probe = bridge("axprobe", serde_json::json!({ "kw": "" }))?;
        let hits = probe.get("hits").and_then(|h| h.as_array()).cloned().unwrap_or_default();
        let mut ta: Option<(f64, f64)> = None;
        let mut pub_btn: Option<(f64, f64)> = None;
        for h in &hits {
            let role = h.get("role").and_then(|r| r.as_str()).unwrap_or("");
            let x = h.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let y = h.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if role == "AXTextArea" && ta.is_none() { ta = Some((x, y)); }
            // 编辑器里的「发表」在下方（y 明显大于工具栏）
            let t = h.get("title").and_then(|v| v.as_str()).unwrap_or("");
            if role == "AXButton" && t == "发表" && y > 400.0 { pub_btn = Some((x, y)); }
        }
        let (tx, ty) = ta.ok_or_else(|| AppError::Message("没找到朋友圈输入框".into()))?;
        bridge("clickxy", serde_json::json!({ "x": tx, "y": ty }))?;
        wait(600);

        // ⑤ 输入文案（整串发送）
        bridge("type", serde_json::json!({ "text": txt }))?;
        wait(1200);

        // ⑥ 点发表（重新探一次坐标，编辑器可能在输入后位移）
        let probe2 = bridge("axprobe", serde_json::json!({ "kw": "" }))?;
        let hits2 = probe2.get("hits").and_then(|h| h.as_array()).cloned().unwrap_or_default();
        let mut btn2: Option<(f64, f64)> = None;
        for h in &hits2 {
            let role = h.get("role").and_then(|r| r.as_str()).unwrap_or("");
            let t = h.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let y = h.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if role == "AXButton" && t == "发表" && y > 400.0 {
                btn2 = Some((h.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0), y));
            }
        }
        let (bx, by) = btn2.or(pub_btn).ok_or_else(|| AppError::Message("没找到编辑器里的发表按钮".into()))?;
        bridge("clickxy", serde_json::json!({ "x": bx, "y": by }))?;
        wait(4000);

        // ⑦ 校验：输入框应该消失
        let probe3 = bridge("axprobe", serde_json::json!({ "kw": "" }))?;
        let gone = !probe3.get("hits").and_then(|h| h.as_array())
            .map(|arr| arr.iter().any(|x| x.get("role").and_then(|r| r.as_str()) == Some("AXTextArea")))
            .unwrap_or(false);

        Ok(serde_json::json!({ "published": gone, "image": fname2 }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    Ok(serde_json::json!({
        "ok": true,
        "published": result.get("published").and_then(|b| b.as_bool()).unwrap_or(false),
        "image": result.get("image"),
        "message": if result.get("published").and_then(|b| b.as_bool()).unwrap_or(false) {
            "已发到朋友圈"
        } else {
            "已提交，但没确认成功，请到微信看一下朋友圈"
        },
    }))
}


/// 每天定时自动发朋友圈（用今天的排期内容）
/// 存储：greet.json 里的 momentsAuto / momentsAutoTime / lastMomentsAutoDay
#[tauri::command]
pub fn moments_auto_config(
    store: tauri::State<'_, crate::greet::GreetStore>,
    enabled: bool,
    time: String,
) -> AppResult<Value> {
    {
        let mut d = store.0.lock().unwrap();
        d.moments_auto = enabled;
        d.moments_auto_time = time.clone();
        crate::greet::save_public(&d)?;
    }
    Ok(serde_json::json!({ "ok": true, "enabled": enabled, "time": time }))
}

/// 调度器调用：检查是否到点该自动发
pub fn moments_auto_check(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    let st = app.state::<crate::greet::GreetStore>();
    let should = {
        let d = st.0.lock().unwrap();
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let now_hm = chrono::Local::now().format("%H:%M").to_string();
        d.moments_auto
            && d.last_moments_auto_day != today
            && now_hm >= d.moments_auto_time
    };
    if should {
        let mut d = st.0.lock().unwrap();
        d.last_moments_auto_day = chrono::Local::now().format("%Y-%m-%d").to_string();
        let _ = crate::greet::save_public(&d);
    }
    should
}

/// 读取当前群的成员（需在微信里打开该群）
/// 说明：微信 4.x 群信息面板固定显示前 15 位成员 + 总人数，
/// 完整成员列表没有 AX 入口，所以只能拿到部分。
#[tauri::command]
pub async fn group_members(
    app: tauri::AppHandle,
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> AppResult<serde_json::Value> {
        let bridge = |cmd: &str, extra: serde_json::Value| -> AppResult<Value> {
            crate::wechat::run_bridge2(&a, cmd, extra, 90)
        };
        let wait = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));

        // 当前会话名（判断是不是群）
        let cur = bridge("current", serde_json::json!({}))?;
        let title = cur.get("chatTitle").and_then(|t| t.as_str()).unwrap_or("").to_string();

        // 打开「聊天信息」
        bridge("axclick", serde_json::json!({ "title": "聊天信息" }))?;
        wait(3800);

        // 找群名(人数) 与 成员列表
        let probe = bridge("axprobe", serde_json::json!({ "kw": "" }))?;
        let hits = probe.get("hits").and_then(|h| h.as_array()).cloned().unwrap_or_default();

        let mut total = 0usize;
        let mut group_title = title.clone();
        for h in &hits {
            let t = h.get("value").and_then(|v| v.as_str())
                .or_else(|| h.get("title").and_then(|v| v.as_str()))
                .unwrap_or("");
            // 形如「某某群(80)」
            if let Some(open) = t.rfind('(') {
                if t.ends_with(')') {
                    let num = &t[open + 1..t.len() - 1];
                    if let Ok(n) = num.parse::<usize>() {
                        if n > 0 && t[..open].trim().chars().count() >= 2 {
                            total = n;
                            group_title = t[..open].trim().to_string();
                            break;
                        }
                    }
                }
            }
        }

        // 读成员列表（面板渲染有延迟，重试 3 次）
        let mut members: Vec<String> = Vec::new();
        for attempt in 0..3 {
            let ml = bridge("listchildren", serde_json::json!({ "title": "聊天成员" }))?;
            if let Some(children) = ml.get("children").and_then(|c| c.as_array()) {
                for c in children {
                    let t = c.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    if t.is_empty() || t == "添加" || t.starts_with("更多") { continue; }
                    if !members.contains(&t) { members.push(t); }
                }
            }
            if !members.is_empty() { break; }
            if attempt < 2 { wait(1500); }
        }

        // 关闭面板
        bridge("key", serde_json::json!({ "key": "escape" }))?;
        wait(500);

        if members.is_empty() && total == 0 {
            return Err(AppError::Message(
                "没读到群成员。请确认：① 微信里打开的是一个群（不是私聊）② 微信在前台".into()
            ));
        }

        Ok(serde_json::json!({
            "ok": true,
            "chatTitle": group_title,
            "totalMembers": total,
            "members": members,
            "partial": total > members.len(),
        }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;

    Ok(result)
}
