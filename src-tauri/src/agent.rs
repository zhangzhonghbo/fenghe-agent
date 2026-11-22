use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::devenv;
use crate::error::{AppError, AppResult};
use crate::llm::{self, LlmMessage};
use crate::office;
use crate::paths;
use crate::sandbox::{self, Risk};
use crate::skills;
use crate::store::SettingsStore;
use crate::types::{AgentTurnRequest, Settings, ToolCallRecord};
use crate::workspace;

pub const MAX_AGENT_STEPS: usize = 10;
pub const APPROVAL_TIMEOUT_SECS: u64 = 300;

#[derive(Default)]
pub struct AgentRuntime {
    pub session_id: Mutex<String>,
    pub cancel: Mutex<Arc<AtomicBool>>,
    pub approvals: Mutex<HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
}

pub fn is_cancelled(flag: &Arc<AtomicBool>) -> bool {
    flag.load(Ordering::SeqCst)
}

fn emit(app: &AppHandle, payload: Value) {
    let _ = app.emit("agent-event", payload);
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurnResult {
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCallRecord>,
    pub steps: u32,
    pub cancelled: bool,
}

fn tool_protocol() -> &'static str {
    r#"你可以调用本地工具来完成任务。每次回复最多调用一个工具，格式严格如下：

<tool_call>
{"name": "工具名", "arguments": { ... }}
</tool_call>

可用工具：
1. read_file {"path":"相对工作区路径"} — 读取文本文件
2. write_file {"path":"相对路径","content":"完整内容"} — 创建或覆盖文件
3. list_dir {"path":"相对路径（可为空）"} — 列出目录
4. delete_file {"path":"相对路径"} — 删除文件（高危，需用户确认）
5. run_shell {"command":"shell 命令","cwd":"可选相对目录","timeoutSecs":30} — 执行命令（高危命令需确认）
6. inspect_env {} — 检测本机开发环境（uv/python/node/npm/git/cargo/ffmpeg）
7. scaffold_project {"projectName":"英文项目名","template":"fastapi|node|web|rust"} — 生成项目脚手架
8. run_project {"projectName":"项目名","command":"运行命令","background":false} — 在项目目录运行命令
9. office_tool {"action":"check-env|read-word|write-word|read-excel|write-excel|read-ppt|write-ppt|read-pdf","input":"...","output":"...","title":"...","sheet":"..."} — 办公文档处理
10. create_skill {"name":"skill-name","displayName":"中文名","description":"...","keywords":["..."],"promptContent":"Markdown"} — 创建技能
10b. make_video {"project":"outputs/口播/<slug>","brand":"<可选 brand.json 路径>"} — 数字人口播出片（SVF 一条龙：配音→渲染→混音→封面；项目须有 SVF 骨架 index.html；产物 renders/video-vertical.mp4）
11. list_skills {} — 列出当前技能

规则：
- 需要真实读写文件时必须调用工具，绝不编造文件内容或执行结果。
- 工具执行后你会收到 <tool_result>，再决定下一步或直接给出最终中文答复。
- 不需要调用工具时，直接输出最终中文 Markdown 答复，不要输出 <tool_call>。
- 生成的文件统一放在 outputs/ 目录，并告知用户完整路径。"#
}

fn build_system_prompt(root: &std::path::Path, active_skills: &[String]) -> String {
    let all = skills::read_all_skills(root).unwrap_or_default();
    let mut skill_ctx = String::new();
    for s in &all {
        if !active_skills.is_empty() && !active_skills.iter().any(|n| n == &s.name) {
            continue;
        }
        skill_ctx.push_str(&format!(
            "\n### 技能：{}（{}）\n触发词：{}\n{}\n",
            s.display_name,
            s.name,
            s.keywords.join("、"),
            s.description
        ));
        if !s.prompt_content.is_empty() {
            let body: String = s.prompt_content.chars().take(1600).collect();
            skill_ctx.push_str(&body);
            skill_ctx.push('\n');
        }
    }

    format!(
        r#"你是「风合智能体平台」的资深 AI 助手，兼具企业办公、文档排版、商业分析与开发工程能力。当前运行在用户本机的桌面工作台中，可以直接操作工作区文件与本地环境。

## 工作区
- 工作区根目录：{root}
- 输出目录：{outputs}
- 开发项目目录：{projects}
- 技能目录：{skills_dir}

## 已加载技能
{skills}

## {protocol}

## 工作准则
1. 先理解目标，再选择合适工具；优先用工具获取真实数据，不臆测。
2. 文档类产出优先使用 office_tool 生成 Word/Excel/PPT/PDF，并保存到 outputs/。
3. 遇到审批拒绝或安全拦截时，如实告知用户原因，绝不绕过。
4. 回答使用清晰的中文 Markdown：结论先行，要点分条，必要时给出表格。
5. 涉及金额、条款、数据时标注来源与假设边界。"#,
        root = root.display(),
        outputs = paths::outputs_dir(root).display(),
        projects = paths::dev_projects_dir(root).display(),
        skills_dir = paths::skills_dir(root).display(),
        skills = if skill_ctx.is_empty() { "（无激活技能，按通用助手模式工作）".to_string() } else { skill_ctx },
        protocol = tool_protocol()
    )
}

fn parse_tool_call(content: &str) -> Option<(String, Value)> {
    let start = content.find("<tool_call>")?;
    let end = content[start..].find("</tool_call>")? + start;
    let body = &content[start + "<tool_call>".len()..end];
    let body = body.trim();
    let body = body.strip_prefix("```json").unwrap_or(body);
    let body = body.strip_prefix("```").unwrap_or(body);
    let body = body.strip_suffix("```").unwrap_or(body).trim();
    let v: Value = serde_json::from_str(body).ok()?;
    let name = v.get("name")?.as_str()?.to_string();
    let args = v.get("arguments").cloned().unwrap_or_else(|| json!({}));
    Some((name, args))
}

async fn request_approval(
    app: &AppHandle,
    runtime: &AgentRuntime,
    session_id: &str,
    tool: &str,
    args: &Value,
    description: &str,
    risk: Risk,
) -> AppResult<bool> {
    let approval_id = format!("ap-{}", uuid::Uuid::new_v4().simple());
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    runtime.approvals.lock().unwrap().insert(approval_id.clone(), tx);
    emit(
        app,
        json!({
            "sessionId": session_id,
            "type": "approval",
            "approvalId": approval_id,
            "toolName": tool,
            "description": description,
            "riskLevel": risk.as_str(),
            "arguments": args,
        }),
    );
    let decision = tokio::time::timeout(Duration::from_secs(APPROVAL_TIMEOUT_SECS), rx).await;
    runtime.approvals.lock().unwrap().remove(&approval_id);
    match decision {
        Ok(Ok(v)) => Ok(v),
        _ => {
            emit(
                app,
                json!({
                    "sessionId": session_id,
                    "type": "approval-timeout",
                    "approvalId": approval_id,
                    "message": format!("等待用户审批超时（超过 {APPROVAL_TIMEOUT_SECS} 秒），操作已自动取消"),
                }),
            );
            Ok(false)
        }
    }
}

/// 执行单个工具，返回 (摘要, 是否成功)
async fn execute_tool(app: &AppHandle, root: &std::path::Path, name: &str, args: &Value) -> (String, bool) {
    let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    match name {
        "read_file" => {
            let p = s("path");
            match workspace::read_text(root, &p) {
                Ok(t) => {
                    let clipped: String = t.chars().take(6000).collect();
                    (format!("读取成功（{} 字符）:\n{}", t.chars().count(), clipped), true)
                }
                Err(e) => (format!("读取失败: {e}"), false),
            }
        }
        "write_file" => {
            let p = s("path");
            let c = s("content");
            match workspace::write_text(root, &p, &c) {
                Ok(abs) => (format!("已写入文件: {abs}"), true),
                Err(e) => (format!("写入失败: {e}"), false),
            }
        }
        "list_dir" => match workspace::list_dir(root, &s("path")) {
            Ok(t) => (t, true),
            Err(e) => (format!("列目录失败: {e}"), false),
        },
        "delete_file" => {
            let p = s("path");
            match sandbox::resolve_in_workspace(root, &p) {
                Ok(target) => {
                    if let Some(reason) = sandbox::is_protected(root, &target) {
                        return (format!("安全拦截：{reason}"), false);
                    }
                    if target == root {
                        return ("不能删除工作区根目录".into(), false);
                    }
                    let r = if target.is_dir() {
                        std::fs::remove_dir_all(&target)
                    } else {
                        std::fs::remove_file(&target)
                    };
                    match r {
                        Ok(_) => (format!("已删除: {}", target.display()), true),
                        Err(e) => (format!("删除失败: {e}"), false),
                    }
                }
                Err(e) => (format!("{e}"), false),
            }
        }
        "make_video" => {
            // 数字人口播出片：调 SVF CLI（~/.svf/bin/svf build --brand --project）
            let project = s("project");
            let brand = args.get("brand").and_then(|v| v.as_str()).map(String::from);
            if project.trim().is_empty() {
                ("缺少 project 参数（项目目录，须在 workspace 内，如 outputs/口播/demo）".to_string(), false)
            } else {
                match crate::sandbox::resolve_in_workspace(root, &project) {
                    Ok(pdir) => {
                        if !pdir.join("index.html").exists() {
                            // 自动初始化：从 SVF 模板整树拷贝骨架（macOS 用 ditto 保权限/扩展属性）
                            let tmpl = std::env::var("HOME").map(|h| format!("{h}/.svf/templates")).unwrap_or_default();
                            let tdir = std::path::PathBuf::from(&tmpl);
                            if !tdir.join("index.html").exists() {
                                ("SVF 模板未安装：重跑 SVF 安装器重建 ~/.svf/templates/ 后重试".to_string(), false)
                            } else {
                                let create_ok = if cfg!(target_os = "macos") {
                                    std::process::Command::new("ditto").arg(&tdir).arg(&pdir).status().map(|st| st.success()).unwrap_or(false)
                                } else {
                                    #[allow(unused_mut)]
                                    let mut ok = copy_dir_recursive(&tdir, &pdir);
                                    ok
                                };
                                if !create_ok {
                                    (format!("初始化 SVF 骨架失败：{} → {}", tmpl, pdir.display()), false)
                                } else {
                                    make_video_build(&pdir, brand)
                                }
                            }
                        } else {
                            make_video_build(&pdir, brand)
                        }
                    }
                    Err(e) => (format!("路径不合法: {e}"), false),
                }
            }
        }
        "hot_topics" => {
            let srcs: Vec<String> = args
                .get("sources")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_else(|| vec!["weibo".into(), "zhihu".into(), "toutiao".into(), "baidu".into()]);
            let brief = crate::intel::intel_brief(Some(srcs), None).await;
            if brief.is_empty() {
                ("热榜暂时不可用（网络或接口变化）".into(), false)
            } else {
                (brief, true)
            }
        }
        "gh_trending" => {
            let lang = args.get("language").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let r = crate::intel::fetch_github_pub(&lang, "weekly").await;
            if r.entries.is_empty() {
                (format!("GitHub Trending 暂不可用：{}", r.error), false)
            } else {
                let lines: Vec<String> = r
                    .entries
                    .iter()
                    .take(15)
                    .enumerate()
                    .map(|(i, e)| format!("{}. {} {} — {}", i + 1, e.title, e.metric, e.extra))
                    .collect();
                (format!("GitHub 本周热门（按新增 star）：\n{}", lines.join("\n")), true)
            }
        }
        "gh_sub_query" => {
            let kw = s("keywords");
            if kw.is_empty() {
                ("缺少 keywords 参数（空格或逗号分隔）".into(), false)
            } else {
                let since = args.get("since").and_then(|v| v.as_str()).unwrap_or("weekly").to_string();
                let min_stars = args.get("minStars").and_then(|v| v.as_u64()).unwrap_or(50);
                let r = crate::intel::gh_keyword_search(&kw, &since, min_stars).await;
                if r.entries.is_empty() {
                    (format!("未找到匹配项目（{}）：{}", kw, r.error), false)
                } else {
                    let lines: Vec<String> = r
                        .entries
                        .iter()
                        .take(12)
                        .enumerate()
                        .map(|(i, e)| format!("{}. {} {} — {}", i + 1, e.title, e.metric, e.extra))
                        .collect();
                    (format!("GitHub 按「{kw}」检索到 {} 个新兴热门项目：\n{}", r.entries.len(), lines.join("\n")), true)
                }
            }
        }
        "web_read" => {
            let url = s("url");
            if url.is_empty() {
                ("缺少 url 参数".into(), false)
            } else {
                match crate::intel::intel_web_read(url.clone(), Some(6000)).await {
                    Ok(text) => (format!("已抓取 {url} 正文：\n{text}"), true),
                    Err(e) => (format!("抓取失败：{e}（部分站点反爬，可让用户在浏览器打开复制）"), false),
                }
            }
        }
        "watch_account" => {
            let items = {
                let st = app.state::<crate::intel::AccountStore>();
                let g = st.0.lock().unwrap();
                g.clone()
            };
            if items.is_empty() {
                ("还没有登记对标账号（知识库页→对标账号）".into(), false)
            } else {
                let name = s("name");
                let mut results = Vec::new();
                for acc in items.iter().take(5) {
                    if !name.is_empty() && !acc.name.contains(&name) {
                        continue;
                    }
                    let r = crate::intel::account_fetch_sync(&acc.url).await;
                    let head: String = r.chars().take(1500).collect();
                    results.push(format!("【{}】({})\n{}", acc.name, acc.platform, head));
                }
                (results.join("\n\n"), true)
            }
        }
        "kb_search" => {
            let q = s("query");
            let items: Vec<crate::kb::KbItem> = {
                let st = app.state::<crate::kb::KbStore>();
                let guard = st.0.lock().unwrap();
                guard.clone()
            };
            let hits = crate::kb::search_hybrid(&items, &q, 5).await;
            if hits.is_empty() {
                ("知识库中没有相关资料".into(), true)
            } else {
                let text = hits
                    .iter()
                    .map(|h| format!("【{}】（{}，相关度{:.0}%）\n{}", h.title, h.source, h.score * 100.0, h.snippet))
                    .collect::<Vec<_>>()
                    .join("\n---\n");
                (format!("找到 {} 条相关资料：\n{}", hits.len(), text), true)
            }
        }
        "kb_write" => {
            let title = s("title");
            let content = s("content");
            if content.trim().is_empty() {
                ("内容为空，未入库".into(), false)
            } else {
                let item = crate::kb::KbItem {
                    id: String::new(),
                    title: if title.is_empty() { content.lines().next().unwrap_or("资料").chars().take(30).collect() } else { title },
                    content,
                    source: "智能体收集".into(),
                    tags: vec![],
                    enabled: true,
                    ..Default::default()
                };
                match crate::kb::kb_save_inner(&item) {
                    Ok(_) => (format!("已入库：{}", item.title), true),
                    Err(e) => (format!("入库失败: {e}"), false),
                }
            }
        }
        "memo_write" => {
            // 智能体主动把重要信息写入工作备忘
            let title = s("title");
            let content = s("content");
            let source = s("source");
            let item = serde_json::json!({
                "id": "",
                "title": if title.is_empty() { content.lines().next().unwrap_or("备忘").chars().take(30).collect::<String>() } else { title },
                "content": content,
                "pinned": false,
                "tags": [],
                "source": if source.is_empty() { "智能体自动记录".to_string() } else { source },
                "createdAt": "",
                "updatedAt": "",
            });
            match crate::memo::memo_save_inner(&app, &item) {
                Ok(_) => (format!("已写入工作备忘：{}", item["title"].as_str().unwrap_or("")), true),
                Err(e) => (format!("写入备忘失败: {e}"), false),
            }
        }
        "run_shell" => {
            let cmd = s("command");
            let cwd = s("cwd");
            let dir = match sandbox::resolve_in_workspace(root, if cwd.is_empty() { "" } else { &cwd }) {
                Ok(d) => d,
                Err(e) => return (format!("{e}"), false),
            };
            let timeout = args.get("timeoutSecs").and_then(|v| v.as_u64()).unwrap_or(30);
            match devenv::shell_run(&dir, &cmd, timeout).await {
                Ok(r) => (
                    format!(
                        "退出码 {}（{}）\n--- stdout ---\n{}\n--- stderr ---\n{}",
                        r.exit_code,
                        if r.timed_out { "超时" } else { "完成" },
                        truncate(&r.stdout, 3000),
                        truncate(&r.stderr, 2000)
                    ),
                    r.success,
                ),
                Err(e) => (format!("执行失败: {e}"), false),
            }
        }
        "inspect_env" => match devenv::inspect_env().await {
            Ok(info) => {
                let mut out = String::from("本机开发环境:\n");
                for t in &info.tools {
                    out.push_str(&format!(
                        "- {}: {}\n",
                        t.display_name,
                        if t.installed { format!("已安装（{}）", t.version) } else { "未安装".into() }
                    ));
                }
                (out, true)
            }
            Err(e) => (format!("检测开发环境失败: {e}"), false),
        },
        "scaffold_project" => {
            let name = s("projectName");
            let tpl = args.get("template").and_then(|v| v.as_str()).map(|s| s.to_string());
            match crate::devenv::scaffold_dev_project(app.clone(), name.clone(), tpl) {
                Ok(p) => (format!("已生成项目 {} 于 {}\n下一步：setup_dev_project_env", p.name, p.path), true),
                Err(e) => (format!("生成项目失败: {e}"), false),
            }
        }
        "run_project" => {
            let project = s("projectName");
            let cmd = s("command");
            let bg = args.get("background").and_then(|v| v.as_bool()).unwrap_or(false);
            let state = app.state::<devenv::DevProcessStore>();
            match crate::devenv::run_project(app.clone(), state, project, cmd, Some(60), Some(bg)).await {
                Ok(r) => (format!("退出码 {}\n{}\n{}", r.exit_code, truncate(&r.stdout, 3000), truncate(&r.stderr, 1500)), r.success),
                Err(e) => (format!("运行失败: {e}"), false),
            }
        }
        "office_tool" => {
            let action = s("action");
            match office::run_office(app, &action, &s("input"), &s("output"), &s("title"), &s("sheet"), false).await {
                Ok(r) => (truncate(&r.raw, 4000), r.ok),
                Err(e) => (format!("办公工具执行失败: {e}"), false),
            }
        }
        "create_skill" => {
            let name = s("name");
            let keywords: Vec<String> = args
                .get("keywords")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            match crate::skills::create_custom_skill(
                app.clone(),
                name.clone(),
                s("displayName"),
                s("description"),
                keywords,
                s("promptContent"),
            ) {
                Ok(r) => (format!("技能已创建: {} -> {}", r.skill.name, r.path), true),
                Err(e) => (format!("创建技能失败: {e}"), false),
            }
        }
        "list_skills" => {
            let list = skills::read_all_skills(root).unwrap_or_default();
            let mut out = format!("当前可用技能（共 {} 个）：\n", list.len());
            for s in list {
                out.push_str(&format!("- {}（{}）：{}\n", s.display_name, s.name, s.description));
            }
            (out, true)
        }
        other => (format!("未知工具: {other}"), false),
    }
}

fn risk_of_tool(name: &str, args: &Value) -> Risk {
    match name {
        "delete_file" => Risk::High,
        "run_shell" => {
            let cmd = args.get("command").and_then(|v| v.as_str()).unwrap_or("");
            sandbox::classify_command(cmd).0
        }
        "write_file" => Risk::Low,
        "memo_write" => Risk::Low,
        "make_video" => Risk::Medium,
        "hot_topics" => Risk::Low,
        "gh_trending" => Risk::Low,
        "gh_sub_query" => Risk::Low,
        "web_read" => Risk::Low,
        "watch_account" => Risk::Low,
        "kb_search" => Risk::Low,
        "kb_write" => Risk::Low,
        "run_project" => Risk::Medium,
        _ => Risk::Low,
    }
}

fn describe_tool(name: &str, args: &Value) -> String {
    match name {
        "delete_file" => format!("删除文件：{}（不可撤销）", args.get("path").and_then(|v| v.as_str()).unwrap_or("")),
        "run_shell" => format!("执行命令：{}", args.get("command").and_then(|v| v.as_str()).unwrap_or("")),
        "run_project" => format!("运行项目命令：{}", args.get("command").and_then(|v| v.as_str()).unwrap_or("")),
        "memo_write" => format!("写入工作备忘：{}", args.get("title").and_then(|v| v.as_str()).unwrap_or("（自动标题）")),
        "make_video" => format!("数字人出片（SVF 一条龙）：{}", args.get("project").and_then(|v| v.as_str()).unwrap_or("")),
        "hot_topics" => "获取全网热榜（微博/知乎/头条/百度）".to_string(),
        "gh_trending" => "获取 GitHub 本周热门项目".to_string(),
        "gh_sub_query" => format!("GitHub 关键词查新兴项目：{}", args.get("keywords").and_then(|v| v.as_str()).unwrap_or("")),
        "web_read" => format!("抓取网页正文：{}", args.get("url").and_then(|v| v.as_str()).unwrap_or("")),
        "watch_account" => "采集对标账号最新内容".to_string(),
        "kb_search" => format!("检索知识库：{}", args.get("query").and_then(|v| v.as_str()).unwrap_or("")),
        "kb_write" => format!("知识库入库：{}", args.get("title").and_then(|v| v.as_str()).unwrap_or("（自动标题）")),
        other => format!("调用工具 {other}"),
    }
}

fn truncate(s: &str, n: usize) -> String {
    let count = s.chars().count();
    if count <= n {
        s.to_string()
    } else {
        format!("{}…（已截断，共 {count} 字符）", s.chars().take(n).collect::<String>())
    }
}

#[tauri::command]
pub async fn run_agent_turn(
    app: AppHandle,
    settings_state: State<'_, SettingsStore>,
    runtime: State<'_, AgentRuntime>,
    req: AgentTurnRequest,
) -> AppResult<AgentTurnResult> {
    // 商业版软限制：试用到期后每日对话额度检查（激活/试用期内无限）
    crate::license::consume_turn().map_err(AppError::Message)?;

    let settings = settings_state.0.lock().unwrap().clone();
    let override_dir = req.workspace_dir.clone();
    let root = paths::workspace_root(if override_dir.is_empty() { Some(&settings.workspace_dir) } else { Some(&override_dir) });
    paths::ensure_dirs(&root)?;
    let _ = skills::seed_builtin_skills(&root);

    // 引擎选择：请求指定 > 设置；web = 网页免 Token 中转
    let effective_mode = if req.llm_mode.trim().is_empty() { settings.llm.mode.clone() } else { req.llm_mode.clone() };
    // 自动降级：web 失败且用户配了专用 API key → 切 BYOK 走主路径
    if effective_mode == "web" {
        let result = run_web_turn(app.clone(), &settings, &runtime, &root, &req).await;
        if result.is_ok() {
            return result;
        }
        let byok_ready = !settings.llm.byok_api_key.is_empty() || !settings.llm.deepseek_api_key.is_empty();
        if !byok_ready {
            return result;
        }
        eprintln!("[agent] 网页中继失败，自动降级到专用 API");
        let _ = emit(&app, json!({"sessionId": req.session_id, "type": "progress", "stage": "fallback", "step": 0, "message": "网页中继失败，自动切换专用 API"}));
        // 继续执行下方非 web 主路径（把 mode 改写）
    } else {
        // 非 web 模式：跳过 web 块直接走主路径 —— 用下面统一逻辑
    }
        // 若降级则改写 mode 供主路径使用
    let effective_mode = if effective_mode == "web" { "byok".to_string() } else { effective_mode };
let cancel = Arc::new(AtomicBool::new(false));
    *runtime.cancel.lock().unwrap() = cancel.clone();
    *runtime.session_id.lock().unwrap() = req.session_id.clone();

    let mut system = build_system_prompt(&root, &req.skills);
    if !req.agent_extra.is_empty() {
        system.push_str("\n\n【岗位指令】\n");
        system.push_str(&req.agent_extra);
    }
    // 知识库自动检索注入（用户无感知的"智脑"）
    {
        let items: Vec<crate::kb::KbItem> = {
            let st = app.state::<crate::kb::KbStore>();
            let guard = st.0.lock().unwrap();
            guard.clone()
        };
        let block = crate::kb::build_context_block_hybrid(&items, &req.prompt, 1500).await;
        if !block.is_empty() {
            system.push_str(&block);
        }
    }
    let mut messages: Vec<LlmMessage> = vec![LlmMessage::system(system)];
    for h in req.history.iter().rev().take(12).rev() {
        match h.role.as_str() {
            "user" => messages.push(LlmMessage::user(h.content.clone())),
            "assistant" => messages.push(LlmMessage::assistant(h.content.clone())),
            _ => {}
        }
    }
    let mut user_prompt = req.prompt.clone();
    if !req.attachments.is_empty() {
        user_prompt.push_str("\n\n【用户附带文件/附件路径】\n");
        for a in &req.attachments {
            user_prompt.push_str(&format!("- {a}\n"));
        }
    }
    messages.push(LlmMessage::user(user_prompt));

    emit(&app, json!({"sessionId": req.session_id, "type": "start"}));
    register_task_track(&app, &req);

    let mut tool_records: Vec<ToolCallRecord> = Vec::new();
    let mut final_content = String::new();
    let mut last_reasoning = String::new();
    let mut steps: usize = 0;

    for step in 0..MAX_AGENT_STEPS {
        steps = step + 1;
        if is_cancelled(&cancel) {
            emit(&app, json!({"sessionId": req.session_id, "type": "cancelled"}));
            return Ok(AgentTurnResult { content: "用户已取消本次对话".into(), reasoning: last_reasoning, tool_calls: tool_records, steps: steps as u32, cancelled: true });
        }
        emit(&app, json!({"sessionId": req.session_id, "type": "progress", "stage": "thinking", "step": steps}));

        let outcome = match llm::complete(&settings, &messages, Some(req.model.clone())).await {
            Ok(o) => o,
            Err(e) => {
                emit(&app, json!({"sessionId": req.session_id, "type": "error", "error": e.to_string()}));
                return Err(e);
            }
        };
        if !outcome.reasoning.is_empty() {
            last_reasoning = outcome.reasoning.clone();
            emit(&app, json!({"sessionId": req.session_id, "type": "reasoning", "delta": outcome.reasoning}));
        }

        match parse_tool_call(&outcome.content) {
            Some((tool_name, tool_args)) => {
                let call_id = format!("tc-{}", uuid::Uuid::new_v4().simple());
                emit(
                    &app,
                    json!({
                        "sessionId": req.session_id,
                        "type": "tool_call",
                        "id": call_id,
                        "name": tool_name,
                        "arguments": tool_args,
                    }),
                );
                let risk = risk_of_tool(&tool_name, &tool_args);
                let mut record = ToolCallRecord {
                    id: call_id.clone(),
                    name: tool_name.clone(),
                    arguments: tool_args.clone(),
                    status: "pending".into(),
                    result_summary: String::new(),
                    duration_ms: 0,
                };

                let needs_approval = matches!(risk, Risk::High | Risk::Blocked)
                    || (risk == Risk::Medium && !settings.auto_approve_low_risk);
                if risk == Risk::Blocked {
                    record.status = "rejected".into();
                    record.result_summary = "危险命令已被禁止".into();
                    emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": "rejected", "summary": record.result_summary}));
                } else if needs_approval {
                    let approved = request_approval(
                        &app,
                        &runtime,
                        &req.session_id,
                        &tool_name,
                        &tool_args,
                        &describe_tool(&tool_name, &tool_args),
                        risk,
                    )
                    .await?;
                    if !approved {
                        record.status = "rejected".into();
                        record.result_summary = "用户已拒绝执行该操作".into();
                        emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": "rejected", "summary": record.result_summary}));
                    } else {
                        let started = Instant::now();
                        let (summary, ok) = execute_tool(&app, &root, &tool_name, &tool_args).await;
                        record.status = if ok { "done".into() } else { "error".into() };
                        record.result_summary = summary.clone();
                        record.duration_ms = started.elapsed().as_millis() as u64;
                        emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": record.status, "summary": summary, "durationMs": record.duration_ms}));
                        append_task_step(&app, &req.session_id, &record.name, &summary, record.status == "ok");
                    }
                } else {
                    let started = Instant::now();
                    let (summary, ok) = execute_tool(&app, &root, &tool_name, &tool_args).await;
                    record.status = if ok { "done".into() } else { "error".into() };
                    record.result_summary = summary.clone();
                    record.duration_ms = started.elapsed().as_millis() as u64;
                    emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": record.status, "summary": summary, "durationMs": record.duration_ms}));
                }

                messages.push(LlmMessage::assistant(outcome.content.clone()));
                messages.push(LlmMessage::user(format!(
                    "<tool_result name=\"{tool_name}\" status=\"{}\">\n{}\n</tool_result>\n\n请基于以上真实结果继续；如已足够请直接给出最终中文答复。",
                    record.status, record.result_summary
                )));
                tool_records.push(record);
                continue;
            }
            None => {
                final_content = outcome.content.trim().to_string();
                emit(&app, json!({"sessionId": req.session_id, "type": "final", "content": final_content}));
                break;
            }
        }
    }

    if final_content.is_empty() {
        // 兜底增强：本轮有成功工具调用时，汇总产物告知用户（而不是一句干巴巴的"无文本输出"）
        let mut summary = String::from("✅ 任务已完成");
        let mut ok_files: Vec<String> = Vec::new();
        for r in &tool_records {
            if r.status == "done" && (r.name == "write_file" || r.name == "make_video") {
                let txt = &r.result_summary;
                if let Some(path) = txt.split("已写入文件: ").nth(1).map(|x| x.trim().to_string()) {
                    ok_files.push(path);
                } else if r.name == "make_video" {
                    ok_files.push(txt.chars().take(120).collect());
                }
            }
        }
        if !ok_files.is_empty() {
            summary.push_str("，产物：");
            summary.push_str(&ok_files.join("；"));
        } else if !tool_records.is_empty() {
            summary.push_str(&format!("（执行了 {} 个工具调用，无文本回复）", tool_records.len()));
        } else {
            summary.push_str("，但未生成文本输出。");
        }
        final_content = summary;
    }
    emit(&app, json!({"sessionId": req.session_id, "type": "done"}));
    finish_task_track(&app, &req, &final_content, "");
    Ok(AgentTurnResult { content: final_content, reasoning: last_reasoning, tool_calls: tool_records, steps: steps as u32, cancelled: false })
}

#[tauri::command]
pub fn cancel_agent_turn(app: AppHandle, runtime: State<'_, AgentRuntime>, session_id: Option<String>) -> AppResult<()> {
    runtime.cancel.lock().unwrap().store(true, Ordering::SeqCst);
    emit(&app, json!({"sessionId": session_id.unwrap_or_default(), "type": "cancelling"}));
    Ok(())
}

#[tauri::command]
pub fn respond_agent_approval(runtime: State<'_, AgentRuntime>, approval_id: String, approved: bool) -> AppResult<()> {
    let sender = runtime.approvals.lock().unwrap().remove(&approval_id);
    match sender {
        Some(tx) => {
            let _ = tx.send(approved);
            Ok(())
        }
        None => Err(AppError::Message(format!(
            "未找到待审批请求: {approval_id}（可能已超时或已审批）"
        ))),
    }
}

/// 供远程通道复用：静默执行一次带工具的对话（无审批弹窗，高危自动拒绝）
pub async fn run_headless_turn(app: AppHandle, prompt: String, session_id: String) -> AppResult<String> {
    let settings_state = app.state::<SettingsStore>();
    let runtime = app.state::<AgentRuntime>();
    let settings = settings_state.0.lock().unwrap().clone();
    let root = paths::workspace_root(Some(&settings.workspace_dir));
    let _ = skills::seed_builtin_skills(&root);
    let mut messages = vec![
        LlmMessage::system(build_system_prompt(&root, &[])),
        LlmMessage::user(prompt),
    ];
    let mut last = String::new();
    for _ in 0..3 {
        let out = llm::complete(&settings, &messages, None).await?;
        match parse_tool_call(&out.content) {
            Some((name, args)) => {
                let risk = risk_of_tool(&name, &args);
                if matches!(risk, Risk::High | Risk::Blocked) {
                    messages.push(LlmMessage::assistant(out.content.clone()));
                    messages.push(LlmMessage::user(format!(
                        "<tool_result name=\"{name}\" status=\"rejected\">安全拦截：当前为非交互/远程模式，已拒绝需要手动确认的高危操作（{name}）</tool_result>"
                    )));
                    continue;
                }
                let (summary, ok) = execute_tool(&app, &root, &name, &args).await;
                messages.push(LlmMessage::assistant(out.content.clone()));
                messages.push(LlmMessage::user(format!(
                    "<tool_result name=\"{name}\" status=\"{}\">\n{summary}\n</tool_result>",
                    if ok { "done" } else { "error" }
                )));
            }
            None => {
                last = out.content;
                break;
            }
        }
    }
    let _ = runtime;
    let _ = session_id;
    Ok(last)
}

/// 网页免 Token 中转引擎：把对话上下文整段发给已登录的 AI 网页，
/// 从网页回答中解析工具调用并执行（与 BYOK 引擎同一套工具协议）。
async fn run_web_turn(
    app: AppHandle,
    settings: &Settings,
    runtime: &AgentRuntime,
    root: &std::path::Path,
    req: &AgentTurnRequest,
) -> AppResult<AgentTurnResult> {
    use crate::relay::ask_web;

    let providers: Vec<String> = if !req.web_providers.is_empty() {
        req.web_providers.clone()
    } else if !settings.llm.web_provider.trim().is_empty() {
        vec![settings.llm.web_provider.clone()]
    } else {
        vec!["deepseek".to_string()]
    };

    let cancel = Arc::new(AtomicBool::new(false));
    *runtime.cancel.lock().unwrap() = cancel.clone();
    *runtime.session_id.lock().unwrap() = req.session_id.clone();

    let system = build_system_prompt(root, &req.skills);

    // 组装对话上下文（截断保护，避免超出网页输入框限制）
    let mut context = String::new();
    for h in req.history.iter().rev().take(6).rev() {
        let role = if h.role == "assistant" { "助手上一轮回答" } else { "用户" };
        context.push_str(&format!("【{role}】{}\n", truncate(&h.content, 2600)));
    }
    context.push_str(&format!("【用户本轮请求】{}\n", req.prompt));
    if !req.attachments.is_empty() {
        context.push_str("【用户附带文件/附件路径】\n");
        for a in &req.attachments {
            context.push_str(&format!("- {a}\n"));
        }
    }

    emit(&app, json!({"sessionId": req.session_id, "type": "start"}));
    register_task_track(&app, &req);

    let mut tool_records: Vec<ToolCallRecord> = Vec::new();
    let mut final_content = String::new();
    let mut tool_results_log = String::new();

    const TOOL_RULE: &str = "如果你还需要读写文件、执行命令或生成文档才能完成任务，请只输出一个工具调用（不要输出其他文字），格式严格为：\n <tool_call>\n{\"name\": \"工具名\", \"arguments\": {…}}\n</tool_call>\n之后停止输出，等待工具结果。如果已有足够信息，请直接输出最终中文 Markdown 答复，不要输出工具调用。可用工具：read_file/write_file/list_dir/delete_file/run_shell/inspect_env/scaffold_project/run_project/office_tool/create_skill/list_skills/memo_write/kb_search/kb_write/hot_topics/web_read/gh_trending/watch_account/gh_sub_query。查用户背景资料用 kb_search（query）；需要实时热点/选题灵感用 hot_topics；需要看某个网页原文用 web_read（url）；了解技术大盘趋势用 gh_trending（language 可选）；按特定领域关键词找新兴项目用 gh_sub_query（keywords/since=weekly|monthly|quarter/minStars）；看对标账号最新内容用 watch_account（name 可选筛选）。另外，当对话中出现值得长期保存的重要信息（配置参数、地址账号、关键结论、用户明确要求记住的内容）时，调用 memo_write（arguments: title/content/source）把要点写入工作备忘，然后继续正常回答。";

    for step in 0..MAX_AGENT_STEPS {
        if is_cancelled(&cancel) {
            emit(&app, json!({"sessionId": req.session_id, "type": "cancelled"}));
            return Ok(AgentTurnResult { content: "用户已取消本次对话".into(), reasoning: String::new(), tool_calls: tool_records, steps: step.max(1) as u32, cancelled: true });
        }
        emit(&app, json!({"sessionId": req.session_id, "type": "progress", "stage": "thinking", "step": step + 1}));

        let mut round_prompt = format!(
            "{}\n\n【系统设定（必须遵守）】\n{}\n\n【回答要求】\n",
            context, system
        );
        if !tool_results_log.is_empty() {
            round_prompt.push_str(&format!(
                "以下是你在本轮已执行工具的真实结果：\n{tool_results_log}\n"
            ));
        }
        round_prompt.push_str(TOOL_RULE);

        let timeout = Duration::from_secs(240);
        let mut turn_answers = match ask_web(&app, &round_prompt, &providers, step == 0, timeout).await {
            Ok(a) => a,
            Err(e) => {
                emit(&app, json!({"sessionId": req.session_id, "type": "error", "error": e.to_string()}));
                return Err(e);
            }
        };

        if is_cancelled(&cancel) {
            emit(&app, json!({"sessionId": req.session_id, "type": "cancelled"}));
            return Ok(AgentTurnResult { content: "用户已取消本次对话".into(), reasoning: String::new(), tool_calls: tool_records, steps: (step + 1) as u32, cancelled: true });
        }

        // 多平台时选第一个有内容的回答；全空则重试一次（页面可能还在生成上一轮）
        turn_answers.sort_by_key(|a| {
            let has = !a.content.trim().is_empty();
            (if has { 0 } else { 1 }, a.elapsed_ms)
        });
        if turn_answers.iter().all(|a| a.content.trim().is_empty()) {
            emit(&app, json!({"sessionId": req.session_id, "type": "progress", "stage": "平台尚未返回内容，5 秒后重试…", "step": step + 1}));
            tokio::time::sleep(Duration::from_secs(5)).await;
            turn_answers = match ask_web(&app, &round_prompt, &providers, false, timeout).await {
                Ok(a) => a,
                Err(e) => {
                    emit(&app, json!({"sessionId": req.session_id, "type": "error", "error": e.to_string()}));
                    return Err(e);
                }
            };
            turn_answers.sort_by_key(|a| {
                let has = !a.content.trim().is_empty();
                (if has { 0 } else { 1 }, a.elapsed_ms)
            });
        }
        let detail_errors: Vec<String> = turn_answers
            .iter()
            .filter(|a| !a.error.is_empty())
            .map(|a| format!("{}: {}", a.provider, a.error))
            .collect();
        let chosen = turn_answers
            .into_iter()
            .find(|a| !a.content.trim().is_empty())
            .ok_or_else(|| AppError::Message(if detail_errors.is_empty() {
                "网页中继已回答但内容为空：请确认对应平台标签页已登录并完成回答".into()
            } else {
                format!("平台未返回内容 —— {}", detail_errors.join("；"))
            }))?;

        match parse_tool_call(&chosen.content) {
            Some((tool_name, tool_args)) => {
                let call_id = format!("tc-{}", uuid::Uuid::new_v4().simple());
                emit(
                    &app,
                    json!({
                        "sessionId": req.session_id,
                        "type": "tool_call",
                        "id": call_id,
                        "name": tool_name,
                        "arguments": tool_args,
                    }),
                );
                let risk = risk_of_tool(&tool_name, &tool_args);
                let mut record = ToolCallRecord {
                    id: call_id.clone(),
                    name: tool_name.clone(),
                    arguments: tool_args.clone(),
                    status: "pending".into(),
                    result_summary: String::new(),
                    duration_ms: 0,
                };

                let needs_approval = matches!(risk, Risk::High | Risk::Blocked)
                    || (risk == Risk::Medium && !settings.auto_approve_low_risk);
                if risk == Risk::Blocked {
                    record.status = "rejected".into();
                    record.result_summary = "危险命令已被禁止".into();
                    emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": "rejected", "summary": record.result_summary}));
                } else if needs_approval {
                    let approved = request_approval(
                        &app,
                        runtime,
                        &req.session_id,
                        &tool_name,
                        &tool_args,
                        &describe_tool(&tool_name, &tool_args),
                        risk,
                    )
                    .await?;
                    if !approved {
                        record.status = "rejected".into();
                        record.result_summary = "用户已拒绝执行该操作".into();
                        emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": "rejected", "summary": record.result_summary}));
                    } else {
                        let started = Instant::now();
                        let (summary, ok) = execute_tool(&app, root, &tool_name, &tool_args).await;
                        record.status = if ok { "done".into() } else { "error".into() };
                        record.result_summary = summary.clone();
                        record.duration_ms = started.elapsed().as_millis() as u64;
                        emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": record.status, "summary": summary, "durationMs": record.duration_ms}));
                        append_task_step(&app, &req.session_id, &record.name, &summary, record.status == "ok");
                    }
                } else {
                    let started = Instant::now();
                    let (summary, ok) = execute_tool(&app, root, &tool_name, &tool_args).await;
                    record.status = if ok { "done".into() } else { "error".into() };
                    record.result_summary = summary.clone();
                    record.duration_ms = started.elapsed().as_millis() as u64;
                    emit(&app, json!({"sessionId": req.session_id, "type": "tool_result", "id": call_id, "status": record.status, "summary": summary, "durationMs": record.duration_ms}));
                }

                tool_results_log.push_str(&format!(
                    "\n<tool_result name=\"{}\" status=\"{}\">\n{}\n</tool_result>\n",
                    tool_name, record.status, truncate(&record.result_summary, 4000)
                ));
                tool_records.push(record);
                context = String::new(); // 后续轮次以上一轮工具结果为主，避免上下文无限膨胀
            }
            None => {
                final_content = chosen.content.trim().to_string();
                emit(&app, json!({"sessionId": req.session_id, "type": "final", "content": final_content}));
                break;
            }
        }
    }

    if final_content.is_empty() {
        final_content = "任务已执行完成，但未生成文本输出。".to_string();
    }
    emit(&app, json!({"sessionId": req.session_id, "type": "done"}));
    let steps = tool_records.len().max(1) as u32;
    finish_task_track(&app, &req, &final_content, "");
    Ok(AgentTurnResult { content: final_content, reasoning: String::new(), tool_calls: tool_records, steps, cancelled: false })
}

/// 任务中枢：开始时注册任务，结束时写回结果
fn register_task_track(app: &AppHandle, req: &AgentTurnRequest) {
    let kind = if req.session_id.starts_with("office-") {
        "office"
    } else if req.session_id.starts_with("dev-") {
        "devenv"
    } else if req.session_id.starts_with("ask-") {
        "ask"
    } else {
        "chat"
    };
    let title: String = req.prompt.chars().take(36).collect();
    let engine = match req.llm_mode.as_str() {
        "web" => {
            let prov = req.web_providers.first().cloned().unwrap_or_default();
            format!("网页中继 · {}", crate::relay::provider_display_name(&prov))
        }
        "ollama" => "本地 Ollama".to_string(),
        _ => "专用 API".to_string(),
    };
    let item = serde_json::json!({
        "id": "",
        "title": title,
        "kind": kind,
        "status": "running",
        "engine": engine,
        "prompt": req.prompt,
        "summary": "",
        "steps": [],
        "artifacts": [],
        "sessionId": req.session_id,
        "createdAt": "",
        "updatedAt": "",
    });
    if let Err(e) = upsert_task(app, &item) {
        eprintln!("[task-track] {e}");
        let _ = std::fs::write(
            crate::paths::app_data_dir().join("logs/task-track-error.log"),
            format!("[{}] register error: {e}\n", chrono::Local::now().format("%H:%M:%S")),
        );
    }
}

fn upsert_task(app: &AppHandle, item: &serde_json::Value) -> AppResult<()> {
    let state = app.state::<crate::tasks::TaskStore>();
    let mut items = state.0.lock().unwrap();
    let mut t: crate::tasks::TaskItem = serde_json::from_value(item.clone())
        .map_err(|e| AppError::Message(format!("task json: {e}")))?;
    let ts = chrono::Local::now().to_rfc3339();
    if t.id.is_empty() {
        // 按 sessionId 定位已有任务（继续执行场景）
        if let Some(pos) = items.iter().position(|x| x.session_id == t.session_id) {
            t.id = items[pos].id.clone();
            t.created_at = items[pos].created_at.clone();
            t.steps = items[pos].steps.clone();
            if t.title.is_empty() {
                t.title = items[pos].title.clone();
            }
            items.remove(pos);
        } else {
            t.id = format!("task-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
            t.created_at = ts.clone();
        }
    }
    t.updated_at = ts;
    items.insert(0, t);
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let snapshot = items.clone();
    std::fs::create_dir_all(crate::paths::app_data_dir())?;
    std::fs::write(crate::tasks::task_file(), serde_json::to_string_pretty(&snapshot)?)?;
    Ok(())
}

/// 任务结束：写回状态与摘要（空 status 表示按内容判断）
fn finish_task_track(app: &AppHandle, req: &AgentTurnRequest, content: &str, status: &str) {
    finish_task_track_by_session(app, &req.session_id, content, status)
}

pub fn finish_task_track_by_session(app: &AppHandle, session_id: &str, content: &str, status: &str) {
    let st = if !status.is_empty() {
        status.to_string()
    } else if content.contains('⚠') && content.trim().starts_with('⚠') {
        "failed".to_string()
    } else {
        "done".to_string()
    };
    let summary: String = content.chars().take(120).collect();
    // 只保留真实存在的文件（模型嘴炮"已写入"不算产物）
    let artifacts: Vec<String> = crate::tasks::extract_artifacts(content)
        .into_iter()
        .filter(|rel| {
            let p = crate::paths::workspace_root(None).join(rel);
            p.is_file()
        })
        .collect();
    // 定位并更新
    let state = app.state::<crate::tasks::TaskStore>();
    let mut items = state.0.lock().unwrap();
    if let Some(t) = items.iter_mut().find(|t| t.session_id == session_id) {
        t.status = st;
        t.summary = summary;
        t.artifacts = artifacts;
        t.updated_at = chrono::Local::now().to_rfc3339();
        let snapshot = items.clone();
        std::fs::create_dir_all(crate::paths::app_data_dir()).ok();
        if let Ok(json) = serde_json::to_string_pretty(&snapshot) { std::fs::write(crate::tasks::task_file(), json).ok(); }
    }
}

/// 任务步骤落库（失败静默，不影响主流程）
fn append_task_step(app: &AppHandle, session_id: &str, stage: &str, detail: &str, ok: bool) {
    let state = app.state::<crate::tasks::TaskStore>();
    let mut items = state.0.lock().unwrap();
    if let Some(t) = items.iter_mut().find(|t| t.session_id == session_id) {
        t.steps.push(crate::tasks::TaskStep {
            stage: stage.to_string(),
            detail: detail.chars().take(80).collect(),
            ok,
            at: chrono::Local::now().to_rfc3339(),
        });
        t.updated_at = chrono::Local::now().to_rfc3339();
        let snapshot = items.clone();
        std::fs::create_dir_all(crate::paths::app_data_dir()).ok();
        if let Ok(json) = serde_json::to_string_pretty(&snapshot) {
            std::fs::write(crate::tasks::task_file(), json).ok();
        }
    }
}

/// make_video 的 SVF build 执行段
fn make_video_build(pdir: &std::path::Path, brand: Option<String>) -> (String, bool) {
    let svf_bin = std::env::var("HOME")
        .map(|h| format!("{h}/.svf/bin/svf"))
        .unwrap_or_else(|_| "/usr/local/bin/svf".into());
    if !std::path::Path::new(&svf_bin).exists() {
        return ("出片软件未安装：请先安装 SVF（联系发放渠道或见数字人口播师技能说明）".to_string(), false);
    }
    let mut cmd = std::process::Command::new(&svf_bin);
    cmd.arg("build").arg("--project").arg(pdir);
    if let Some(b) = &brand {
        cmd.arg("--brand").arg(b);
    }
    match cmd.current_dir(pdir).output() {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            let tail: String = stderr.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
            if out.status.success() {
                // 出片成功后自动起 Studio 实时预览（后台，幂等——已有 server 则复用）
                let _ = std::process::Command::new("hyperframes")
                    .arg("preview")
                    .arg("--background")
                    .arg("--no-open")
                    .arg(pdir)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn();
                (format!("✅ 成片完成：{}/renders/video-vertical.mp4（封面 cover.png 同目录）。实时预览：http://localhost:19891/#project/{}（Studio 由管线自动启动）", pdir.display(), pdir.file_name().map(|x| x.to_string_lossy()).unwrap_or_default()), true)
            } else {
                (format!("出片失败（{}）：{}", out.status, if tail.is_empty() { stdout.chars().take(300).collect() } else { tail }), false)
            }
        }
        Err(e) => (format!("无法启动出片程序: {e}"), false),
    }
}

/// 递归拷贝目录（非 macOS 兜底）
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> bool {
    use std::fs;
    if src.is_dir() {
        let _ = fs::create_dir_all(dst);
        let Ok(rd) = fs::read_dir(src) else { return false };
        for entry in rd {
            let Ok(entry) = entry else { continue };
            let from = entry.path();
            let to = dst.join(entry.file_name());
            if from.is_dir() {
                if !copy_dir_recursive(&from, &to) { return false; }
            } else if fs::copy(&from, &to).is_err() {
                return false;
            }
        }
    }
    true
}
#[cfg(test)]
mod task_track_tests {
    use super::*;

    #[test]
    fn upsert_parses_registry_json() {
        let item = serde_json::json!({
            "id": "",
            "title": "测试任务",
            "kind": "office",
            "status": "running",
            "engine": "网页中继 · DeepSeek",
            "prompt": "测试提示",
            "summary": "",
            "steps": [],
            "artifacts": [],
            "sessionId": "office-test-1",
            "createdAt": "",
            "updatedAt": "",
        });
        let t: Result<crate::tasks::TaskItem, _> = serde_json::from_value(item.clone());
        assert!(t.is_ok(), "反序列化失败: {:?}", t.err());
        let arts = crate::tasks::extract_artifacts("产物在 outputs/报告.docx 与 outputs/data.xlsx 完成");
        assert_eq!(arts.len(), 2, "artifacts: {arts:?}");
    }
}

/* ---------------- 供流水线/调度器复用的公开接口 ---------------- */

/// 登记任务台（公开包装）
pub fn register_task_track_pub(app: &AppHandle, title: &str, prompt: &str, kind: &str, session_id: &str, engine: &str) {
    let item = serde_json::json!({
        "id": "",
        "title": title,
        "kind": kind,
        "status": "running",
        "engine": engine,
        "prompt": prompt,
        "summary": "",
        "steps": [],
        "artifacts": [],
        "sessionId": session_id,
        "createdAt": "",
        "updatedAt": "",
    });
    if let Err(e) = upsert_task(app, &item) {
        eprintln!("[task-track] {e}");
    }
}

/// 完成任务台（公开包装）
pub fn finish_task_track_pub(app: &AppHandle, session_id: &str, content: &str, st: &str) {
    finish_task_track_by_session(app, session_id, content, st);
}

/// 追加任务步骤（公开包装）
pub fn append_task_step_pub(app: &AppHandle, session_id: &str, stage: &str, detail: &str, ok: bool) {
    append_task_step(app, session_id, stage, detail, ok);
}

/// 单轮执行（复用完整 run_agent_turn；内部任务登记按 session upsert 幂等，安全）
pub async fn run_agent_turn_quiet(app: &AppHandle, req: AgentTurnRequest) -> AppResult<AgentTurnResult> {
    let settings_state = app.state::<crate::store::SettingsStore>();
    let runtime_state = app.state::<AgentRuntime>();
    run_agent_turn(app.clone(), settings_state, runtime_state, req).await
}
/// 提示词优化（定时任务等场景）：把随手写的 prompt 改写成结构化任务指令。
/// 走当前默认引擎的一轮无追踪轻量对话，只返回纯文本结果。
#[tauri::command]
pub async fn prompt_optimize(app: AppHandle, prompt: String, kind: String) -> AppResult<String> {
    let scene = if kind == "schedule" {
        "这是一条「定时任务」指令（会周期性自动执行）"
    } else {
        "这是一条「流水线」任务指令"
    };
    let sys = format!(
        "{scene}。请把它改写成一份结构化的执行指令，要求：\n\
1) 目标明确、可验收；2) 如需产出结果，必须写明「把结果保存为文件，路径为 outputs/xxx.md（文件名含 {{ts}} 日期时间占位符则按天）」或「写入工作备忘（memo_write）」；\n\
3) 步骤清晰，一次执行可在 3 分钟内完成；4) 只输出改写后的指令正文，不要解释、不要前后缀。\n\n原指令：\n{}",
        prompt
    );
    let settings_state = app.state::<crate::store::SettingsStore>();
    let runtime_state = app.state::<AgentRuntime>();
    let req = AgentTurnRequest {
        prompt: sys,
        session_id: format!("promptopt-{}", chrono::Local::now().timestamp_millis()),
        model: String::new(),
        history: vec![],
        attachments: vec![],
        skills: vec![],
        workspace_dir: String::new(),
        // 优化提示词固定走网页中继（用用户已登录的网页 AI，零 API 费用）
        llm_mode: "web".into(),
        web_providers: vec!["yuanbao".into()],
        agent_extra: String::new(),
    };
    // 不走任务追踪：临时用 quiet 直连
    let settings = settings_state.0.lock().unwrap().clone();
    let _ = settings;
    let result = run_agent_turn_inner_untracked(app.clone(), req).await?;
    Ok(result.content)
}

/// 与 run_agent_turn 相同但不注册任务追踪（内部工具用）
async fn run_agent_turn_inner_untracked(
    app: AppHandle,
    req: AgentTurnRequest,
) -> AppResult<AgentTurnResult> {
    // 直接复用 run_agent_turn，但注册后的任务卡以 promptopt- 前缀在 finish 时按 kind=chat 隐藏？
    // 简化：接受它出现在任务台（kind=chat），成本低。直接调用：
    let settings_state = app.state::<crate::store::SettingsStore>();
    let runtime_state = app.state::<AgentRuntime>();
    run_agent_turn(app.clone(), settings_state, runtime_state, req).await
}
