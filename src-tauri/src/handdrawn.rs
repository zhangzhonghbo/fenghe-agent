//! 手绘视频产线：口播稿 → 分镜 → 插画+手写字 → 渲染
//!
//! 复用已有项目 ~/.dsh-desktop/bot/workspace/story-to-handdrawn-video
//! （Remotion 渲染器 + Agnes 图像 API + 已验证的视觉风格）

use crate::error::{AppError, AppResult};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

const CHAR_SEC: f64 = 2.97;
const SCENE_PAD_SEC: f64 = 0.45;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

fn workspace() -> PathBuf {
    home().join("FengheWorkspace")
}

/// 手绘项目根目录
fn handdrawn_project() -> PathBuf {
    home().join(".dsh-desktop/bot/workspace/story-to-handdrawn-video")
}

/// 素材目录
fn asset_dir(slug: &str) -> PathBuf {
    handdrawn_project()
        .join("public/assets/generated/agnes")
        .join(format!("hd-{slug}"))
}

fn python_bin() -> PathBuf {
    PathBuf::from("/opt/homebrew/bin/python3")
}

fn build_env() -> Vec<(String, String)> {
    vec![
        ("PATH".into(), "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin".into()),
        ("STORY_VIDEO_PROJECT".into(), handdrawn_project().to_string_lossy().to_string()),
        ("HF_ENDPOINT".into(), "https://hf-mirror.com".into()),
    ]
}

/// 环境自检
#[tauri::command]
pub fn hd_check_env() -> AppResult<Value> {
    let proj = handdrawn_project();
    let py = python_bin();
    let script = proj.join("scripts/agnes_generate.py");
    let render_script = proj.join("scripts/run_story_video.py");
    let node_modules = proj.join("node_modules");

    // agnes key
    let key_ok = std::fs::read_to_string(home().join(".workbuddy/models.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|v| {
            v.as_array()
                .map(|a| a.iter().any(|m| {
                    m.get("url").and_then(|u| u.as_str())
                        .map(|u| u.contains("agnes-ai.cn")).unwrap_or(false)
                }))
                .unwrap_or(false)
        })
        .unwrap_or(false);

    // python cv2
    let cv2_ok = Command::new(&py)
        .args(["-c", "import cv2, numpy"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    let ok = proj.exists() && script.exists() && render_script.exists() && node_modules.exists() && key_ok && cv2_ok;

    let mut missing = Vec::new();
    if !proj.exists() { missing.push("手绘项目目录不存在"); }
    if !script.exists() { missing.push("插画生成脚本缺失"); }
    if !node_modules.exists() { missing.push("渲染依赖未安装（node_modules）"); }
    if !key_ok { missing.push("Agnes 图像 API Key 未配置"); }
    if !cv2_ok { missing.push("Python cv2 未安装"); }

    Ok(json!({
        "ok": ok,
        "projectPath": proj.to_string_lossy(),
        "missing": missing,
    }))
}

/// 口播稿 → 手绘分镜（LLM 拆场景）
#[tauri::command]
pub async fn hd_generate_storyboard(
    app: AppHandle,
    project_id: String,
) -> AppResult<Value> {
    let state = app.state::<crate::content::ContentStore>();
    let project = {
        let d = state.0.lock().unwrap();
        d.projects.iter().find(|x| x.id == project_id).cloned()
    }
    .ok_or_else(|| AppError::Message("找不到项目".into()))?;

    if project.lines.len() != 4 || project.lines.iter().all(|l| l.trim().is_empty()) {
        return Err(AppError::Message("需要先有 4 段口播稿".into()));
    }
    let full_text = project.lines.join("");

    // 用知识库注入业务背景
    let kb_state = app.state::<crate::kb::KbStore>();
    let items = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &project.title, 700);
    let kb_part = if kb_block.trim().is_empty() { String::new() }
        else { format!("\n【业务背景（人物身份、行业语境）】\n{kb_block}\n") };

    let system = format!(
        "你是国学短视频的手绘分镜师。老板做的是东方决策思维（时位势人框架），面向中小老板。\n\
         {kb_part}\n\
         把下面这段口播稿拆成 8-14 个短场景。每个场景要求：\n\
         1. text：屏幕上的手写字，8-14 字，可 1-2 行（用 \\n 分行），必须是原稿里的词句或紧邻改写，不能新造内容\n\
         2. narration：这一场景的配音文本（与 text 基本一致，可补足语气词）\n\
         3. visual：画面描述，50-120 字。必须是**具象可画**的中文描述：说清景别（全景/中景/近景/俯视静物）、主体动作、道具、留白。\n\
            人物统一：45-52 岁国学先生，黑发束髻玉簪，三缕黑须，深青交领袍，赭色腰带。\n\
            绝不要出现：文字、字符、符号、卦象、太极图、印章、画框。\n\
         4. person：true（有人物）/ false（纯静物）/ \"hands\"（只露手）\n\
         5. shot：景别描述词\n\n\
         画面整体风格：水墨写意 + 淡彩，大量留白，安静。\n\n\
         输出严格 JSON，不要其他文字：\n\
         {{\"scenes\":[{{\"id\":\"01\",\"text\":\"...\",\"narration\":\"...\",\"visual\":\"...\",\"person\":true,\"shot\":\"中景，正面\"}}]}}"
    );

    let settings_state = app.state::<crate::store::SettingsStore>();
    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = crate::llm::complete(
        &settings,
        &[
            crate::llm::LlmMessage::system(system),
            crate::llm::LlmMessage::user(format!("标题：{}\n\n口播稿：\n{}", project.title, full_text)),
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

    let mut scenes = parsed.get("scenes").and_then(|s| s.as_array()).cloned().unwrap_or_default();
    if scenes.is_empty() {
        return Err(AppError::Message("没生成出分镜，请重试".into()));
    }
    if scenes.len() > 16 { scenes.truncate(16); }

    // 补 id 和时长
    for (i, sc) in scenes.iter_mut().enumerate() {
        let sid = format!("{:02}", i + 1);
        if let Some(o) = sc.as_object_mut() {
            o.insert("id".into(), json!(sid));
            let narr = o.get("narration").and_then(|n| n.as_str()).unwrap_or("");
            let chars = narr.chars().filter(|c| !"，。！？、；：\"\"''（）".contains(*c)).count();
            let dur = (chars as f64 / CHAR_SEC).max(2.0);
            o.insert("duration_sec".into(), json!((dur * 1000.0).round() / 1000.0));
            o.insert("assets".into(), json!({
                "text_image": null, "bw": null, "detail": null, "color": null
            }));
        }
    }

    // 保存到项目
    {
        let mut d = state.0.lock().unwrap();
        if let Some(p) = d.projects.iter_mut().find(|x| x.id == project_id) {
            p.form = "handdrawn".into();
            p.hd_storyboard = json!({ "scenes": scenes.clone() });
            p.hd_asset_dir = asset_dir(&p.slug).to_string_lossy().to_string();
            p.status = "scripted".into();
        }
        crate::content::save_store(&d)?;
    }

    let total: f64 = scenes.iter()
        .filter_map(|s| s.get("duration_sec").and_then(|d| d.as_f64()))
        .sum();

    Ok(json!({
        "ok": true,
        "sceneCount": scenes.len(),
        "totalDuration": (total * 10.0).round() / 10.0,
        "scenes": scenes,
    }))
}

// ==================== 素材生成 ====================

/// 把分镜写成 agnes_generate.py 需要的 plan 格式
fn storyboard_to_plan(scenes: &[Value]) -> Value {
    let plan_scenes: Vec<Value> = scenes.iter().map(|s| {
        json!({
            "id": s.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "text": s.get("text").and_then(|v| v.as_str()).unwrap_or(""),
            "narration": s.get("narration").and_then(|v| v.as_str()).unwrap_or(""),
            "scene": s.get("visual").and_then(|v| v.as_str()).unwrap_or(""),
            "shot": s.get("shot").and_then(|v| v.as_str()).unwrap_or("中景"),
            "person": s.get("person").cloned().unwrap_or(json!(true)),
            "strength": 0.42,
            "duration_sec": s.get("duration_sec").cloned().unwrap_or(json!(0.0)),
        })
    }).collect();
    json!({ "scenes": plan_scenes })
}

fn run_py(script: &Path, args: &[String]) -> AppResult<String> {
    let proj = handdrawn_project();
    let mut cmd = Command::new(python_bin());
    cmd.arg(script).args(args).current_dir(&proj);
    for (k, v) in build_env() {
        cmd.env(k, v);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let out = cmd.output()
        .map_err(|e| AppError::Message(format!("执行脚本失败: {e}")))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        return Err(AppError::Message(format!(
            "脚本失败：{}",
            if stderr.trim().is_empty() { &stdout } else { &stderr }.chars().take(400).collect::<String>()
        )));
    }
    Ok(stdout)
}

/// 生成全部素材（插画 + 手写字）
#[tauri::command]
pub async fn hd_generate_assets(
    app: AppHandle,
    project_id: String,
) -> AppResult<Value> {
    let state = app.state::<crate::content::ContentStore>();
    let (slug, scenes) = {
        let d = state.0.lock().unwrap();
        let p = d.projects.iter().find(|x| x.id == project_id)
            .ok_or_else(|| AppError::Message("找不到项目".into()))?;
        let sc = p.hd_storyboard.get("scenes").and_then(|s| s.as_array()).cloned().unwrap_or_default();
        (p.slug.clone(), sc)
    };
    if scenes.is_empty() {
        return Err(AppError::Message("还没有分镜，先生成分镜".into()));
    }

    let dir = asset_dir(&slug);
    std::fs::create_dir_all(&dir).map_err(|e| AppError::Message(format!("创建素材目录失败: {e}")))?;

    // 角色参考图（复用已有的）
    let ref_dst = dir.join("00_character_reference.jpg");
    if !ref_dst.exists() {
        let candidates = [
            handdrawn_project().join("public/assets/generated/agnes/03战篇-先胜后战-3f7a21/00_character_reference.jpg"),
            handdrawn_project().join("public/assets/generated/agnes/14俭篇-灯芯留三分/00_character_reference.jpg"),
        ];
        if let Some(src) = candidates.iter().find(|p| p.exists()) {
            std::fs::copy(src, &ref_dst)
                .map_err(|e| AppError::Message(format!("复制角色参考图失败: {e}")))?;
        } else {
            return Err(AppError::Message("找不到角色参考图，手绘产线不完整".into()));
        }
    }

    // 写 plan
    let plan = storyboard_to_plan(&scenes);
    let plan_path = dir.join("plan.json");
    std::fs::write(&plan_path, serde_json::to_string_pretty(&plan)?)?;

    let proj = handdrawn_project();
    let pid = project_id.clone();
    let app2 = app.clone();
    let dir2 = dir.clone();

    std::thread::spawn(move || {
        let emit = |level: &str, msg: &str| {
            let _ = app2.emit("hd-progress", json!({
                "projectId": pid, "level": level, "message": msg
            }));
        };

        emit("info", "正在生成插画（约 1-3 分钟）…");
        let r1 = run_py(
            &proj.join("scripts/agnes_generate.py"),
            &["--plan".into(), plan_path.to_string_lossy().to_string(),
              "--out".into(), dir2.to_string_lossy().to_string(),
              "--workers".into(), "2".into()],
        );
        if let Err(e) = r1 {
            emit("error", &format!("插画生成失败：{e}"));
            return;
        }

        emit("info", "正在生成手写文字…");
        let r2 = run_py(
            &proj.join("scripts/hd_gen_text.py"),
            &["--plan".into(), plan_path.to_string_lossy().to_string(),
              "--out".into(), dir2.to_string_lossy().to_string()],
        );
        if let Err(e) = r2 {
            emit("error", &format!("文字生成失败：{e}"));
            return;
        }

        // 回写 assets 路径到分镜
        let st = app2.state::<crate::content::ContentStore>();
        {
            let mut d = st.0.lock().unwrap();
            if let Some(p) = d.projects.iter_mut().find(|x| x.id == pid) {
                let rel = format!("assets/generated/agnes/hd-{}", p.slug);
                if let Some(scs) = p.hd_storyboard.get_mut("scenes").and_then(|s| s.as_array_mut()) {
                    for sc in scs.iter_mut() {
                        if let Some(o) = sc.as_object_mut() {
                            let sid = o.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            o.insert("assets".into(), json!({
                                "text_image": format!("{rel}/{sid}_text.png"),
                                "bw": format!("{rel}/{sid}_color.png"),
                                "detail": null,
                                "color": format!("{rel}/{sid}_color.png"),
                            }));
                        }
                    }
                }
                let _ = crate::content::save_store(&d);
            }
        }

        emit("assets-done", "素材全部生成完成，请审图");
    });

    Ok(json!({ "ok": true, "assetDir": dir.to_string_lossy() }))
}

/// 重新生成单个场景的图（审图时返工用）
#[tauri::command]
pub async fn hd_regen_scene(
    app: AppHandle,
    project_id: String,
    scene_id: String,
) -> AppResult<Value> {
    let state = app.state::<crate::content::ContentStore>();
    let (slug, scenes) = {
        let d = state.0.lock().unwrap();
        let p = d.projects.iter().find(|x| x.id == project_id)
            .ok_or_else(|| AppError::Message("找不到项目".into()))?;
        (p.slug.clone(),
         p.hd_storyboard.get("scenes").and_then(|s| s.as_array()).cloned().unwrap_or_default())
    };
    let dir = asset_dir(&slug);
    let plan = storyboard_to_plan(&scenes);
    let plan_path = dir.join("plan.json");
    std::fs::write(&plan_path, serde_json::to_string_pretty(&plan)?)?;

    // 删旧图强制重生成
    for suffix in ["_color.png", "_text.png", "_text_raw.png"] {
        let _ = std::fs::remove_file(dir.join(format!("{scene_id}{suffix}")));
    }

    let proj = handdrawn_project();
    run_py(&proj.join("scripts/agnes_generate.py"),
        &["--plan".into(), plan_path.to_string_lossy().to_string(),
          "--out".into(), dir.to_string_lossy().to_string(),
          "--only".into(), scene_id.clone(), "--workers".into(), "1".into()])?;
    run_py(&proj.join("scripts/hd_gen_text.py"),
        &["--plan".into(), plan_path.to_string_lossy().to_string(),
          "--out".into(), dir.to_string_lossy().to_string(),
          "--only".into(), scene_id.clone()])?;

    Ok(json!({ "ok": true, "sceneId": scene_id }))
}

// ==================== 渲染 ====================

/// 渲染手绘视频（静音 → 配音 → 成片）
#[tauri::command]
pub async fn hd_render(
    app: AppHandle,
    project_id: String,
    ratio: Option<String>,
    transition: Option<String>,
    with_intro: Option<bool>,
    with_bgm: Option<bool>,
) -> AppResult<Value> {
    let state = app.state::<crate::content::ContentStore>();
    let (slug, title, scenes) = {
        let d = state.0.lock().unwrap();
        let p = d.projects.iter().find(|x| x.id == project_id)
            .ok_or_else(|| AppError::Message("找不到项目".into()))?;
        (p.slug.clone(), p.title.clone(),
         p.hd_storyboard.get("scenes").and_then(|s| s.as_array()).cloned().unwrap_or_default())
    };
    if scenes.is_empty() {
        return Err(AppError::Message("还没有分镜".into()));
    }

    let dir = asset_dir(&slug);
    // 检查素材齐全
    for sc in &scenes {
        let sid = sc.get("id").and_then(|v| v.as_str()).unwrap_or("");
        for suffix in ["_color.png", "_text.png"] {
            if !dir.join(format!("{sid}{suffix}")).exists() {
                return Err(AppError::Message(format!(
                    "场景 {sid} 缺少素材（{suffix}），请先生成或重新生成"
                )));
            }
        }
    }

    let ratio = ratio.unwrap_or_else(|| "3:4".into());
    let proj = handdrawn_project();
    let plan_path = dir.join("plan.json");
    let sb_path = proj.join(format!("storyboard_hd_{slug}.json"));

    // 1) 片头片尾（本地字体排版，零错字）
    let mut intro_rel = String::new();
    let mut outro_rel = String::new();
    if with_intro.unwrap_or(true) {
        let hook = {
            let d = state.0.lock().unwrap();
            d.projects.iter().find(|x| x.id == project_id)
                .and_then(|p| p.lines.first().cloned())
                .unwrap_or_default()
        };
        let hook: String = hook.split(['。', '，', '！', '？']).nth(1).unwrap_or("").to_string();
        let r = run_py(&proj.join("scripts/hd_build_intro_outro.py"), &[
            "--title".into(), title.clone(),
            "--hook".into(), if hook.is_empty() { title.clone() } else { hook },
            "--out".into(), dir.to_string_lossy().to_string(),
            "--ratio".into(), ratio.clone(),
        ]);
        if r.is_ok() {
            let rel = format!("assets/generated/agnes/hd-{slug}");
            if dir.join("intro.png").exists() { intro_rel = format!("{rel}/intro.png"); }
            if dir.join("outro.png").exists() { outro_rel = format!("{rel}/outro.png"); }
        }
    }

    // 2) 构建 storyboard
    let trans = transition.unwrap_or_else(|| "page-flip".into());
    let mut args = vec![
        "--plan".to_string(), plan_path.to_string_lossy().to_string(),
        "--asset-rel".to_string(), format!("assets/generated/agnes/hd-{slug}"),
        "--title".to_string(), title.clone(),
        "--out".to_string(), sb_path.to_string_lossy().to_string(),
        "--ratio".to_string(), ratio.clone(),
        "--transition".to_string(), trans,
    ];
    if !intro_rel.is_empty() {
        args.push("--intro".into());
        args.push(intro_rel);
    }
    if !outro_rel.is_empty() {
        args.push("--outro".into());
        args.push(outro_rel);
    }
    run_py(&proj.join("scripts/hd_build_storyboard.py"), &args)?;

    let pid = project_id.clone();
    let app2 = app.clone();
    let slug2 = slug.clone();
    let proj2 = proj.clone();
    let with_bgm_t = with_bgm;

    std::thread::spawn(move || {
        let emit = |level: &str, msg: &str| {
            let _ = app2.emit("hd-progress", json!({
                "projectId": pid, "level": level, "message": msg
            }));
        };

        // 2) 渲染静音
        emit("info", "正在渲染画面（约 1-3 分钟）…");
        // run_story_video 固定读 storyboard.json，先备份再替换
        let sb_main = proj2.join("storyboard.json");
        let backup = proj2.join("storyboard.json.hd_bak");
        let _ = std::fs::copy(&sb_main, &backup);
        if let Err(e) = std::fs::copy(&sb_path, &sb_main) {
            emit("error", &format!("准备分镜失败：{e}"));
            return;
        }

        let render = run_py(&proj2.join("scripts/run_story_video.py"), &["--mode".into(), "render".into()]);

        // 恢复原 storyboard
        let _ = std::fs::copy(&backup, &sb_main);
        let _ = std::fs::remove_file(&backup);

        if let Err(e) = render {
            emit("error", &format!("渲染失败：{e}"));
            return;
        }

        let silent = proj2.join("out/picture_silent.mp4");
        if !silent.exists() {
            emit("error", "渲染未产出视频");
            return;
        }

        // 3) 配音（如果有）
        let voice_dir = workspace().join("outputs/手绘/voice").join(&slug2);
        let out_dir = workspace().join("outputs/手绘").join(&slug2);
        let _ = std::fs::create_dir_all(&out_dir);
        let final_path = out_dir.join(format!("{slug2}_handdrawn.mp4"));

        if voice_dir.exists() && voice_dir.read_dir().map(|mut i| i.next().is_some()).unwrap_or(false) {
            emit("info", "正在混入配音…");
            let bgm_path = if with_bgm_t.unwrap_or(true) {
                workspace().join("outputs/口播/ceo-03-cashflow/assets/audio/bgm-default.mp3")
            } else {
                PathBuf::new()
            };
            let mut margs = vec![
                "--storyboard".to_string(), sb_path.to_string_lossy().to_string(),
                "--voice-dir".to_string(), voice_dir.to_string_lossy().to_string(),
                "--video".to_string(), silent.to_string_lossy().to_string(),
                "--out".to_string(), final_path.to_string_lossy().to_string(),
            ];
            if bgm_path.exists() {
                margs.push("--bgm".into());
                margs.push(bgm_path.to_string_lossy().to_string());
                margs.push("--bgm-volume".into());
                margs.push("0.10".into());
            }
            let r = run_py(&proj2.join("scripts/hd_mix_voice.py"), &margs);
            if let Err(e) = r {
                emit("error", &format!("混音失败：{e}"));
                return;
            }
        } else {
            let _ = std::fs::copy(&silent, &final_path);
        }

        // 4) 回写项目
        let st = app2.state::<crate::content::ContentStore>();
        {
            let mut d = st.0.lock().unwrap();
            if let Some(p) = d.projects.iter_mut().find(|x| x.id == pid) {
                p.video_path = final_path.to_string_lossy().to_string();
                p.status = "ready".into();
                let _ = crate::content::save_store(&d);
            }
        }

        emit("done", "手绘成片完成");
        let _ = app2.emit("hd-progress", json!({
            "projectId": pid, "level": "done",
            "message": "手绘成片完成",
            "videoPath": final_path.to_string_lossy()
        }));
    });

    Ok(json!({ "ok": true }))
}

/// 打开手绘成果目录
#[tauri::command]
pub fn hd_reveal(project_slug: String) -> AppResult<()> {
    let dir = workspace().join("outputs/手绘").join(&project_slug);
    if !dir.exists() {
        return Err(AppError::Message("目录不存在".into()));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&dir).status()
            .map_err(|e| AppError::Message(format!("打开失败: {e}")))?;
    }
    Ok(())
}

/// 读素材图片为 base64（前端审图用，避免额外起静态服务）
#[tauri::command]
pub fn hd_read_image(project_id: String, scene_id: String, kind: String) -> AppResult<String> {
    use base64::Engine;
    let slug = {
        let data = crate::content::load_all();
        data.projects.iter().find(|x| x.id == project_id)
            .map(|p| p.slug.clone())
            .ok_or_else(|| AppError::Message("找不到项目".into()))?
    };
    let suffix = match kind.as_str() {
        "text" => "_text.png",
        "color" => "_color.png",
        _ => return Err(AppError::Message("kind 必须是 text 或 color".into())),
    };
    let path = asset_dir(&slug).join(format!("{scene_id}{suffix}"));
    let bytes = std::fs::read(&path)
        .map_err(|e| AppError::Message(format!("读取图片失败: {e}")))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:image/png;base64,{b64}"))
}

/// 生成配音（逐场景，用克隆声）
#[tauri::command]
pub async fn hd_generate_voice(
    app: AppHandle,
    project_id: String,
) -> AppResult<Value> {
    let state = app.state::<crate::content::ContentStore>();
    let (slug, scenes) = {
        let d = state.0.lock().unwrap();
        let p = d.projects.iter().find(|x| x.id == project_id)
            .ok_or_else(|| AppError::Message("找不到项目".into()))?;
        (p.slug.clone(),
         p.hd_storyboard.get("scenes").and_then(|s| s.as_array()).cloned().unwrap_or_default())
    };
    if scenes.is_empty() {
        return Err(AppError::Message("还没有分镜".into()));
    }

    let out_dir = workspace().join("outputs/手绘/voice").join(&slug);
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| AppError::Message(format!("创建配音目录失败: {e}")))?;

    let pid = project_id.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let emit = |level: &str, msg: &str| {
            let _ = app2.emit("hd-progress", json!({
                "projectId": pid, "level": level, "message": msg
            }));
        };

        let mlx = home().join("mlx-audio-env/bin/mlx_audio.tts.generate");
        let ref_audio = workspace().join("voice_ref/user_voice.wav");
        if !mlx.exists() {
            emit("error", "找不到声音克隆环境");
            return;
        }
        if !ref_audio.exists() {
            emit("error", "找不到声音样本 voice_ref/user_voice.wav");
            return;
        }

        let total = scenes.len();
        for (i, sc) in scenes.iter().enumerate() {
            let sid = sc.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let narr = sc.get("narration").and_then(|v| v.as_str()).unwrap_or("");
            if narr.trim().is_empty() { continue; }

            emit("info", &format!("配音 {}/{}…", i + 1, total));

            let tmp_dir = std::env::temp_dir().join(format!("hdvoice_{slug}_{sid}"));
            let _ = std::fs::create_dir_all(&tmp_dir);

            let mut cmd = Command::new(&mlx);
            cmd.args(["--model", "mlx-community/IndexTTS-1.5",
                      "--text", narr,
                      "--ref_audio", &ref_audio.to_string_lossy(),
                      "--lang_code", "zh",
                      "--output_path", &tmp_dir.to_string_lossy()])
                .env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
                .env("HF_ENDPOINT", "https://hf-mirror.com")
                .env_remove("ALL_PROXY")
                .env_remove("HTTP_PROXY")
                .env_remove("HTTPS_PROXY")
                .env_remove("all_proxy")
                .env_remove("http_proxy")
                .env_remove("https_proxy")
                .stdout(Stdio::null())
                .stderr(Stdio::piped());

            let out = cmd.output();
            let src = tmp_dir.join("audio_000.wav");
            match out {
                Ok(o) if o.status.success() && src.exists() => {
                    let dst = out_dir.join(format!("{sid}.wav"));
                    let _ = Command::new("/opt/homebrew/bin/ffmpeg")
                        .args(["-y", "-i", &src.to_string_lossy(), "-ar", "48000", "-ac", "2",
                               &dst.to_string_lossy(), "-loglevel", "error"])
                        .status();
                }
                Ok(o) => {
                    let err = String::from_utf8_lossy(&o.stderr);
                    emit("error", &format!("场景 {sid} 配音失败：{}", err.chars().take(120).collect::<String>()));
                }
                Err(e) => {
                    emit("error", &format!("启动配音失败：{e}"));
                }
            }
            let _ = std::fs::remove_dir_all(&tmp_dir);
        }

        emit("voice-done", "配音全部完成");
    });

    Ok(json!({ "ok": true }))
}

/// 读取全部画风清单（297 风格 + 30 调色板）
#[tauri::command]
pub fn hd_list_styles() -> AppResult<Value> {
    let proj = handdrawn_project();
    if !proj.join("scripts/run_story_video.py").exists() {
        return Err(AppError::Message("手绘项目没找到".into()));
    }
    let mut cmd = std::process::Command::new(python_bin());
    cmd.arg("scripts/run_story_video.py")
        .args(["--list-styles", "--all-styles", "--json"])
        .current_dir(&proj)
        .env_clear()
        .envs(build_env());
    let out = cmd.output().map_err(|e| AppError::Message(format!("调用失败: {e}")))?;
    let txt = String::from_utf8_lossy(&out.stdout).to_string();
    if txt.trim().is_empty() {
        return Err(AppError::Message(format!(
            "读取失败：{}",
            String::from_utf8_lossy(&out.stderr).chars().take(200).collect::<String>()
        )));
    }
    let v: Value = serde_json::from_str(&txt)
        .map_err(|e| AppError::Message(format!("解析失败: {e}")))?;
    Ok(v)
}

/// 读某张风格示例图，返回 data URL（前端显示缩略图）
#[tauri::command]
pub fn hd_style_image(rel: String) -> AppResult<Value> {
    use base64::Engine;
    let proj = handdrawn_project();
    // 限制在项目目录内
    for seg in rel.split(['/', '\\']) {
        if seg == ".." { return Err(AppError::Message("非法路径".into())); }
    }
    let f = proj.join(&rel);
    if !f.exists() {
        return Ok(serde_json::json!({ "ok": false, "dataUrl": "" }));
    }
    let bytes = std::fs::read(&f).map_err(|e| AppError::Message(format!("读图失败: {e}")))?;
    if bytes.len() > 3 * 1024 * 1024 {
        return Ok(serde_json::json!({ "ok": false, "dataUrl": "" }));
    }
    let mime = if rel.ends_with(".png") { "image/png" } else { "image/jpeg" };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({ "ok": true, "dataUrl": format!("data:{mime};base64,{b64}") }))
}
