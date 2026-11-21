//! 商业版授权：激活码 HMAC 验签 + 试用期 + 每日对话软限制
use chrono::Datelike;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::paths;

/// 激活码签名密钥（与 tools/keygen.py 的 SECRET 一致；发布前可换）
pub const LICENSE_SECRET: &str = "22579e0c2867553fb41e8d0475e1f27e89e2419c2f25f11d";

const TRIAL_DAYS: u64 = 30;
const TRIAL_DAILY_LIMIT: u32 = 10;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LicenseState {
    /// 已激活的码（原样保存用于校验）
    pub license_key: String,
    /// plan: month | quarter | year
    pub plan_id: String,
    /// 到期日 YYYY-MM-DD
    pub expiry: String,
    /// 激活时间
    pub activated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AccountState {
    /// 当前登录手机号
    pub phone: String,
    /// 注册时间
    pub registered_at: String,
    /// PBKDF2 盐（hex）
    pub salt: String,
    /// PBKDF2 哈希（hex, 10万轮）
    pub hash: String,
}

fn license_file() -> std::path::PathBuf {
    paths::app_data_dir().join("license.json")
}
fn account_file() -> std::path::PathBuf {
    paths::app_data_dir().join("account.json")
}
fn usage_file() -> std::path::PathBuf {
    paths::app_data_dir().join("usage.json")
}

fn load_json<T: for<'de> Deserialize<'de> + Default>(p: &std::path::Path) -> T {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}
fn save_json<T: Serialize>(p: &std::path::Path, v: &T) {
    let _ = std::fs::create_dir_all(p.parent().unwrap());
    let _ = std::fs::write(p, serde_json::to_vec_pretty(v).unwrap_or_default());
}

/// 今日用量：{ date: "YYYY-MM-DD", turns: n, firstSeen: date }
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageState {
    pub date: String,
    pub turns: u32,
    pub first_seen: String,
}

/// —— 激活码编解码（与 tools/keygen.py 对齐）——
/// 码体：Base32( plan(1B) + expiry_days_u16(BE) ) + HMAC-SHA256 前 5 字节 → 8+5=13B → 分组
fn b32_encode(data: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut out = String::new();
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for &b in data {
        buf = (buf << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((buf >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out
}

fn b32_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for c in s.to_uppercase().replace('-', "").chars() {
        let v = match c {
            'A'..='H' => c as u8 - b'A',
            'J'..='N' => c as u8 - b'J' + 8,
            'P'..='Z' => c as u8 - b'P' + 13,
            '2'..='9' => c as u8 - b'2' + 24,
            _ => return None,
        };
        buf = (buf << 5) | v as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    // 极简 HMAC（块 64）
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let ipad: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let mut inner = Sha256::new();
    inner.update(&ipad);
    inner.update(data);
    let ih = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(&opad);
    outer.update(ih);
    outer.finalize().into()
}

/// epoch 天数：1970-01-01 起第几天
fn epoch_day(date: &str) -> Option<i64> {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok().map(|d| d.num_days_from_ce() as i64 - 719163)
}
fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// 验证激活码：返回 (plan_id, expiry)
pub fn verify_key(key: &str) -> Result<(String, String), String> {
    let mut clean: String = key.trim().to_uppercase().replace('-', "");
    if let Some(stripped) = clean.strip_prefix("FH") {
        clean = stripped.to_string();
    }
    let raw = b32_decode(&clean).ok_or("激活码格式不对")?;
    if raw.len() != 13 {
        return Err("激活码长度不对".into());
    }
    let (body, sig) = raw.split_at(8);
    let expect = &hmac_sha256(LICENSE_SECRET.as_bytes(), body)[..5];
    if sig != expect {
        return Err("激活码无效（签名不符）".into());
    }
    let plan_ids = ["trial", "month", "quarter", "year"];
    let plan = plan_ids.get(body[0] as usize).copied().ok_or("套餐类型无效")?;
    let days = u16::from_be_bytes([body[2], body[3]]) as i64;
    let expiry_ce = days + 719163;
    let expiry = chrono::NaiveDate::from_num_days_from_ce_opt(expiry_ce as i32).ok_or("到期日无效")?.format("%Y-%m-%d").to_string();
    if let Some(exp) = epoch_day(&expiry) {
        let td = epoch_day(&today()).unwrap_or(0);
        if exp < td {
            return Err("激活码已过期".into());
        }
    }
    Ok((plan.to_string(), expiry))
}

/// 账号注册（本地 PBKDF2；若配置了服务端则转发）
#[tauri::command]
pub async fn auth_register(state: State<'_, crate::store::SettingsStore>, phone: String, password: String) -> AppResult<Value> {
    if !is_valid_phone(&phone) {
        return Err(AppError::Message("手机号格式不对（中国大陆 11 位）".into()));
    }
    if password.len() < 6 {
        return Err(AppError::Message("密码至少 6 位".into()));
    }
    // 服务端转发（预留）
    let base = state.0.lock().unwrap().server_base_url.trim().trim_end_matches('/').to_string();
    if !base.is_empty() {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build()?;
        if let Ok(resp) = client.post(format!("{base}/api/auth/register")).json(&json!({ "phone": phone, "password": password })).send().await {
            let status = resp.status();
            if status.is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    return Ok(v);
                }
            }
            // 服务端拒绝则返回错误（404=接口未部署，回落本地）
            if status.as_u16() != 404 {
                return Err(AppError::Message(format!("服务端注册失败 ({status})")));
            }
        }
    }
    // 本地注册
    let mut acc: AccountState = load_json(&account_file());
    if !acc.phone.is_empty() && acc.phone == phone {
        return Err(AppError::Message("该手机号已注册，请直接登录".into()));
    }
    // 允许多账号：追加存储（简化：单文件存 JSON 数组）
    let _ = acc;
    register_local(&phone, &password)
}

fn is_valid_phone(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() == 11 && b[0] == b'1' && (b[1] as char).is_ascii_digit() && b[1] != b'0' && b[1] != b'1' && b[1] != b'2'
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AccountStoreFile {
    users: Vec<AccountState>,
}

fn register_local(phone: &str, password: &str) -> AppResult<Value> {
    let p = account_file();
    let mut store: AccountStoreFile = load_json(&p);
    if store.users.iter().any(|u| u.phone == phone) {
        return Err(AppError::Message("该手机号已注册，请直接登录".into()));
    }
    let salt: [u8; 16] = rand_bytes();
    let hash = pbkdf2_sha256(password.as_bytes(), &salt, 100_000);
    let acc = AccountState {
        phone: phone.into(),
        registered_at: chrono::Local::now().to_rfc3339(),
        salt: hex(&salt),
        hash,
    };
    store.users.push(acc);
    save_json(&p, &store);
    // 直接登录
    let mut cur: AccountState = AccountState { phone: phone.into(), ..Default::default() };
    cur.salt = String::new();
    save_json(&paths::app_data_dir().join("account_current.json"), &cur);
    Ok(json!({ "ok": true, "phone": phone }))
}

fn rand_bytes() -> [u8; 16] {
    use std::time::{SystemTime, UNIX_EPOCH};
    let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let mut out = [0u8; 16];
    for (i, b) in out.iter_mut().enumerate() {
        *b = ((t >> (i * 8)) & 0xFF) as u8;
    }
    // 混合进程随机
    let pid = std::process::id() as u128;
    for (i, b) in out.iter_mut().enumerate() {
        *b ^= ((pid >> (i * 8)) & 0xFF) as u8;
    }
    out
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn pbkdf2_sha256(password: &[u8], salt: &[u8], rounds: u32) -> String {
    // 简化 PBKDF2（单块，F(c) = U1..U2 c XOR）—— 自实现足够本地场景
    let mut u = {
        let mut h = Sha256::new();
        h.update(password);
        h.update(salt);
        h.update((1u32).to_be_bytes());
        h.finalize()
    };
    let mut acc = u;
    for i in 2..=rounds {
        let mut h = Sha256::new();
        h.update(&u);
        u = h.finalize();
        for (a, b) in acc.iter_mut().zip(u.iter()) {
            *a ^= b;
        }
        let _ = i;
    }
    hex(&acc)
}

/// 登录
#[tauri::command]
pub async fn auth_login(state: State<'_, crate::store::SettingsStore>, phone: String, password: String) -> AppResult<Value> {
    let base = state.0.lock().unwrap().server_base_url.trim().trim_end_matches('/').to_string();
    if !base.is_empty() {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build()?;
        if let Ok(resp) = client.post(format!("{base}/api/auth/login")).json(&json!({ "phone": phone, "password": password })).send().await {
            let status = resp.status();
            if status.is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    return Ok(v);
                }
            }
            if status.as_u16() != 404 {
                return Err(AppError::Message(format!("服务端登录失败 ({status})")));
            }
        }
    }
    let p = account_file();
    let store: AccountStoreFile = load_json(&p);
    let user = store.users.iter().find(|u| u.phone == phone).ok_or_else(|| AppError::Message("账号不存在，请先注册".into()))?;
    let salt: Vec<u8> = (0..user.salt.len()).step_by(2).map(|i| u8::from_str_radix(&user.salt[i..i + 2], 16).unwrap_or(0)).collect();
    let hash = pbkdf2_sha256(password.as_bytes(), &salt, 100_000);
    if hash != user.hash {
        return Err(AppError::Message("密码不对".into()));
    }
    save_json(&paths::app_data_dir().join("account_current.json"), &user);
    Ok(json!({ "ok": true, "phone": phone }))
}

/// 当前账号
#[tauri::command]
pub fn auth_current() -> Value {
    let cur: AccountState = load_json(&paths::app_data_dir().join("account_current.json"));
    json!({ "phone": cur.phone, "registeredAt": cur.registered_at })
}

/// 退出登录
#[tauri::command]
pub fn auth_logout() -> AppResult<()> {
    let _ = std::fs::remove_file(paths::app_data_dir().join("account_current.json"));
    Ok(())
}

/// 激活码校验并激活
#[tauri::command]
pub fn license_activate(key: String) -> AppResult<Value> {
    let (plan, expiry) = verify_key(&key).map_err(AppError::Message)?;
    let st = LicenseState {
        license_key: key.trim().to_uppercase(),
        plan_id: plan,
        expiry,
        activated_at: chrono::Local::now().to_rfc3339(),
    };
    save_json(&license_file(), &st);
    Ok(json!({ "ok": true, "planId": st.plan_id, "expiry": st.expiry }))
}

/// 授权状态（试用/激活/剩余天数/今日用量）
#[tauri::command]
pub fn license_status() -> Value {
    let lic: LicenseState = load_json(&license_file());
    let usage: UsageState = load_json(&usage_file());
    let td = epoch_day(&today()).unwrap_or(0);
    let first = epoch_day(&usage.first_seen).unwrap_or(td);
    let trial_used = (td - first).max(0) as u64;
    let trial_left = TRIAL_DAYS.saturating_sub(trial_used as u64);
    let activated = !lic.license_key.is_empty() && epoch_day(&lic.expiry).unwrap_or(0) >= td;
    let daily_left = if activated { u32::MAX } else if usage.date == today() { TRIAL_DAILY_LIMIT.saturating_sub(usage.turns) } else { TRIAL_DAILY_LIMIT };
    json!({
        "activated": activated,
        "planId": lic.plan_id,
        "expiry": lic.expiry,
        "trialDays": TRIAL_DAYS,
        "trialLeft": trial_left,
        "dailyLimit": TRIAL_DAILY_LIMIT,
        "turnsToday": if usage.date == today() { usage.turns } else { 0 },
        "turnsLeftToday": daily_left.min(u32::MAX - 1),
    })
}

/// 对话前调用：试用到期且超限则拒绝；否则计数 +1
pub fn consume_turn() -> Result<(), String> {
    let lic: LicenseState = load_json(&license_file());
    let td = epoch_day(&today()).unwrap_or(0);
    let activated = !lic.license_key.is_empty() && epoch_day(&lic.expiry).unwrap_or(0) >= td;
    if activated {
        return Ok(());
    }
    let p = usage_file();
    let mut usage: UsageState = load_json(&p);
    if usage.first_seen.is_empty() {
        usage.first_seen = today();
    }
    if usage.date != today() {
        usage.date = today();
        usage.turns = 0;
    }
    // 试用期内不限
    let first = epoch_day(&usage.first_seen).unwrap_or(td);
    if (td - first) < TRIAL_DAYS as i64 {
        usage.turns += 1;
        save_json(&p, &usage);
        return Ok(());
    }
    if usage.turns >= TRIAL_DAILY_LIMIT {
        return Err(format!("今日 {TRIAL_DAILY_LIMIT} 次对话额度已用完——激活商业版解除限制（设置 → 关于 → 激活）"));
    }
    usage.turns += 1;
    save_json(&p, &usage);
    Ok(())
}

/// 全局计数互斥
pub struct UsageLock(pub Mutex<()>);

/// 发码工具（隐藏入口用）：仅当输入管理密钥正确时生成激活码
#[tauri::command]
pub fn license_keygen(admin_secret: String, plan_idx: u8, expiry: String) -> AppResult<String> {
    // 管理密钥 = LICENSE_SECRET 的 SHA256 前 8 hex
    // 管理密钥校验：优先 admin_key.json（PBKDF2 自定义密码），否则回退内置 SHA256 前缀
    let admin_file = paths::app_data_dir().join("admin_key.json");
    let ok = if admin_file.exists() {
        #[derive(Deserialize, Default)]
        struct AdminKey {
            salt: String,
            hash: String,
        }
        let ak: AdminKey = serde_json::from_slice(&std::fs::read(&admin_file).unwrap_or_default()).unwrap_or_default();
        let salt: Vec<u8> = (0..ak.salt.len()).step_by(2).filter_map(|i| u8::from_str_radix(&ak.salt[i..i + 2], 16).ok()).collect();
        !ak.hash.is_empty() && pbkdf2_sha256(admin_secret.as_bytes(), &salt, 100_000) == ak.hash
    } else {
        admin_secret == hex(&Sha256::digest(LICENSE_SECRET.as_bytes()))[..8]
    };
    if !ok {
        return Err(AppError::Message("管理密钥不对".into()));
    }
    let plan_ids = ["trial", "month", "quarter", "year"];
    let plan = plan_ids.get(plan_idx as usize).ok_or_else(|| AppError::Message("套餐序号 0-3".into()))?;
    let days = epoch_day(&expiry).ok_or_else(|| AppError::Message("到期日格式 YYYY-MM-DD".into()))? as u16;
    let mut body = [0u8; 8];
    body[0] = plan_idx;
    body[1] = 0;
    body[2..4].copy_from_slice(&days.to_be_bytes());
    let sig = &hmac_sha256(LICENSE_SECRET.as_bytes(), &body)[..5];
    let mut raw = [0u8; 13];
    raw[..8].copy_from_slice(&body);
    raw[8..].copy_from_slice(sig);
    let enc = b32_encode(&raw);
    let grouped: Vec<String> = enc.chars().collect::<Vec<_>>().chunks(5).map(|c| c.iter().collect()).collect();
    Ok(format!("FH-{}", grouped.join("-")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bad_key_rejected() {
        assert!(verify_key("FH-AAAA-AAAA-AAAA-AAAA-A").is_err());
        assert!(verify_key("FH-XXXX").is_err());
    }

    #[test]
    fn test_phone_validation() {
        assert!(is_valid_phone("13812345678"));
        assert!(!is_valid_phone("12345678901"));
        assert!(!is_valid_phone("1381234567"));
    }

    #[test]
    fn test_pbkdf2_deterministic() {
        let h1 = pbkdf2_sha256(b"abc123", b"saltsalt", 1000);
        let h2 = pbkdf2_sha256(b"abc123", b"saltsalt", 1000);
        let h3 = pbkdf2_sha256(b"abc124", b"saltsalt", 1000);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);
    }
}
