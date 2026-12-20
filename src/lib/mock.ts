/**
 * 浏览器预览用的模拟层。
 *
 * 当页面不在 Tauri 容器中运行（例如直接用 Vite 打开做视觉验收）时，
 * 所有 invoke 都会被这里拦截并返回合理的演示数据，便于评审 UI 与交互。
 * 在真实桌面应用中（存在 window.__TAURI_INTERNALS__）本文件完全不生效。
 */

export const IN_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

const now = () => new Date().toISOString();
const uid = (p: string) => `${p}-${Math.random().toString(36).slice(2, 9)}`;

const DEMO_ROOT = "~/FengheWorkspace";

const SKILLS = [
  {
    name: "office-word",
    displayName: "Word 文档处理",
    version: "1.0.0",
    description: "Word 文档专业处理与排版生成：双向读取解析合同/公文，提取条款与表格；输出符合商务公文排版规范的 .docx。",
    keywords: ["word", "docx", "文档", "合同", "公文", "排版"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/office-word/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 技能定位\n为企业经营与日常办公提供专业、严谨的 Word 文档处理能力。\n",
  },
  {
    name: "office-excel",
    displayName: "Excel 台账分析",
    version: "1.0.0",
    description: "Excel 表格数据分析与格式化生成：读取 xlsx/xls/csv，清洗提取与统计汇总，导出带深色表头的 .xlsx。",
    keywords: ["excel", "xlsx", "表格", "台账", "报表"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/office-excel/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 技能定位\n面向经营分析与数据整理场景。\n",
  },
  {
    name: "office-ppt",
    displayName: "PPT 演示文稿",
    version: "1.0.0",
    description: "PPT 演示文稿提炼与排版生成：将商业企划、工作总结、汇报方案生成 16:9 专业演示文稿。",
    keywords: ["ppt", "pptx", "演示", "汇报"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/office-ppt/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 技能定位\n把长文档或业务思路提炼为结构清晰的演示文稿。\n",
  },
  {
    name: "office-pdf",
    displayName: "PDF 解析提炼",
    version: "1.0.0",
    description: "PDF 文档高保真读取、解析与提炼：逐页提取合同条款、行业研报与公文，支持归纳摘要与导出整理。",
    keywords: ["pdf", "研报", "条款", "摘要"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/office-pdf/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 技能定位\n处理合同、研报、公文等 PDF 长文档。\n",
  },
  {
    name: "contract-review",
    displayName: "合同智能审查",
    version: "1.0.0",
    description: "商务与法律合同智能审查：逐条排查合规与风险，输出高/中/低风险清单及「原条款 vs 建议修改」对照表。",
    keywords: ["合同", "审查", "合规", "风险", "法务"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/contract-review/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 审查框架\n1. 主体与效力\n2. 权利义务\n3. 违约与救济\n",
  },
  {
    name: "mindmap",
    displayName: "思维导图 / 流程图",
    version: "1.0.0",
    description: "将业务方案、会议纪要、SOP 或系统架构拆解为 Mermaid mindmap 与 flowchart。",
    keywords: ["思维导图", "流程图", "mermaid", "架构"],
    category: "office",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/mindmap/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 适用场景\n把知识密度高的方案整理为可渲染的结构图。\n",
  },
  {
    name: "brain-topic-architect",
    displayName: "商业诊断与选题立项",
    version: "1.0.0",
    description: "面向内容与商业方向的诊断助手：分析赛道、受众与竞品，给出选题矩阵、差异化定位与立项方案。",
    keywords: ["选题", "定位", "竞品", "商业", "立项"],
    category: "analysis",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/brain-topic-architect/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 诊断框架\n1. 赛道扫描\n2. 受众画像\n3. 竞品拆解\n",
  },
  {
    name: "dev-agent",
    displayName: "开发工程 Agent",
    version: "1.0.0",
    description: "全栈与工程化开发助手：脚手架搭建、环境配置、自动化脚本、排错调试，覆盖 Python/Node/前端/Rust。",
    keywords: ["开发", "脚手架", "debug", "报错", "接口"],
    category: "dev",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/dev-agent/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 工程准则\n1. 新建项目先 scaffold\n2. 修改文件先 read\n3. 修复后必须验证\n",
  },
  {
    name: "skill-creator",
    displayName: "技能创造与导入",
    version: "1.0.0",
    description: "把对话中的最佳 SOP 封装为可复用 SKILL.md，也支持从 GitHub / HTTP URL 或本地路径导入外部技能。",
    keywords: ["创建技能", "导入技能", "封装技能", "skill"],
    category: "general",
    source: "workspace",
    path: `${DEMO_ROOT}/skills/skill-creator/SKILL.md`,
    isBuiltin: true,
    promptContent: "## 创建技能\n1. 提炼 SOP\n2. 调用 create_skill\n3. 校验名称与关键词\n",
  },
];

const SETTINGS = {
  serverBaseUrl: "https://api.fenghe.ai",
  workspaceDir: DEMO_ROOT,
  theme: "light",
  language: "zh-CN",
  autoApproveLowRisk: true,
  llm: {
    mode: "byok",
    byokEndpoint: "https://api.deepseek.com/v1",
    byokApiKey: "sk-demo-********************",
    byokModel: "deepseek-chat",
    ollamaEndpoint: "http://127.0.0.1:11434",
    ollamaModel: "qwen2.5:14b",
    temperature: 0.4,
    deepseekApiKey: "",
    mimoApiKey: "",
    doubaoApiKey: "",
  },
  relay: { minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 },
};

const PATHS = {
  appDataDir: "~/Library/Application Support/com.fenghe.desktop",
  workspaceRoot: DEMO_ROOT,
  outputsDir: `${DEMO_ROOT}/outputs`,
  devProjectsDir: `${DEMO_ROOT}/dev_projects`,
  skillsDir: `${DEMO_ROOT}/skills`,
  logsDir: "~/Library/Application Support/com.fenghe.desktop/logs",
  os: "macos",
  arch: "aarch64",
  deviceId: "fh-8c41d2e9a7b34f60-20251117",
  deviceName: "meinvjiejie",
  version: "1.0.0",
};

const SESSION = {
  token: "local-demo",
  accountId: "local-demo",
  deviceId: PATHS.deviceId,
  deviceName: PATHS.deviceName,
  expiresAt: Date.now() + 86400000 * 365,
  profile: {
    id: "local-demo",
    phone: "本地模式",
    name: "风合用户",
    avatar: "",
    plan: "本地版",
    serviceStartAt: "2025-11-17",
    serviceEndAt: null,
    isExpired: false,
  },
};

const MESSAGES = [
  {
    id: "m1",
    role: "user",
    content: "把这份季度经营数据整理成一份可以汇报的文档，并给出三条经营建议。",
    createdAt: now(),
  },
  {
    id: "m2",
    role: "assistant",
    content: `## 结论先行

本季度营收 **425 万**，环比 **+18.3%**，新客贡献 62%；但客户集中度偏高，Top1 客户占比 24%，存在续约风险。

### 关键动作

| 动作 | 负责 | 时间 |
| --- | --- | --- |
| 华东渠道加密 | 销售 | 10 月 |
| 续费自动化上线 | 运营 | 11 月 |
| Top 客户专项拜访 | 客户成功 | 本周 |

### 三条建议

1. **分散集中度**：把 Top1 客户占比从 24% 压到 15% 以内，新增 3 家中型客户即可对冲。
2. **把续费率变成过程指标**：上线续费自动化，按「到期前 60/30/7 天」三段触达。
3. **渠道 ROI 复核**：华东新增渠道单客成本比存量高 34%，先用 8 周小规模验证再放量。

> 已生成 \`outputs/季度经营分析.docx\`（含表格与排版），可直接用于汇报。`,
    reasoning:
      "需要先读取 Excel 汇总数据，统计环比与集中度；再按「结论—动作—建议」结构组织；最后调用 office_tool 生成 docx。",
    toolCalls: [
      {
        id: "t1",
        name: "office_tool",
        arguments: { action: "read-excel", input: "outputs/2025Q3经营数据.xlsx" },
        status: "done",
        resultSummary: '{"ok":true,"kind":"excel","sheets":{"Sheet1":{"rowCount":4}}}',
        durationMs: 412,
      },
      {
        id: "t2",
        name: "office_tool",
        arguments: { action: "write-word", input: "outputs/.tmp.md", output: "outputs/季度经营分析.docx", title: "季度经营分析" },
        status: "done",
        resultSummary: '{"ok":true,"output":"/Users/meinvjiejie/FengheWorkspace/outputs/季度经营分析.docx","bytes":24188}',
        durationMs: 869,
      },
    ],
    createdAt: now(),
  },
];

const STORE: Record<string, unknown> = {
  get_about: {
    name: "风合智能体平台",
    version: "1.0.0",
    identifier: "com.fenghe.desktop",
    protocol: "fenghe://",
    description: "多端个人 AI 提问·办公·开发一体化智能体平台",
    serverBaseUrl: "https://api.fenghe.ai",
    credits: "风合智能体平台 · Fenghe Agent Platform",
    year: 2025,
    links: [
      { label: "官网", url: "https://fenghe.ai" },
      { label: "使用文档", url: "https://fenghe.ai/docs" },
    ],
  },
  load_settings: SETTINGS,
  get_app_paths: PATHS,
  get_session: SESSION,
  load_app_state_file: { sessions: [], activeSessionId: "", model: "deepseek-chat" },
  list_skills: SKILLS,
  get_agent_workspace_info: {
    root: DEMO_ROOT,
    outputsDir: `${DEMO_ROOT}/outputs`,
    devProjectsDir: `${DEMO_ROOT}/dev_projects`,
    skillsDir: `${DEMO_ROOT}/skills`,
    skillCount: SKILLS.length,
    exists: true,
  },
  list_workspace_files: [
    { name: "outputs", path: `${DEMO_ROOT}/outputs`, isDir: true, sizeBytes: 0, modifiedAt: "2025-11-17 21:42" },
    { name: "dev_projects", path: `${DEMO_ROOT}/dev_projects`, isDir: true, sizeBytes: 0, modifiedAt: "2025-11-17 20:11" },
    { name: "skills", path: `${DEMO_ROOT}/skills`, isDir: true, sizeBytes: 0, modifiedAt: "2025-11-17 19:03" },
    { name: "季度经营分析.docx", path: `${DEMO_ROOT}/outputs/季度经营分析.docx`, isDir: false, sizeBytes: 24188, modifiedAt: "2025-11-17 21:40" },
    { name: "2025Q3经营数据.xlsx", path: `${DEMO_ROOT}/outputs/2025Q3经营数据.xlsx`, isDir: false, sizeBytes: 41022, modifiedAt: "2025-11-17 21:12" },
    { name: "合同审查意见书.docx", path: `${DEMO_ROOT}/outputs/合同审查意见书.docx`, isDir: false, sizeBytes: 31044, modifiedAt: "2025-11-16 18:20" },
    { name: "README.md", path: `${DEMO_ROOT}/README.md`, isDir: false, sizeBytes: 1284, modifiedAt: "2025-11-15 09:31" },
  ],
  read_workspace_file: `# 风合工作区

这个目录由风合智能体平台管理。

- outputs/      生成的文档与报告
- dev_projects/ 开发脚手架项目
- skills/       技能库（SKILL.md）
`,
  inspect_env: {
    tools: [
      { name: "uv", displayName: "uv", description: "", installed: true, version: "uv 0.5.11", path: "/Users/meinvjiejie/.cargo/bin/uv" },
      { name: "python", displayName: "Python 3", description: "", installed: true, version: "Python 3.12.7", path: "/opt/homebrew/bin/python3" },
      { name: "node", displayName: "Node.js", description: "", installed: true, version: "v24.22.3", path: "/usr/local/bin/node" },
      { name: "npm", displayName: "npm", description: "", installed: true, version: "11.12.1", path: "/usr/local/bin/npm" },
      { name: "git", displayName: "Git", description: "", installed: true, version: "git version 2.47.1", path: "/usr/bin/git" },
      { name: "cargo", displayName: "Rust cargo", description: "", installed: true, version: "cargo 1.99.0", path: "/Users/meinvjiejie/.cargo/bin/cargo" },
      { name: "ffmpeg", displayName: "FFmpeg", description: "", installed: false, version: "", path: "" },
    ],
    platform: "macos-aarch64",
    toolsReady: true,
    uvInstalled: true,
  },
  list_dev_projects: [
    { name: "report-service", path: `${DEMO_ROOT}/dev_projects/report-service`, createdAt: "2025-11-17 20:11", kind: "fastapi", envReady: true },
    { name: "landing-page", path: `${DEMO_ROOT}/dev_projects/landing-page`, createdAt: "2025-11-16 15:02", kind: "web", envReady: false },
  ],
  list_dev_processes: [
    { pid: 48213, projectName: "report-service", command: ".venv/bin/python main.py", startedAt: "2025-11-17 20:14:02", status: "running" },
  ],
  get_extension_status: {
    connected: true,
    wsUrl: "ws://127.0.0.1:19836",
    extensionVersion: "1.0.0",
    tabs: [
      { tabId: 9931, provider: "deepseek", title: "DeepSeek - 探索未至之境", url: "https://chat.deepseek.com/", active: true, ready: true, supportsStreaming: true },
      { tabId: 9932, provider: "doubao", title: "豆包 - 你的 AI 助手", url: "https://www.doubao.com/chat/", active: false, ready: true, supportsStreaming: true },
    ],
    rateStatuses: [
      { provider: "deepseek", queueLength: 0, cooldownMs: 0, recentCount: 3, maxRpm: 12 },
      { provider: "doubao", queueLength: 1, cooldownMs: 1200, recentCount: 5, maxRpm: 12 },
    ],
    rateLimit: { minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 },
    providers: [
      { id: "deepseek", name: "DeepSeek", url: "https://chat.deepseek.com/", supportsStreaming: true, accentColor: "#4D6BFE" },
      { id: "doubao", name: "豆包", url: "https://www.doubao.com/chat/", supportsStreaming: true, accentColor: "#0066FF" },
      { id: "qianwen", name: "千问", url: "https://www.qianwen.com/", supportsStreaming: true, accentColor: "#635BFF" },
      { id: "yuanbao", name: "腾讯元宝", url: "https://yuanbao.tencent.com/", supportsStreaming: false, accentColor: "#00A870" },
    ],
    lastHelloAt: "2025-11-17 21:38:14",
  },
  get_relay_rate_limit: { minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 },
  remote_get_status: {
    configured: true,
    bound: true,
    connected: true,
    accountId: "fh-remote-2291",
    boundAt: "2025-11-10 14:22:31",
    expiresAt: "2025-12-10 14:22:31",
    qrSvg: "",
    lastError: "",
  },
  remote_get_remote_config: { agentRole: "personal", agentName: "风合工作台", serverDomain: "api.fenghe.ai", enabled: true },
  check_chrome_environment: {
    chromeInstalled: true,
    chromePath: "/Applications/Google Chrome.app",
    extensionDetected: true,
    extensionBundlePath: "/Applications/风合智能体平台.app/Contents/Resources/extension",
    extensionExists: true,
    downloadUrl: "https://www.google.com/chrome/",
    hint: "首次使用请在 Chrome 中打开 chrome://extensions，开启开发者模式并「加载已解压的扩展程序」，选择上面的扩展目录。",
  },
  test_llm_connection: { ok: true, latencyMs: 412, message: "连接成功：可用", model: "deepseek-chat" },
  office_check_env: {
    ok: true,
    data: {
      ok: true,
      components: { "python-docx": true, openpyxl: true, "python-pptx": true, pypdf: true },
      installed: [],
      failed: [],
    },
    raw: "",
  },
  list_plans: [
    { id: "trial", name: "体验版", price: 0, days: 7, description: "7 天全功能体验" },
    { id: "month", name: "月度版", price: 39, days: 30, description: "单人全功能" },
    { id: "quarter", name: "季度版", price: 99, days: 90, description: "相当于 ¥33/月" },
    { id: "year", name: "年度版", price: 299, days: 365, description: "相当于 ¥24.9/月" },
  ],
};

export const DEMO_CHAT_MESSAGES = MESSAGES;

let mockSessions: unknown[] = [];

// ---------- 微信客服演示数据（浏览器预览用）----------
const DEMO_CHATS = {
  ok: true,
  chats: [
    { name: "王总 · 律所", preview: "你们这个一年多少钱？", pinned: true, muted: false, unread: "2" },
    { name: "李姐 · 餐饮连锁", preview: "太贵了吧，别家便宜一半", pinned: false, muted: false, unread: "1" },
    { name: "陈工 · 制造", preview: "我先跟合伙人商量下", pinned: false, muted: false, unread: "" },
    { name: "张总 · 贸易", preview: "你们这个是不是算命的那种", pinned: false, muted: true, unread: "" },
    { name: "刘总 · 建材", preview: "下周有空聊聊吗", pinned: false, muted: false, unread: "" },
    { name: "赵律师 · 律所", preview: "合同我看了", pinned: false, muted: false, unread: "" },
    { name: "孙经理 · 物流", preview: "报价单发你了", pinned: false, muted: false, unread: "" },
    { name: "周总 · 教育", preview: "再考虑考虑", pinned: false, muted: false, unread: "" },
    { name: "吴会计 · 财务", preview: "这个月报表出来了", pinned: false, muted: false, unread: "" },
    { name: "郑总 · 房产", preview: "你们做过我们这个行业吗", pinned: false, muted: false, unread: "" },
  ],
};

const DEMO_CURRENT = {
  ok: true,
  chatTitle: "王总 · 律所",
  messages: [
    { kind: "in", text: "在吗" },
    { kind: "in", text: "想问下你们这个具体做什么的，我们律所现在抖音也在做，但没啥效果" },
    { kind: "out", text: "在的。我们主要帮老板把局面看清楚，再决定往哪使劲——不讲课，就拆你眼前这件事。" },
    { kind: "in", text: "你们这个一年多少钱？" },
  ],
};

const DEMO_SUGGEST = {
  chatTitle: "王总 · 律所",
  lastMessage: "你们这个一年多少钱？",
  context: "客户在问价格，同时透露了「抖音做了没效果」这个真实痛点",
  candidates: [
    { tone: "直接", text: "看用量。你先说下现在一个月投多少，我算个准数给你。" },
    { tone: "共情", text: "价格先放放。你说抖音做了没效果——大部分律所卡的不是内容，是没人接住咨询。这个先解决，再谈钱。" },
    { tone: "简短", text: "单次 98，年度 998。你更想先解决一件具体的事，还是系统理一遍？" },
  ],
};

const DEMO_OBJECTIONS = {
  ok: true,
  objections: [
    { id: "ob-1", question: "太贵了吧，别家便宜一半", answer: "别家便宜，是因为只给你一份报告。我这边是你踩坑前能打电话问的人。", category: "价格", hits: 12 },
    { id: "ob-2", question: "你们这个是不是算命的那种", answer: "不是。我们不谈吉凶，只拆你眼前这盘棋怎么走。", category: "信任", hits: 8 },
    { id: "ob-3", question: "我再想想", answer: "行。想的时候先想一个问题：现在最卡的是哪一步？想清楚再来，我一样给你拆。", category: "时机", hits: 5 },
  ],
};

export function mockInvoke<T>(cmd: string, args?: Record<string, unknown>): T {
  switch (cmd) {
    // ===== 微信客服 =====
    case "app_platform":
      return { os: "macos", arch: "arm64", canReadWeChat: true } as T;
    case "wx_contacts_extract_all":
      return { ok: true, count: 8, contacts: ["程峰","城郊小院@李响","程汽车荣威","承泰+刚武酒","诚信税务","陈语【华企联合会主席】","崔泽娜｜童年一课","大陈通州开店"] } as T;
    case "wx_contacts":
    case "wx_contacts_scroll":
      return { ok: true, contacts: [{ name: "程峰" }] } as T;
    case "wx_open_contacts":
      return { ok: true } as T;
    case "friend_classify":
      return { ok: true, items: [
        { name: "程峰", category: "朋友", industry: "", honorific: "", relation: "friend", note: "普通姓名，推测为朋友" },
        { name: "城郊小院@李响", category: "服务商", industry: "餐饮住宿", honorific: "李总", relation: "formal", note: "场所联系人" },
        { name: "程汽车荣威", category: "服务商", industry: "汽车销售", honorific: "", relation: "friend", note: "汽车经销商" },
        { name: "承泰+刚武酒", category: "客户", industry: "酒类代理", honorific: "", relation: "formal", note: "酒类合作商" },
        { name: "诚信税务", category: "服务商", industry: "财税咨询", honorific: "", relation: "formal", note: "代理记账" },
        { name: "陈语【华企联合会主席】", category: "同行", industry: "企业协会", honorific: "陈主席", relation: "formal", note: "商会主席" },
        { name: "崔泽娜｜童年一课", category: "服务商", industry: "教育培训", honorific: "崔老师", relation: "female", note: "教育机构老师" },
        { name: "大陈通州开店", category: "客户", industry: "门店经营", honorific: "大陈", relation: "peer", note: "通州开店" },
      ] } as T;
    case "video_watch_start":
      return { ok: true, message: "已在后台排队，队列空时自动生成并通知你" } as T;
    case "moments_publish":
      return { ok: true, published: true, message: "已发到朋友圈" } as T;
    case "moments_prepare":
      return { ok: true, opened: true, copied: true, imagePath: "", message: "朋友圈已打开，文案已复制" } as T;
    case "video_generate":
      return { ok: true, url: "", path: "/tmp/短视频/示例.mp4", sizeMb: 2.3 } as T;
    case "assistant_ask":
      return { ok: true, answer: "先看今天有没有该问候的人，再挑一个群发条有价值的消息。" } as T;
    case "image_save":
      return { ok: true, path: "/tmp/朋友圈配图/示例.png", dir: "/tmp/朋友圈配图" } as T;
    case "reveal_file":
      return undefined as T;
    case "image_generate":
      return { ok: true, url: "", dataUrl: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#f0ede6"/><text x="200" y="150" text-anchor="middle" fill="#b07d4f" font-size="16">示例配图</text></svg>') } as T;
    case "wx_send_to":
      return { ok: true, chatTitle: "李姐" } as T;
    case "convert_infer_stuck":
      return { ok: true, checked: 10, updated: 7, skipped: 3 } as T;
    case "contact_extra_all":
      return { ok: true, map: { "fr-1": { phone: "", wechatId: "", stuckReason: "need_think" } } } as T;
    case "contact_extra_set":
      return { ok: true } as T;
    case "contacts_export_csv":
      return { ok: true, path: "/tmp/联系人.csv", dir: "/tmp", count: 12 } as T;
    case "contact_read_from_wechat":
      return { ok: true, phone: "", wechatId: "" } as T;
    case "group_members":
      return { ok: true, chatTitle: "北京律所交流群", totalMembers: 128, partial: true,
        members: ["东哥","紫气东来.","王禧睿-健康管理","郝小慧","鸿雁","点石成金"] } as T;
    case "group_analyze":
      return { ok: true, chatTitle: "北京律所交流群 (128)", messageCount: 42, suggestedPost: "刚看到有人问抖音没效果。多数律所卡的不是内容，是没人接住咨询。先把私信回复时效拉起来，比多发十条管用。", opportunities: [
        { quote: "我们做了半年抖音，一个咨询都没来", why: "明确痛点+有预算", reply: "半年没咨询不正常。你们私信一般多久回？", strength: 5 },
        { quote: "现在获客成本太高了", why: "成本焦虑", reply: "渠道投流现在都贵。你们主要走哪条线？", strength: 3 },
      ] } as T;
    case "group_post":
      return { ok: true, chatTitle: "北京律所交流群", message: "已发到群里" } as T;
    case "moments_plan":
      return { ok: true, items: [
        { date: "12-20", type: "干货", title: "账上没钱先看三处", text: "账上没钱，先别急着借钱。先看三处：扩张节奏、应收账龄、资源布局。多数时候钱不是没有，是卡住了。", image: "清晨的办公室，一杯冒热气的茶放在账本旁，窗外刚亮" },
        { date: "12-21", type: "生活", title: "冬至", text: "冬至。今天不聊生意，包饺子去。" },
        { date: "12-22", type: "案例", title: "一个餐饮老板", text: "上个月有个做餐饮的老板，三家店两家亏。他以为是选址问题，聊完发现是人效。砍掉两个岗位，第二个月就回正了。" },
      ] } as T;
    case "daily_plan":
      return { ok: true, totalDue: 4, acquire: [], convert: [
        { kind: "convert", friendId: "f2", name: "王总 · 律所", honorific: "王总", tag: "客户", reason: "问过3次价格", daysSince: 3 },
      ], follow: [
        { kind: "follow", friendId: "f1", name: "李姐 · 餐饮连锁", honorific: "李姐", tag: "客户", reason: "22 天没联系", daysSince: 22 },
        { kind: "follow", friendId: "f3", name: "尹東亮", honorific: "東亮", tag: "朋友", reason: "还没联系过", daysSince: -1 },
      ] } as T;
    case "friend_diagnose":
      return { ok: true, updated: 3, items: [] } as T;
    case "friend_set_stage":
      return { ok: true } as T;
    case "friend_import_raw":
      return { ok: true, added: 8, total: 8 } as T;
    case "friend_import_classified":
      return { ok: true, added: 8, updated: 0, total: 8 } as T;
    case "greet_send":
      return { ok: true, chatTitle: "李姐 · 餐饮连锁", message: "已发送给「李姐 · 餐饮连锁」" } as T;
    case "today_event":
      return { ok: true, today: "2026-12-20", events: [{ name: "冬至", kind: "term", date: "12-21", daysAway: 1 }] } as T;
    case "greet_pending":
      return { ok: true, totalDue: 4, promptedToday: false, weekCount: 1, weeklyMax: 3, pending: [
        { id: "f1", name: "李姐 · 餐饮连锁", honorific: "李姐", note: "餐饮连锁，上次说在开店", daysSince: 22, neverGreeted: false },
        { id: "f2", name: "王总 · 律所", honorific: "王总", note: "律所，抖音没效果", daysSince: 15, neverGreeted: false },
        { id: "f3", name: "尹東亮", honorific: "東亮", note: "", daysSince: -1, neverGreeted: true },
      ] } as T;
    case "friend_list":
      return { ok: true, config: { enabled: true, time: "09:00", intervalDays: 7, dailyMax: 3, weeklyMax: 3 }, friends: [
        { id: "f1", name: "李姐 · 餐饮连锁", honorific: "李姐", tags: ["朋友"], note: "餐饮连锁", lastGreetAt: "2026-11-28T09:10:00+08:00", enabled: true, toneGroup: "female" },
        { id: "f2", name: "王总 · 律所", honorific: "王总", tags: ["朋友"], note: "律所", lastGreetAt: "2026-12-05T09:10:00+08:00", enabled: true },
        { id: "f3", name: "尹東亮", honorific: "東亮", tags: ["朋友"], note: "", lastGreetAt: "", enabled: true },
      ] } as T;
    case "friend_save":
    case "friend_delete":
    case "friend_import":
    case "greet_config_save":
    case "greet_mark":
      return { ok: true } as T;
    case "greet_suggest":
      return { ok: true, honorific: "李姐", candidates: [
        { tone: "应景", text: "李姐，今儿降温了，店里暖气够不够" },
        { tone: "承接", text: "李姐，上回说要开新店，谈得咋样了" },
        { tone: "关心", text: "李姐，年底餐饮最忙，你那边人手还撑得住不" },
      ] } as T;
    case "wx_suggest_one":
      return { ok: true, tone: "简洁", text: "这个真没固定价，得看具体情况。你先说说你们啥情况？", mode: "human" } as T;
    case "wx_chats_scroll":
      return { ok: true, chats: [
        { name: "钱总 · 咨询", preview: "好的", time: "上周", pinned: false, muted: false, unread: "" },
        { name: "冯总 · 餐饮", preview: "想再聊聊", time: "上周", pinned: false, muted: false, unread: "" },
        { name: "蒋总 · 电商", preview: "收到", time: "上周", pinned: false, muted: false, unread: "" },
      ] } as T;
    case "wx_history":
      return { ok: true, total: 2, items: [
        { id: "h1", chatTitle: "王总 · 律所", text: "看用量。你先说下现在一个月投多少，我算个准数给你。", tone: "简洁", at: new Date().toISOString() },
        { id: "h2", chatTitle: "李姐 · 餐饮连锁", text: "价格先不急。你那边现在最卡的是哪块？", tone: "安抚", at: new Date(Date.now()-3600000).toISOString() },
      ] } as T;
    case "wx_history_clear":
    case "wx_history_delete":
      return { ok: true, total: 0 } as T;
    case "wx_suggest_text":
      return {
        chatTitle: "粘贴的对话",
        lastMessage: "你们这个一年多少钱？",
        context: "对方：你们这个一年多少钱？",
        candidates: [
          { tone: "简洁", text: "看用量。你先说下现在一个月投多少，我算个准数给你。" },
          { tone: "详细", text: "分两档：单次 98，年度 998。你先说说现在最卡的是哪件事，我判断哪个更合适，不用急着定。" },
          { tone: "安抚", text: "价格先不着急。你先说说现在的处境，我看看能不能帮上忙，帮不上也不会硬推你。" },
        ],
      } as T;
    case "wx_status":
      return { ok: true, trusted: true, wechatRunning: true, chatOpen: true, chatTitle: "王总 · 律所" } as T;
    case "wx_current":
      return DEMO_CURRENT as T;
    case "wx_chats":
      return DEMO_CHATS as T;
    case "wx_select":
      return { ok: true } as T;
    case "wx_send":
      return { ok: true } as T;
    case "wx_suggest":
      return DEMO_SUGGEST as T;
    case "wx_auto_status":
      return { running: false, sentToday: 0, lastError: null } as T;
    case "wx_auto_config":
      return { whitelist: [], intervalSecs: 30, dailyLimit: 50, delayMinSecs: 5, delayMaxSecs: 20, dryRun: true } as T;
    case "wx_auto_start":
    case "wx_auto_stop":
    case "wx_auto_config_save":
      return { ok: true } as T;
    case "objection_list":
      return DEMO_OBJECTIONS.objections as T;
    case "objection_save":
      return DEMO_OBJECTIONS.objections as T;
    case "objection_delete":
      return DEMO_OBJECTIONS.objections as T;
    // ===== 原有演示数据 =====
    case "auth_login_local":
      return SESSION as T;
    case "save_settings":
      Object.assign(SETTINGS, args?.settings ?? {});
      return SETTINGS as T;
    case "save_app_state_file":
      return undefined as T;
    case "get_session":
      return SESSION as T;
    case "clear_session":
      return undefined as T;
    case "list_workspace_files": {
      if (args?.subpath) return [] as T;
      return STORE.list_workspace_files as T;
    }
    case "read_workspace_file":
      return STORE.read_workspace_file as T;
    case "call_external_llm":
      return {
        content: "（浏览器预览模式）这里会显示模型回复。",
        reasoning: "",
        model: "deepseek-chat",
        usage: {},
        rawFinishReason: "stop",
      } as T;
    case "run_agent_turn":
      return {
        content: "（浏览器预览模式）Agent 在桌面应用中才会真正执行工具。",
        reasoning: "",
        toolCalls: [],
        steps: 1,
        cancelled: false,
      } as T;
    case "create_custom_skill":
    case "import_skill_from_source":
      return { skill: SKILLS[0], path: `${DEMO_ROOT}/skills/office-word/SKILL.md` } as T;
    case "set_relay_rate_limit":
      return args?.config as T;
    case "dispatch_prompt_to_extension":
      return `req-${Date.now().toString(36)}` as T;
    case "ask_web_relay":
      return (args?.providers as string[] ?? ["deepseek"]).map((prov, i) => ({
        provider: prov,
        content: `（浏览器预览模式）这是 ${prov} 的模拟回答，第 ${i + 1} 家。桌面应用中会通过网页中继获取真实回答。`,
        error: "",
        elapsedMs: 4200 + i * 800,
      })) as T;
    case "set_agent_workspace_dir":
      return DEMO_ROOT as T;
    case "open_workspace_path":
    case "reveal_extension_folder":
      return DEMO_ROOT as T;
    case "export_report_file":
      return `${DEMO_ROOT}/outputs/report.md` as T;
    case "memo_list":
      return [] as T;
    case "memo_save":
      return (args ?? {}).item as T;
    case "memo_toggle_pin":
      return [] as T;
    case "task_list":
      return [] as T;
    case "intel_hot":
      return [{ source: "头条热榜", updatedAt: "", entries: [{ title: "（浏览器预览：真实数据请在应用内查看）", url: "#", metric: "", extra: "" }], error: "" }] as T;
    case "intel_github":
      return { source: "GitHub Trending", updatedAt: "", entries: [], error: "" } as T;
    case "intel_web_read":
      return "（浏览器预览）" as T;
    case "gh_sub_list":
      return [] as T;
    case "gh_sub_save":
      return (args ?? {}).item as T;
    case "gh_sub_check":
      return { source: "", updatedAt: "", entries: [], error: "" } as T;
    case "account_list":
      return [] as T;
    case "account_save":
      return (args ?? {}).item as T;
    case "account_fetch":
      return { source: "", updatedAt: "", entries: [], error: "" } as T;
    case "pipeline_templates":
      return [
        { id: "pl-toutiao", name: "头条爆款流水线", emoji: "📰", description: "出稿→审校→终稿", steps: [] },
        { id: "pl-gzh", name: "公众号深度文流水线", emoji: "💬", description: "出稿→审校→终稿+发布包", steps: [] },
        { id: "pl-cross", name: "一稿多发适配", emoji: "🔁", description: "母稿→头条版→公众号版", steps: [] },
      ] as T;
    case "pipeline_custom_list":
      return [] as T;
    case "pipeline_custom_save":
      return (args ?? {}).item as T;
    case "pipeline_runs":
      return [] as T;
    case "make_video":
      return "（浏览器预览模式：出片需在桌面 App 内使用，且已安装 SVF）" as T;
    case "prompt_optimize":
      return "（浏览器预览模式：优化功能需在桌面 App 内使用）" as T;
    case "license_status":
      return { activated: false, planId: "", expiry: "", trialDays: 30, trialLeft: 30, dailyLimit: 10, turnsToday: 0, turnsLeftToday: 10 } as T;
    case "license_activate":
      return { ok: true, planId: "", expiry: "" } as T;
    case "license_keygen":
      return "FH-DEMO-DEMO-DEMO-DEMO-DE" as T;
    case "auth_register":
    case "auth_login":
      return { ok: true, phone: (args ?? {}).phone } as T;
    case "auth_current":
      return { phone: "", registeredAt: "" } as T;
    case "auth_logout":
      return undefined as T;
    case "preview_tree":
      return [] as T;
    case "preview_read_raw":
      return "" as T;
    case "preview_list":
      return [] as T;
    case "preview_base_url":
      return "http://127.0.0.1:19837" as T;
    case "global_search":
      return [] as T;
    case "backup_export":
      return "/tmp/风合备份_预览.json" as T;
    case "backup_import":
      return "（浏览器预览）已恢复" as T;
    case "update_check":
      return { current: "1.0.1", latest: "1.0.1", hasUpdate: false, note: "（浏览器预览）当前为最新版" } as T;
    case "kb_fill_preset":
      return { ok: true, added: 8, updated: 0, total: 10 } as T;
    case "kb_seed_templates":
      return { ok: true, added: 9, total: 11 } as T;
    case "kb_profile_status":
      return { ok: true, filled: 2, total: 9, percent: 22, stale: [], items: [
        { name: "身份与定位", filled: true, id: "k1", size: 120 },
        { name: "服务与交付", filled: false, size: 0 },
        { name: "价格与口径", filled: true, id: "k2", size: 90 },
        { name: "案例库", filled: false, size: 0 },
        { name: "常见问题", filled: false, size: 0 },
        { name: "判断标准", filled: false, size: 0 },
        { name: "反常识观点", filled: false, size: 0 },
        { name: "拒绝清单", filled: true, id: "k3", size: 163 },
        { name: "语言指纹", filled: false, size: 0 },
      ] } as T;
    case "style_candidates":
      return { ok: true, chatTitle: "李姐 · 餐饮连锁", totalSamples: 0, messages: [
        { text: "看了，行", already: false },
        { text: "这个可以有，等下发你", already: false },
        { text: "你先说说什么情况", already: false },
      ] } as T;
    case "style_add_samples":
    case "style_add_text":
      return { ok: true, added: 3, total: 3 } as T;
    case "style_build":
      return { ok: true, profile: "・句子短，平均 14 字\n・常用「你那边」「先说」「说白了」", samples: 24, avgLen: 14 } as T;
    case "style_status":
      return { ok: true, samples: 24, chats: 3, updatedAt: "" } as T;
    case "kb_list":
      return [] as T;
    case "kb_save":
      return (args ?? {}).item as T;
    case "kb_search":
      return [] as T;
    case "kb_toggle":
      return [] as T;
    case "agent_card_list":
      return [
        { id: "ag-doc-writer", name: "文书助理", emoji: "📄", description: "通知、方案、制度、周报等公文写作与排版", skills: ["office-word"], engine: "web", webProvider: "deepseek", systemExtra: "", workspace: "office", builtin: true, createdAt: "", updatedAt: "" },
        { id: "ag-contract", name: "合同审查员", emoji: "⚖️", description: "读取合同，提取关键条款、识别风险点，输出审查报告", skills: ["contract-review"], engine: "web", webProvider: "deepseek", systemExtra: "", workspace: "office", builtin: true, createdAt: "", updatedAt: "" },
        { id: "ag-coder", name: "开发工程师", emoji: "💻", description: "写脚本、建项目、调试报错、运行验证一条龙", skills: ["dev-agent"], engine: "web", webProvider: "deepseek", systemExtra: "", workspace: "devenv", builtin: true, createdAt: "", updatedAt: "" },
        { id: "ag-toutiao", name: "头条运营专员", emoji: "📰", description: "头条图文全流程：选题→爆款标题→正文→发布素材包", skills: ["office-word"], engine: "web", webProvider: "deepseek", systemExtra: "", workspace: "office", builtin: true, createdAt: "", updatedAt: "" },
        { id: "ag-gzh", name: "公众号运营专员", emoji: "💬", description: "公众号深度图文：选题→标题→长文→发布包", skills: ["office-word"], engine: "web", webProvider: "deepseek", systemExtra: "", workspace: "office", builtin: true, createdAt: "", updatedAt: "" },
      ] as T;
    case "agent_card_save":
      return (args ?? {}).item as T;
    case "schedule_list":
      return [] as T;
    case "schedule_save":
      return (args ?? {}).item as T;
    case "schedule_toggle":
      return [] as T;
    case "task_save":
      return (args ?? {}).item as T;
    case "office_tool":
      return {
        ok: true,
        data: { ok: true, output: `${DEMO_ROOT}/outputs/fenghe-preview.docx`, bytes: 24188 },
        raw: "",
      } as T;
    default:
      break;
  }
  if (cmd in STORE) {
    return structuredClone(STORE[cmd]) as T;
  }
  if (cmd === "load_app_state_file") {
    return { sessions: mockSessions, activeSessionId: "", model: "" } as T;
  }
  throw new Error(`未实现的浏览器预览命令：${cmd}`);
}
