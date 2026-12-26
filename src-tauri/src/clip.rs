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

/// 字幕渲染辅助脚本（macOS：用系统 python3 + PIL 画透明字幕层）
const SUBTITLE_PY: &str = r#"
import sys, json
from PIL import Image, ImageDraw, ImageFont
cfg = json.load(open(sys.argv[1]))
W, H = cfg["w"], cfg["h"]
lines = cfg["lines"]
out = cfg["out"]
st = cfg.get("style", {})
ratio = float(st.get("size", 0.042))
color = tuple(st.get("color", [255, 255, 255, 255]))
stroke = tuple(st.get("stroke", [0, 0, 0, 200]))
bar = bool(st.get("bar", False))
pos = st.get("position", "bottom")
align = st.get("align", "center")
font_path = "/System/Library/Fonts/Hiragino Sans GB.ttc"
fsize = max(16, int(W * ratio))
font = ImageFont.truetype(font_path, fsize)
for i, text in enumerate(lines):
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    maxw = int(W * 0.86)
    rows, cur = [], ""
    for ch in text:
        if d.textlength(cur + ch, font=font) > maxw:
            rows.append(cur); cur = ch
        else:
            cur += ch
    if cur: rows.append(cur)
    rows = rows[-3:]
    lh = int(fsize * 1.35)
    total = len(rows) * lh
    if pos == "top":
        y0 = int(H * 0.08)
    elif pos == "center":
        y0 = int((H - total) / 2)
    else:
        y0 = H - int(H * 0.085) - total
    if bar:
        pad = int(fsize * 0.45)
        d.rectangle([0, y0 - pad, W, y0 + total + pad], fill=(0, 0, 0, int(st.get("barAlpha", 150))))
    for r, row in enumerate(rows):
        tw = d.textlength(row, font=font)
        x = (W - tw) / 2 if align == "center" else int(W * 0.07)
        y = y0 + r * lh
        if not bar:
            for dx in (-2, -1, 0, 1, 2):
                for dy in (-2, -1, 0, 1, 2):
                    d.text((x + dx, y + dy), row, font=font, fill=stroke)
        d.text((x, y), row, font=font, fill=color)
    img.save(f"{out}/sub_{i:03d}.png")
print(json.dumps({"ok": True, "count": len(lines)}))
"#;

fn run_py(script: &str, arg: &str) -> AppResult<String> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    let sp = dir.join("_subtitle_render.py");
    std::fs::write(&sp, script).map_err(|e| AppError::Message(format!("写脚本失败: {e}")))?;
    let out = std::process::Command::new("/opt/homebrew/bin/python3")
        .arg(&sp).arg(arg)
        .output()
        .map_err(|e| AppError::Message(format!("python 调用失败: {e}")))?;
    if !out.status.success() {
        return Err(AppError::Message(format!(
            "字幕生成失败：{}",
            String::from_utf8_lossy(&out.stderr).chars().take(200).collect::<String>()
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// 给视频烧字幕（自动按句切分、按字数分配时间）
#[tauri::command]
pub async fn clip_subtitles(path: String, text: String, style: Option<String>) -> AppResult<Value> {
    let style_obj = match style.as_deref().unwrap_or("normal") {
        "large"   => serde_json::json!({"size":0.056,"color":[255,255,255,255],"position":"bottom"}),
        "yellow"  => serde_json::json!({"size":0.046,"color":[255,214,64,255],"position":"bottom"}),
        "bar"     => serde_json::json!({"size":0.040,"color":[255,255,255,255],"position":"bottom","bar":true}),
        "top"     => serde_json::json!({"size":0.042,"color":[255,255,255,255],"position":"top"}),
        "center"  => serde_json::json!({"size":0.046,"color":[255,255,255,255],"position":"center"}),
        _         => serde_json::json!({"size":0.042,"color":[255,255,255,255],"position":"bottom"}),
    };
    let src = std::path::PathBuf::from(&path);
    if !src.exists() {
        return Err(AppError::Message("视频不存在".into()));
    }
    let lines: Vec<String> = text
        .split(|c| c == '。' || c == '！' || c == '？' || c == '\n' || c == ';' || c == '；')
        .map(|s| s.trim().to_string())
        .filter(|s| s.chars().count() >= 2)
        .collect();
    if lines.is_empty() {
        return Err(AppError::Message("没有可用的字幕文字".into()));
    }

    // 探测时长与尺寸
    let dur_out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(&path).output().map_err(|e| AppError::Message(format!("{e}")))?;
    let duration: f64 = String::from_utf8_lossy(&dur_out.stdout).trim().parse().unwrap_or(0.0);
    let size_out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0"])
        .arg(&path).output().map_err(|e| AppError::Message(format!("{e}")))?;
    let sz = String::from_utf8_lossy(&size_out.stdout).trim().to_string();
    let mut it = sz.split(',');
    let w: u32 = it.next().and_then(|x| x.trim().parse().ok()).unwrap_or(1080);
    let h: u32 = it.next().and_then(|x| x.trim().parse().ok()).unwrap_or(1920);
    if duration <= 0.5 {
        return Err(AppError::Message("读不到视频时长".into()));
    }

    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let outdir = std::path::Path::new(&home).join("FengheWorkspace/outputs/剪辑");
    std::fs::create_dir_all(&outdir).ok();
    let stamp = chrono::Local::now().format("%m%d-%H%M%S");
    let work = outdir.join(format!("subwork_{stamp}"));
    std::fs::create_dir_all(&work).ok();

    // 按字数分配时间
    let total_chars: usize = lines.iter().map(|l| l.chars().count()).sum();
    let mut times: Vec<(f64, f64)> = Vec::new();
    let mut t0 = 0.0;
    for l in &lines {
        let share = l.chars().count() as f64 / total_chars as f64;
        let d = (duration * share).max(0.8);
        times.push((t0, (t0 + d).min(duration)));
        t0 += d;
    }

    // 生成字幕层 PNG
    let cfg = serde_json::json!({
        "w": w, "h": h, "lines": lines, "out": work.to_string_lossy(), "style": style_obj,
    });
    let cfg_path = work.join("cfg.json");
    std::fs::write(&cfg_path, serde_json::to_string(&cfg)?).ok();
    run_py(SUBTITLE_PY, &cfg_path.to_string_lossy())?;

    // 同时导出 SRT（用户自己也能用）
    let srt_path = outdir.join(format!("字幕_{stamp}.srt"));
    let mut srt = String::new();
    for (i, (s, e)) in times.iter().enumerate() {
        let fmt = |t: f64| {
            let hh = (t / 3600.0) as u32;
            let mm = ((t % 3600.0) / 60.0) as u32;
            let ss = (t % 60.0) as u32;
            let ms = ((t - t.floor()) * 1000.0) as u32;
            format!("{hh:02}:{mm:02}:{ss:02},{ms:03}")
        };
        srt.push_str(&format!("{}\n{} --> {}\n{}\n\n", i + 1, fmt(*s), fmt(*e), lines[i]));
    }
    std::fs::write(&srt_path, srt).ok();

    // ffmpeg overlay 烧入
    let outpath = outdir.join(format!("带字幕_{stamp}.mp4"));
    let mut args: Vec<String> = vec!["-y".into(), "-i".into(), path.clone()];
    for i in 0..lines.len() {
        args.push("-loop".into()); args.push("1".into());
        args.push("-i".into());
        args.push(work.join(format!("sub_{:03}.png", i)).to_string_lossy().to_string());
    }
    let mut fc = String::new();
    let mut prev = "0:v".to_string();
    for (i, (s, e)) in times.iter().enumerate() {
        let outl = format!("v{i}");
        fc.push_str(&format!(
            "[{prev}][{}:v]overlay=enable='between(t,{:.3},{:.3})'[{}];",
            i + 1, s, e, outl
        ));
        prev = outl;
    }
    // 末尾加个空操作，避免末尾分号问题
    fc.push_str(&format!("[{prev}]null[vout]"));
    args.extend(["-filter_complex".into(), fc]);
    args.extend(["-map".into(), "[vout]".into()]);
    args.extend(["-map".into(), "0:a?".into()]);
    args.extend(["-c:v".into(), "libx264".into(), "-crf".into(), "20".into(), "-preset".into(), "veryfast".into()]);
    args.extend(["-c:a".into(), "aac".into(), "-shortest".into()]);
    args.push(outpath.to_string_lossy().to_string());

    let out = tokio::process::Command::new("ffmpeg").args(&args).output().await
        .map_err(|e| AppError::Message(format!("ffmpeg 启动失败: {e}")))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Message(format!(
            "烧字幕失败：{}",
            err.chars().rev().take(240).collect::<String>().chars().rev().collect::<String>()
        )));
    }
    let _ = std::fs::remove_dir_all(&work);

    Ok(serde_json::json!({
        "ok": true,
        "output": outpath.to_string_lossy(),
        "srt": srt_path.to_string_lossy(),
        "lines": lines.len(),
    }))
}

fn probe_wh(path: &str) -> (u32, u32) {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0"])
        .arg(path).output().ok();
    if let Some(o) = out {
        let t = String::from_utf8_lossy(&o.stdout).trim().to_string();
        let mut it = t.split(',');
        let w = it.next().and_then(|x| x.trim().parse().ok()).unwrap_or(1080);
        let h = it.next().and_then(|x| x.trim().parse().ok()).unwrap_or(1920);
        return (w, h);
    }
    (1080, 1920)
}

fn probe_dur(path: &str) -> f64 {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(path).output().ok();
    out.map(|o| String::from_utf8_lossy(&o.stdout).trim().parse().unwrap_or(5.0)).unwrap_or(5.0)
}

fn has_audio(path: &str) -> bool {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0"])
        .arg(path).output().ok();
    out.map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty()).unwrap_or(false)
}

const CARD_PY: &str = r#"
import sys, json
from PIL import Image, ImageDraw, ImageFont
cfg = json.load(open(sys.argv[1]))
W, H = cfg["w"], cfg["h"]
text = cfg["text"]
out = cfg["out"]
bg = tuple(cfg.get("bg", [42, 33, 24]))
fg = tuple(cfg.get("fg", [251, 247, 240]))
accent = tuple(cfg.get("accent", [184, 122, 46]))
img = Image.new("RGB", (W, H), bg)
d = ImageDraw.Draw(img)
# 装饰线
d.rectangle([int(W*0.36), int(H*0.40), int(W*0.64), int(H*0.40)+max(2,int(H*0.003))], fill=accent)
size = max(24, int(W * 0.075))
font = ImageFont.truetype("/System/Library/Fonts/Hiragino Sans GB.ttc", size)
maxw = int(W * 0.84)
rows, cur = [], ""
for ch in text:
    if d.textlength(cur + ch, font=font) > maxw:
        rows.append(cur); cur = ch
    else:
        cur += ch
if cur: rows.append(cur)
lh = int(size * 1.45)
total = len(rows) * lh
y0 = int(H*0.45)
for r, row in enumerate(rows):
    tw = d.textlength(row, font=font)
    d.text(((W - tw) / 2, y0 + r * lh), row, font=font, fill=fg)
img.save(out)
print(json.dumps({"ok": True}))
"#;

/// 多段拼接 + 片头片尾（一次做完）
#[tauri::command]
pub async fn clip_compose(
    paths: Vec<String>,
    intro: Option<String>,
    outro: Option<String>,
    card_secs: Option<f64>,
) -> AppResult<Value> {
    if paths.is_empty() {
        return Err(AppError::Message("没有要拼接的视频".into()));
    }
    for p in &paths {
        if !std::path::Path::new(p).exists() {
            return Err(AppError::Message(format!("文件不存在：{p}")));
        }
    }
    let (w, h) = probe_wh(&paths[0]);
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let outdir = std::path::Path::new(&home).join("FengheWorkspace/outputs/剪辑");
    std::fs::create_dir_all(&outdir).ok();
    let stamp = chrono::Local::now().format("%m%d-%H%M%S");
    let work = outdir.join(format!("compose_{stamp}"));
    std::fs::create_dir_all(&work).ok();
    let secs = card_secs.unwrap_or(2.5).clamp(0.8, 10.0);

    // 生成片头/片尾卡片
    let mut cards: Vec<std::path::PathBuf> = Vec::new();
    for (i, t) in [intro.as_ref(), outro.as_ref()].iter().enumerate() {
        if let Some(txt) = t {
            if txt.trim().is_empty() { continue; }
            let cfg = serde_json::json!({ "w": w, "h": h, "text": txt, "out": work.join(format!("card_{i}.png")).to_string_lossy() });
            let cp = work.join(format!("cardcfg_{i}.json"));
            std::fs::write(&cp, serde_json::to_string(&cfg)?).ok();
            crate::clip::run_py_pub(CARD_PY, &cp.to_string_lossy())?;
            cards.push(work.join(format!("card_{i}.png")));
        }
    }

    // 组装 ffmpeg
    let mut args: Vec<String> = vec!["-y".into()];
    let mut idx = 0usize;
    let mut segs: Vec<String> = Vec::new();   // 每个片段的 [v][a] 标签
    let mut fc: Vec<String> = Vec::new();
    let mut n_in = 0usize;

    // 片头
    if intro.as_ref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
        if let Some(c) = cards.first() {
            args.extend(["-loop".into(), "1".into(), "-t".into(), format!("{secs}"), "-i".into(), c.to_string_lossy().to_string()]);
            args.extend(["-f".into(), "lavfi".into(), "-t".into(), format!("{secs}"), "-i".into(), "anullsrc=r=44100:cl=stereo".into()]);
            let vi = n_in; let ai = n_in + 1; n_in += 2;
            fc.push(format!("[{vi}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v{idx}]"));
            fc.push(format!("[{ai}:a]aresample=44100,aformat=channel_layouts=stereo[a{idx}]"));
            segs.push(format!("[v{idx}][a{idx}]"));
            idx += 1;
        }
    }

    // 正片
    for p in &paths {
        args.extend(["-i".into(), p.clone()]);
        let vi = n_in; n_in += 1;
        fc.push(format!("[{vi}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v{idx}]"));
        if has_audio(p) {
            fc.push(format!("[{vi}:a]aresample=44100,aformat=channel_layouts=stereo[a{idx}]"));
        } else {
            let d = probe_dur(p).max(0.5) + 0.2;
            args.extend(["-f".into(), "lavfi".into(), "-t".into(), format!("{d:.3}"), "-i".into(), "anullsrc=r=44100:cl=stereo".into()]);
            let ai = n_in; n_in += 1;
            fc.push(format!("[{ai}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:{d:.3}[a{idx}]"));
        }
        segs.push(format!("[v{idx}][a{idx}]"));
        idx += 1;
    }

    // 片尾
    if outro.as_ref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
        if let Some(c) = cards.last() {
            args.extend(["-loop".into(), "1".into(), "-t".into(), format!("{secs}"), "-i".into(), c.to_string_lossy().to_string()]);
            args.extend(["-f".into(), "lavfi".into(), "-t".into(), format!("{secs}"), "-i".into(), "anullsrc=r=44100:cl=stereo".into()]);
            let vi = n_in; let ai = n_in + 1; n_in += 2;
            fc.push(format!("[{vi}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v{idx}]"));
            fc.push(format!("[{ai}:a]aresample=44100,aformat=channel_layouts=stereo[a{idx}]"));
            segs.push(format!("[v{idx}][a{idx}]"));
            idx += 1;
        }
    }

    if segs.len() == 1 {
        // 只有一段 -> 直接转码它本身（加片头/尾的话会有多段）
    }
    fc.push(format!("{}concat=n={}:v=1:a=1[vout][aout]", segs.join(""), segs.len()));
    args.extend(["-filter_complex".into(), fc.join(";")]);
    args.extend(["-map".into(), "[vout]".into(), "-map".into(), "[aout]".into()]);
    args.extend(["-c:v".into(), "libx264".into(), "-crf".into(), "20".into(), "-preset".into(), "veryfast".into()]);
    args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "160k".into()]);
    let outpath = outdir.join(format!("拼接_{stamp}.mp4"));
    args.push(outpath.to_string_lossy().to_string());

    let out = tokio::process::Command::new("ffmpeg").args(&args).output().await
        .map_err(|e| AppError::Message(format!("ffmpeg 启动失败: {e}")))?;
    let _ = std::fs::remove_dir_all(&work);
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Message(format!(
            "拼接失败：{}",
            err.chars().rev().take(300).collect::<String>().chars().rev().collect::<String>()
        )));
    }
    Ok(serde_json::json!({
        "ok": true,
        "output": outpath.to_string_lossy(),
        "segments": segs.len(),
        "size": [w, h],
    }))
}

pub fn run_py_pub(script: &str, arg: &str) -> AppResult<String> {
    run_py(script, arg)
}
