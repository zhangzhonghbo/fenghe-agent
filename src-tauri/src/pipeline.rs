//! 多平台流水线：把多步智能体调用编成一条链（出稿 → 审校 → 终稿），产物自动落盘
use crate::error::{AppError, AppResult};
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelineStep {
    /// 步骤名（展示用）
    pub name: String,
    /// 执行的智能体角色提示（岗位指令）
    pub role: String,
    /// 该步的任务模板：{input} 会替换为上一步产物
    pub instruction: String,
    /// 使用的网页平台
    pub provider: String,
    /// 产物保存文件名（存 outputs/；空则不落盘）
    pub output_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelineRunStep {
    pub name: String,
    pub provider: String,
    /// running | done | failed
    pub status: String,
    /// 该步输出（全文）
    pub output: String,
    pub detail: String,
    pub finished_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelineTemplate {
    pub id: String,
    pub name: String,
    pub emoji: String,
    pub description: String,
    pub steps: Vec<PipelineStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelineRun {
    pub id: String,
    pub template_id: String,
    pub template_name: String,
    /// running | done | failed
    pub status: String,
    pub input: String,
    pub steps: Vec<PipelineRunStep>,
    pub final_output: String,
    pub artifacts: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub struct PipelineStore(pub Mutex<Vec<PipelineRun>>);

fn runs_file() -> std::path::PathBuf {
    app_data_dir().join("pipelines.json")
}

fn load_from_disk() -> Vec<PipelineRun> {
    std::fs::read_to_string(runs_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_runs(items: &[PipelineRun]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(runs_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn load_all() -> Vec<PipelineRun> {
    load_from_disk()
}

/* ---------------- 内置模板 ---------------- */

pub fn builtin_templates() -> Vec<PipelineTemplate> {
    vec![
        PipelineTemplate {
            id: "pl-toutiao".into(),
            name: "头条爆款流水线".into(),
            emoji: "📰".into(),
            description: "DeepSeek 出稿 → 豆包审校（标题党/合规/口语化）→ DeepSeek 终稿润色，输出成品文 + 发布包".into(),
            steps: vec![
                PipelineStep {
                    name: "初稿创作".into(),
                    role: "你是今日头条爆款图文作者，精通书单号赛道。开头 3 行抓人、短段落、金句加粗、结尾引导互动。".into(),
                    instruction: "围绕以下主题写一篇 800-1200 字头条图文：\n\n{input}\n\n要求：先给 5 个爆款标题（标注推荐），然后正文。".into(),
                    provider: "deepseek".into(),
                    output_file: String::new(),
                },
                PipelineStep {
                    name: "审校把关".into(),
                    role: "你是头条内容审校主编。你只负责挑毛病和给修改指令，不改写全文。".into(),
                    instruction: "审校以下稿件，输出：【问题清单】（标题党红线/合规风险/口语化不足/开头吸引力/结尾互动）+【每条的具体修改指令】：\n\n{input}".into(),
                    provider: "doubao".into(),
                    output_file: String::new(),
                },
                PipelineStep {
                    name: "终稿输出".into(),
                    role: "你是今日头条爆款图文作者，精通书单号赛道。开头 3 行抓人、短段落、金句加粗、结尾引导互动。".into(),
                    instruction: "根据审校意见修改稿件，直接输出最终发布版。\n\n【原稿】\n{input}\n\n【审校意见】\n{review}\n\n输出：最终标题 + 正文 + 《发布包》（封面文案、#话题标签、发布时间建议）。".into(),
                    provider: "deepseek".into(),
                    output_file: "outputs/头条终稿_{ts}.md".into(),
                },
            ],
        },
        PipelineTemplate {
            id: "pl-gzh".into(),
            name: "公众号深度文流水线".into(),
            emoji: "💬".into(),
            description: "DeepSeek 出稿 → 元宝审校（深度/温度/红线）→ DeepSeek 终稿 + 完整发布包".into(),
            steps: vec![
                PipelineStep {
                    name: "初稿创作".into(),
                    role: "你是资深公众号主笔，擅长深度图文，文风真诚有温度。".into(),
                    instruction: "围绕以下主题写一篇 1500-2500 字公众号深度文：\n\n{input}\n\n结构：钩子开头 + 小标题分段 + 案例故事 + 观点升华 + 互动引导。".into(),
                    provider: "deepseek".into(),
                    output_file: String::new(),
                },
                PipelineStep {
                    name: "审校把关".into(),
                    role: "你是公众号内容总监。你只负责挑毛病和给修改指令，不改写全文。".into(),
                    instruction: "审校以下稿件，输出：【问题清单】（深度不足/温度/油腻度/数据来源/平台红线）+【每条的具体修改指令】：\n\n{input}".into(),
                    provider: "yuanbao".into(),
                    output_file: String::new(),
                },
                PipelineStep {
                    name: "终稿输出".into(),
                    role: "你是资深公众号主笔，擅长深度图文，文风真诚有温度。".into(),
                    instruction: "根据审校意见修改稿件，直接输出最终发布版。\n\n【原稿】\n{input}\n\n【审校意见】\n{review}\n\n输出：最终标题（主+副） + 正文 + 《发布包》（120 字内摘要、封面图文案、阅读原文引导语、话题标签）。".into(),
                    provider: "deepseek".into(),
                    output_file: "outputs/公众号终稿_{ts}.md".into(),
                },
            ],
        },
        PipelineTemplate {
            id: "pl-cross".into(),
            name: "一稿多发适配".into(),
            emoji: "🔁".into(),
            description: "DeepSeek 写母稿 → 头条版适配 → 公众号版适配，三大平台一次搞定".into(),
            steps: vec![
                PipelineStep {
                    name: "母稿创作".into(),
                    role: "你是内容策划专家。".into(),
                    instruction: "围绕以下主题写一篇 1200 字左右的母稿（平台无关、信息完整）：\n\n{input}".into(),
                    provider: "deepseek".into(),
                    output_file: String::new(),
                },
                PipelineStep {
                    name: "头条版适配".into(),
                    role: "你是今日头条运营专家。".into(),
                    instruction: "把母稿适配成头条版：悬念式标题、短段落、口语化、结尾引导评论。\n\n【母稿】\n{input}".into(),
                    provider: "deepseek".into(),
                    output_file: "outputs/多平台_头条版_{ts}.md".into(),
                },
                PipelineStep {
                    name: "公众号版适配".into(),
                    role: "你是资深公众号主笔。".into(),
                    instruction: "把母稿适配成公众号版：深度长文、小标题、案例故事、附发布包（摘要/封面文案/标签）。\n\n【母稿】\n{input}".into(),
                    provider: "deepseek".into(),
                    output_file: "outputs/多平台_公众号版_{ts}.md".into(),
                },
            ],
        },
    ]
}

/// 自定义模板存取
fn custom_file() -> std::path::PathBuf {
    app_data_dir().join("pipelines_custom.json")
}

fn load_custom() -> Vec<PipelineTemplate> {
    std::fs::read_to_string(custom_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_custom(items: &[PipelineTemplate]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(custom_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

#[tauri::command]
pub fn pipeline_custom_list() -> AppResult<Vec<PipelineTemplate>> {
    Ok(load_custom())
}

#[tauri::command]
pub fn pipeline_custom_save(item: PipelineTemplate) -> AppResult<PipelineTemplate> {
    let mut items = load_custom();
    let mut item = item;
    if item.id.is_empty() {
        item.id = format!("plc-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
    }
    if let Some(pos) = items.iter().position(|x| x.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.push(item.clone());
    }
    save_custom(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn pipeline_custom_delete(id: String) -> AppResult<()> {
    let mut items = load_custom();
    items.retain(|x| x.id != id);
    save_custom(&items)?;
    Ok(())
}

#[tauri::command]
pub fn pipeline_templates() -> AppResult<Vec<PipelineTemplate>> {
    let mut all = builtin_templates();
    all.extend(load_custom());
    Ok(all)
}

#[tauri::command]
pub fn pipeline_runs(state: State<'_, PipelineStore>) -> AppResult<Vec<PipelineRun>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn pipeline_run_delete(state: State<'_, PipelineStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    items.retain(|r| r.id != id);
    save_runs(&items)?;
    Ok(())
}

/// 执行流水线（后台运行；进度通过 pipeline-progress 事件 + 任务台追踪）
#[tauri::command]
pub async fn pipeline_run(
    app: AppHandle,
    state: tauri::State<'_, PipelineStore>,
    template_id: String,
    input: String,
) -> AppResult<PipelineRun> {
    let tpl = builtin_templates()
        .into_iter()
        .chain(load_custom())
        .find(|t| t.id == template_id)
        .ok_or_else(|| AppError::Message("模板不存在".into()))?;
    let mut run = PipelineRun {
        id: format!("pl{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple()),
        template_id: tpl.id.clone(),
        template_name: tpl.name.clone(),
        status: "running".into(),
        input: input.clone(),
        steps: vec![],
        final_output: String::new(),
        artifacts: vec![],
        created_at: now(),
        updated_at: now(),
    };
    // 登记任务台
    let session_id = format!("chat-pl-{}", chrono::Local::now().timestamp_millis());
    let _ = crate::agent::register_task_track_pub(
        &app,
        &format!("🔁 {}", tpl.name),
        &input,
        "chat",
        &session_id,
        "流水线",
    );

    // 立即返回 run 骨架，后台执行（前端轮询/事件）
    let run_id = run.id.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        execute_pipeline(app2, tpl, input, run_id, session_id).await;
    });
    Ok(run)
}

/// 逐串行执行：出稿 → 审校 → 终稿（每步一次 agent 单轮调用）
async fn execute_pipeline(
    app: AppHandle,
    tpl: PipelineTemplate,
    input: String,
    run_id: String,
    session_id: String,
) {
    let store = || app.state::<PipelineStore>();
    let mut draft = input.clone();
    let mut review = String::new();
    let mut ok_all = true;
    for (idx, step) in tpl.steps.iter().enumerate() {
        // 步骤开始事件
        let _ = app.emit(
            "pipeline-progress",
            serde_json::json!({ "runId": run_id, "index": idx, "name": step.name, "status": "running" }),
        );
        let instruction = step
            .instruction
            .replace("{input}", &draft)
            .replace("{review}", &review)
            .replace("{ts}", &chrono::Local::now().format("%m%d-%H%M").to_string());
        let req = crate::types::AgentTurnRequest {
            prompt: instruction.clone(),
            session_id: format!("{}-s{}", session_id, idx),
            model: String::new(),
            history: vec![],
            attachments: vec![],
            skills: vec![],
            workspace_dir: String::new(),
            llm_mode: "web".into(),
            web_providers: vec![step.provider.clone()],
            agent_extra: step.role.clone(),
        };
        let result = crate::agent::run_agent_turn_quiet(&app, req).await;
        let (output, ok) = match result {
            Ok(r) if !r.cancelled && !r.content.trim().is_empty() => (r.content.clone(), true),
            Ok(_) => ("（该步未产出内容）".into(), false),
            Err(e) => (format!("执行失败：{e}"), false),
        };
        // 产物落盘
        let mut artifacts: Vec<String> = vec![];
        if ok && !step.output_file.is_empty() {
            let fname = step
                .output_file
                .replace("{ts}", &chrono::Local::now().format("%m%d-%H%M").to_string());
            {
                let root = crate::paths::workspace_root(None);
                let p = root.join(&fname);
                if let Some(dir) = p.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                if std::fs::write(&p, &output).is_ok() {
                    artifacts.push(fname);
                }
            }
        }
        // 角色产物传递：审校步输出作为 review，其他作为 draft
        if step.name.contains("审校") {
            review = output.clone();
            // 条件分支：审校明确说无需修改 → 跳过后续重写步（直接把初稿当终稿）
            let no_fix = ["无需修改", "没有问题", "无明显问题", "不需要修改", "✅ 无需", "无需调整", "直接发布"].iter().any(|k| output.contains(k));
            if no_fix && ok {
                eprintln!("[pipeline] 审校通过，跳过后续 {} 步", tpl.steps.len() - idx - 1);
                let _ = crate::agent::append_task_step_pub(&app, &session_id, "条件分支", "审校通过，跳过重写步", true);
                break;
            }
        } else if ok {
            draft = output.clone();
        }
        let done_at = now();
        let _ = app.emit(
            "pipeline-progress",
            serde_json::json!({ "runId": run_id, "index": idx, "name": step.name, "status": if ok { "done" } else { "failed" } }),
        );
        // 更新 run 记录
        {
            let store_state = store();
            let mut items = store_state.0.lock().unwrap();
            if let Some(r) = items.iter_mut().find(|r| r.id == run_id) {
                r.steps.push(PipelineRunStep {
                    name: step.name.clone(),
                    provider: crate::relay::provider_display_name(&step.provider).to_string(),
                    status: if ok { "done".into() } else { "failed".into() },
                    output: output.clone(),
                    detail: if ok { String::new() } else { output.clone() },
                    finished_at: done_at,
                });
                r.artifacts.extend(artifacts.clone());
                r.updated_at = now();
                if !ok {
                    ok_all = false;
                }
            }
            let snapshot = items.clone();
            let _ = save_runs(&snapshot);
        }
        // 任务台步骤
        let _ = crate::agent::append_task_step_pub(&app, &session_id, &step.name, &if ok { format!("完成（{}）", crate::relay::provider_display_name(&step.provider)) } else { "失败".to_string() }, ok);
        if !ok {
            ok_all = false;
            break;
        }
    }
    // 收尾
    {
        let store_state = store();
        let mut items = store_state.0.lock().unwrap();
        if let Some(r) = items.iter_mut().find(|r| r.id == run_id) {
            r.status = if ok_all { "done".into() } else { "failed".into() };
            r.final_output = draft;
            r.updated_at = now();
        }
        let snapshot = items.clone();
        let _ = save_runs(&snapshot);
    }
    let _ = crate::agent::finish_task_track_pub(&app, &session_id, &if ok_all { format!("流水线完成：{}", tpl.name) } else { "⚠ 流水线中途失败".to_string() }, "");
    let _ = app.emit(
        "pipeline-progress",
        serde_json::json!({ "runId": run_id, "status": if ok_all { "done" } else { "failed" } }),
    );
}
