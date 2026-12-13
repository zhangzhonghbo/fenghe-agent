export interface RelayRateLimit {
  minIntervalMs: number;
  maxRpm: number;
  jitterMinMs: number;
  jitterMaxMs: number;
}

export type EngineMode = "web" | "byok" | "ollama";

export interface WebAnswer {
  provider: string;
  content: string;
  error: string;
  elapsedMs: number;
}

export interface LlmSettings {
  mode: "byok" | "ollama" | "server" | "web";
  webProvider: string;
  byokEndpoint: string;
  byokApiKey: string;
  byokModel: string;
  ollamaEndpoint: string;
  ollamaModel: string;
  temperature: number;
  deepseekApiKey: string;
  mimoApiKey: string;
  doubaoApiKey: string;
}

export interface Settings {
  serverBaseUrl: string;
  workspaceDir: string;
  theme: string;
  language: string;
  autoApproveLowRisk: boolean;
  llm: LlmSettings;
  relay: RelayRateLimit;
}

export interface UserProfile {
  id: string;
  phone: string;
  name: string;
  avatar: string;
  plan: string;
  serviceStartAt?: string | null;
  serviceEndAt?: string | null;
  isExpired: boolean;
}

export interface AuthSession {
  token: string;
  accountId: string;
  deviceId: string;
  deviceName: string;
  expiresAt: number;
  profile: UserProfile;
}

export interface AppPaths {
  appDataDir: string;
  workspaceRoot: string;
  outputsDir: string;
  devProjectsDir: string;
  skillsDir: string;
  logsDir: string;
  os: string;
  arch: string;
  deviceId: string;
  deviceName: string;
  version: string;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

export interface AgentWorkspaceInfo {
  root: string;
  outputsDir: string;
  devProjectsDir: string;
  skillsDir: string;
  skillCount: number;
  exists: boolean;
}

export interface Skill {
  name: string;
  displayName: string;
  version: string;
  description: string;
  keywords: string[];
  category: string;
  source: string;
  path: string;
  isBuiltin: boolean;
  promptContent: string;
}

export interface ToolInfo {
  name: string;
  displayName: string;
  description: string;
  installed: boolean;
  version: string;
  path: string;
}

export interface DevEnvInfo {
  tools: ToolInfo[];
  platform: string;
  toolsReady: boolean;
  uvInstalled: boolean;
}

export interface DevProject {
  name: string;
  path: string;
  createdAt: string;
  kind: string;
  envReady: boolean;
}

export interface DevProcessInfo {
  pid: number;
  projectName: string;
  command: string;
  startedAt: string;
  status: string;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: string;
  resultSummary: string;
  durationMs: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallRecord[];
  createdAt: string;
}

export interface ChatSession {
  id: string;
  title: string;
  model: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
  /** 会话来源：chat | office | devenv */
  origin?: "chat" | "office" | "devenv";
}

export interface PipelineStepDef {
  name: string;
  role: string;
  instruction: string;
  provider: string;
  outputFile: string;
}

export interface PipelineRunStep {
  name: string;
  provider: string;
  status: string;
  output: string;
  detail: string;
  finishedAt: string;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  emoji: string;
  description: string;
  steps: PipelineStepDef[];
  /** 内置模板标记（自定义模板无此字段或为 false） */
  builtin?: boolean;
}

export interface PipelineRun {
  id: string;
  templateId: string;
  templateName: string;
  status: string;
  input: string;
  steps: PipelineRunStep[];
  finalOutput: string;
  artifacts: string[];
  createdAt: string;
  updatedAt: string;
}

export interface FeedEntry {
  title: string;
  url: string;
  metric: string;
  extra: string;
}

export interface FeedResult {
  source: string;
  updatedAt: string;
  entries: FeedEntry[];
  error: string;
}

export interface WatchAccount {
  id: string;
  name: string;
  platform: string;
  url: string;
  note: string;
  addedAt: string;
}

export interface GhSubscription {
  id: string;
  name: string;
  keywords: string;
  /** weekly | monthly | quarter */
  since: string;
  minStars: number;
  status: string;
  lastDigest: string;
  lastRunAt: string;
  createdAt: string;
}

export interface GlobalHit {
  kind: string;
  id: string;
  title: string;
  snippet: string;
  route: string;
  updatedAt: string;
}

export interface KbItem {
  id: string;
  title: string;
  content: string;
  source: string;
  tags: string[];
  enabled: boolean;
  size: number;
  createdAt: string;
  updatedAt: string;
}

export interface KbHit {
  id: string;
  title: string;
  source: string;
  snippet: string;
  score: number;
}

export interface AgentCard {
  id: string;
  name: string;
  emoji: string;
  description: string;
  skills: string[];
  /** web | byok | ollama，空用全局 */
  engine: string;
  webProvider: string;
  systemExtra: string;
  /** office | devenv | chat */
  workspace: string;
  builtin: boolean;
  /** 是否隐藏（用不上的通用角色默认收起） */
  hidden?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleItem {
  id: string;
  name: string;
  /** daily | interval */
  kind: string;
  /** daily 的 HH:MM */
  dailyTime: string;
  /** weekly 的星期几（1=周一…7=周日） */
  weeklyDay?: number;
  intervalMins: number;
  prompt: string;
  workspace: string;
  engine: string;
  webProvider: string;
  /** enabled | disabled */
  status: string;
  lastRunAt: string;
  lastResult: string;
  createdAt: string;
  /** idle | running | cancelling */
  runState: string;
  /** 上次运行产物（memo: id|标题 / file: 路径|文件名） */
  lastArtifacts?: string[];
}

export interface TaskStep {
  stage: string;
  detail: string;
  ok: boolean;
  at: string;
}

export interface TaskItem {
  id: string;
  title: string;
  /** office | devenv | ask | chat */
  kind: string;
  /** running | done | failed | cancelled */
  status: string;
  engine: string;
  prompt: string;
  summary: string;
  steps: TaskStep[];
  artifacts: string[];
  sessionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemoItem {
  id: string;
  title: string;
  /** Markdown 正文 */
  content: string;
  pinned: boolean;
  tags: string[];
  /** 来源描述（任务/问AI 等） */
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppStateData {
  sessions: ChatSession[];
  activeSessionId: string;
  model: string;
}

export interface AgentTurnRequest {
  prompt: string;
  sessionId: string;
  model: string;
  history: ChatMessage[];
  attachments: string[];
  skills: string[];
  workspaceDir: string;
  /** 推理引擎：web（网页免 Token 中转）| byok | ollama */
  llmMode?: EngineMode | "";
  /** 引擎为 web 时使用的平台列表 */
  webProviders?: string[];
  /** 智能体岗位指令 */
  agentExtra?: string;
}

export interface AgentTurnResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCallRecord[];
  steps: number;
  cancelled: boolean;
}

export interface ApprovalEvent {
  sessionId: string;
  type: "approval";
  approvalId: string;
  toolName: string;
  description: string;
  riskLevel: "low" | "medium" | "high" | "blocked";
  arguments: Record<string, unknown>;
}

export type AgentEvent =
  | { sessionId: string; type: "start" }
  | { sessionId: string; type: "progress"; stage: string; step?: number }
  | { sessionId: string; type: "reasoning"; delta: string }
  | { sessionId: string; type: "tool_call"; id: string; name: string; arguments: Record<string, unknown> }
  | { sessionId: string; type: "tool_result"; id: string; status: string; summary: string; durationMs?: number }
  | { sessionId: string; type: "approval"; approvalId: string; toolName: string; description: string; riskLevel: string; arguments: Record<string, unknown> }
  | { sessionId: string; type: "approval-timeout"; approvalId: string; message: string }
  | { sessionId: string; type: "final"; content: string }
  | { sessionId: string; type: "error"; error: string }
  | { sessionId: string; type: "done" }
  | { sessionId: string; type: "cancelled" }
  | { sessionId: string; type: "cancelling" };

export interface RelayTab {
  tabId: number;
  provider: string;
  title: string;
  url: string;
  active: boolean;
  ready: boolean;
  supportsStreaming: boolean;
}

export interface ProviderRateStatus {
  provider: string;
  queueLength: number;
  cooldownMs: number;
  recentCount: number;
  maxRpm: number;
}

export interface ProviderMeta {
  id: string;
  name: string;
  url: string;
  supportsStreaming: boolean;
  accentColor: string;
}

export interface ExtensionStatus {
  connected: boolean;
  wsUrl: string;
  extensionVersion: string;
  tabs: RelayTab[];
  rateStatuses: ProviderRateStatus[];
  rateLimit: RelayRateLimit;
  providers: ProviderMeta[];
  lastHelloAt?: string | null;
}

export interface PlanInfo {
  id: string;
  name: string;
  price: number;
  days: number;
  description: string;
}

export interface RemoteLinkStatus {
  configured: boolean;
  bound: boolean;
  connected: boolean;
  accountId: string;
  boundAt?: string | null;
  expiresAt?: string | null;
  qrSvg: string;
  lastError: string;
}

export interface RemoteConfig {
  agentRole: string;
  agentName: string;
  serverDomain: string;
  enabled: boolean;
}

export interface ConnectionTest {
  ok: boolean;
  latencyMs: number;
  message: string;
  model: string;
}

export interface OfficeResult {
  ok: boolean;
  data: Record<string, unknown>;
  raw: string;
}

export interface ChromeEnv {
  chromeInstalled: boolean;
  chromePath: string;
  extensionDetected: boolean;
  extensionBundlePath: string;
  extensionExists: boolean;
  downloadUrl: string;
  hint: string;
}

export interface AboutInfo {
  name: string;
  version: string;
  identifier: string;
  protocol: string;
  description: string;
  serverBaseUrl: string;
  credits: string;
  year: number;
  links: { label: string; url: string }[];
}

// ===== 回复助手 =====
export type ReplyCandidate = {
  tone: string;
  text: string;
};

export type ReplyDraft = {
  id: string;
  incoming: string;
  at: string;
  candidates: ReplyCandidate[];
};
