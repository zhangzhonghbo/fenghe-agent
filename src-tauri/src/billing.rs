use serde_json::{json, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::store::SettingsStore;
use crate::types::PlanInfo;

fn builtin_plans() -> Vec<PlanInfo> {
    vec![
        PlanInfo { id: "trial".into(), name: "体验版".into(), price: 0.0, days: 7, description: "7 天全功能体验，适合初次评估".into() },
        PlanInfo { id: "month".into(), name: "月度版".into(), price: 39.0, days: 30, description: "单人全功能，含办公套件与网页中继".into() },
        PlanInfo { id: "quarter".into(), name: "季度版".into(), price: 99.0, days: 90, description: "相当于 ¥33/月，适合高频办公用户".into() },
        PlanInfo { id: "year".into(), name: "年度版".into(), price: 299.0, days: 365, description: "相当于 ¥24.9/月，长期使用最划算".into() },
    ]
}

fn base_url(state: &State<'_, SettingsStore>) -> String {
    state.0.lock().unwrap().server_base_url.trim().trim_end_matches('/').to_string()
}

async fn api_post(base: &str, path: &str, token: Option<&str>, body: Value) -> AppResult<Value> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?;
    let mut req = client.post(format!("{base}{path}")).json(&body);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        return Err(AppError::Message(format!("服务端返回 {}", resp.status())));
    }
    Ok(resp.json::<Value>().await.unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn list_plans(state: State<'_, SettingsStore>) -> AppResult<Vec<PlanInfo>> {
    let base = base_url(&state);
    if !base.is_empty() {
        if let Ok(v) = api_post(&base, "/api/payment/plans", None, json!({})).await {
            let arr = v.get("data").cloned().or_else(|| v.get("plans").cloned()).unwrap_or(v);
            if let Ok(plans) = serde_json::from_value::<Vec<PlanInfo>>(arr) {
                if !plans.is_empty() {
                    return Ok(plans);
                }
            }
        }
    }
    Ok(builtin_plans())
}

#[tauri::command]
pub async fn create_order(state: State<'_, SettingsStore>, plan_id: String) -> AppResult<Value> {
    let base = base_url(&state);
    if !base.is_empty() {
        if let Ok(v) = api_post(&base, "/api/payment/order", None, json!({ "planId": plan_id })).await {
            return Ok(v);
        }
    }
    // 未配置服务端时返回本地占位订单，便于界面联调
    Ok(json!({
        "orderNo": format!("FH{}", chrono::Local::now().format("%Y%m%d%H%M%S")),
        "planId": plan_id,
        "amount": 0,
        "localOnly": true,
        "qrSvg": String::new(),
        "message": "尚未配置服务端地址，当前为本地占位订单。请在设置中填写自建服务端后重新下单。"
    }))
}

#[tauri::command]
pub async fn check_order(state: State<'_, SettingsStore>, order_no: String) -> AppResult<Value> {
    if order_no.trim().is_empty() {
        return Err(AppError::Message("订单号不能为空".into()));
    }
    let base = base_url(&state);
    if !base.is_empty() {
        if let Ok(v) = api_post(&base, "/api/payment/order/status", None, json!({ "orderNo": order_no })).await {
            return Ok(v);
        }
    }
    Ok(json!({ "orderNo": order_no, "status": "local_pending", "localOnly": true }))
}
