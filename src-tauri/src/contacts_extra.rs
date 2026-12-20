//! 联系人附加信息（手机号 / 微信号）+ 导出
//! 独立存储，不动 Friend 结构，避免迁移风险

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Extra {
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub wechat_id: String,
    /// 转化卡点：price_no_reply / need_think / delaying / no_response / budget
    #[serde(default)]
    pub stuck_reason: String,
}

pub struct ExtraStore(pub Mutex<HashMap<String, Extra>>);

fn file() -> std::path::PathBuf {
    crate::paths::app_data_dir().join("contacts_extra.json")
}

pub fn load_all() -> HashMap<String, Extra> {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save(m: &HashMap<String, Extra>) -> AppResult<()> {
    let dir = crate::paths::app_data_dir();
    std::fs::create_dir_all(&dir).ok();
    std::fs::write(file(), serde_json::to_string_pretty(m)?)?;
    Ok(())
}

#[tauri::command]
pub fn contact_extra_all(state: tauri::State<'_, ExtraStore>) -> AppResult<Value> {
    let m = state.0.lock().unwrap();
    Ok(serde_json::json!({ "ok": true, "map": *m }))
}

#[tauri::command]
pub fn contact_extra_set(
    state: tauri::State<'_, ExtraStore>,
    friend_id: String,
    phone: Option<String>,
    wechat_id: Option<String>,
    stuck_reason: Option<String>,
) -> AppResult<Value> {
    let mut m = state.0.lock().unwrap();
    let e = m.entry(friend_id.clone()).or_default();
    if let Some(p) = phone { e.phone = p.trim().to_string(); }
    if let Some(w) = wechat_id { e.wechat_id = w.trim().to_string(); }
    if let Some(r) = stuck_reason { e.stuck_reason = r.trim().to_string(); }
    if e.phone.is_empty() && e.wechat_id.is_empty() && e.stuck_reason.is_empty() {
        m.remove(&friend_id);
    }
    save(&m)?;
    Ok(serde_json::json!({ "ok": true }))
}

/// 导出全部联系人为 CSV（含电话/微信号/标签/阶段/备注）
#[tauri::command]
pub fn contacts_export_csv(
    greet: tauri::State<'_, crate::greet::GreetStore>,
    extra: tauri::State<'_, ExtraStore>,
    only_with_contact: Option<bool>,
) -> AppResult<Value> {
    let friends = greet.0.lock().unwrap().friends.clone();
    let extras = extra.0.lock().unwrap().clone();
    let only = only_with_contact.unwrap_or(false);

    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let dir = std::path::Path::new(&home).join("FengheWorkspace/outputs/导出");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::Message(format!("建目录失败: {e}")))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("联系人_{stamp}.csv"));

    let mut rows: Vec<String> = Vec::new();
    rows.push("姓名,尊称,手机号,微信号,标签,客户阶段,转化卡点,备注,上次问候".to_string());
    let stage_cn = |s: &str| -> &str {
        match s {
            "stranger" => "陌生", "known" => "认识", "trust" => "信任",
            "intent" => "意向", "deal" => "成交", "repurchase" => "复购",
            _ => "未诊断",
        }
    };
    let mut n = 0;
    for f in &friends {
        let e = extras.get(&f.id).cloned().unwrap_or_default();
        if only && e.phone.is_empty() && e.wechat_id.is_empty() { continue; }
        let esc = |x: &str| -> String {
            let t = x.replace('"', "\"\"");
            if t.contains(',') || t.contains('"') || t.contains('\n') {
                format!("\"{}\"", t.replace('\n', " "))
            } else { t }
        };
        let stuck_cn = match e.stuck_reason.as_str() {
            "price_no_reply" => "问价后没回", "need_think" => "说要考虑",
            "delaying" => "一直拖", "no_response" => "消息不回", "budget" => "预算不够",
            _ => "",
        };
        rows.push(format!(
            "{},{},{},{},{},{},{},{},{}",
            esc(&f.name),
            esc(&f.honorific),
            esc(&e.phone),
            esc(&e.wechat_id),
            esc(&f.tags.join("/")),
            stage_cn(&f.stage),
            stuck_cn,
            esc(&f.note),
            esc(f.last_greet_at.get(0..10).unwrap_or("")),
        ));
        n += 1;
    }
    // 加 BOM，Excel 打开不乱码
    let body = format!("\u{feff}{}", rows.join("\r\n"));
    std::fs::write(&path, body).map_err(|e| AppError::Message(format!("写文件失败: {e}")))?;

    Ok(serde_json::json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "dir": dir.to_string_lossy(),
        "count": n,
    }))
}

/// 从微信当前打开的联系人详情里读微信号/手机号（尽力而为）
#[tauri::command]
pub async fn contact_read_from_wechat(
    lock: tauri::State<'_, crate::wechat::WxLock>,
) -> AppResult<Value> {
    let a = lock.0.clone();
    let r = tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
        let probe = crate::wechat::run_bridge2(&a, "axprobe", serde_json::json!({ "kw": "" }), 20)?;
        let hits = probe.get("hits").and_then(|h| h.as_array()).cloned().unwrap_or_default();
        let mut phone = String::new();
        let mut wxid = String::new();
        for h in &hits {
            let t = h.get("title").and_then(|v| v.as_str())
                .or_else(|| h.get("value").and_then(|v| v.as_str()))
                .unwrap_or("");
            // 微信号: xxx
            if t.starts_with("微信号") {
                wxid = t.trim_start_matches("微信号").trim_start_matches([':', '：']).trim().to_string();
            }
            if t.starts_with("手机") || t.starts_with("电话") {
                phone = t.split([':', '：']).nth(1).unwrap_or("").trim().to_string();
            }
            // 直接是 11 位手机号
            if phone.is_empty() && t.len() == 11 && t.chars().all(|c| c.is_ascii_digit()) && t.starts_with('1') {
                phone = t.to_string();
            }
        }
        Ok(serde_json::json!({ "ok": true, "phone": phone, "wechatId": wxid }))
    })
    .await
    .map_err(|e| AppError::Message(format!("任务失败: {e}")))??;
    Ok(r)
}
