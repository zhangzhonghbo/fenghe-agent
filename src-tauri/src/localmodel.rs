//! 本地模型（MLX）支持：检测 + 安装指引 + 引擎状态
//!
//! 设计：云端为主要引擎，本地作为可选备用（离线/隐私/省钱）。
//! 本模块只做**检测与引导**，不自动下载（磁盘不足时会明确报错，不偷偷占空间）。

use crate::error::{AppError, AppResult};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

fn disk_free_gb(path: &std::path::Path) -> f64 {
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
    0.0
}

/// 检查本地模型环境
#[tauri::command]
pub fn local_model_status() -> AppResult<Value> {
    let h = home();
    let venv = h.join("mlx-audio-env/bin/python");
    let mlx_models = h.join("FengheWorkspace/mlx-models");
    let hf_cache = mlx_models.join("hf-cache");

    // mlx-lm 是否安装（复用现有 MLX 环境）
    let mut mlxlm = false;
    if venv.exists() {
        if let Ok(o) = Command::new(&venv)
            .arg("-c")
            .arg("import mlx_lm; print('ok')")
            .output()
        {
            mlxlm = String::from_utf8_lossy(&o.stdout).contains("ok");
        }
    }

    // 已下载的本地模型（LLM 类，排除 TTS）
    let mut models: Vec<String> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&hf_cache.join("hub")) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            // 排除语音模型
            if name.contains("IndexTTS") || name.contains("chatterbox") || name.contains("whisper") {
                continue;
            }
            if name.starts_with("models--") {
                models.push(name.trim_start_matches("models--").replace("--", "/"));
            }
        }
    }

    // 本地 OpenAI 兼容服务是否在跑（mlx_lm.server 默认 8080）
    let mut server_up = false;
    let mut server_models: Vec<String> = Vec::new();
    for port in [8080u16, 8000, 1234] {
        if let Ok(o) = Command::new("curl")
            .args(["-s", "--max-time", "2", &format!("http://127.0.0.1:{port}/v1/models")])
            .output()
        {
            let body = String::from_utf8_lossy(&o.stdout);
            if body.contains("\"data\"") || body.contains("\"object\"") {
                server_up = true;
                if let Ok(v) = serde_json::from_str::<Value>(&body) {
                    if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                        for m in arr {
                            if let Some(id) = m.get("id").and_then(|i| i.as_str()) {
                                server_models.push(id.to_string());
                            }
                        }
                    }
                }
                break;
            }
        }
    }

    let free = disk_free_gb(&h);
    // 是否已有 ollama
    let ollama = Command::new("which").arg("ollama").output()
        .map(|o| o.status.success()).unwrap_or(false);

    let has_model = !models.is_empty();
    let ready = server_up && has_model;

    let mut next_steps: Vec<String> = Vec::new();
    if !mlxlm {
        next_steps.push(format!(
            "① 安装推理框架：{} -m pip install mlx-lm",
            venv.display()
        ));
    }
    if !has_model {
        next_steps.push("② 下载中文模型（约 1.7GB）：用下面命令，或告诉我帮你下".into());
    }
    if !server_up {
        next_steps.push("③ 启动本地服务：mlx_lm.server --model <模型名> --port 8080".into());
    }
    if ready {
        next_steps.push("✅ 本地模型已就绪，可在「设置 → 模型」把接口地址填 http://127.0.0.1:8080/v1".into());
    }

    Ok(json!({
        "mlxLmInstalled": mlxlm,
        "mlxEnvPath": venv.to_string_lossy(),
        "models": models,
        "modelsDir": hf_cache.to_string_lossy(),
        "serverRunning": server_up,
        "serverModels": server_models,
        "ollamaInstalled": ollama,
        "diskFreeGb": (free * 10.0).round() / 10.0,
        "diskEnough": free >= 4.0,
        "ready": ready,
        "nextSteps": next_steps,
        // 推荐配置（8G 内存机器上中文效果最好的小模型）
        "recommended": {
            "model": "mlx-community/Qwen2.5-3B-Instruct-4bit",
            "sizeGb": 1.7,
            "ramGb": 2.5,
            "note": "8GB 内存可跑，中文较好。磁盘需 ≥4GB 余量。"
        }
    }))
}

/// 校验用户填的本地端点是否真的能返回模型列表
#[tauri::command]
pub async fn local_model_probe(endpoint: String) -> AppResult<Value> {
    let ep = endpoint.trim().trim_end_matches('/');
    if ep.is_empty() {
        return Err(AppError::Message("请填写本地接口地址".into()));
    }
    let url = if ep.ends_with("/v1") {
        format!("{ep}/models")
    } else {
        format!("{ep}/v1/models")
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| AppError::Message(format!("网络客户端创建失败: {e}")))?;

    match client.get(&url).send().await {
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let models: Vec<String> = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("id").and_then(|i| i.as_str()).map(String::from))
                        .collect()
                })
                .unwrap_or_default();

            Ok(json!({
                "ok": status.is_success(),
                "status": status.as_u16(),
                "models": models,
                "url": url,
            }))
        }
        Err(e) => Ok(json!({
            "ok": false,
            "status": 0,
            "models": [],
            "url": url,
            "error": format!("连不上：{e}。请确认本地服务已启动（mlx_lm.server 或 LM Studio）。"),
        })),
    }
}
