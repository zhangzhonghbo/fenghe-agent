use serde::{Deserialize, Serialize};

pub const APP_NAME: &str = "风合智能体平台";
pub const APP_VERSION: &str = "1.0.0";

/// 默认服务端地址。风合为自建/可接管服务，可在设置中改为自己的部署地址。
pub const DEFAULT_SERVER_BASE_URL: &str = "https://api.fenghe.ai";

/// 默认模型接入地址
pub const DEFAULT_BYOK_ENDPOINT: &str = "https://api.deepseek.com/v1";
pub const DEFAULT_BYOK_MODEL: &str = "deepseek-chat";
pub const DEFAULT_OLLAMA_ENDPOINT: &str = "http://127.0.0.1:11434";
pub const DEFAULT_OLLAMA_MODEL: &str = "qwen2.5:14b";

pub const RELAY_PORT: u16 = 19836;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayRateLimit {
    pub min_interval_ms: u64,
    pub max_rpm: u32,
    pub jitter_min_ms: u64,
    pub jitter_max_ms: u64,
}

impl Default for RelayRateLimit {
    fn default() -> Self {
        Self { min_interval_ms: 4000, max_rpm: 12, jitter_min_ms: 300, jitter_max_ms: 800 }
    }
}

fn default_web_provider() -> String {
    "yuanbao".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmSettings {
    /// byok | ollama | server | web
    pub mode: String,
    /// 网页中继默认使用的平台（deepseek | doubao | qianwen | yuanbao）
    #[serde(default = "default_web_provider")]
    pub web_provider: String,
    pub byok_endpoint: String,
    pub byok_api_key: String,
    pub byok_model: String,
    /// 备用模型：主模型报错（限流/不可用）时自动重试一次
    #[serde(default)]
    pub byok_model_fallback: String,
    pub ollama_endpoint: String,
    pub ollama_model: String,
    pub temperature: f32,
    pub deepseek_api_key: String,
    pub mimo_api_key: String,
    pub doubao_api_key: String,
}

impl Default for LlmSettings {
    fn default() -> Self {
        Self {
            mode: "byok".into(),
            web_provider: default_web_provider(),
            byok_endpoint: DEFAULT_BYOK_ENDPOINT.into(),
            byok_api_key: String::new(),
            byok_model: DEFAULT_BYOK_MODEL.into(),
            byok_model_fallback: String::new(),
            ollama_endpoint: DEFAULT_OLLAMA_ENDPOINT.into(),
            ollama_model: DEFAULT_OLLAMA_MODEL.into(),
            temperature: 0.4,
            deepseek_api_key: String::new(),
            mimo_api_key: String::new(),
            doubao_api_key: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub server_base_url: String,
    pub workspace_dir: String,
    pub theme: String,
    pub language: String,
    pub auto_approve_low_risk: bool,
    pub llm: LlmSettings,
    pub relay: RelayRateLimit,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server_base_url: DEFAULT_SERVER_BASE_URL.into(),
            workspace_dir: String::new(),
            theme: "dark".into(),
            language: "zh-CN".into(),
            auto_approve_low_risk: true,
            llm: LlmSettings::default(),
            relay: RelayRateLimit::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub phone: String,
    pub name: String,
    pub avatar: String,
    pub plan: String,
    pub service_start_at: Option<String>,
    pub service_end_at: Option<String>,
    pub is_expired: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    pub token: String,
    pub account_id: String,
    pub device_id: String,
    pub device_name: String,
    pub expires_at: i64,
    pub profile: UserProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmKeysView {
    pub deepseek_api_key_masked: String,
    pub mimo_api_key_masked: String,
    pub doubao_api_key_masked: String,
    pub byok_api_key_masked: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkspaceInfo {
    pub root: String,
    pub outputs_dir: String,
    pub dev_projects_dir: String,
    pub skills_dir: String,
    pub skill_count: usize,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub display_name: String,
    pub version: String,
    pub description: String,
    pub keywords: Vec<String>,
    pub category: String,
    pub source: String,
    pub path: String,
    pub is_builtin: bool,
    pub prompt_content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub installed: bool,
    pub version: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevEnvInfo {
    pub tools: Vec<ToolInfo>,
    pub platform: String,
    pub tools_ready: bool,
    pub uv_installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DevProject {
    pub name: String,
    pub path: String,
    pub created_at: String,
    pub kind: String,
    pub env_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DevProcessInfo {
    pub pid: u32,
    pub project_name: String,
    pub command: String,
    pub started_at: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelayTab {
    pub tab_id: i64,
    pub provider: String,
    pub title: String,
    pub url: String,
    pub active: bool,
    pub ready: bool,
    pub supports_streaming: bool,
    /// 平台登录态（扩展心跳上报；未知为 None）
    #[serde(default)]
    pub logged_in: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRateStatus {
    pub provider: String,
    pub queue_length: u32,
    pub cooldown_ms: u64,
    pub recent_count: u32,
    pub max_rpm: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionStatus {
    pub connected: bool,
    pub ws_url: String,
    pub extension_version: String,
    pub tabs: Vec<RelayTab>,
    pub rate_statuses: Vec<ProviderRateStatus>,
    pub rate_limit: RelayRateLimit,
    pub providers: Vec<ProviderMeta>,
    pub last_hello_at: Option<String>,
    /// 最近一次心跳时刻（ISO；扩展每 30s ping）
    #[serde(default)]
    pub last_ping_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMeta {
    pub id: String,
    pub name: String,
    pub url: String,
    pub supports_streaming: bool,
    pub accent_color: String,
}

pub fn known_providers() -> Vec<ProviderMeta> {
    vec![
        ProviderMeta { id: "deepseek".into(), name: "DeepSeek".into(), url: "https://chat.deepseek.com/".into(), supports_streaming: true, accent_color: "#4D6BFE".into() },
        ProviderMeta { id: "doubao".into(), name: "豆包".into(), url: "https://www.doubao.com/chat/".into(), supports_streaming: true, accent_color: "#0066FF".into() },
        ProviderMeta { id: "qianwen".into(), name: "千问".into(), url: "https://www.qianwen.com/".into(), supports_streaming: true, accent_color: "#635BFF".into() },
        ProviderMeta { id: "yuanbao".into(), name: "腾讯元宝".into(), url: "https://yuanbao.tencent.com/".into(), supports_streaming: false, accent_color: "#00A870".into() },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub role: String, // user | assistant | system
    pub content: String,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub tool_calls: Vec<ToolCallRecord>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRecord {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
    pub status: String, // pending | approved | rejected | done | error
    pub result_summary: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub created_at: String,
    pub updated_at: String,
    /// 会话来源：chat（智能体对话）| office（办公工作台）| devenv（开发工作台）
    #[serde(default)]
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppStateData {
    pub sessions: Vec<ChatSession>,
    pub active_session_id: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurnRequest {
    pub prompt: String,
    pub session_id: String,
    pub model: String,
    #[serde(default)]
    pub history: Vec<ChatMessage>,
    #[serde(default)]
    pub attachments: Vec<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub workspace_dir: String,
    /// 本轮使用的推理引擎：web（网页中继）| byok | ollama；空则按设置
    #[serde(default)]
    pub llm_mode: String,
    /// 智能体岗位指令（附加到系统提示末尾）
    #[serde(default)]
    pub agent_extra: String,
    /// 引擎为 web 时使用的平台列表（默认取设置中的 web_provider）
    #[serde(default)]
    pub web_providers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub approval_id: String,
    pub tool_name: String,
    pub description: String,
    pub risk_level: String, // low | medium | high
    pub arguments: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInfo {
    pub id: String,
    pub name: String,
    pub price: f64,
    pub days: u32,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLinkStatus {
    pub configured: bool,
    pub bound: bool,
    pub connected: bool,
    pub account_id: String,
    pub bound_at: Option<String>,
    pub expires_at: Option<String>,
    pub qr_svg: String,
    pub last_error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConfig {
    pub agent_role: String,
    pub agent_name: String,
    pub server_domain: String,
    pub enabled: bool,
}
