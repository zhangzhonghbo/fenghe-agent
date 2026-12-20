//! 回复助手：把客户消息变成 3 个可选草稿
//!
//! 设计原则（重要，勿改）：
//! - **绝不自动发送**。本模块只生成文字，发送永远由人手动完成。
//! - **绝不接触微信进程**。输入来自用户复制/粘贴，输出复制到剪贴板。
//!   平台不读微信数据库、不注入、不模拟点击——这样才没有封号风险。

use crate::error::{AppError, AppResult};
use crate::kb::KbItem;
use crate::llm::{self, LlmMessage};
use crate::store::SettingsStore;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyCandidate {
    /// 风格：简洁 / 详细 / 安抚
    pub tone: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyDraft {
    pub id: String,
    /// 客户原话
    pub incoming: String,
    /// 时间
    pub at: String,
    pub candidates: Vec<ReplyCandidate>,
}

pub struct ReplyStore(pub Mutex<Vec<ReplyDraft>>);

impl Default for ReplyStore {
    fn default() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

/// 识别消息场景，用于选提示词侧重
fn detect_scene(msg: &str) -> &'static str {
    let m = msg;
    let has = |ws: &[&str]| ws.iter().any(|w| m.contains(w));
    if has(&["退款", "退货", "差评", "投诉", "生气", "骗", "垃圾", "太差", "失望", "怎么办啊"]) {
        "complaint"
    } else if has(&["多少钱", "价格", "报价", "优惠", "便宜", "贵", "折扣", "费用"]) {
        "price"
    } else if has(&["怎么用", "不会", "打不开", "报错", "故障", "坏了", "用不了"]) {
        "support"
    } else {
        "general"
    }
}

fn scene_hint(scene: &str) -> &'static str {
    match scene {
        "complaint" => {
            "客户有情绪。要**先接住情绪再谈事**，不要一上来解释和辩解。第一句必须是共情，不要用「理解您的心情」这种空话，要具体到他说的问题。"
        }
        "price" => {
            "客户在问价格。**绝不报底价、绝不承诺折扣**。给价值锚点，把话题引向「了解需求后给合适方案」，并邀请对方说清楚用途。"
        }
        "support" => {
            "客户遇到使用问题。要先确认**具体现象**（什么设备、什么操作、什么提示），再给 1 个最可能的排查动作，不要一次抛一堆步骤。"
        }
        _ => "正常咨询。判断他真正想要什么，先给一个明确的信息或下一步，不要空泛寒暄。",
    }
}

fn build_system_prompt(scene: &str, kb_block: &str) -> String {
    let kb_part = if kb_block.trim().is_empty() {
        "（暂时没有匹配的资料。这种情况一律不要编，按「我要确认一下」处理。）".to_string()
    } else {
        format!("【可以用的事实资料】\n{kb_block}\n\n以上是唯一可信的信息来源。")
    };

    format!(
        "你是一家公司的老板的私人回复助手。老板在微信上收到客户消息，你帮老板起草回复。\n\n\
         {kb_part}\n\n\
         【场景判断】{}\n\n\
         【硬性规则，违反即失败】\n\
         1. 只能使用资料里明确写到的信息。资料没写的，一律回答「我确认下，稍后回复您」这类，**绝不编造价格、时间、效果、案例**。\n\
         2. 不承诺效果、不保证结果、不透露底价、不贬低同行、不提法律和赔偿。\n\
         3. 写得像真人在微信上打字：短句、口语、可以没有标点收尾。\n\
         4. **禁止**使用：「首先/其次/最后」「综上所述」「感谢您的咨询」「很高兴为您服务」「如有疑问请随时联系」这类客服腔。\n\
         5. **禁止**出现「AI」「机器人」「智能助手」「自动回复」等字样。\n\
         6. **禁止**分点、编号、markdown、加粗。就是一段纯口语。\n\
         7. 不要用「亲」「您」堆砌，正常称呼即可。\n\n\
         【输出格式，严格照此，三条缺一不可】\n\
         【简洁】\n（20-40 字，直接给结论或下一步）\n\
         【详细】\n（60-100 字，给理由 + 具体下一步）\n\
         【安抚】\n（先共情再给方案，适合对方有情绪时）",
        scene_hint(scene)
    )
}

/// 供其它模块复用的公开解析入口
/// 通用解析：按调用方给出的标签列表切分（问候用「应景/承接/关心」）
pub fn parse_titled_pub(raw: &str, tones: &[&str]) -> Vec<ReplyCandidate> {
    parse_titled(raw, tones)
}

fn parse_titled(raw: &str, tones: &[&str]) -> Vec<ReplyCandidate> {
    let mut marks: Vec<(usize, usize, &str)> = Vec::new();
    for tone in tones {
        let marker = format!("【{}】", tone);
        let mut from = 0;
        while let Some(p) = raw[from..].find(&marker) {
            let abs = from + p;
            marks.push((abs, abs + marker.len(), tone));
            from = abs + marker.len();
        }
    }
    if marks.is_empty() {
        // 模型没按标签输出 → 整段当第一条，绝不把多条合并成一条
        let t = raw.trim();
        if !t.is_empty() {
            return vec![ReplyCandidate {
                tone: tones.first().copied().unwrap_or("问候").to_string(),
                text: t.to_string(),
            }];
        }
        return Vec::new();
    }
    marks.sort_by_key(|m| m.0);
    let mut out: Vec<ReplyCandidate> = Vec::new();
    for (i, (_s, e, tone)) in marks.iter().enumerate() {
        let end = marks.get(i + 1).map(|m| m.0).unwrap_or(raw.len());
        let text = raw[*e..end]
            .trim()
            .trim_matches(|c: char| c == '\n' || c == '\r' || c == ' ' || c == '"' || c == '「' || c == '」')
            .to_string();
        if !text.is_empty() {
            out.push(ReplyCandidate { tone: tone.to_string(), text });
        }
    }
    out.sort_by_key(|c| tones.iter().position(|t| *t == c.tone).unwrap_or(99));
    out
}

pub fn parse_candidates_pub(raw: &str) -> Vec<ReplyCandidate> {
    parse_candidates(raw)
}

/// 解析模型输出中的三段
fn parse_candidates(raw: &str) -> Vec<ReplyCandidate> {
    let tones = ["简洁", "详细", "安抚"];
    let mut out = Vec::new();
    let mut rest = raw.to_string();

    for (i, tone) in tones.iter().enumerate() {
        let marker = format!("【{tone}】");
        let Some(pos) = rest.find(&marker) else { continue };
        let after = &rest[pos + marker.len()..];
        // 下个标记或结尾
        let end = tones
            .iter()
            .skip(i + 1)
            .filter_map(|t| after.find(&format!("【{t}】")))
            .min()
            .unwrap_or(after.len());
        let text = after[..end].trim().to_string();
        if !text.is_empty() {
            out.push(ReplyCandidate { tone: tone.to_string(), text });
        }
        rest = after.to_string();
    }

    // 模型没按格式输出 → 整段当「详细」
    if out.is_empty() {
        let t = raw.trim();
        if !t.is_empty() {
            out.push(ReplyCandidate { tone: "详细".into(), text: t.to_string() });
        }
    }
    out
}

/// 生成 3 条候选回复（不发送，只返回文字）
#[tauri::command]
pub async fn reply_assist_generate(
    settings_state: State<'_, SettingsStore>,
    kb_state: State<'_, crate::kb::KbStore>,
    incoming: String,
    extra_context: Option<String>,
) -> AppResult<ReplyDraft> {
    let msg = incoming.trim().to_string();
    if msg.is_empty() {
        return Err(AppError::Message("请先粘贴客户的消息".into()));
    }
    if msg.chars().count() > 4000 {
        return Err(AppError::Message("消息太长了，请只粘贴要回复的那一段".into()));
    }

    // 知识库检索（复用现有 RAG）
    let query = if let Some(extra) = &extra_context {
        format!("{msg}\n{extra}")
    } else {
        msg.clone()
    };
    let items: Vec<KbItem> = kb_state.0.lock().unwrap().clone();
    let kb_block = crate::kb::build_context_block(&items, &query, 1400);

    let scene = detect_scene(&msg);
    let system = build_system_prompt(scene, &kb_block);

    let user_content = match &extra_context {
        Some(extra) if !extra.trim().is_empty() => {
            format!("客户消息：\n{msg}\n\n补充背景：\n{extra}")
        }
        _ => format!("客户消息：\n{msg}"),
    };

    let settings = settings_state.0.lock().unwrap().clone();
    let outcome = llm::complete(
        &settings,
        &[
            LlmMessage::system(system),
            LlmMessage::user(user_content),
        ],
        None,
    )
    .await?;

    let candidates = parse_candidates(&outcome.content);
    if candidates.is_empty() {
        return Err(AppError::Message(
            "模型没有返回可用内容，请重试；若反复失败请检查「设置 · 模型」是否配置正确。".into(),
        ));
    }

    Ok(ReplyDraft {
        id: format!("rd-{}", chrono::Local::now().timestamp_millis()),
        incoming: msg,
        at: now(),
        candidates,
    })
}

/// 保存草稿到历史（由前端在用户确认后调用）
#[tauri::command]
pub fn reply_assist_save(store: State<'_, ReplyStore>, draft: ReplyDraft) -> AppResult<Vec<ReplyDraft>> {
    let mut list = store.0.lock().unwrap();
    list.retain(|d| d.id != draft.id);
    list.insert(0, draft);
    list.truncate(30);
    Ok(list.clone())
}

#[tauri::command]
pub fn reply_assist_history(store: State<'_, ReplyStore>) -> AppResult<Vec<ReplyDraft>> {
    Ok(store.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn reply_assist_clear(store: State<'_, ReplyStore>) -> AppResult<()> {
    store.0.lock().unwrap().clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_detect_scene_complaint() {
        assert_eq!(detect_scene("你们这个太差了，我要退款"), "complaint");
    }

    #[test]
    fn test_detect_scene_price() {
        assert_eq!(detect_scene("请问你们这个多少钱一个月"), "price");
    }

    #[test]
    fn test_detect_scene_support() {
        assert_eq!(detect_scene("我这边打不开，一直报错"), "support");
    }

    #[test]
    fn test_detect_scene_general() {
        assert_eq!(detect_scene("你好，想了解一下你们的服务"), "general");
    }

    #[test]
    fn test_parse_all_three() {
        let raw = "【简洁】\n好的，我确认下。\n【详细】\n这个我需要查一下库存，稍后给您准信。\n【安抚】\n抱歉让您久等了，我马上帮您处理。";
        let c = parse_candidates(raw);
        assert_eq!(c.len(), 3);
        assert_eq!(c[0].tone, "简洁");
        assert!(c[1].text.contains("库存"));
        assert_eq!(c[2].tone, "安抚");
    }

    #[test]
    fn test_parse_missing_tone() {
        let raw = "【简洁】\n好的。\n【安抚】\n抱歉抱歉。";
        let c = parse_candidates(raw);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].tone, "简洁");
        assert_eq!(c[1].tone, "安抚");
    }

    #[test]
    fn test_parse_no_markers_fallback() {
        let c = parse_candidates("好的，我帮您看看。");
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].tone, "详细");
    }

    #[test]
    fn test_parse_empty() {
        assert!(parse_candidates("   ").is_empty());
    }
}

#[cfg(test)]
mod titled_tests {
    use super::*;

    #[test]
    fn test_parse_titled_three_sections() {
        let raw = "【应景】\n李姐，降温了注意保暖\n【承接】\n新店谈得咋样\n【关心】\n餐饮忙，别太累";
        let got = parse_titled(raw, &["应景", "承接", "关心"]);
        assert_eq!(got.len(), 3, "必须切成 3 条");
        assert_eq!(got[0].tone, "应景");
        assert_eq!(got[0].text, "李姐，降温了注意保暖");
        assert_eq!(got[1].tone, "承接");
        assert_eq!(got[1].text, "新店谈得咋样");
        assert_eq!(got[2].tone, "关心");
    }

    #[test]
    fn test_parse_titled_partial() {
        let raw = "【应景】\n李姐，降温了";
        let got = parse_titled(raw, &["应景", "承接", "关心"]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].tone, "应景");
    }

    #[test]
    fn test_parse_titled_no_markers_falls_back() {
        let raw = "李姐，降温了注意保暖";
        let got = parse_titled(raw, &["应景", "承接", "关心"]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].text, "李姐，降温了注意保暖");
    }
}
