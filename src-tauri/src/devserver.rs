//! 开发项目预览：在本机起一个只读静态服务器，把项目目录通过 http 暴露给内置 iframe

use crate::error::{AppError, AppResult};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;

pub struct PreviewServers(pub Mutex<HashMap<String, u16>>);

fn mime(path: &str) -> &'static str {
    let p = path.to_lowercase();
    if p.ends_with(".html") || p.ends_with(".htm") { "text/html; charset=utf-8" }
    else if p.ends_with(".css") { "text/css; charset=utf-8" }
    else if p.ends_with(".js") { "application/javascript; charset=utf-8" }
    else if p.ends_with(".json") { "application/json; charset=utf-8" }
    else if p.ends_with(".png") { "image/png" }
    else if p.ends_with(".jpg") || p.ends_with(".jpeg") { "image/jpeg" }
    else if p.ends_with(".gif") { "image/gif" }
    else if p.ends_with(".svg") { "image/svg+xml" }
    else if p.ends_with(".webp") { "image/webp" }
    else if p.ends_with(".ico") { "image/x-icon" }
    else if p.ends_with(".woff2") { "font/woff2" }
    else if p.ends_with(".woff") { "font/woff" }
    else if p.ends_with(".ttf") { "font/ttf" }
    else if p.ends_with(".mp4") { "video/mp4" }
    else if p.ends_with(".mp3") { "audio/mpeg" }
    else { "application/octet-stream" }
}

/// 启动（或复用）项目预览服务，返回访问地址
#[tauri::command]
pub fn dev_preview_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, PreviewServers>,
    project: String,
    entry: Option<String>,
) -> AppResult<Value> {
    let root = crate::devenv::project_path(&app, &project)?;
    if !root.exists() {
        return Err(AppError::Message("项目不存在".into()));
    }

    // 已有服务直接复用
    {
        let m = state.0.lock().unwrap();
        if let Some(port) = m.get(&project) {
            return Ok(serde_json::json!({
                "ok": true,
                "url": format!("http://127.0.0.1:{port}/"),
                "entry": entry.unwrap_or_default(),
            }));
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| AppError::Message(format!("起服务失败: {e}")))?;
    let port = listener.local_addr().map_err(|e| AppError::Message(format!("{e}")))?.port();
    state.0.lock().unwrap().insert(project.clone(), port);

    let root2 = root.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let root = root2.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                if n == 0 { return; }
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = req.lines().next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .split('?').next().unwrap_or("/").to_string();
                let rel = if path == "/" { "index.html".to_string() } else { path.trim_start_matches('/').to_string() };

                // 防目录穿越
                if rel.contains("..") {
                    let _ = s.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
                    return;
                }
                let mut f = root.join(&rel);
                if f.is_dir() { f = f.join("index.html"); }
                if !f.exists() {
                    // 没有 index.html 就列目录
                    if let Ok(rd) = std::fs::read_dir(&root) {
                        let mut items = String::new();
                        for e in rd.flatten() {
                            let n = e.file_name().to_string_lossy().to_string();
                            if n.starts_with('.') { continue; }
                            items.push_str(&format!("<li><a href=\"/{n}\">{n}</a></li>"));
                        }
                        let html = format!("<!doctype html><meta charset=utf-8><title>项目文件</title><body style=\"font-family:-apple-system;padding:24px\"><h3>没有 index.html</h3><ul>{items}</ul></body>");
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", html.len(), html).as_bytes());
                        return;
                    }
                    let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nnot found");
                    return;
                }
                match std::fs::read(&f) {
                    Ok(bytes) => {
                        let ct = mime(&rel);
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                            bytes.len()
                        );
                        let _ = s.write_all(head.as_bytes());
                        let _ = s.write_all(&bytes);
                    }
                    Err(_) => { let _ = s.write_all(b"HTTP/1.1 500 Internal Server Error\r\n\r\n"); }
                }
            });
        }
    });

    Ok(serde_json::json!({
        "ok": true,
        "url": format!("http://127.0.0.1:{port}/"),
        "port": port,
    }))
}

/// 停掉某个项目的预览服务（只从表里移除，线程自然退出由系统回收）
#[tauri::command]
pub fn dev_preview_stop(state: tauri::State<'_, PreviewServers>, project: String) -> AppResult<()> {
    state.0.lock().unwrap().remove(&project);
    Ok(())
}
