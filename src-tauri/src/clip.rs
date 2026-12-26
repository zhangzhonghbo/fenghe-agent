//! 风合剪辑：用一句话指挥 ffmpeg 剪视频
//! 流程：AI 把口语指令 → 结构化操作 → 后端拼 ffmpeg 参数（不走 shell，安全）

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipOp {
    /// trim / scale / mute / speed / extractAudio / compress / thumbnail / crop / fade
    pub op: String,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub aspect: String,
    #[serde(default)]
    pub rate: f64,
    #[serde(default)]
    pub desc: String,
}

/// 列出工作区里可剪的视频
#[tauri::command]
pub fn clip_videos() -> AppResult<Value> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let mut out: Vec<Value> = Vec::new();
    let roots = [
        std::path::Path::new(&home).join("FengheWorkspace/outputs"),
        std::path::Path::new(&home).join("FengheWorkspace"),
    ];
    for root in roots {
        if !root.exists() { continue; }
        collect(&root, &mut out, 0);
    }
    out.sort_by(|a, b| {
        b.get("mtime").and_then(|x| x.as_u64()).unwrap_or(0)
            .cmp(&a.get("mtime").and_then(|x| x.as_u64()).unwrap_or(0))
    });
    out.truncate(60);
    Ok(serde_json::json!({ "ok": true, "videos": out }))
}

fn collect(dir: &std::path::Path, out: &mut Vec<Value>, depth: usize) {
    if depth > 3 || out.len() >= 200 { return; }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            if p.file_name().map(|n| n == "node_modules").unwrap_or(false) { continue; }
            collect(&p, out, depth + 1);
            continue;
        }
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !["mp4", "mov", "m4v", "mkv", "webm", "avi"].contains(&ext.as_str()) { continue; }
        let meta = e.metadata().ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = meta.as_ref().and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs()).unwrap_or(0);
        out.push(serde_json::json!({
            "path": p.to_string_lossy(),
            "name": p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            "sizeMb": (size as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
            "mtime": mtime,
        }));
    }
}

/// 探测视频时长
#[tauri::command]
pub async fn clip_probe(path: String) -> AppResult<Value> {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(&path)
        .output()
        .map_err(|e| AppError::Message(format!("ffprobe 调用失败: {e}")))?;
    let dur: f64 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap_or(0.0);
    Ok(serde_json::json!({ "ok": dur > 0.0, "duration": dur }))
}

/// AI 把口语指令解析成操作
#[tauri::command]
pub async fn clip_plan(
    state: tauri::State<'_, crate::store::SettingsStore>,
    instruction: String,
    duration: Option<f64>,
) -> AppResult<Value> {
    let settings = state.0.lock().unwrap().clone();
    if instruction.trim().is_empty() {
        return Err(AppError::Message("先说一句要剪什么".into()));
    }
    let dur = duration.unwrap_or(0.0);
    let system = "你是视频剪辑助手。用户用一句话说想怎么剪，你把它翻译成操作列表。\n\
        可用操作（op 字段），只能从这些里选：\n\
        · trim          截取片段，需要 start / end（秒）\n\
        · scale         改画幅，aspect 取 9:16(竖版) / 16:9(横版) / 1:1(方形)\n\
        · mute          去掉声音\n\
        · speed         变速，rate 取 0.5-3.0\n\
        · extractAudio  只提取音频\n\
        · compress      压缩体积\n\
        · thumbnail     导出封面图\n\
        · fade          淡入淡出\n\n\
        输出 JSON：{\"steps\":[{\"op\":\"trim\",\"start\":0,\"end\":30,\"desc\":\"去掉前30秒\"}],\"summary\":\"一句话说明总共做什么\"}\n\
        规则：\n\
        1. 按执行顺序排好\n\
        2. 用户没提的参数用 0 或空字符串\n\
        3. 只输出 JSON，不要解释\n\
        4. 看不懂的需求就返回空的 steps，并在 summary 里说做不到";
    let user = if dur > 0.0 {
        format!("视频总长 {dur:.1} 秒。\n用户要求：{instruction}")
    } else {
        format!("用户要求：{instruction}")
    };
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system.to_string()),
        crate::llm::LlmMessage::user(user),
    ], None).await?;

    let raw = outcome.content;
    let slice = raw.find('{').map(|s| &raw[s..]).unwrap_or(&raw);
    let end = slice.rfind('}').map(|e| &slice[..=e]).unwrap_or(slice);
    let v: Value = serde_json::from_str(end).unwrap_or_else(|_| serde_json::json!({"steps":[],"summary":"没听懂"}));
    Ok(v)
}

/// 执行剪辑
#[tauri::command]
pub async fn clip_run(
    path: String,
    ops: Vec<ClipOp>,
) -> AppResult<Value> {
    if ops.is_empty() {
        return Err(AppError::Message("没有可执行的操作".into()));
    }
    let src = std::path::PathBuf::from(&path);
    if !src.exists() {
        return Err(AppError::Message("视频文件不存在".into()));
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let outdir = std::path::Path::new(&home).join("FengheWorkspace/outputs/剪辑");
    std::fs::create_dir_all(&outdir).map_err(|e| AppError::Message(format!("建目录失败: {e}")))?;
    let stamp = chrono::Local::now().format("%m%d-%H%M%S");

    let mut cur = src.clone();
    let mut last_out = String::new();
    let mut tmp_files: Vec<std::path::PathBuf> = Vec::new();

    for (i, op) in ops.iter().enumerate() {
        let ext = match op.op.as_str() {
            "extractAudio" => "m4a",
            "thumbnail" => "jpg",
            _ => "mp4",
        };
        let dst = outdir.join(format!("{}_{}_{}.{}", stamp, i, op.op, ext));
        let mut args: Vec<String> = vec!["-y".into(), "-i".into(), cur.to_string_lossy().to_string()];

        match op.op.as_str() {
            "trim" => {
                let s = op.start.max(0.0);
                let e = op.end;
                if s > 0.0 { args.push("-ss".into()); args.push(format!("{s}")); }
                if e > 0.0 { args.push("-to".into()); args.push(format!("{e}")); }
                args.extend(["-c".into(), "copy".into()]);
            }
            "scale" => {
                let filter = match op.aspect.as_str() {
                    "9:16" => "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2",
                    "1:1" => "scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1080:(ow-iw)/2:(oh-ih)/2",
                    _ => "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2",
                };
                args.extend(["-vf".into(), filter.to_string()]);
            }
            "mute" => { args.push("-an".into()); }
            "speed" => {
                let r = if op.rate > 0.1 { op.rate } else { 1.0 };
                args.extend(["-filter_complex".into(),
                    format!("[0:v]setpts={:.4}*PTS[v];[0:a]atempo={:.2}[a]", 1.0 / r, r.clamp(0.5, 2.0))]);
                args.extend(["-map".into(), "[v]".into(), "-map".into(), "[a]".into()]);
            }
            "extractAudio" => { args.push("-vn".into()); args.extend(["-acodec".into(), "aac".into()]); }
            "compress" => { args.extend(["-vcodec".into(), "libx264".into(), "-crf".into(), "28".into(), "-preset".into(), "fast".into()]); }
            "thumbnail" => { args.extend(["-ss".into(), "1".into(), "-vframes".into(), "1".into()]); }
            "fade" => { args.extend(["-vf".into(), "fade=t=in:st=0:d=0.6,fade=t=out:st=0:d=0".into()]); }
            other => return Err(AppError::Message(format!("不支持的操作：{other}"))),
        }
        args.push(dst.to_string_lossy().to_string());

        let out = tokio::process::Command::new("ffmpeg")
            .args(&args)
            .output()
            .await
            .map_err(|e| AppError::Message(format!("ffmpeg 启动失败: {e}")))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(AppError::Message(format!(
                "第 {} 步「{}」失败：{}", i + 1, op.op,
                err.chars().rev().take(220).collect::<String>().chars().rev().collect::<String>()
            )));
        }
        if cur != src { tmp_files.push(cur.clone()); }
        cur = dst.clone();
        last_out = dst.to_string_lossy().to_string();
    }
    for f in tmp_files { let _ = std::fs::remove_file(f); }

    Ok(serde_json::json!({ "ok": true, "output": last_out, "steps": ops.len() }))
}

/// 抽一帧做缩略图，返回 data URL（前端直接显示）
#[tauri::command]
pub async fn clip_thumb(path: String) -> AppResult<Value> {
    use base64::Engine;
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let cache = std::path::Path::new(&home).join("FengheWorkspace/.cache/thumbs");
    std::fs::create_dir_all(&cache).ok();

    // 用路径 hash 做缓存名
    let mut h: u64 = 1469598103934665603;
    for b in path.as_bytes() { h ^= *b as u64; h = h.wrapping_mul(1099511628211); }
    let png = cache.join(format!("{h:x}.jpg"));

    if !png.exists() {
        let out = tokio::process::Command::new("ffmpeg")
            .args(["-y", "-ss", "1", "-i", &path, "-vframes", "1",
                   "-vf", "scale=320:-2", "-q:v", "4"])
            .arg(&png)
            .output()
            .await
            .map_err(|e| AppError::Message(format!("ffmpeg 失败: {e}")))?;
        if !out.status.success() || !png.exists() {
            return Ok(serde_json::json!({ "ok": false, "dataUrl": "" }));
        }
    }
    let bytes = std::fs::read(&png).map_err(|e| AppError::Message(format!("读图失败: {e}")))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({
        "ok": true,
        "dataUrl": format!("data:image/jpeg;base64,{b64}"),
    }))
}

/// 打开系统文件选择框，让用户从任意位置选视频
#[tauri::command]
pub fn clip_pick_files() -> AppResult<Value> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"
set fs to (choose file with prompt "选择视频（可多选）" of type {"mp4","mov","m4v","mkv","webm","avi"} with multiple selections allowed)
set out to {}
repeat with f in fs
  set end of out to (POSIX path of f)
end repeat
set AppleScript's text item delimiters to linefeed
return out as text
"#;
        let out = std::process::Command::new("osascript").arg("-e").arg(script).output()
            .map_err(|e| AppError::Message(format!("打开选择框失败: {e}")))?;
        if !out.status.success() {
            // 用户取消
            return Ok(serde_json::json!({ "ok": false, "paths": [] }));
        }
        let txt = String::from_utf8_lossy(&out.stdout).to_string();
        let paths: Vec<String> = txt.lines().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        let mut files: Vec<Value> = Vec::new();
        for p in paths {
            let path = std::path::PathBuf::from(&p);
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            files.push(serde_json::json!({
                "path": p,
                "name": name,
                "sizeMb": (size as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
                "mtime": 0,
            }));
        }
        Ok(serde_json::json!({ "ok": true, "paths": files }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(AppError::Message("当前系统暂不支持系统文件选择".into()))
    }
}
