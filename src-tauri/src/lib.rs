mod agent;
mod agents;
mod auth;
mod billing;
mod backup;
mod gsearch;
mod intel;
mod kb;
mod license;
mod pipeline;
mod preview;
mod replyassist;
mod wechat;
mod wxassist;
mod localmodel;
mod objection;
mod assistant;
mod clip;
mod contacts_extra;
mod content;
mod creatorhub;
mod greet;
mod group;
mod handdrawn;
mod devenv;
mod devserver;
mod error;
mod llm;
mod memo;
mod office;
mod paths;
mod relay;
mod remote;
mod sandbox;
mod schedules;
mod skills;
mod store;
mod tasks;
mod types;
mod workspace;

use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::store::{AppStateStore, AuthStore, SettingsStore};

#[tauri::command]
fn get_about() -> serde_json::Value {
    json!({
        "name": types::APP_NAME,
        "version": types::APP_VERSION,
        "identifier": "com.fenghe.desktop",
        "protocol": "fenghe://",
        "description": "多端个人 AI 提问·办公·开发一体化智能体平台",
        "serverBaseUrl": types::DEFAULT_SERVER_BASE_URL,
        "credits": "风合智能体平台 · Fenghe Agent Platform",
        "year": 2025,
        "links": [
            { "label": "官网", "url": "https://fenghe.ai" },
            { "label": "使用文档", "url": "https://fenghe.ai/docs" }
        ]
    })
}

#[tauri::command]
fn open_workspace_path(app: AppHandle, path: Option<String>) -> Result<String, String> {
    let root = store::workspace_root_from(&app);
    let target = match path {
        Some(p) if !p.trim().is_empty() => {
            let pb = std::path::PathBuf::from(&p);
            if pb.is_absolute() { pb } else { root.join(pb) }
        }
        _ => root,
    };
    platform_open(&target, false)?;
    Ok(target.to_string_lossy().to_string())
}

/// 跨平台打开文件/文件夹（macOS open / Windows explorer / Linux xdg-open）
fn platform_open(target: &std::path::Path, reveal: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut c = std::process::Command::new("open");
        if reveal {
            c.arg("-R");
        }
        c.arg(target).status().map_err(|e| format!("打开 Finder 失败: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let mut c = std::process::Command::new("explorer");
        if reveal {
            c.arg("/select,");
        }
        c.arg(target).status().map_err(|e| format!("打开资源管理器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target)
            .status()
            .map_err(|e| format!("打开文件管理器失败: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
        Ok(())
    }
}

fn extension_bundle_dir(app: &AppHandle) -> std::path::PathBuf {
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("extension");
        if p.exists() {
            return p;
        }
    }
    // 开发态回退：工程根目录下的 extension/
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("extension"))
        .unwrap_or_else(|| std::path::PathBuf::from("extension"))
}

#[tauri::command]
fn check_chrome_environment(app: AppHandle) -> Result<serde_json::Value, String> {
    let candidates = [
        "/Applications/Google Chrome.app",
        "/Applications/Microsoft Edge.app",
        "/Applications/Chromium.app",
    ];
    let found = candidates.iter().find(|p| std::path::Path::new(p).exists()).copied();
    let ext = extension_bundle_dir(&app);
    Ok(json!({
        "chromeInstalled": found.is_some(),
        "chromePath": found.unwrap_or(""),
        "extensionDetected": found.is_some(),
        "extensionBundlePath": ext.to_string_lossy(),
        "extensionExists": ext.exists(),
        "downloadUrl": "https://www.google.com/chrome/",
        "hint": if found.is_some() {
            "首次使用请在 Chrome 中打开 chrome://extensions，开启开发者模式并「加载已解压的扩展程序」，选择上面的扩展目录。"
        } else {
            "未检测到 Chrome 系浏览器，请先安装 Google Chrome。"
        }
    }))
}

#[tauri::command]
fn reveal_extension_folder(app: AppHandle) -> Result<String, String> {
    let ext = extension_bundle_dir(&app);
    if !ext.exists() {
        return Err("未找到扩展目录（extension）".into());
    }
    platform_open(&ext, false)?;
    Ok(ext.to_string_lossy().to_string())
}

#[tauri::command]
fn reveal_workspace_file(app: AppHandle, path: String) -> Result<String, String> {
    let root = crate::paths::workspace_root(None);
    // 仅允许工作区内的文件，防止任意路径打开
    let full = if std::path::Path::new(&path).is_absolute() {
        std::path::PathBuf::from(&path)
    } else {
        root.join(&path)
    };
    let canonical = full.canonicalize().map_err(|_| "文件不存在".to_string())?;
    if !canonical.starts_with(root.canonicalize().unwrap_or(root.clone())) {
        return Err("只允许打开工作区内的文件".into());
    }
    platform_open(&canonical, true)?;
    Ok(canonical.to_string_lossy().to_string())
}

#[tauri::command]
fn launch_chrome_with_extension(app: AppHandle) -> Result<String, String> {
    let ext = extension_bundle_dir(&app);
    if !ext.exists() {
        return Err("未找到扩展目录（extension）".into());
    }
    let chrome = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    .iter()
    .find(|p| std::path::Path::new(p).exists())
    .ok_or_else(|| "未检测到 Chrome 系浏览器，请先安装 Google Chrome".to_string())?;
    std::process::Command::new(chrome)
        .arg(format!("--load-extension={}", ext.to_string_lossy()))
        .arg("--new-window")
        .spawn()
        .map_err(|e| format!("启动浏览器失败: {e}"))?;
    Ok(format!("已启动浏览器并加载扩展：{}", ext.display()))
}

#[tauri::command]
fn get_logs_dir() -> String {
    paths::logs_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn ping() -> String {
    "pong".to_string()
}

pub fn run() {
    let settings = store::load_settings_from_disk();
    let auth = store::load_auth_from_disk();
    let app_state = store::load_app_state_from_disk();
    let remote_config = remote::load_config();

    tauri::Builder::default()
        .manage(SettingsStore(Mutex::new(settings)))
        .manage(AuthStore(Mutex::new(auth)))
        .manage(AppStateStore(Mutex::new(app_state)))
        .manage(memo::MemoStore(Mutex::new(memo::load_all())))
        .manage(contacts_extra::ExtraStore(Mutex::new(contacts_extra::load_all())))
        .manage(devserver::PreviewServers(Mutex::new(std::collections::HashMap::new())))
        .manage(wxassist::AssistStore(Mutex::new(wxassist::load_all())))
        .manage(replyassist::ReplyStore::default())
        .manage(wechat::WxLock::default())
        .manage(wechat::AutoState::default())
        .manage(objection::ObjectionStore(Mutex::new(objection::load_and_seed())))
        .manage(content::ContentStore(Mutex::new(content::load_all())))
        .manage(wechat::HistoryStore::default())
        .manage(greet::GreetStore::default())
        .manage(creatorhub::ChSession::default())
        .manage(creatorhub::PublishLock::default())
        .manage(tasks::TaskStore(Mutex::new(tasks::load_all())))
        .manage(agents::AgentCardStore(Mutex::new(agents::load_all())))
        .manage(schedules::ScheduleStore(Mutex::new(schedules::load_all())))
        .manage(kb::KbStore(Mutex::new(kb::load_all())))
        .manage(pipeline::PipelineStore(Mutex::new(pipeline::load_all())))
        .manage(intel::IntelCache(Mutex::new(std::collections::HashMap::new())))
        .manage(intel::AccountStore(Mutex::new(intel::load_accounts())))
        .manage(intel::GhSubStore(Mutex::new(intel::load_subs())))
        .manage(schedules::CancelFlags(Mutex::new(std::collections::HashMap::new())))
        .manage(relay::RelayState::default())
        .manage(agent::AgentRuntime::default())
        .manage(devenv::DevProcessStore(Mutex::new(Vec::new())))
        .manage(remote::RemoteState {
            status: Mutex::new(types::RemoteLinkStatus {
                configured: !remote_config.server_domain.is_empty(),
                ..Default::default()
            }),
            config: Mutex::new(remote_config),
            shutdown: Mutex::new(None),
        })
        .setup(|app| {
            // 启动微信私助后端循环（不依赖界面是否打开）
            wxassist::start_loop(app.handle().clone());

            // 注入常用工具链 PATH（Dock 启动的 App 不继承 shell 的 PATH，ffmpeg/node 等会"找不到"）
            {
                let extra = [
                    "/opt/homebrew/bin",
                    "/opt/homebrew/sbin",
                    "/usr/local/bin",
                ];
                let cur = std::env::var("PATH").unwrap_or_default();
                let missing: Vec<&str> = extra.iter().filter(|d| !cur.split(':').any(|x| x == **d)).cloned().collect();
                if !missing.is_empty() {
                    let new_path = format!("{}:{}", missing.join(":"), cur);
                    std::env::set_var("PATH", &new_path);
                }
            }
            let handle = app.handle().clone();
            let settings_state = handle.state::<SettingsStore>();
            let settings = settings_state.0.lock().unwrap().clone();
            let root = paths::workspace_root(Some(&settings.workspace_dir));
            if let Err(e) = paths::ensure_dirs(&root) {
                eprintln!("[fenghe] 初始化工作区目录失败: {e}");
            }
            if let Err(e) = skills::seed_builtin_skills(&root) {
                eprintln!("[fenghe] 释放内置技能失败: {e}");
            }
            // 把工作区路径写回设置（首次启动时留空）
            if settings.workspace_dir.trim().is_empty() {
                let mut s = settings.clone();
                s.workspace_dir = root.to_string_lossy().to_string();
                let _ = store::persist_settings(&s);
                *settings_state.0.lock().unwrap() = s;
            }
            // 以下服务只有完整版需要；精简版（微信客服）不启动，省内存
            // 每日问候提醒：精简版也要跑
            greet::spawn_reminder(handle.clone());

            #[cfg(not(feature = "lite"))]
            {
                relay::spawn_server(handle.clone());
                schedules::spawn_scheduler(handle.clone());
                preview::spawn_preview_server(crate::paths::workspace_root(None));
            }
            let _ = handle.emit("app-ready", json!({ "version": types::APP_VERSION }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // 本地模型（可选备用）
            localmodel::local_model_status,
            localmodel::local_model_probe,
            // 微信桥接（半自动）
            wxassist::wx_assist_get,
            wxassist::wx_assist_set,
            wxassist::wx_assist_scan,
            wxassist::wx_assist_read,
            wxassist::wx_assist_draft,
            wxassist::wx_assist_send,
            wxassist::wx_assist_skip,
            wxassist::wx_assist_auto,
            wxassist::wx_assist_run_now,
            wxassist::wx_assist_grab_current,
            wxassist::wx_notify_debug,
            wechat::wx_status,
            wechat::wx_restart_bridge,
            wechat::wx_current,
            wechat::wx_chats,
            wechat::wx_chats_scroll,
            wechat::wx_open_contacts,
            wechat::wx_contacts,
            wechat::wx_contacts_scroll,
            wechat::wx_contacts_extract_all,
            wechat::wx_suggest,
            wechat::wx_suggest_text,
            wechat::wx_suggest_one,
            wechat::wx_history,
            wechat::wx_history_clear,
            wechat::wx_history_delete,
            greet::friend_list,
            greet::friend_save,
            greet::friend_delete,
            greet::friend_import,
            greet::greet_config_save,
            greet::greet_pending,
            greet::greet_mark,
            greet::greet_suggest,
            greet::greet_send,
            greet::friend_classify,
            greet::friend_import_classified,
            greet::friend_by_category,
            greet::friend_import_raw,
            greet::friend_diagnose,
            greet::daily_plan,
            greet::friend_set_stage,
            group::group_analyze,
            group::group_post,
            group::moments_plan,
            group::image_generate,
            assistant::assistant_ask,
            group::video_generate,
            group::video_watch_start,
            group::moments_prepare,
            group::moments_publish,
            group::moments_auto_config,
            group::group_members,
            group::image_save,
            group::reveal_file,
            wechat::app_platform,
            wechat::wx_send,
            wechat::wx_send_to,
            wechat::wx_auto_stop,
            wechat::wx_auto_start,
            wechat::wx_auto_config,
            wechat::wx_auto_status,
            wechat::wx_select,
            handdrawn::hd_check_env,
            handdrawn::hd_list_styles,
            handdrawn::hd_style_image,
            handdrawn::hd_generate_storyboard,
            handdrawn::hd_generate_assets,
            handdrawn::hd_regen_scene,
            handdrawn::hd_render,
            handdrawn::hd_reveal,
            handdrawn::hd_read_image,
            handdrawn::hd_generate_voice,
            creatorhub::ch_health,
            creatorhub::ch_login,
            creatorhub::ch_logout,
            creatorhub::ch_accounts,
            creatorhub::ch_publish,
            creatorhub::ch_publish_status,
            content::content_topics,
            content::content_topic_save,
            content::content_topic_delete,
            content::content_projects,
            content::content_project_save,
            content::content_project_delete,
            content::content_generate_script,
            content::content_optimize_topic,
            content::content_apply_topic,
            content::content_optimize_script,
            content::content_apply_script,
            content::content_extract_topics,
            content::content_produce,
            content::content_export_json,
            content::content_scan_existing,
            content::content_publish_pack,
            content::content_export_pack,
            content::content_reveal_path,
            content::content_open_video,
            objection::objection_list,
            objection::objection_save,
            objection::objection_delete,
            // 回复助手
            replyassist::reply_assist_generate,
            replyassist::reply_assist_save,
            replyassist::reply_assist_history,
            replyassist::reply_assist_clear,
            // 基础
            get_about,
            get_logs_dir,
            ping,
            open_workspace_path,
            check_chrome_environment,
            reveal_extension_folder,
            reveal_workspace_file,
            launch_chrome_with_extension,
            // 设置与状态
            store::load_settings,
            store::save_settings,
            store::get_app_paths,
            store::load_app_state_file,
            store::save_app_state_file,
            memo::memo_list,
            memo::memo_save,
            memo::memo_delete,
            memo::memo_toggle_pin,
            tasks::task_list,
            tasks::task_save,
            tasks::task_delete,
            tasks::task_append_step,
            tasks::task_extract_artifacts,
            agents::agent_card_list,
            agents::agent_card_save,
            agents::agent_card_delete,
            schedules::schedule_list,
            schedules::schedule_save,
            schedules::schedule_delete,
            schedules::schedule_toggle,
            schedules::schedule_run_now,
            schedules::schedule_cancel,
            schedules::schedule_next_run,
            kb::kb_list,
            kb::kb_save,
            kb::kb_delete,
            kb::kb_toggle,
            kb::kb_search,
            kb::kb_ingest_file,
            kb::kb_collect_internal,
            contacts_extra::contact_extra_all,
            contacts_extra::contact_extra_set,
            contacts_extra::contacts_export_csv,
            contacts_extra::contact_read_from_wechat,
            contacts_extra::convert_infer_stuck,
            kb::kb_seed_templates,
            kb::kb_fill_preset,
            kb::kb_profile_status,
            kb::style_candidates,
            kb::style_add_samples,
            kb::style_add_text,
            kb::style_build,
            kb::style_status,
            kb::kb_ingest_batch,
            kb::kb_test_reply,
            pipeline::pipeline_templates,
            pipeline::pipeline_runs,
            pipeline::pipeline_run,
            pipeline::pipeline_run_delete,
            intel::intel_hot,
            intel::intel_github,
            intel::intel_web_read,
            intel::account_list,
            intel::account_save,
            intel::account_delete,
            intel::account_fetch,
            intel::gh_sub_list,
            intel::gh_sub_save,
            intel::gh_sub_delete,
            intel::gh_sub_check,
            relay::relay_health,
            relay::connection_center,
            preview::preview_base_url,
            license::auth_register,
            license::auth_login,
            license::auth_current,
            license::auth_logout,
            license::license_activate,
            license::license_status,
            license::license_keygen,
            agent::prompt_optimize,
            preview::preview_tree,
            preview::preview_read_raw,
            preview::preview_list,
            gsearch::global_search,
            backup::backup_export,
            backup::backup_import,
            backup::update_check,
            store::export_report_file,
            store::get_session,
            store::clear_session,
            // 工作区
            workspace::get_agent_workspace_info,
            workspace::workspace_overview,
            workspace::list_workspace_files,
            workspace::read_workspace_file,
            workspace::save_workspace_file,
            workspace::delete_workspace_file,
            workspace::set_agent_workspace_dir,
            workspace::humanize_size,
            // 技能
            skills::list_skills,
            skills::create_custom_skill,
            skills::delete_custom_skill,
            skills::import_skill_from_source,
            skills::get_skill_content,
            // 开发环境
            clip::clip_pick_files,
            clip::clip_thumb,
            clip::clip_videos,
            clip::clip_probe,
            clip::clip_compose,
            clip::clip_subtitles,
            clip::clip_plan,
            clip::clip_run,
            devserver::dev_preview_start,
            devserver::dev_preview_stop,
            devenv::dev_search,
            devenv::dev_ai_edit,
            devenv::dev_open_folder,
            devenv::dev_list_files,
            devenv::dev_read_file,
            devenv::dev_write_file,
            devenv::inspect_env,
            devenv::scaffold_dev_project,
            devenv::list_dev_projects,
            devenv::setup_dev_project_env,
            devenv::run_project,
            devenv::list_dev_processes,
            devenv::kill_dev_process,
            // 办公
            office::office_tool,
            office::office_check_env,
            // 模型
            llm::call_external_llm,
            llm::test_llm_connection,
            llm::stream_external_llm,
            // 账号
            auth::auth_send_code,
            auth::auth_login_by_password,
            auth::auth_login_by_code,
            auth::auth_login_local,
            auth::auth_get_me,
            auth::auth_verify_session,
            // 订阅
            billing::list_plans,
            billing::create_order,
            billing::check_order,
            // 远程接入
            remote::remote_get_status,
            remote::remote_get_remote_config,
            remote::remote_set_remote_config,
            remote::remote_get_qrcode,
            remote::remote_bind,
            remote::remote_unbind,
            remote::remote_connect,
            remote::remote_send_reply,
            // 网页中继
            relay::get_extension_status,
            relay::request_tabs_refresh,
            relay::open_ai_tabs_via_extension,
            relay::dispatch_prompt_to_extension,
            relay::ask_web_relay,
            relay::set_relay_rate_limit,
            relay::get_relay_rate_limit,
            // Agent
            agent::run_agent_turn,
            agent::cancel_agent_turn,
            agent::respond_agent_approval,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 风合智能体平台");
}
