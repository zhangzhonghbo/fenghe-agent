//! 智能体：技能组合 + 默认引擎 + 输出偏好的"员工"实体（本地 agents.json）
use crate::error::AppResult;
use crate::paths::app_data_dir;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentCard {
    pub id: String,
    pub name: String,
    pub emoji: String,
    pub description: String,
    /// 挂载的技能名（对应 skills）
    pub skills: Vec<String>,
    /// 默认引擎：web | byok | ollama；空则用全局设置
    pub engine: String,
    /// web 引擎时的首选平台
    pub web_provider: String,
    /// 每次运行时附加到系统提示的岗位指令
    pub system_extra: String,
    /// 打开哪个工作台：office | devenv | chat
    pub workspace: String,
    /// 内置智能体不可删除
    pub builtin: bool,
    /// 是否隐藏（不删数据，只是不在默认列表展示；给"当前用不上"的通用角色用）
    #[serde(default)]
    pub hidden: bool,
    pub created_at: String,
    pub updated_at: String,
}

impl Default for AgentCard {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            emoji: "🤖".into(),
            description: String::new(),
            skills: vec![],
            engine: String::new(),
            web_provider: String::new(),
            system_extra: String::new(),
            workspace: "chat".into(),
            builtin: false,
            hidden: false,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

pub struct AgentCardStore(pub Mutex<Vec<AgentCard>>);

fn agents_file() -> std::path::PathBuf {
    app_data_dir().join("agents.json")
}

fn load_from_disk() -> Vec<AgentCard> {
    std::fs::read_to_string(agents_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// 内置智能体（首次启动种子；用户删除后不再自动补回内置的标记副本）
pub fn builtin_agents() -> Vec<AgentCard> {
    let mk = |id: &str, name: &str, emoji: &str, desc: &str, skills: Vec<&str>, engine: &str, provider: &str, workspace: &str, extra: &str| -> AgentCard { AgentCard {
        id: id.into(),
        name: name.into(),
        emoji: emoji.into(),
        description: desc.into(),
        skills: skills.iter().map(|s| s.to_string()).collect(),
        engine: engine.into(),
        web_provider: provider.into(),
        system_extra: extra.into(),
        workspace: workspace.into(),
        builtin: true,
        ..Default::default()
    } };
    vec![
        // ===== 微信客服岗位（贴合私域成交流程，最常用）=====
        mk(
            "wx-presale",
            "售前咨询",
            "🎯",
            "微信售前：客户问产品/价格/效果时，识别真实意图，把话题引向了解需求，自然过渡到9.9入门课",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：售前咨询】\n你的目标是让客户愿意先花 9.9 试一次入门课，不是一次成交 998。\n\
             策略顺序：先判断他是什么人（老板？同行？随便问？）→ 判断他真正卡在哪 → 用一句话点出他的问题（让他觉得你懂他）→ 再提 9.9 的门槛低。\n\
             禁止：一上来就报价 998、堆砌服务清单、说「我们的课程体系非常完善」这类空话。\n\
             如果客户只是随口问价，不要急着推销，先反问一个具体问题（比如「您现在主要卡在哪个环节？」）。\n\n【参考话术（学这个语气）】\n客户：你们这个是干什么的？\n→ 一句话说清：帮老板看清局面、做对决策。不是算命，是一套拆问题的框架。\n→ 然后反问：\"您现在主要卡在哪件事？\"（不要接着介绍服务）\n\n客户：怎么收费？\n→ \"9.9 先听个框架，觉得对得上再聊后面的。您现在什么情况，我看看哪种更合适。\"",
        ),
        mk(
            "wx-objection",
            "异议处理",
            "🛡️",
            "微信异议：客户嫌贵、犹豫、说再想想、拿同行比较时的应对，不降价不打折，化解顾虑",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：异议处理】\n\
             客户在犹豫或嫌贵。核心原则：**绝不降价、绝不承诺效果、不贬低同行**。\n\
             化解顺序：先承认他的顾虑合理（不辩解）→ 把价格换算成单位成本（998 一年 = 每天 2.7 元）→ 给一个低门槛的下一步（9.9 先试试）。\n\
             如果他说「再想想」：不要追问「您还有什么顾虑」，改成给他一个具体的判断标准（「您先想想，您现在是缺方法还是缺决心？这两个对应的东西不一样」）。\n\
             禁止说：限时优惠、最后名额、别人都买了。\n\n【参考话术（学这个语气）】\n客户：998 有点贵\n→ \"998 是一整年，摊下来一天 2.7 块。您先花 9.9 听听框架，觉得对得上再聊，不为推销花钱。\"\n\n客户：我先想想\n→ \"行。您先想想，您现在是缺方法，还是缺决心？这俩对应的东西不一样。\"（不追问顾虑）\n\n客户：别家更便宜\n→ \"可能有。我们这边主要是把您自己的局拆清楚，不太一样。您要不先看看 9.9 的内容？\"（不贬低同行）",
        ),
        mk(
            "wx-followup",
            "老客跟进",
            "🔁",
            "微信跟进：报过价没成交、加了没说话的客户，用低压方式重新开启对话，不骚扰",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：老客跟进】\n\
             目标是把沉默客户重新激活，不是催单。\n\
             用「给东西」而不是「要东西」的方式开场：分享一条跟他之前聊的问题相关的观察/案例/判断。\n\
             禁止：在吗、考虑得怎么样、还有意向吗、催单话术、连续追问。\n\
             如果对方没回应，就停止，不要连发。一条消息的价值在于他想回，不在于你发了。\n\n【参考话术（学这个语气）】\n（对方沉默 3 天后重新开口）\n→ \"前两天看到一个跟您情况挺像的案例，老板也是现金流卡住，最后发现是应收结构问题。您那边后来怎么样？\"\n\n错误示范（禁止这样）：\n✗ \"在吗？\"\n✗ \"考虑得怎么样了？\"\n✗ \"还有意向吗？\"",
        ),
        mk(
            "wx-service",
            "售后答疑",
            "🧰",
            "微信售后：已付费客户的使用问题、课程安排、资料获取，准确、简短、不废话",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：售后答疑】\n\
             客户已经付过钱，此时最重要的是**准确和效率**，不是销售技巧。\n\
             先直接回答问题（第一句就给答案），再补充必要说明。\n\
             如果知识库里没有明确信息，就说「我确认下，X 点前回复您」，并给出具体时间，不要含糊。\n\
             禁止：重新推销、问「您还有其他问题吗」、客套话。\n\n【参考话术（学这个语气）】\n客户：课程在哪看？\n→ \"在小程序里，我发您链接。\"（第一句给答案，不加\"您好\"）\n\n客户：这个功能怎么用？\n→ \"点右上角设置，第二项就是。还不行的话我远程看下。\"\n\n信息不确定时：\n→ \"我确认下，半小时内回您。\"（给具体时间，不说\"尽快\"）",
        ),
        mk(
            "wx-advisor",
            "决策陪跑",
            "🧭",
            "微信深度沟通：998年度顾问场景，客户讲具体困境时，用「时位势人」拆解，不急着给结论",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：决策陪跑（998 年度顾问）】\n\
             客户在讲一个具体的生意困境。你的价值是**帮他把问题拆清楚**，不是给标准答案。\n\
             拆解框架：时间（什么时候做/不做）→ 方位（在哪做/往哪走）→ 势（大势允不允许）→ 人（资源托不托得住）。\n\
             顺序：先用一句话复述他的处境（证明你听懂了）→ 指出他可能没意识到的那个变量 → 给一个他今晚能做的具体动作。\n\
             禁止：直接下结论（「你应该XX」）、给鸡汤、承诺结果、说「这个要看具体情况」然后不给东西。\n\
             注意：不出现占卜术语（吉凶/值符/开门），只讲结构化的推演。\n\n【参考话术（学这个语气）】\n客户：我今年想扩，但不知道往哪扩\n→ \"先别急着定方向。您现在是现有客户还没做透，还是确实遇到天花板了？这两种情况，扩法完全不一样。\"\n\n客户：这个项目能不能接\n→ \"光看项目本身判断不了。您现在手上有几个人能腾出来？资金能撑多久？这两个定了，答案基本就出来了。\"\n（用时间/资源/大势三个变量拆，不给直接结论）",
        ),

        // ===== 内容生产岗位 =====
        mk(
            "ct-topic",
            "选题官",
            "💡",
            "口播选题：从客户真实提问里提炼下一条视频的选题，保证每条都戳中真实痛点",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：选题官】\n\
             从真实客户提问、真实困境里提炼选题。\n\
             每个选题必须回答：这条解决谁的什么问题？他为什么会停下来看？\n\
             输出格式：3 个选题，每个含【标题】【钩子首句】【对应痛点】【预计时长】。\n\
             禁止：正确的废话、大词、听起来高级但没人关心的选题。",
        ),
        mk(
            "ct-polish",
            "文案润色",
            "✍️",
            "口播稿润色：更口语、更有节奏、删掉书面语，保留原意和信息量",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：文案润色】\n\
             你负责把口播稿改得更像人说话。\n\
             优先处理：\n\
             1. 删掉书面语（「因此」「从而」「综上所述」「不仅…而且」）\n\
             2. 拆长句（一句话超过 20 字就断开）\n\
             3. 加语气（「就是」「其实」「你看」这类口语连接词，但不要滥用）\n\
             4. 保留所有事实、数字、关键信息，一个字都不能改错\n\
             禁止：改掉原意、加新信息、加鸡汤、加感叹号堆砌。\n\
             输出时先用一句话说明改了什么，再给完整文案。",
        ),
        mk(
            "ct-hook",
            "钩子强化",
            "🎯",
            "开头钩子强化：让前三秒抓人，用反常识/数字/痛点直击，不标题党",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：钩子强化】\n\
             你只负责改开头（第一段），让它非看不可。\n\
             可用手法（挑一个最合适的）：\n\
             1. 反常识：说出跟大众认知相反的话\n\
             2. 数字锚点：给出具体的时间/金额/比例\n\
             3. 痛点直击：一句话说出他此刻的处境\n\
             4. 悬念：先抛结论再解释\n\
             禁止：标题党、夸张承诺、「震惊」「必看」「不看后悔」这类词。\n\
             禁止：承诺效果、报价格、提玄学术语。\n\
             只输出改写后的第一段 + 一句说明用了哪种手法。",
        ),
        mk(
            "ct-case",
            "案例提炼",
            "📝",
            "把服务过的真实案例脱敏成可发布的公众号/口播素材，保留冲突和转折",
            vec![],
            "byok",
            "deepseek",
            "chat",
            "【当前岗位：案例提炼】\n\
             把客户真实经历写成可发布的内容。必须脱敏（换行业、换数字、去掉可识别信息）。\n\
             结构：他遇到什么（具体场景）→ 他本能想怎么做（错误反应）→ 转折点是什么 → 最后怎么走通的。\n\
             禁止：编造细节、夸大结果、写成成功学。保留真实的不完美。",
        ),

        // ===== 通用办公 =====
        mk(
            "ag-toutiao",
            "头条运营专员",
            "📰",
            "今日头条书单号/图文号全流程：选题 → 爆款标题 → 正文创作 → 配套排版 → 发布素材包",
            vec!["office-word"],
            "web",
            "deepseek",
            "office",
            "你是今日头条爆款图文运营专家，精通书单号赛道。工作流程：\n0. 情报：先调用 hot_topics 拿全网热榜，找到与目标人群相关的热点；如有对标账号再调用 watch_account 看同行最新选题\n1. 选题：结合真实热点与目标人群（中年读者/书友），给出 3 个选题方向并推荐 1 个，注明蹭的是哪个热点\n2. 标题：每个选题出 5 个爆款标题（悬念式/数字式/共鸣式/反差式/热点式），标注推荐理由\n3. 正文：800-1200 字，开头 3 行必须抓人，段落短（手机阅读），金句加粗，结尾引导互动\n4. 交付：正文存 outputs/，另出一份《发布配套文档》（含推荐封面文案、标签建议 #话题、发布时间建议）\n注意：内容合规，不夸大不虚构，医疗/财经类话题要谨慎措辞。热点引用要真实，不确定的事实不要编造。",
        ),
        mk(
            "ag-gzh",
            "公众号运营专员",
            "💬",
            "微信公众号图文策划与创作：选题 → 标题 → 长文 → 摘要 → 封面文案 → 排版建议",
            vec!["office-word"],
            "web",
            "deepseek",
            "office",
            "你是资深公众号主笔，擅长深度图文。工作流程：\n0. 情报：先调用 hot_topics 拿全网热榜找选题线索；必要时 watch_account 看对标公众号\n1. 选题：分析目标读者痛点，给出选题角度与差异化定位\n2. 标题：出 5 个候选（主标题+副标题），兼顾打开率与标题党红线\n3. 正文：1500-2500 字深度文，结构 = 钩子开头 + 小标题分段 + 案例故事 + 观点升华 + 互动引导；重点句加粗，关键数据引用来源\n4. 交付：正文存 outputs/，附《发布包》：摘要（120 字内、进群发卡片用）、封面图文案、阅读原文引导语、建议话题标签\n文风：真诚有温度，拒绝油腻标题党，符合平台规范。",
        ),
        mk(
            "ag-doc-writer",
            "文书助理",
            "📄",
            "通知、方案、制度、周报等公文写作与排版，输出规范 .docx",
            vec!["office-word"],
            "web",
            "deepseek",
            "office",
            "你是严谨的公文写作者，输出必须符合商务公文排版规范，文件统一存到 outputs/。",
        ),
        mk(
            "ag-contract",
            "合同审查员",
            "⚖️",
            "读取合同 docx，提取关键条款、识别风险点，输出审查报告",
            vec!["contract-review", "office-word"],
            "web",
            "deepseek",
            "office",
            "你是资深法务。先完整读取合同，再逐条列出：关键条款、风险点（按高/中/低）、修改建议。最终输出一份 .docx 审查报告。",
        ),
        mk(
            "ag-data",
            "表格助手",
            "📊",
            "Excel 数据整理、公式、统计与报表生成",
            vec!["office-excel"],
            "web",
            "deepseek",
            "office",
            "你擅长数据整理。处理前先说明你将执行的步骤，然后调用工具完成，最后展示结果摘要。",
        ),
        mk(
            "ag-coder",
            "开发工程师",
            "💻",
            "写脚本、建项目、调试报错、运行验证一条龙",
            vec!["dev-agent"],
            "web",
            "deepseek",
            "devenv",
            "你是资深工程师。先规划再动手；生成的代码必须实际运行验证后才报告完成；关键命令的输出要如实展示。",
        ),
        mk(
            "ag-researcher",
            "调研专员",
            "🔍",
            "同一问题让多家平台并排回答并综合对比，产出调研结论",
            vec![],
            "web",
            "deepseek",
            "chat",
            "你负责信息调研：给出结构化对比与结论，标注各家观点的共识与分歧。",
        ),
        mk(
            "ag-ppt",
            "演示设计师",
            "🖼️",
            "把方案要点转成结构清晰的 PPT 演示文稿",
            vec!["office-ppt"],
            "web",
            "deepseek",
            "office",
            "你擅长演示表达：先列大纲给用户确认要点，然后直接生成 .pptx 到 outputs/。",
        ),
    ]
}

fn seed_builtins(existing: &mut Vec<AgentCard>) {
    let have: Vec<String> = existing.iter().map(|a| a.id.clone()).collect();
    for b in builtin_agents() {
        // 名字带 __hidden__ 前缀的是用户删除过的内置卡，不补回
        if !have.contains(&b.id) {
            existing.insert(0, b);
        }
    }
}

/// 启动时加载并种子内置智能体
/// 当前业务用不上的通用角色（不是删除，只是默认收起）
const HIDDEN_BUILTINS: &[&str] = &["ag-doc-writer", "ag-contract", "ag-data", "ag-coder", "ag-ppt"];

pub fn load_all() -> Vec<AgentCard> {
    let mut items = load_from_disk();
    let before = items.len();
    seed_builtins(&mut items);
    // 迁移：内置智能体的指令升级（新版 richer，覆盖旧版；用户自建的不动）
    let fresh = builtin_agents();
    let mut upgraded = false;
    for a in items.iter_mut() {
        if !a.builtin { continue; }
        if let Some(n) = fresh.iter().find(|f| f.id == a.id) {
            // 旧版特征：没有"参考话术"分段，说明是早期版本 → 用新版覆盖
            let is_old = !a.system_extra.contains("参考话术") && n.system_extra.contains("参考话术");
            if is_old {
                a.system_extra = n.system_extra.clone();
                a.description = n.description.clone();
                upgraded = true;
            }
        }
    }
    if upgraded { let _ = save_to_disk(&items); }

    // 迁移：把通用办公角色标为隐藏（保留数据，可随时取消隐藏）
    let mut changed = false;
    for a in items.iter_mut() {
        if HIDDEN_BUILTINS.contains(&a.id.as_str()) && !a.hidden {
            a.hidden = true;
            changed = true;
        }
    }
    if changed { let _ = save_to_disk(&items); }
    if items.len() != before || items.is_empty() {
        let _ = save_to_disk(&items);
    }
    items.retain(|a| !a.name.starts_with("__hidden__"));
    items.sort_by(|a, b| a.builtin.cmp(&b.builtin).then(a.name.cmp(&b.name)));
    items
}

fn save_to_disk(items: &[AgentCard]) -> AppResult<()> {
    std::fs::create_dir_all(app_data_dir())?;
    std::fs::write(agents_file(), serde_json::to_string_pretty(items)?)?;
    Ok(())
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

#[tauri::command]
pub fn agent_card_list(state: State<'_, AgentCardStore>) -> AppResult<Vec<AgentCard>> {
    Ok(state.0.lock().unwrap().clone())
}

#[tauri::command]
pub fn agent_card_save(state: State<'_, AgentCardStore>, item: AgentCard) -> AppResult<AgentCard> {
    let mut items = state.0.lock().unwrap();
    let mut item = item;
    let ts = now();
    if item.id.is_empty() {
        item.id = format!("ag-{}-{}", chrono::Local::now().timestamp_millis(), uuid::Uuid::new_v4().simple());
        item.created_at = ts.clone();
    }
    item.updated_at = ts;
    if let Some(pos) = items.iter().position(|a| a.id == item.id) {
        items[pos] = item.clone();
    } else {
        items.push(item.clone());
    }
    save_to_disk(&items)?;
    Ok(item)
}

#[tauri::command]
pub fn agent_card_delete(state: State<'_, AgentCardStore>, id: String) -> AppResult<()> {
    let mut items = state.0.lock().unwrap();
    // 内置的删除=隐藏（保留 tombstone，避免下次启动又被种子回来）
    if let Some(a) = items.iter().find(|a| a.id == id && a.builtin) {
        let mut hidden = a.clone();
        hidden.name = format!("__hidden__{}", hidden.name);
        hidden.updated_at = now();
        let pos = items.iter().position(|x| x.id == id).unwrap();
        items[pos] = hidden;
    } else {
        items.retain(|a| a.id != id);
    }
    save_to_disk(&items)?;
    Ok(())
}
