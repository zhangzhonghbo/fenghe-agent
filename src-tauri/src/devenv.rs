use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, State};
use tokio::io::AsyncReadExt;

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::sandbox;
use crate::store;
use crate::types::{DevEnvInfo, DevProcessInfo, DevProject, ToolInfo};

pub struct DevProcessStore(pub Mutex<Vec<DevProcessInfo>>);

struct ToolProbe {
    key: &'static str,
    display: &'static str,
    bins: &'static [&'static str],
    version_args: &'static [&'static str],
}

const PROBES: &[ToolProbe] = &[
    ToolProbe { key: "uv", display: "uv", bins: &["uv"], version_args: &["--version"] },
    ToolProbe { key: "python", display: "Python 3", bins: &["python3", "python"], version_args: &["--version"] },
    ToolProbe { key: "node", display: "Node.js", bins: &["node"], version_args: &["--version"] },
    ToolProbe { key: "npm", display: "npm", bins: &["npm"], version_args: &["--version"] },
    ToolProbe { key: "git", display: "Git", bins: &["git"], version_args: &["--version"] },
    ToolProbe { key: "cargo", display: "Rust cargo", bins: &["cargo"], version_args: &["--version"] },
    ToolProbe { key: "ffmpeg", display: "FFmpeg", bins: &["ffmpeg"], version_args: &["-version"] },
];

async fn probe_tool(t: &ToolProbe) -> ToolInfo {
    for bin in t.bins {
        if let Ok(path) = which::which(bin) {
            let mut cmd = tokio::process::Command::new(&path);
            cmd.args(t.version_args);
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
            let out = tokio::time::timeout(Duration::from_secs(6), cmd.output()).await;
            let version = match out {
                Ok(Ok(o)) => {
                    let s = if o.stdout.is_empty() { String::from_utf8_lossy(&o.stderr).to_string() } else { String::from_utf8_lossy(&o.stdout).to_string() };
                    s.lines().next().unwrap_or("").trim().to_string()
                }
                _ => String::new(),
            };
            return ToolInfo {
                name: t.key.into(),
                display_name: t.display.into(),
                description: String::new(),
                installed: true,
                version,
                path: path.to_string_lossy().to_string(),
            };
        }
    }
    ToolInfo {
        name: t.key.into(),
        display_name: t.display.into(),
        description: String::new(),
        installed: false,
        version: String::new(),
        path: String::new(),
    }
}

#[tauri::command]
pub async fn inspect_env() -> AppResult<DevEnvInfo> {
    let mut tools = Vec::new();
    for p in PROBES {
        tools.push(probe_tool(p).await);
    }
    let uv = tools.iter().any(|t| t.name == "uv" && t.installed);
    let ready = tools.iter().filter(|t| t.installed).count() >= 3;
    Ok(DevEnvInfo {
        tools,
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        tools_ready: ready,
        uv_installed: uv,
    })
}

fn template_files(kind: &str, name: &str) -> Vec<(String, String)> {
    match kind {
        "fastapi" => vec![
            ("main.py".into(), r#"from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="__NAME__")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/health")
def health():
    return {"status": "ok", "app": "__NAME__"}


@app.get("/api/hello")
def hello(name: str = "风合"):
    return {"message": f"你好，{name}"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
"#.replace("__NAME__", name)),
            ("requirements.txt".into(), "fastapi>=0.110.0\nuvicorn>=0.28.0\n".into()),
            ("README.md".into(), format!("# {name}\n\nFastAPI 服务脚手架，由风合智能体平台生成。\n\n```bash\nuv venv && uv pip install -r requirements.txt\nuv run python main.py\n# 或\npython3 -m venv .venv && .venv/bin/pip install -r requirements.txt\n.venv/bin/python main.py\n```\n")),
        ],
        "node" => vec![
            ("package.json".into(), format!(
                "{{\n  \"name\": \"{}\",\n  \"version\": \"1.0.0\",\n  \"private\": true,\n  \"type\": \"module\",\n  \"scripts\": {{\n    \"start\": \"node index.js\"\n  }},\n  \"dependencies\": {{}}\n}}\n",
                name
            )),
            ("index.js".into(), r#"import http from "node:http";

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: true, path: req.url, app: "APPNAME" }));
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`APPNAME listening on http://127.0.0.1:${port}`));
"#.replace("APPNAME", name)),
            ("README.md".into(), format!("# {name}\n\nNode.js 服务脚手架，由风合智能体平台生成。\n\n```bash\nnpm install\nnpm start\n```\n")),
        ],
        "web" => vec![
            ("index.html".into(), r#"<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>WEBNAME</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="container">
      <h1>WEBNAME</h1>
      <p id="status">风合智能体 Web 项目脚手架已就绪。</p>
      <button id="actionBtn">点击测试交互</button>
    </main>
    <script src="./app.js"></script>
  </body>
</html>
"#.replace("WEBNAME", name)),
            ("styles.css".into(), r#":root { color-scheme: dark; }
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center;
  background: radial-gradient(1200px 600px at 20% 0%, #12233a 0%, #080d16 60%);
  color: #e6f1f7; font-family: -apple-system, "PingFang SC", sans-serif;
}
.container { text-align: center; padding: 48px; }
h1 { font-size: 34px; margin: 0 0 8px; letter-spacing: 1px; }
#status { color: #8fb3c7; }
button {
  margin-top: 18px; padding: 10px 22px; border-radius: 10px; border: 1px solid #1f6f7a;
  background: linear-gradient(135deg, #14b8a6, #0ea5e9); color: #04212a;
  font-weight: 700; cursor: pointer;
}
button:active { transform: translateY(1px); }
"#.into()),
            ("app.js".into(), "const btn = document.getElementById(\"actionBtn\");\nconst status = document.getElementById(\"status\");\nlet n = 0;\nbtn.addEventListener(\"click\", () => {\n  n += 1;\n  status.textContent = `交互已触发 ${n} 次 · ${new Date().toLocaleTimeString()}`;\n});\n".into()),
            ("README.md".into(), format!("# {name}\n\n纯静态 Web 脚手架，由风合智能体平台生成。直接用浏览器打开 index.html，或 `npx serve .`。\n")),
        ],
        "rust" => vec![
            ("Cargo.toml".into(), format!("[package]\nname = \"{}\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n", name)),
            ("src/main.rs".into(), "fn main() {\n    println!(\"{} 已启动\");\n}\n".replace("{}", name)),
            ("README.md".into(), format!("# {name}\n\nRust 工程脚手架，由风合智能体平台生成。\n\n```bash\ncargo run\n```\n")),
        ],
        _ => vec![],
    }
}

#[tauri::command]
pub fn scaffold_dev_project(app: AppHandle, project_name: String, template: Option<String>) -> AppResult<DevProject> {
    let root = store::workspace_root_from(&app);
    let name = project_name.trim();
    if !(name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && !name.is_empty()) {
        return Err(AppError::Message("项目名称不合法（仅允许英文字母、数字、短横线和下划线）".into()));
    }
    let kind = template.unwrap_or_else(|| "fastapi".to_string());
    let dir = paths::dev_projects_dir(&root).join(name);
    if dir.exists() {
        return Err(AppError::Message(format!("项目目录已存在: {}", dir.display())));
    }
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Message(format!("创建项目目录失败: {e}")))?;
    let mut created = Vec::new();
    for (rel, content) in template_files(&kind, name) {
        let target = dir.join(&rel);
        if let Some(p) = target.parent() {
            std::fs::create_dir_all(p)?;
        }
        std::fs::write(&target, content)
            .map_err(|e| AppError::Message(format!("写入文件失败: {e}")))?;
        created.push(rel);
    }
    Ok(DevProject {
        name: name.to_string(),
        path: dir.to_string_lossy().to_string(),
        created_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        kind,
        env_ready: false,
    })
}

#[tauri::command]
pub fn list_dev_projects(app: AppHandle) -> AppResult<Vec<DevProject>> {
    let root = store::workspace_root_from(&app);
    let dir = paths::dev_projects_dir(&root);
    std::fs::create_dir_all(&dir)?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let env_ready = p.join(".venv").exists() || p.join("node_modules").exists() || p.join("target").exists();
        let kind = if p.join("requirements.txt").exists() {
            "fastapi"
        } else if p.join("package.json").exists() {
            "node"
        } else if p.join("Cargo.toml").exists() {
            "rust"
        } else if p.join("index.html").exists() {
            "web"
        } else {
            "unknown"
        };
        let created_at = entry
            .metadata()
            .ok()
            .and_then(|m| m.created().ok())
            .map(|t| {
                chrono::DateTime::<chrono::Local>::from(t)
                    .format("%Y-%m-%d %H:%M")
                    .to_string()
            })
            .unwrap_or_default();
        out.push(DevProject {
            name: entry.file_name().to_string_lossy().to_string(),
            path: p.to_string_lossy().to_string(),
            created_at,
            kind: kind.to_string(),
            env_ready,
        });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

fn project_dir(root: &Path, name: &str) -> AppResult<PathBuf> {
    let dir = paths::dev_projects_dir(root).join(name);
    if !dir.exists() {
        return Err(AppError::Message(format!("项目不存在: {name}")));
    }
    Ok(dir)
}

async fn run_capture(cmd: &mut tokio::process::Command, timeout: Duration) -> Result<(i32, String, String), String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("启动命令失败: {e}"))?;
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let mut out_buf = String::new();
    let mut err_buf = String::new();
    let fut = async {
        let _ = stdout.read_to_string(&mut out_buf).await;
        let _ = stderr.read_to_string(&mut err_buf).await;
        child.wait().await
    };
    match tokio::time::timeout(timeout, fut).await {
        Ok(Ok(status)) => Ok((status.code().unwrap_or(-1), out_buf, err_buf)),
        Ok(Err(e)) => Err(format!("命令执行失败: {e}")),
        Err(_) => Err("命令执行超时".to_string()),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvSetupResult {
    pub success: bool,
    pub log: String,
}

#[tauri::command]
pub async fn setup_dev_project_env(app: AppHandle, project_name: String) -> AppResult<EnvSetupResult> {
    let root = store::workspace_root_from(&app);
    let dir = project_dir(&root, &project_name)?;
    let mut log = String::new();

    if dir.join("requirements.txt").exists() {
        let uv = which::which("uv").ok();
        if let Some(uv) = uv {
            log.push_str("== uv venv ==\n");
            let mut c = tokio::process::Command::new(&uv);
            c.arg("venv").current_dir(&dir);
            let (code, out, err) = run_capture(&mut c, Duration::from_secs(180)).await?;
            log.push_str(&out);
            log.push_str(&err);
            if code != 0 {
                return Ok(EnvSetupResult { success: false, log });
            }
            log.push_str("== uv pip install ==\n");
            let mut c = tokio::process::Command::new(&uv);
            c.args(["pip", "install", "-r", "requirements.txt"]).current_dir(&dir);
            let (code, out, err) = run_capture(&mut c, Duration::from_secs(600)).await?;
            log.push_str(&out);
            log.push_str(&err);
            return Ok(EnvSetupResult { success: code == 0, log });
        }
        let py = which::which("python3").map_err(|_| AppError::Message("未找到 python3 或 uv，无法创建虚拟环境".into()))?;
        log.push_str("== python3 -m venv ==\n");
        let mut c = tokio::process::Command::new(&py);
        c.args(["-m", "venv", ".venv"]).current_dir(&dir);
        let (code, out, err) = run_capture(&mut c, Duration::from_secs(180)).await?;
        log.push_str(&out);
        log.push_str(&err);
        if code != 0 {
            return Ok(EnvSetupResult { success: false, log });
        }
        log.push_str("== pip install ==\n");
        let pip = dir.join(".venv/bin/pip");
        let mut c = tokio::process::Command::new(&pip);
        c.args(["install", "-r", "requirements.txt"]).current_dir(&dir);
        let (code, out, err) = run_capture(&mut c, Duration::from_secs(600)).await?;
        log.push_str(&out);
        log.push_str(&err);
        return Ok(EnvSetupResult { success: code == 0, log });
    }

    if dir.join("package.json").exists() {
        let npm = which::which("npm").map_err(|_| AppError::Message("未找到 npm 可执行文件".into()))?;
        log.push_str("== npm install ==\n");
        let mut c = tokio::process::Command::new(&npm);
        c.arg("install").current_dir(&dir);
        let (code, out, err) = run_capture(&mut c, Duration::from_secs(600)).await?;
        log.push_str(&out);
        log.push_str(&err);
        return Ok(EnvSetupResult { success: code == 0, log });
    }

    Err(AppError::Message("该项目没有可自动安装的依赖（requirements.txt / package.json）".into()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub success: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

#[tauri::command]
pub async fn run_project(
    app: AppHandle,
    state: State<'_, DevProcessStore>,
    project_name: String,
    command: String,
    timeout_secs: Option<u64>,
    background: Option<bool>,
) -> AppResult<RunResult> {
    let root = store::workspace_root_from(&app);
    let dir = if project_name.trim().is_empty() {
        paths::dev_projects_dir(&root)
    } else {
        project_dir(&root, &project_name)?
    };
    let (risk, _why) = sandbox::classify_command(&command);
    if risk == sandbox::Risk::Blocked {
        return Err(AppError::Message("危险命令已被禁止".into()));
    }

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    if background.unwrap_or(false) {
        let mut c = tokio::process::Command::new(&shell);
        c.arg("-lc").arg(&command).current_dir(&dir).stdout(Stdio::null()).stderr(Stdio::null());
        let child = c.spawn().map_err(|e| AppError::Message(format!("启动后台进程失败: {e}")))?;
        let pid = child.id().unwrap_or(0);
        state.0.lock().unwrap().push(DevProcessInfo {
            pid,
            project_name: project_name.clone(),
            command: command.clone(),
            started_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            status: "running".into(),
        });
        return Ok(RunResult {
            success: true,
            exit_code: 0,
            stdout: format!("后台进程已启动，PID={pid}"),
            stderr: String::new(),
            timed_out: false,
        });
    }

    let mut c = tokio::process::Command::new(&shell);
    c.arg("-lc").arg(&command).current_dir(&dir);
    let t = Duration::from_secs(timeout_secs.unwrap_or(30).clamp(1, 600));
    match run_capture(&mut c, t).await {
        Ok((code, out, err)) => Ok(RunResult { success: code == 0, exit_code: code, stdout: out, stderr: err, timed_out: false }),
        Err(e) if e.contains("超时") => Ok(RunResult { success: false, exit_code: -1, stdout: String::new(), stderr: e, timed_out: true }),
        Err(e) => Err(AppError::Message(e)),
    }
}

#[tauri::command]
pub fn list_dev_processes(state: State<'_, DevProcessStore>) -> AppResult<Vec<DevProcessInfo>> {
    let mut guard = state.0.lock().unwrap();
    for p in guard.iter_mut() {
        if p.status == "running" {
            let alive = std::process::Command::new("kill")
                .args(["-0", &p.pid.to_string()])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
            if !alive {
                p.status = "stopped".into();
            }
        }
    }
    Ok(guard.clone())
}

#[tauri::command]
pub fn kill_dev_process(state: State<'_, DevProcessStore>, pid: u32) -> AppResult<()> {
    let _ = std::process::Command::new("kill").args(["-TERM", &pid.to_string()]).output();
    let mut guard = state.0.lock().unwrap();
    for p in guard.iter_mut() {
        if p.pid == pid {
            p.status = "stopped".into();
        }
    }
    Ok(())
}

/// 供 agent 工具使用：在指定目录运行命令
pub async fn shell_run(dir: &Path, command: &str, timeout_secs: u64) -> AppResult<RunResult> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut c = tokio::process::Command::new(&shell);
    c.arg("-lc").arg(command).current_dir(dir);
    match run_capture(&mut c, Duration::from_secs(timeout_secs.clamp(1, 300))).await {
        Ok((code, out, err)) => Ok(RunResult { success: code == 0, exit_code: code, stdout: out, stderr: err, timed_out: false }),
        Err(e) if e.contains("超时") => Ok(RunResult { success: false, exit_code: -1, stdout: String::new(), stderr: e, timed_out: true }),
        Err(e) => Err(AppError::Message(e)),
    }
}

/// 确保 dev_projects 目录存在并返回
pub fn ensure_dev_projects(app: &AppHandle) -> AppResult<PathBuf> {
    let root = store::workspace_root_from(app);
    let d = paths::dev_projects_dir(&root);
    std::fs::create_dir_all(&d)?;
    let _ = app.state::<DevProcessStore>();
    Ok(d)
}

// ==================== 项目文件读写（给开发模块的代码编辑器用）====================

pub fn project_path(app: &tauri::AppHandle, name: &str) -> AppResult<std::path::PathBuf> {
    dev_project_dir(app, name)
}

fn dev_project_dir(app: &tauri::AppHandle, name: &str) -> AppResult<std::path::PathBuf> {
    let root = ensure_dev_projects(app)?;
    let safe: String = name.chars().map(|c| if c.is_alphanumeric() || "-_.".contains(c) { c } else { '_' }).collect();
    let dir = root.join(&safe);
    if !dir.exists() {
        return Err(crate::error::AppError::Message(format!("项目不存在：{name}")));
    }
    Ok(dir)
}

/// 防止 ../ 跳出项目目录
fn safe_join(base: &std::path::Path, rel: &str) -> AppResult<std::path::PathBuf> {
    let mut p = base.to_path_buf();
    for seg in rel.split(['/', '\\']) {
        let s = seg.trim();
        if s.is_empty() || s == "." { continue; }
        if s == ".." {
            return Err(crate::error::AppError::Message("非法路径".into()));
        }
        p.push(s);
    }
    Ok(p)
}

#[derive(serde::Serialize)]
pub struct DevFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

/// 列出项目内的文件（一层）
#[tauri::command]
pub fn dev_list_files(app: tauri::AppHandle, project: String, subpath: Option<String>) -> AppResult<Vec<DevFileEntry>> {
    let base = dev_project_dir(&app, &project)?;
    let sub = subpath.clone().unwrap_or_default();
    let dir = safe_join(&base, &sub)?;
    let mut out: Vec<DevFileEntry> = Vec::new();
    let rd = std::fs::read_dir(&dir).map_err(|e| crate::error::AppError::Message(format!("读目录失败: {e}")))?;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name == "node_modules" || name == ".git" || name == "__pycache__" || name == "target" || name == ".venv" { continue; }
        let meta = e.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let rel = match subpath.as_ref().filter(|s| !s.trim().is_empty()) {
            Some(s) => format!("{}/{}", s.trim_end_matches('/'), name),
            None => name.clone(),
        };
        out.push(DevFileEntry { name, path: rel, is_dir, size });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
    Ok(out)
}

/// 读项目内文件
#[tauri::command]
pub fn dev_read_file(app: tauri::AppHandle, project: String, path: String) -> AppResult<String> {
    let base = dev_project_dir(&app, &project)?;
    let f = safe_join(&base, &path)?;
    let bytes = std::fs::read(&f).map_err(|e| crate::error::AppError::Message(format!("读文件失败: {e}")))?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err(crate::error::AppError::Message("文件太大（>2MB），不适合在线编辑".into()));
    }
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

/// 写项目内文件（自动建父目录）
#[tauri::command]
pub fn dev_write_file(app: tauri::AppHandle, project: String, path: String, content: String) -> AppResult<()> {
    let base = dev_project_dir(&app, &project)?;
    let f = safe_join(&base, &path)?;
    if let Some(parent) = f.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    std::fs::write(&f, content).map_err(|e| crate::error::AppError::Message(format!("写文件失败: {e}")))?;
    Ok(())
}

/// 项目内搜索：搜文件名 + 文件内容（最多 60 个结果）
#[tauri::command]
pub fn dev_search(app: tauri::AppHandle, project: String, query: String) -> AppResult<Vec<Value>> {
    use serde_json::json;
    let q = query.trim().to_lowercase();
    if q.is_empty() { return Ok(vec![]); }
    let base = dev_project_dir(&app, &project)?;
    let mut out: Vec<Value> = Vec::new();

    fn walk(
        dir: &std::path::Path,
        base: &std::path::Path,
        q: &str,
        out: &mut Vec<Value>,
        depth: usize,
    ) {
        if depth > 6 || out.len() >= 60 { return; }
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            if out.len() >= 60 { return; }
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "node_modules" || name == "target" || name == "__pycache__" || name == ".venv" { continue; }
            let p = e.path();
            let rel = p.strip_prefix(base).unwrap_or(&p).to_string_lossy().to_string();
            let is_dir = p.is_dir();
            if is_dir {
                walk(&p, base, q, out, depth + 1);
                continue;
            }
            // 文件名命中
            if name.to_lowercase().contains(q) {
                out.push(serde_json::json!({ "path": rel, "line": 0, "text": name, "inName": true }));
                continue;
            }
            // 内容命中
            let Ok(meta) = e.metadata() else { continue };
            if meta.len() > 512 * 1024 { continue; }
            let Ok(txt) = std::fs::read_to_string(&p) else { continue };
            for (i, line) in txt.lines().enumerate() {
                if line.to_lowercase().contains(q) {
                    out.push(serde_json::json!({
                        "path": rel,
                        "line": i + 1,
                        "text": line.trim().chars().take(120).collect::<String>(),
                        "inName": false,
                    }));
                    break;
                }
            }
        }
    }
    walk(&base, &base, &q, &mut out, 0);
    Ok(out)
}

/// AI 直接改这个文件：给指令 + 原内容，返回新内容
#[tauri::command]
pub async fn dev_ai_edit(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::store::SettingsStore>,
    path: String,
    instruction: String,
    content: String,
) -> AppResult<Value> {
    let _ = app;
    let settings = state.0.lock().unwrap().clone();
    if instruction.trim().is_empty() {
        return Err(crate::error::AppError::Message("请说清楚要改什么".into()));
    }
    let ext = std::path::Path::new(&path).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
    let lang = match ext.as_str() {
        "py" => "Python", "js" => "JavaScript", "ts" => "TypeScript", "tsx" => "React TSX",
        "html" => "HTML", "css" => "CSS", "json" => "JSON", "md" => "Markdown",
        "rs" => "Rust", "go" => "Go", "sql" => "SQL", _ => "纯文本",
    };
    let system = format!(
        "你是代码编辑助手。用户会给你一个 {lang} 文件的全文和一条修改要求。\n\
         你只输出修改后的**完整文件内容**，不要任何解释、不要 markdown 代码块围栏、不要省略号。\n\
         要求：\n\
         1. 只改必要的部分，其余原样保留\n\
         2. 保持原有缩进和代码风格\n\
         3. 不要删掉无关的功能\n\
         4. 如果要求无法完成，原样返回并在第一行用注释说明原因"
    );
    let user = format!("【文件】{path}\n\n【修改要求】\n{instruction}\n\n【当前全文】\n{content}");
    let outcome = crate::llm::complete(&settings, &[
        crate::llm::LlmMessage::system(system),
        crate::llm::LlmMessage::user(user),
    ], None).await?;

    let mut txt = outcome.content.trim().to_string();
    // 去掉模型可能加的 ``` 围栏
    if txt.starts_with("```") {
        let first_nl = txt.find('\n').unwrap_or(0);
        txt = txt[first_nl + 1..].to_string();
        if let Some(pos) = txt.rfind("```") { txt = txt[..pos].to_string(); }
        txt = txt.trim_end().to_string();
    }
    Ok(serde_json::json!({ "ok": true, "content": txt, "changed": txt != content }))
}

/// 在访达中打开项目文件夹
#[tauri::command]
pub fn dev_open_folder(app: tauri::AppHandle, project: String) -> AppResult<String> {
    let dir = dev_project_dir(&app, &project)?;
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&dir).status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&dir).status();
    }
    Ok(dir.to_string_lossy().to_string())
}
