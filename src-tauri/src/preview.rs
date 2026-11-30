//! 预览服务：托管工作区文件的本地 HTTP 服务（127.0.0.1:19837）
/// 安全：仅本机回环 + 路径规范化锁死工作区根 + 只读 GET
use crate::error::AppResult;
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

const PREVIEW_PORT: u16 = 19837;

fn content_type_of(p: &Path) -> &'static str {
    match p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "md" | "markdown" => "text/html; charset=utf-8", // 服务端包壳渲染
        "css" => "text/css; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

/// 路径安全解析：URL 路径 → 工作区内绝对路径；越界返回 None

/// 从 HTTP 请求头解析 Range，返回 (start, end)（含端点）
/// 纯函数便于回归测试：支持 bytes=N-M / bytes=N- / 非法值返回 None
fn parse_range(req: &str, total: usize) -> Option<(usize, usize)> {
    if total == 0 { return None; }
    req.lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split("bytes=").nth(1))
        .and_then(|spec| {
            let spec = spec.split(',').next().unwrap_or("").trim();
            let mut it = spec.split('-');
            let s = it.next().unwrap_or("").trim();
            let e = it.next().unwrap_or("").trim();
            let start: usize = s.parse().ok()?;
            let end: usize = if e.is_empty() {
                total - 1
            } else {
                e.parse().ok()?
            };
            if start >= total || end < start { return None; }  // 修复 end<start panic
            Some((start, end.min(total - 1)))
        })
}

fn resolve_safe(root: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = urldecode(url_path);
    let rel = decoded.trim_start_matches('/');
    if rel.is_empty() {
        return None;
    }
    let full = root.join(rel);
    let canon_root = root.canonicalize().ok()?;
    let canon = full.canonicalize().ok()?;
    if canon.starts_with(&canon_root) && canon.is_file() {
        Some(canon)
    } else {
        None
    }
}

fn urldecode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() + 1 && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// markdown 极简转 HTML（标题/加粗/斜体/代码/列表/段落/链接）
pub fn md_to_html(md: &str) -> String {
    let mut out = String::from("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>body{font-family:-apple-system,'PingFang SC',sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.75;color:#1d2129}h1,h2,h3{line-height:1.4}pre{background:#f6f8fa;padding:14px;border-radius:8px;overflow:auto}code{background:#f6f8fa;padding:2px 5px;border-radius:4px}pre code{background:none;padding:0}blockquote{border-left:4px solid #ccc;margin:0;padding-left:16px;color:#555}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:6px 12px}</style></head><body>\n");
    let mut in_code = false;
    let mut in_list = false;
    for line in md.lines() {
        let t = line.trim();
        if t.starts_with("```") {
            if in_code {
                out.push_str("</code></pre>\n");
            } else {
                out.push_str("<pre><code>\n");
            }
            in_code = !in_code;
            continue;
        }
        if in_code {
            out.push_str(&line.replace('<', "&lt;").replace('>', "&gt;"));
            out.push('\n');
            continue;
        }
        if t.is_empty() {
            if in_list {
                out.push_str("</ul>\n");
                in_list = false;
            }
            continue;
        }
        if let Some(h) = t.strip_prefix("### ") {
            out.push_str(&format!("<h3>{}</h3>\n", inline_md(h)));
        } else if let Some(h) = t.strip_prefix("## ") {
            out.push_str(&format!("<h2>{}</h2>\n", inline_md(h)));
        } else if let Some(h) = t.strip_prefix("# ") {
            out.push_str(&format!("<h1>{}</h1>\n", inline_md(h)));
        } else if t == "---" {
            out.push_str("<hr>\n");
        } else if (t.starts_with("- ") || t.starts_with("* ")) && !in_list {
            out.push_str("<ul>\n");
            in_list = true;
            out.push_str(&format!("<li>{}</li>\n", inline_md(&t[2..])));
        } else if (t.starts_with("- ") || t.starts_with("* ")) && in_list {
            out.push_str(&format!("<li>{}</li>\n", inline_md(&t[2..])));
        } else {
            if in_list {
                out.push_str("</ul>\n");
                in_list = false;
            }
            out.push_str(&format!("<p>{}</p>\n", inline_md(t)));
        }
    }
    if in_code {
        out.push_str("</code></pre>\n");
    }
    if in_list {
        out.push_str("</ul>\n");
    }
    out.push_str("</body></html>");
    out
}

fn inline_md(s: &str) -> String {
    let mut r = s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    // 加粗
    while let Some(a) = r.find("**") {
        if let Some(rel) = r[a + 2..].find("**") {
            let b = a + 2 + rel;
            r = format!("{}<b>{}</b>{}", &r[..a], &r[a + 2..b], &r[b + 2..]);
        } else {
            break;
        }
    }
    // 行内代码
    while let Some(a) = r.find('`') {
        if let Some(rel) = r[a + 1..].find('`') {
            let b = a + 1 + rel;
            r = format!("{}<code>{}</code>{}", &r[..a], &r[a + 1..b], &r[b + 1..]);
        } else {
            break;
        }
    }
    r
}

/// 启动预览静态服务（应用启动时调用一次）
pub fn spawn_preview_server(root: PathBuf) {
    tauri::async_runtime::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let addr = format!("127.0.0.1:{PREVIEW_PORT}");
        let listener = match tokio::net::TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[preview] 绑定 {addr} 失败: {e}");
                return;
            }
        };
        eprintln!("[preview] 预览服务已启动 http://{addr}/");
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { continue };
            let root = root.clone();
            tauri::async_runtime::spawn(async move {
                let mut buf = [0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req.split_whitespace().nth(1).unwrap_or("/");
                let path_only = path.split('?').next().unwrap_or("/");
                // 目录列表
                if path_only == "/" || path_only == "/outputs/" {
                    let body = dir_listing_html(&root, path_only);
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                    let _ = sock.write_all(resp.as_bytes()).await;
                    return;
                }
                match resolve_safe(&root, path_only) {
                    Some(file) => {
                        let is_md = file.extension().and_then(|e| e.to_str()).map(|e| e == "md" || e == "markdown").unwrap_or(false);
                        let body = if is_md {
                            std::fs::read_to_string(&file).map(|t| md_to_html(&t)).unwrap_or_else(|_| "读取失败".into()).into_bytes()
                        } else {
                            std::fs::read(&file).unwrap_or_default()
                        };
                        let ct = content_type_of(&file);
                        let total = body.len();

                        // HTTP Range 支持：视频/音频 seek 必需（否则播放器无法跳到末尾）
                        let range_start = parse_range(&req, total);

                        if let Some((start, end)) = range_start {
                            let slice = &body[start..=end];
                            let head = format!(
                                "HTTP/1.1 206 Partial Content\r\nContent-Type: {ct}\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
                                slice.len()
                            );
                            let _ = sock.write_all(head.as_bytes()).await;
                            let _ = sock.write_all(slice).await;
                        } else {
                            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
                            let _ = sock.write_all(head.as_bytes()).await;
                            let _ = sock.write_all(&body).await;
                        }
                    }
                    None => {
                        let body = "<h1>404</h1><p>文件不存在于工作区</p>";
                        let resp = format!("HTTP/1.1 404 NOT FOUND\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                        let _ = sock.write_all(resp.as_bytes()).await;
                    }
                }
            });
        }
    });
}

/// 工作区文件浏览列表（html/md/图片）
fn dir_listing_html(root: &Path, sub: &str) -> String {
    let mut items = String::new();
    let dir = if sub == "/" { root.to_path_buf() } else { root.join(sub.trim_start_matches('/')) };
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut rows: Vec<(String, bool)> = Vec::new();
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let is_dir = e.path().is_dir();
            rows.push((name, is_dir));
        }
        rows.sort();
        for (name, is_dir) in rows {
            let href = format!("{}{}", sub.trim_end_matches('/'), if sub == "/" { "" } else { "/" });
            let _ = href;
            let prefix = if sub == "/" { String::new() } else { sub.trim_end_matches('/').to_string() + "/" };
            if is_dir {
                items.push_str(&format!("<li>📁 <a href=\"{}{}/\">{}</a></li>\n", prefix, name, name));
            } else {
                let viewable = [".html", ".htm", ".md", ".png", ".jpg", ".jpeg", ".svg", ".gif", ".webp", ".pdf", ".mp4", ".mp3"]
                    .iter()
                    .any(|ext| name.to_lowercase().ends_with(ext));
                if viewable {
                    items.push_str(&format!("<li>📄 <a href=\"{}{}\">{}</a></li>\n", prefix, name, name));
                } else {
                    items.push_str(&format!("<li>📄 {}</li>\n", name));
                }
            }
        }
    }
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>工作区预览</title><style>body{{font-family:-apple-system,'PingFang SC',sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.8}}a{{color:#0a7ea4}}</style></head><body><h2>🗂 工作区文件</h2><ul>{}</ul></body></html>",
        if items.is_empty() { "<li>（空——智能体生成文件后这里会出现）</li>".to_string() } else { items }
    )
}

const IGNORED: [&str; 6] = [".git", "node_modules", "__pycache__", ".venv", ".DS_Store", "kb-tmp"];

/// 递归工作区文件树（完整呈现，含所有子目录和扩展名）
#[tauri::command]
pub fn preview_tree(app: AppHandle) -> serde_json::Value {
    let root = crate::paths::workspace_root(None);
    let mut out: Vec<serde_json::Value> = Vec::new();
    fn walk(dir: &Path, root: &Path, out: &mut Vec<serde_json::Value>, depth: usize) {
        if depth > 6 {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| (e.path().is_file(), e.file_name().to_string_lossy().to_lowercase()));
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if IGNORED.contains(&name.as_str()) || name.starts_with('.') {
                continue;
            }
            let p = e.path();
            let is_dir = p.is_dir();
            let rel = p.strip_prefix(root).unwrap_or(&p).to_string_lossy().replace('\\', "/");
            let meta = e.metadata().ok();
            out.push(json!({
                "name": name,
                "relPath": rel,
                "isDir": is_dir,
                "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                "modified": meta.as_ref().and_then(|m| m.modified().ok()).map(|t| chrono::DateTime::<chrono::Local>::from(t).format("%m-%d %H:%M").to_string()).unwrap_or_default(),
            }));
            if is_dir {
                walk(&p, root, out, depth + 1);
            }
        }
    }
    walk(&root, &root, &mut out, 0);
    let _ = app;
    json!(out)
}

/// 源码读取（前端「源码」模式用）：返回工作区文件纯文本
#[tauri::command]
pub fn preview_read_raw(app: AppHandle, relPath: String) -> AppResult<String> {
    let root = crate::paths::workspace_root(None);
    let full = root.join(&relPath);
    let canon_root = root.canonicalize().map_err(|e| crate::error::AppError::Message(e.to_string()))?;
    let canon = full.canonicalize().map_err(|_| crate::error::AppError::Message("文件不存在".into()))?;
    if !canon.starts_with(&canon_root) || !canon.is_file() {
        return Err(crate::error::AppError::Message("路径不合法".into()));
    }
    let bytes = std::fs::read(&canon)?;
    // 二进制检测：含 NUL 或大量非 UTF8 → 拒绝
    if bytes.contains(&0) || bytes.len() > 2_000_000 {
        return Err(crate::error::AppError::Message("二进制或超大文件，请用 Finder 打开".into()));
    }
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

/// 前端取预览 base URL
#[tauri::command]
pub fn preview_base_url() -> String {
    format!("http://127.0.0.1:{PREVIEW_PORT}")
}

/// 工作区可预览文件清单（前端预览中心列表）
#[tauri::command]
pub fn preview_list(app: AppHandle) -> serde_json::Value {
    let root = crate::paths::workspace_root(None);
    let mut files: Vec<serde_json::Value> = Vec::new();
    let exts = ["html", "htm", "md", "markdown", "png", "jpg", "jpeg", "svg", "gif", "webp", "pdf"];
    // outputs/ 优先，其次根
    for dir in [root.join("outputs"), root.clone()] {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let p = e.path();
                if !p.is_file() {
                    continue;
                }
                let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
                if !exts.contains(&ext.as_str()) || name.starts_with('.') {
                    continue;
                }
                let rel = p.strip_prefix(std::path::Path::new(&root)).unwrap_or(&p).to_string_lossy().replace('\\', "/");
                files.push(json!({
                    "name": name,
                    "relPath": rel,
                    "size": std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                    "modified": e.metadata().ok().and_then(|m| m.modified().ok()).map(|t| chrono::DateTime::<chrono::Local>::from(t).format("%m-%d %H:%M").to_string()).unwrap_or_default(),
                }));
            }
        }
    }
    files.sort_by(|a, b| b["relPath"].as_str().unwrap_or("").cmp(a["relPath"].as_str().unwrap_or("")));
    json!(files)
}

#[cfg(test)]
mod range_tests {
    use super::parse_range;

    #[test]
    fn test_range_open_ended() {
        let req = "GET /v.mp4 HTTP/1.1\r\nRange: bytes=1000-\r\n";
        assert_eq!(parse_range(req, 5000), Some((1000, 4999)));
    }

    #[test]
    fn test_range_closed() {
        let req = "GET /v.mp4 HTTP/1.1\r\nRange: bytes=100-200\r\n";
        assert_eq!(parse_range(req, 5000), Some((100, 200)));
    }

    #[test]
    fn test_range_clamps_to_total() {
        let req = "Range: bytes=4900-999999";
        assert_eq!(parse_range(req, 5000), Some((4900, 4999)));
    }

    #[test]
    fn test_range_invalid_returns_none() {
        assert_eq!(parse_range("Range: bytes=abc-100", 5000), None);
        assert_eq!(parse_range("Range: bytes=100-50", 5000), None);   // end<start 不 panic
        assert_eq!(parse_range("Range: bytes=5000-", 5000), None);    // 越界
        assert_eq!(parse_range("GET / HTTP/1.1", 5000), None);        // 无 Range 头
    }

    #[test]
    fn test_range_empty_file() {
        assert_eq!(parse_range("Range: bytes=0-", 0), None);
    }
}
