//! 视频创作向导：把 video_factory.py 包装成客户可用的表单流程
//!
//! 前端只传结构化配置，不碰命令行/JSON 文件。
//! 出片过程通过 "video-progress" 事件流式回报进度。

use crate::error::AppResult;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

/// 正在运行的出片任务（用于取消）
pub struct VideoJob(pub Mutex<Option<(String, Arc<AtomicBool>, Arc<Mutex<Option<Child>>>)>>);

impl Default for VideoJob {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

fn home() -> PathBuf {
    PathBuf::from(
        std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_else(|_| "/".into()),
    )
}

fn workspace() -> PathBuf {
    home().join("FengheWorkspace")
}

/// 环境自检：让客户在点"开始出片"之前就知道缺什么
#[tauri::command]
pub fn video_wizard_check_env() -> AppResult<Value> {
    let ws = workspace();
    let py = home().join("mlx-audio-env/bin/python");
    let svf = home().join(".svf/bin/svf");
    let ref_audio = ws.join("voice_ref/user_voice.wav");
    let factory = ws.join("video_factory.py");
    let model = home().join(".cache/huggingface/hub/models--mlx-community--IndexTTS-1.5");

    // 磁盘可用空间（GB，粗略）
    let disk_gb = disk_free_gb(&ws);

    let checks = json!([
        { "id": "python",  "name": "声音克隆环境", "ok": py.exists(), "hint": "缺少 mlx-audio 环境，请联系技术支持" },
        { "id": "model",   "name": "克隆模型",     "ok": model.exists(), "hint": "模型未就绪（首次使用会自动下载约 1.4GB）" },
        { "id": "svf",     "name": "出片组件",     "ok": svf.exists(), "hint": "缺少 SVF 出片组件" },
        { "id": "voice",   "name": "你的声音样本", "ok": ref_audio.exists(), "hint": "还没有录入声音样本，请先在设置里上传一段 20 秒以上的录音" },
        { "id": "factory", "name": "出片流水线",   "ok": factory.exists(), "hint": "流水线脚本缺失，请重新安装" },
        { "id": "disk",    "name": "磁盘空间",     "ok": disk_gb >= 3.0, "hint": "磁盘空间不足 3GB，出片可能失败" },
    ]);

    let ok = checks.as_array().map(|a| a.iter().all(|c| c["ok"].as_bool().unwrap_or(false))).unwrap_or(false);

    Ok(json!({
        "ok": ok,
        "diskGb": (disk_gb * 10.0).round() / 10.0,
        "checks": checks,
    }))
}

fn disk_free_gb(path: &std::path::Path) -> f64 {
    // 用 df 拿可用空间（跨平台性够用，失败则返回乐观值避免误拦）
    let out = Command::new("df").arg("-k").arg(path).output();
    if let Ok(o) = out {
        let txt = String::from_utf8_lossy(&o.stdout);
        if let Some(line) = txt.lines().nth(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() >= 4 {
                if let Ok(kb) = cols[3].parse::<u64>() {
                    return kb as f64 / 1024.0 / 1024.0;
                }
            }
        }
    }
    99.0
}

/// 把前端配置写成项目定义 JSON，再调流水线
fn write_config(cfg: &Value) -> AppResult<PathBuf> {
    let ws = workspace();
    let dir = ws.join("video_template");
    std::fs::create_dir_all(&dir)?;
    let slug = cfg
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("wizard-project");
    let safe: String = slug
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let path = dir.join(format!("wizard_{safe}.json"));
    let mut body = cfg.clone();
    if let Some(obj) = body.as_object_mut() {
        obj.insert("force".into(), json!(true));
    }
    std::fs::write(&path, serde_json::to_string_pretty(&body)?)?;
    Ok(path)
}

/// 启动出片（立即返回 jobId，进度走 video-progress 事件）
#[tauri::command]
pub fn video_wizard_start(app: AppHandle, config: Value) -> AppResult<String> {
    let job_id = format!("vw-{}", chrono::Local::now().timestamp_millis());

    // 已有任务在跑 → 拒绝
    {
        let state = app.state::<VideoJob>();
        let guard = state.0.lock().unwrap();
        if let Some((_, _, child)) = guard.as_ref() {
            if let Some(c) = child.lock().unwrap().as_mut() {
                if c.try_wait().map(|s| s.is_none()).unwrap_or(false) {
                    return Err(crate::error::AppError::Message("已有出片任务在运行，请等待完成".into()));
                }
            }
        }
    }

    let cfg_path = write_config(&config)?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let child_slot: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));

    {
        let state = app.state::<VideoJob>();
        *state.0.lock().unwrap() = Some((job_id.clone(), cancelled.clone(), child_slot.clone()));
    }

    let app2 = app.clone();
    let jid = job_id.clone();
    std::thread::spawn(move || {
        let ws = workspace();
        let mut cmd = Command::new("python3");
        cmd.arg("video_factory.py")
            .arg(&cfg_path)
            .current_dir(&ws)
            .env("PATH", build_path())
            .env("HF_ENDPOINT", "https://hf-mirror.com")
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app2.emit("video-progress", json!({
                    "jobId": jid, "step": 0, "total": 12, "level": "error",
                    "message": format!("无法启动出片程序: {e}")
                }));
                finish(&app2, &jid, false, Some(format!("启动失败: {e}")));
                return;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        *child_slot.lock().unwrap() = Some(child);

        // stderr 单独线程合并进度
        let app_err = app2.clone();
        let jid_err = jid.clone();
        let err_thread = stderr.map(|se| {
            std::thread::spawn(move || {
                for line in BufReader::new(se).lines().flatten() {
                    emit_line(&app_err, &jid_err, &line);
                }
            })
        });

        let mut last_msg = String::new();
        if let Some(so) = stdout {
            for line in BufReader::new(so).lines().flatten() {
                if cancelled.load(Ordering::Relaxed) {
                    if let Some(c) = child_slot.lock().unwrap().as_mut() {
                        let _ = c.kill();
                    }
                    break;
                }
                emit_line(&app2, &jid, &line);
                if !line.trim().is_empty() {
                    last_msg = line;
                }
            }
        }
        if let Some(t) = err_thread {
            let _ = t.join();
        }

        let status = child_slot
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|c| c.wait().ok());

        let success = !cancelled.load(Ordering::Relaxed)
            && status.map(|s| s.success()).unwrap_or(false);

        if cancelled.load(Ordering::Relaxed) {
            finish(&app2, &jid, false, Some("已取消".into()));
        } else if success {
            finish(&app2, &jid, true, None);
        } else {
            finish(&app2, &jid, false, Some(friendly_error(&last_msg)));
        }
    });

    Ok(job_id)
}

fn build_path() -> String {
    let extra = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/Users/meinvjiejie/Library/Application Support/dsh-desktop/bin-shims",
    ];
    let cur = std::env::var("PATH").unwrap_or_default();
    let mut parts: Vec<String> = extra.iter().map(|s| s.to_string()).collect();
    for p in cur.split(':') {
        if !p.is_empty() && !parts.iter().any(|x| x == p) {
            parts.push(p.to_string());
        }
    }
    parts.join(":")
}

/// 把流水线的原始输出翻译成客户能懂的话
fn emit_line(app: &AppHandle, jid: &str, line: &str) {
    let t = line.trim();
    if t.is_empty() {
        return;
    }
    // 识别 "[3/12] xxx" 形式
    let (step, total, msg) = if let Some(rest) = t.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let nums = &rest[..end];
            if let Some((a, b)) = nums.split_once('/') {
                let step: u32 = a.trim().parse().unwrap_or(0);
                let total: u32 = b.trim().parse().unwrap_or(12);
                (step, total, rest[end + 1..].trim().to_string())
            } else {
                (0, 12, t.to_string())
            }
        } else {
            (0, 12, t.to_string())
        }
    } else {
        (0, 12, t.to_string())
    };

    let friendly = humanize(&msg);
    let _ = app.emit(
        "video-progress",
        json!({
            "jobId": jid, "step": step, "total": total,
            "level": "info", "message": friendly,
        }),
    );
}

fn humanize(raw: &str) -> String {
    if raw.contains("建立项目骨架") { return "准备项目…".into(); }
    if raw.contains("克隆配音") { return "正在用你的声音配音（4 段，约 5-10 分钟）".into(); }
    if raw.contains("生成逐句字幕") { return "生成字幕…".into(); }
    if raw.contains("生成 4 卡") { return "生成画面卡片…".into(); }
    if raw.contains("构建 index") { return "编排时间轴…".into(); }
    if raw.contains("BGM") { return "处理背景音乐…".into(); }
    if raw.contains("头像") { return "合成数字人形象…".into(); }
    if raw.contains("牙齿") { return "画面细节处理…".into(); }
    if raw.contains("结构检查") { return "检查画面结构…".into(); }
    if raw.contains("渲染画面") { return "渲染视频（约 5-8 分钟）…".into(); }
    if raw.contains("混音") { return "混音…".into(); }
    if raw.contains("导出封面") { return "导出封面…".into(); }
    if raw.starts_with("段") && raw.contains("✓") { return format!("配音进度 {raw}"); }
    if raw.contains("✓ 音频正常") { return "配音片段正常".into(); }
    if raw.contains("✓ 完成") { return "出片完成".into(); }
    raw.chars().take(80).collect()
}

fn friendly_error(last: &str) -> String {
    if last.contains("静音") {
        return "配音生成失败（生成了空音频），请重试；若反复失败请联系技术支持".into();
    }
    if last.contains("模型") || last.contains("huggingface") || last.contains("Repo") {
        return "声音模型未就绪，请检查网络后重试（首次使用需下载约 1.4GB 模型）".into();
    }
    if last.contains("磁盘") || last.contains("No space") {
        return "磁盘空间不足，请先清理后再试".into();
    }
    if last.contains("Timeout") || last.contains("timed out") {
        return "网络超时，请检查网络后重试".into();
    }
    format!("出片未完成：{}", last.chars().take(120).collect::<String>())
}

fn finish(app: &AppHandle, jid: &str, ok: bool, err: Option<String>) {
    let ws = workspace();
    let mut video = None;
    if ok {
        // 找到最新产物
        if let Ok(rd) = std::fs::read_dir(ws.join("outputs/口播")) {
            let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
            for e in rd.flatten() {
                let p = e.path().join("renders/video-vertical.mp4");
                if let Ok(md) = p.metadata() {
                    if let Ok(t) = md.modified() {
                        if best.as_ref().map(|(bt, _)| t > *bt).unwrap_or(true) {
                            best = Some((t, p));
                        }
                    }
                }
            }
            if let Some((_, p)) = best {
                video = Some(p.to_string_lossy().to_string());
            }
        }
    }

    let _ = app.emit(
        "video-progress",
        json!({
            "jobId": jid, "step": 12, "total": 12,
            "level": if ok { "done" } else { "error" },
            "message": if ok { "出片完成".to_string() } else { err.clone().unwrap_or_else(|| "出片失败".into()) },
            "videoPath": video,
        }),
    );

    // 清理任务槽
    let state = app.state::<VideoJob>();
    *state.0.lock().unwrap() = None;
}

#[tauri::command]
pub fn video_wizard_cancel(app: AppHandle) -> AppResult<()> {
    let state = app.state::<VideoJob>();
    let guard = state.0.lock().unwrap();
    if let Some((_, flag, child)) = guard.as_ref() {
        flag.store(true, Ordering::Relaxed);
        if let Some(c) = child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }
    Ok(())
}

#[cfg(test)]
mod wizard_tests {
    use super::humanize;

    #[test]
    fn test_humanize_steps() {
        assert!(humanize("克隆配音（4段，逐段验证波形）").contains("配音"));
        assert!(humanize("渲染画面").contains("渲染"));
        assert!(humanize("混音（人声主导）").contains("混音"));
    }

    #[test]
    fn test_humanize_fallback_truncates() {
        let long = "x".repeat(200);
        assert!(humanize(&long).chars().count() <= 80);
    }
}
