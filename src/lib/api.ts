import { invoke } from "@tauri-apps/api/core";
import { IN_TAURI, mockInvoke } from "./mock";

// 统一错误处理：Tauri 命令返回的错误是字符串
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  // 非 Tauri 环境（浏览器预览）走演示数据层，方便视觉验收
  if (!IN_TAURI) {
    try {
      return mockInvoke<T>(cmd, args);
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : String(e));
    }
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    const msg = typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
    throw new Error(msg);
  }
}

export const api = {
  // 基础
  about: () => call<import("./types").AboutInfo>("get_about"),
  ping: () => call<string>("ping"),
  openWorkspacePath: (path?: string) => call<string>("open_workspace_path", { path: path ?? null }),
  checkChromeEnvironment: () => call<import("./types").ChromeEnv>("check_chrome_environment"),
  revealExtensionFolder: () => call<string>("reveal_extension_folder"),
  revealWorkspaceFile: (path: string) => call<string>("reveal_workspace_file", { path }),
  memoList: () => call<import("./types").MemoItem[]>("memo_list"),
  memoSave: (item: import("./types").MemoItem) => call<import("./types").MemoItem>("memo_save", { item }),
  memoDelete: (id: string) => call<void>("memo_delete", { id }),
  memoTogglePin: (id: string) => call<import("./types").MemoItem[]>("memo_toggle_pin", { id }),
  taskList: () => call<import("./types").TaskItem[]>("task_list"),
  taskSave: (item: import("./types").TaskItem) => call<import("./types").TaskItem>("task_save", { item }),
  taskDelete: (id: string) => call<void>("task_delete", { id }),
  agentCardList: () => call<import("./types").AgentCard[]>("agent_card_list"),
  agentCardSave: (item: import("./types").AgentCard) => call<import("./types").AgentCard>("agent_card_save", { item }),
  agentCardDelete: (id: string) => call<void>("agent_card_delete", { id }),
  scheduleList: () => call<import("./types").ScheduleItem[]>("schedule_list"),
  scheduleSave: (item: import("./types").ScheduleItem) => call<import("./types").ScheduleItem>("schedule_save", { item }),
  scheduleDelete: (id: string) => call<void>("schedule_delete", { id }),
  scheduleToggle: (id: string) => call<import("./types").ScheduleItem[]>("schedule_toggle", { id }),
  // ===== 数字分身 =====
  kbFillPreset: () => call<{ ok: boolean; added: number; updated: number; total: number }>("kb_fill_preset"),
  kbSeedTemplates: () => call<{ ok: boolean; added: number; total: number }>("kb_seed_templates"),
  kbProfileStatus: () =>
    call<{
      ok: boolean; filled: number; total: number; percent: number;
      items: { name: string; filled: boolean; id?: string; size: number }[];
      stale: { id: string; title: string; expiresAt: string }[];
    }>("kb_profile_status"),
  styleCandidates: () =>
    call<{ ok: boolean; chatTitle: string; messages: { text: string; already: boolean }[]; totalSamples: number }>("style_candidates"),
  styleAddSamples: (texts: string[]) =>
    call<{ ok: boolean; added: number; total: number }>("style_add_samples", { texts }),
  styleAddText: (block: string) =>
    call<{ ok: boolean; added: number; total: number }>("style_add_text", { block }),
  styleBuild: () =>
    call<{ ok: boolean; profile: string; samples: number; avgLen: number }>("style_build"),
  styleStatus: () =>
    call<{ ok: boolean; samples: number; chats: number; updatedAt: string }>("style_status"),
  kbList: () => call<import("./types").KbItem[]>("kb_list"),
  kbSave: (item: import("./types").KbItem) => call<import("./types").KbItem>("kb_save", { item }),
  kbDelete: (id: string) => call<void>("kb_delete", { id }),
  kbToggle: (id: string) => call<import("./types").KbItem[]>("kb_toggle", { id }),
  kbSearch: (query: string, topK?: number) => call<import("./types").KbHit[]>("kb_search", { query, topK }),
  kbIngestFile: (path: string) => call<import("./types").KbItem>("kb_ingest_file", { path }),
  kbCollectInternal: (memoIds?: string[], taskIds?: string[]) =>
    call<number>("kb_collect_internal", { memoIds, taskIds }),
  pipelineTemplates: () => call<import("./types").PipelineTemplate[]>("pipeline_templates"),
  pipelineRuns: () => call<import("./types").PipelineRun[]>("pipeline_runs"),
  pipelineRun: (templateId: string, input: string) => call<import("./types").PipelineRun>("pipeline_run", { templateId, input }),
  pipelineRunDelete: (id: string) => call<void>("pipeline_run_delete", { id }),
  intelHot: (sources?: string[]) => call<import("./types").FeedResult[]>("intel_hot", { sources }),
  intelGithub: (lang?: string) => call<import("./types").FeedResult>("intel_github", { lang, since: "weekly" }),
  intelWebRead: (url: string, maxChars?: number) => call<string>("intel_web_read", { url, maxChars }),
  accountList: () => call<import("./types").WatchAccount[]>("account_list"),
  accountSave: (item: import("./types").WatchAccount) => call<import("./types").WatchAccount>("account_save", { item }),
  accountDelete: (id: string) => call<void>("account_delete", { id }),
  accountFetch: (id: string) => call<import("./types").FeedResult>("account_fetch", { id }),
  ghSubList: () => call<import("./types").GhSubscription[]>("gh_sub_list"),
  ghSubSave: (item: import("./types").GhSubscription) => call<import("./types").GhSubscription>("gh_sub_save", { item }),
  ghSubDelete: (id: string) => call<void>("gh_sub_delete", { id }),
  ghSubCheck: (id: string, intoKb?: boolean) => call<import("./types").FeedResult>("gh_sub_check", { id, intoKb }),
  relayHealth: () => call<import("./types").FeedEntry[]>("relay_health"),
  connectionCenter: () =>
    call<{
      extensionConnected: boolean;
      extensionAlive: boolean;
      extensionVersion: string;
      pingAgeSecs: number | null;
      providers: { id: string; name: string; url: string; tabCount: number; ready: boolean; loggedIn: boolean | null; state: string }[];
    }>("connection_center"),
  pipelineCustomList: () => call<import("./types").PipelineTemplate[]>("pipeline_custom_list"),
  pipelineCustomSave: (item: import("./types").PipelineTemplate) => call<import("./types").PipelineTemplate>("pipeline_custom_save", { item }),
  pipelineCustomDelete: (id: string) => call<void>("pipeline_custom_delete", { id }),
  scheduleRunNow: (id: string) => call<void>("schedule_run_now", { id }),
  scheduleCancel: (id: string) => call<void>("schedule_cancel", { id }),
  scheduleNextRun: (id: string) => call<string>("schedule_next_run", { id }),
  globalSearch: (query: string) => call<import("./types").GlobalHit[]>("global_search", { query }),
  backupExport: (targetDir?: string) => call<string>("backup_export", { targetDir }),
  licenseStatus: () =>
    call<{ activated: boolean; planId: string; expiry: string; trialDays: number; trialLeft: number; dailyLimit: number; turnsToday: number; turnsLeftToday: number }>("license_status"),
  licenseActivate: (key: string) => call<{ ok: boolean; planId: string; expiry: string }>("license_activate", { key }),
  licenseKeygen: (adminSecret: string, planIdx: number, expiry: string) => call<string>("license_keygen", { adminSecret, planIdx, expiry }),
  promptOptimize: (prompt: string, kind: string) => call<string>("prompt_optimize", { prompt, kind }),
  authRegister: (phone: string, password: string) => call<{ ok: boolean; phone: string }>("auth_register", { phone, password }),
  authLogin: (phone: string, password: string) => call<{ ok: boolean; phone: string }>("auth_login", { phone, password }),
  authCurrent: () => call<{ phone: string; registeredAt: string }>("auth_current"),
  authLogout: () => call<void>("auth_logout"),
  previewList: () => call<{ name: string; relPath: string; size: number; modified: string }[]>("preview_list"),
  previewTree: () => call<{ name: string; relPath: string; isDir: boolean; size: number; modified: string }[]>("preview_tree"),
  previewReadRaw: (relPath: string) => call<string>("preview_read_raw", { relPath }),
  previewBaseUrl: () => call<string>("preview_base_url"),
  backupImport: (path: string) => call<string>("backup_import", { path }),
  updateCheck: () => call<{ current: string; latest: string; hasUpdate: boolean; note?: string; downloadUrl?: string; notes?: string }>("update_check"),
  launchChromeWithExtension: () => call<string>("launch_chrome_with_extension"),

  // 设置
  loadSettings: () => call<import("./types").Settings>("load_settings"),
  saveSettings: (settings: import("./types").Settings) => call<import("./types").Settings>("save_settings", { settings }),
  getAppPaths: () => call<import("./types").AppPaths>("get_app_paths"),
  loadAppState: () => call<import("./types").AppStateData>("load_app_state_file"),
  saveAppState: (data: import("./types").AppStateData) => call<void>("save_app_state_file", { data }),
  exportReportFile: (content: string, filename: string) => call<string>("export_report_file", { content, filename }),
  getSession: () => call<import("./types").AuthSession | null>("get_session"),
  clearSession: () => call<void>("clear_session"),

  // 工作区
  workspaceOverview: () =>
    call<{
      ok: boolean; root: string;
      projects: { name: string; path: string; files: number; kind: string }[];
      generated: { path: string; rel: string; name: string; kind: string; sizeMb: number; mtime: number }[];
    }>("workspace_overview"),
  workspaceInfo: () => call<import("./types").AgentWorkspaceInfo>("get_agent_workspace_info"),
  listWorkspace: (subpath?: string) => call<import("./types").WorkspaceEntry[]>("list_workspace_files", { subpath: subpath ?? null }),
  readWorkspaceFile: (path: string) => call<string>("read_workspace_file", { path }),
  saveWorkspaceFile: (path: string, content: string) => call<import("./types").WorkspaceEntry>("save_workspace_file", { path, content }),
  deleteWorkspaceFile: (path: string) => call<void>("delete_workspace_file", { path }),
  setWorkspaceDir: (dir: string) => call<string>("set_agent_workspace_dir", { dir }),

  // 技能
  listSkills: () => call<import("./types").Skill[]>("list_skills"),
  createSkill: (p: { name: string; displayName: string; description: string; keywords: string[]; promptContent: string }) =>
    call<{ skill: import("./types").Skill; path: string }>("create_custom_skill", p),
  deleteSkill: (name: string) => call<void>("delete_custom_skill", { name }),
  importSkill: (source: string) => call<{ skill: import("./types").Skill; path: string }>("import_skill_from_source", { source }),
  skillContent: (name: string) => call<string>("get_skill_content", { name }),

  // 开发
  inspectEnv: () => call<import("./types").DevEnvInfo>("inspect_env"),
  scaffoldProject: (projectName: string, template?: string) => call<import("./types").DevProject>("scaffold_dev_project", { projectName, template: template ?? null }),
  devPreviewStart: (project: string, entry?: string) =>
    call<{ ok: boolean; url: string; port?: number; entry?: string }>("dev_preview_start", { project, entry: entry ?? null }),
  devPreviewStop: (project: string) => call<void>("dev_preview_stop", { project }),
  devSearch: (project: string, query: string) =>
    call<{ path: string; line: number; text: string; inName: boolean }[]>("dev_search", { project, query }),
  devAiEdit: (path: string, instruction: string, content: string) =>
    call<{ ok: boolean; content: string; changed: boolean }>("dev_ai_edit", { path, instruction, content }),
  devOpenFolder: (project: string) => call<string>("dev_open_folder", { project }),
  devListFiles: (project: string, subpath?: string) =>
    call<{ name: string; path: string; isDir: boolean; size: number }[]>("dev_list_files", {
      project, subpath: subpath ?? null,
    }),
  devReadFile: (project: string, path: string) => call<string>("dev_read_file", { project, path }),
  devWriteFile: (project: string, path: string, content: string) =>
    call<void>("dev_write_file", { project, path, content }),
  listProjects: () => call<import("./types").DevProject[]>("list_dev_projects"),
  setupProjectEnv: (projectName: string) => call<{ success: boolean; log: string }>("setup_dev_project_env", { projectName }),
  runProject: (projectName: string, command: string, timeoutSecs?: number, background?: boolean) =>
    call<{ success: boolean; exitCode: number; stdout: string; stderr: string; timedOut: boolean }>("run_project", {
      projectName,
      command,
      timeoutSecs: timeoutSecs ?? 30,
      background: background ?? false,
    }),
  listProcesses: () => call<import("./types").DevProcessInfo[]>("list_dev_processes"),
  killProcess: (pid: number) => call<void>("kill_dev_process", { pid }),

  // 办公
  officeTool: (p: { action: string; input?: string; output?: string; title?: string; sheet?: string; autoInstall?: boolean }) =>
    call<import("./types").OfficeResult>("office_tool", {
      action: p.action,
      input: p.input ?? null,
      output: p.output ?? null,
      title: p.title ?? null,
      sheet: p.sheet ?? null,
      autoInstall: p.autoInstall ?? false,
    }),
  officeCheckEnv: (install?: boolean) => call<import("./types").OfficeResult>("office_check_env", { install: install ?? false }),

  // 模型
  chat: (messages: { role: string; content: string }[], model?: string) =>
    call<{ content: string; reasoning: string; model: string; usage: Record<string, unknown>; rawFinishReason: string }>("call_external_llm", {
      payload: { messages, model: model ?? null, sessionId: null },
    }),
  streamChat: (messages: { role: string; content: string }[], sessionId: string, model?: string) =>
    call<void>("stream_external_llm", { payload: { messages, model: model ?? null, sessionId } }),
  testLlm: () => call<import("./types").ConnectionTest>("test_llm_connection"),

  // 账号
  sendCode: (phone: string) => call<Record<string, unknown>>("auth_send_code", { phone }),
  loginByPassword: (phone: string, password: string) => call<import("./types").AuthSession>("auth_login_by_password", { phone, password }),
  loginByCode: (phone: string, code: string) => call<import("./types").AuthSession>("auth_login_by_code", { phone, code }),
  loginLocal: (nickname?: string) => call<import("./types").AuthSession>("auth_login_local", { nickname: nickname ?? null }),
  getMe: () => call<import("./types").UserProfile>("auth_get_me"),
  verifySession: () => call<import("./types").AuthSession>("auth_verify_session"),

  // 订阅
  listPlans: () => call<import("./types").PlanInfo[]>("list_plans"),
  createOrder: (planId: string) => call<Record<string, unknown>>("create_order", { planId }),
  checkOrder: (orderNo: string) => call<Record<string, unknown>>("check_order", { orderNo }),

  // 远程接入
  remoteStatus: () => call<import("./types").RemoteLinkStatus>("remote_get_status"),
  remoteConfig: () => call<import("./types").RemoteConfig>("remote_get_remote_config"),
  setRemoteConfig: (config: import("./types").RemoteConfig) => call<import("./types").RemoteConfig>("remote_set_remote_config", { config }),
  remoteQrcode: () => call<Record<string, unknown>>("remote_get_qrcode"),
  remoteBind: (token: string, accountId: string, baseUrl?: string) =>
    call<import("./types").RemoteLinkStatus>("remote_bind", { token, accountId, baseUrl: baseUrl ?? null }),
  remoteUnbind: () => call<import("./types").RemoteLinkStatus>("remote_unbind"),
  remoteConnect: () => call<import("./types").RemoteLinkStatus>("remote_connect"),
  remoteSendReply: (message: string) => call<void>("remote_send_reply", { message }),

  // 中继
  extensionStatus: () => call<import("./types").ExtensionStatus>("get_extension_status"),
  refreshTabs: () => call<void>("request_tabs_refresh"),
  openAiTabs: (providers: string[]) => call<void>("open_ai_tabs_via_extension", { providers }),
  dispatchPrompt: (prompt: string, targets: { provider: string; tabId?: number }[], newChat?: boolean) =>
    call<string>("dispatch_prompt_to_extension", { prompt, targets, newChat: newChat ?? true, requestId: null }),
  askWebRelay: (prompt: string, providers: string[], newChat?: boolean, timeoutSecs?: number) =>
    call<import("./types").WebAnswer[]>("ask_web_relay", {
      prompt,
      providers,
      newChat: newChat ?? true,
      timeoutSecs: timeoutSecs ?? 180,
    }),
  setRateLimit: (config: import("./types").RelayRateLimit) => call<import("./types").RelayRateLimit>("set_relay_rate_limit", { config }),
  getRateLimit: () => call<import("./types").RelayRateLimit>("get_relay_rate_limit"),

  // Agent
  runAgentTurn: (req: import("./types").AgentTurnRequest) => call<import("./types").AgentTurnResult>("run_agent_turn", { req }),
  cancelAgentTurn: (sessionId?: string) => call<void>("cancel_agent_turn", { sessionId: sessionId ?? null }),
  respondApproval: (approvalId: string, approved: boolean) => call<void>("respond_agent_approval", { approvalId, approved }),

  // 回复助手（只生成草稿，不自动发送）
  replyAssistGenerate: (incoming: string, extraContext?: string) =>
    call<import("./types").ReplyDraft>("reply_assist_generate", {
      incoming,
      extraContext: extraContext ?? null,
    }),
  replyAssistSave: (draft: import("./types").ReplyDraft) =>
    call<import("./types").ReplyDraft[]>("reply_assist_save", { draft }),
  replyAssistHistory: () => call<import("./types").ReplyDraft[]>("reply_assist_history"),
  replyAssistClear: () => call<void>("reply_assist_clear"),

  // 微信桥接（半自动，只操作当前打开的聊天）
  // ===== 每日问候 =====
  friendList: () =>
    call<{
      ok: boolean;
      friends: { id: string; name: string; honorific: string; tags: string[]; note: string; lastGreetAt: string; enabled: boolean }[];
      config: {
        enabled: boolean; time: string; intervalDays: number;
        dailyMax: number; weeklyMax: number;
        momentsEnabled?: boolean; momentsTime?: string;
        momentsAuto?: boolean; momentsAutoTime?: string;
        policies?: { tag: string; enabled: boolean; intervalDays: number; dailyMax: number; toneGroup: string }[];
      };
    }>("friend_list"),
  friendSave: (friend: Record<string, unknown>) => call<{ ok: boolean }>("friend_save", { friend }),
  friendDelete: (id: string) => call<{ ok: boolean }>("friend_delete", { id }),
  friendImport: (names: string[]) => call<{ ok: boolean; added: number }>("friend_import", { names }),
  greetConfigSave: (config: Record<string, unknown>) => call<{ ok: boolean }>("greet_config_save", { config }),
  greetPending: () =>
    call<{
      ok: boolean;
      pending: { id: string; name: string; honorific: string; note: string; daysSince: number; neverGreeted: boolean }[];
      totalDue: number;
      promptedToday: boolean;
      weekCount: number;
      weeklyMax: number;
    }>("greet_pending"),
  greetMark: (id: string) => call<{ ok: boolean }>("greet_mark", { id }),
  // ===== 通讯录 =====
  wxOpenContacts: () => call<{ ok: boolean }>("wx_open_contacts"),
  wxContacts: () => call<{ ok: boolean; contacts: { name: string }[] }>("wx_contacts"),
  wxContactsScroll: (notches?: number) =>
    call<{ ok: boolean; contacts: { name: string }[] }>("wx_contacts_scroll", { notches: notches ?? 6 }),
  wxContactsExtractAll: () =>
    call<{ ok: boolean; count: number; contacts: string[] }>("wx_contacts_extract_all"),
  wxSendTo: (name: string, text: string) =>
    call<{ ok: boolean; chatTitle: string }>("wx_send_to", { name, text }),
  convertInferStuck: (limit?: number) =>
    call<{ ok: boolean; checked: number; updated: number; skipped: number; message?: string }>(
      "convert_infer_stuck", { limit: limit ?? 10 }),
  contactExtraAll: () =>
    call<{ ok: boolean; map: Record<string, { phone: string; wechatId: string }> }>("contact_extra_all"),
  contactExtraSet: (friendId: string, phone?: string, wechatId?: string, stuckReason?: string) =>
    call<{ ok: boolean }>("contact_extra_set", {
      friendId, phone: phone ?? null, wechatId: wechatId ?? null, stuckReason: stuckReason ?? null,
    }),
  contactsExportCsv: (onlyWithContact?: boolean) =>
    call<{ ok: boolean; path: string; dir: string; count: number }>("contacts_export_csv", {
      onlyWithContact: onlyWithContact ?? false,
    }),
  contactReadFromWechat: () =>
    call<{ ok: boolean; phone: string; wechatId: string }>("contact_read_from_wechat"),
  groupMembers: () =>
    call<{ ok: boolean; chatTitle: string; totalMembers: number; members: string[]; partial: boolean }>("group_members"),
  groupAnalyze: () =>
    call<{
      ok: boolean; chatTitle: string; messageCount: number;
      opportunities: { quote: string; why: string; reply: string; strength: number }[];
      suggestedPost: string;
    }>("group_analyze"),
  groupPost: (text: string) => call<{ ok: boolean; chatTitle: string; message: string }>("group_post", { text }),
  imageGenerate: (prompt: string, size?: string) =>
    call<{ ok: boolean; url: string; dataUrl: string }>("image_generate", {
      prompt, size: size ?? null,
    }),
  assistantAsk: (question: string, history?: { role: string; content: string }[]) =>
    call<{ ok: boolean; answer: string }>("assistant_ask", {
      question, history: history ?? null,
    }),
  videoWatchStart: (prompt: string, seconds?: number, aspect?: string) =>
    call<{ ok: boolean; message: string }>("video_watch_start", {
      prompt, seconds: seconds ?? null, aspect: aspect ?? null,
    }),
  momentsPublish: (text: string, img: { path?: string; url?: string; dataUrl?: string }) =>
    call<{ ok: boolean; published: boolean; image?: string; message: string }>("moments_publish", {
      text, imagePath: img.path ?? null, imageUrl: img.url ?? null, imageData: img.dataUrl ?? null,
    }),
  momentsAutoConfig: (enabled: boolean, time: string) =>
    call<{ ok: boolean; enabled: boolean; time: string }>("moments_auto_config", { enabled, time }),
  momentsPrepare: (text: string, imagePath?: string) =>
    call<{ ok: boolean; opened: boolean; copied: boolean; imagePath: string; message: string }>(
      "moments_prepare", { text, imagePath: imagePath ?? null }),
  videoGenerate: (prompt: string, seconds?: number, aspect?: string) =>
    call<{ ok: boolean; url: string; path: string; sizeMb: number }>("video_generate", {
      prompt, seconds: seconds ?? null, aspect: aspect ?? null,
    }),
  imageSave: (args: { url?: string; dataUrl?: string; filename: string }) =>
    call<{ ok: boolean; path: string; dir: string }>("image_save", {
      url: args.url ?? null, dataUrl: args.dataUrl ?? null, filename: args.filename,
    }),
  revealFile: (path: string) => call<void>("reveal_file", { path }),
  momentsPlan: (days?: number) =>
    call<{ ok: boolean; items: { date: string; type: string; title: string; text: string }[] }>(
      "moments_plan", { days: days ?? 7 }),
  dailyPlan: () =>
    call<{
      ok: boolean;
      follow: unknown[];
      convert: unknown[];
      acquire: unknown[];
      totalDue: number;
    }>("daily_plan"),
  friendDiagnose: (ids: string[]) =>
    call<{
      ok: boolean; updated: number; remaining?: number; diagnosedTotal?: number;
      items: { name: string; stage: string; stageLabel: string; reason: string; next: string }[];
    }>("friend_diagnose", { ids }),
  friendSetStage: (id: string, stage: string) =>
    call<{ ok: boolean }>("friend_set_stage", { id, stage }),
  friendImportRaw: (names: string[]) =>
    call<{ ok: boolean; added: number; total: number }>("friend_import_raw", { names }),
  friendClassify: (names: string[]) =>
    call<{ ok: boolean; items: { name: string; category: string; industry: string; honorific: string; relation: string; note: string }[] }>(
      "friend_classify", { names }),
  friendImportClassified: (items: Record<string, unknown>[]) =>
    call<{ ok: boolean; added: number; updated: number; total: number }>("friend_import_classified", { items }),
  friendByCategory: () =>
    call<{ ok: boolean; groups: Record<string, unknown[]> }>("friend_by_category"),
  greetSend: (id: string, text: string) =>
    call<{ ok: boolean; needOpen?: boolean; honorific?: string; chatTitle?: string; currentChat?: string; message: string }>(
      "greet_send", { id, text }),
  todayEvent: () =>
    call<{ ok: boolean; today: string; events: { name: string; kind: string; date: string; daysAway: number }[] }>("today_event"),
  greetSuggest: (id: string, style?: string, stuck?: string) =>
    call<{ ok: boolean; honorific: string; candidates: { tone: string; text: string }[] }>(
      "greet_suggest", { id, style: style ?? null }),
  appPlatform: () =>
    call<{ os: string; arch: string; canReadWeChat: boolean }>("app_platform"),
  wxSuggestOne: (args: { context: string; lastText: string; tone: string; mode: "regen" | "human" | "shorter"; extraContext?: string; agentId?: string }) =>
    call<{ ok: boolean; tone: string; text: string; mode: string }>("wx_suggest_one", {
      context: args.context,
      lastText: args.lastText,
      tone: args.tone,
      mode: args.mode,
      extraContext: args.extraContext ?? null,
      agentId: args.agentId ?? null,
    }),
  wxChatsScroll: (notches?: number) =>
    call<{ ok: boolean; chats: { name: string; preview: string; time: string; pinned: boolean; muted: boolean; unread: string }[] }>(
      "wx_chats_scroll", { notches: notches ?? 4 }),
  wxHistory: (limit?: number) =>
    call<{ ok: boolean; total: number; items: { id: string; chatTitle: string; text: string; tone: string; at: string }[] }>(
      "wx_history", { limit: limit ?? 100 }),
  wxHistoryClear: () => call<void>("wx_history_clear"),
  wxHistoryDelete: (id: string) => call<{ ok: boolean; total: number }>("wx_history_delete", { id }),
  wxSuggestText: (text: string, extraContext?: string, agentId?: string) =>
    call<{
      chatTitle: string;
      lastMessage: string;
      context: string;
      candidates: { tone: string; text: string }[];
    }>("wx_suggest_text", {
      text,
      extraContext: extraContext ?? null,
      agentId: agentId ?? null,
    }),
  wxRestartBridge: () => call<{ ok: boolean; restarted: boolean; status: unknown }>("wx_restart_bridge"),
  // ===== 微信 AI 私助 =====
  wxAssistGet: () =>
    call<{
      ok: boolean;
      config: {
        enabled: boolean; autoSend: boolean; intervalMin: number;
        windowStart: string; windowEnd: string; dailyMax: number;
        whitelist: string[]; autoBatch: number; onlyCustomers: boolean;
      };
      queue: { chatName: string; preview: string; unread: string; tag: string; stage: string; status: string }[];
      sentToday: number;
      notifyDiag?: string;
      lastScan: string;
      invites: Record<string, number>;
    }>("wx_assist_get"),
  wxAssistSet: (config: unknown) => call<{ ok: boolean }>("wx_assist_set", { config }),
  wxAssistScan: () => call<{ ok: boolean; added: number; queue: number; note?: string }>("wx_assist_scan"),
  wxAssistRead: (chat: string) =>
    call<{ ok: boolean; chatTitle: string; messages: { kind: string; text: string }[] }>("wx_assist_read", { chat }),
  wxAssistDraft: (chat: string, messages: unknown) =>
    call<{ ok: boolean; candidates: { text: string; tone?: string }[]; inviteLevel: string; invites: number }>(
      "wx_assist_draft", { chat, messages }),
  wxAssistSend: (chat: string, text: string, invited?: boolean) =>
    call<{ ok: boolean }>("wx_assist_send", { chat, text, invited: invited ?? false }),
  wxAssistSkip: (chat: string) => call<{ ok: boolean }>("wx_assist_skip", { chat }),
  wxNotifyDebug: () => call<{ ok: boolean; count?: number; samples?: { keys: string[] }[]; error?: string; hint?: string }>("wx_notify_debug"),
  wxAssistGrab: () => call<{ ok: boolean; chat: string; queue: number }>("wx_assist_grab_current"),
  wxAssistRunNow: () => call<{ ok: boolean; added?: number; sent?: number; skipped?: string; errors?: string[]; scan?: { seen?: number; skipGroup?: number; skipNoWhite?: number; skipNoUnread?: number; queue?: number } }>("wx_assist_run_now"),
  wxAssistAuto: () => call<{ ok: boolean; handled: number; note?: string; errors?: string[] }>("wx_assist_auto"),
  wxStatus: () => call<{ ok: boolean; trusted: boolean; wechatRunning: boolean; chatOpen?: boolean; chatTitle?: string }>("wx_status"),
  wxCurrent: () =>
    call<{ ok: boolean; chatTitle: string; messages: { kind: string; text: string }[] }>("wx_current"),
  wxChats: () =>
    call<{ ok: boolean; chats: { name: string; preview: string; pinned: boolean; muted: boolean; unread: string }[] }>("wx_chats"),
  wxSuggest: (extraContext?: string, agentId?: string) =>
    call<{
      chatTitle: string;
      lastMessage: string;
      context: string;
      candidates: { tone: string; text: string }[];
    }>("wx_suggest", { extraContext: extraContext ?? null, agentId: agentId ?? null }),
  // 本地模型（可选备用）
  localModelStatus: () =>
    call<{
      mlxLmInstalled: boolean;
      mlxEnvPath: string;
      models: string[];
      modelsDir: string;
      serverRunning: boolean;
      serverModels: string[];
      ollamaInstalled: boolean;
      diskFreeGb: number;
      diskEnough: boolean;
      ready: boolean;
      nextSteps: string[];
      recommended: { model: string; sizeGb: number; ramGb: number; note: string };
    }>("local_model_status"),
  localModelProbe: (endpoint: string) =>
    call<{ ok: boolean; status: number; models: string[]; url: string; error?: string }>(
      "local_model_probe",
      { endpoint },
    ),
  // 知识库批量导入（自动切片）+ 客服问答自测
  kbIngestBatch: (paths: string[], tags?: string[], maxChars?: number) =>
    call<{ created: number; chunks: number; titles: string[]; failed: { path: string; error: string }[] }>(
      "kb_ingest_batch",
      { paths, tags: tags ?? null, maxChars: maxChars ?? null },
    ),
  kbTestReply: (question: string) =>
    call<{
      question: string;
      hitCount: number;
      topTitle: string;
      hits: { title: string; score: number; snippet: string }[];
      verdict: string;
    }>("kb_test_reply", { question }),
  // 异议库
  objectionList: () =>
    call<{ id: string; question: string; answer: string; category: string; hits: number; createdAt: string }[]>("objection_list"),
  objectionSave: (item: {
    id: string; question: string; answer: string; category: string; hits?: number; createdAt?: string;
  }) => call<{ id: string; question: string; answer: string; category: string; hits: number; createdAt: string }[]>(
    "objection_save", { item: { ...item, hits: item.hits ?? 0, createdAt: item.createdAt ?? "" } },
  ),
  objectionDelete: (id: string) =>
    call<{ id: string; question: string; answer: string; category: string; hits: number; createdAt: string }[]>(
      "objection_delete", { id },
    ),
  // ===== 内容工厂 =====
  contentTopics: () =>
    call<{
      id: string; title: string; source: string; frequency: number; detail: string;
      status: string; slug: string; videoPath: string; platforms: string[]; createdAt: string;
    }[]>("content_topics"),
  contentTopicSave: (topic: Record<string, unknown>) =>
    call<{
      id: string; title: string; source: string; frequency: number; detail: string;
      status: string; slug: string; videoPath: string; platforms: string[]; createdAt: string;
    }[]>("content_topic_save", { topic }),
  contentTopicDelete: (id: string) =>
    call<{
      id: string; title: string; source: string; frequency: number; detail: string;
      status: string; slug: string; videoPath: string; platforms: string[]; createdAt: string;
    }[]>("content_topic_delete", { id }),
  // ===== 风合剪辑 =====
  clipVideos: () =>
    call<{ ok: boolean; videos: { path: string; name: string; sizeMb: number; mtime: number }[] }>("clip_videos"),
  clipProbe: (path: string) => call<{ ok: boolean; duration: number }>("clip_probe", { path }),
  clipCompose: (paths: string[], intro?: string, outro?: string, cardSecs?: number) =>
    call<{ ok: boolean; output: string; segments: number; size: number[] }>("clip_compose", {
      paths, intro: intro ?? null, outro: outro ?? null, cardSecs: cardSecs ?? null,
    }),
  clipSubtitles: (path: string, text: string, style?: string) =>
    call<{ ok: boolean; output: string; srt: string; lines: number }>("clip_subtitles", { path, text, style: style ?? null }),
  clipPlan: (instruction: string, duration?: number) =>
    call<{ steps?: { op: string; start?: number; end?: number; aspect?: string; rate?: number; desc?: string }[]; summary?: string }>(
      "clip_plan", { instruction, duration: duration ?? null }),
  clipRun: (path: string, ops: { op: string; start?: number; end?: number; aspect?: string; rate?: number; desc?: string }[]) =>
    call<{ ok: boolean; output: string; steps: number }>("clip_run", { path, ops }),
  contentProjects: () =>
    call<{
      id: string; topicId: string; slug: string; title: string; lines: string[];
      frames: unknown; videoPath: string; duration: number; status: string;
      platforms: string[]; createdAt: string;
    }[]>("content_projects"),
  contentProjectSave: (project: Record<string, unknown>) => call<unknown[]>("content_project_save", { project }),
  contentProjectDelete: (id: string) => call<unknown[]>("content_project_delete", { id }),
  contentGenerateScript: (topicId: string) =>
    call<{
      id: string; topicId: string; slug: string; title: string; lines: string[];
      frames: unknown; videoPath: string; status: string;
    }>("content_generate_script", { topicId }),
  contentExtractTopics: () =>
    call<{ chatTitle: string; messageCount: number; created: number; titles: string[] }>("content_extract_topics"),
  contentProduce: (projectId: string) =>
    call<{ ok: boolean; projectId: string }>("content_produce", { projectId }),
  contentExportJson: (projectId: string) => call<string>("content_export_json", { projectId }),
  // ===== 手绘视频 =====
  hdListStyles: () =>
    call<{
      summary: { builtin_styles: number; palettes: number; default_style: string };
      items: {
        id: string; name_zh: string; group: string; summary: string;
        best_for: string[]; color_hint?: string; example_image: string; order: number;
      }[];
    }>("hd_list_styles"),
  hdStyleImage: (rel: string) => call<{ ok: boolean; dataUrl: string }>("hd_style_image", { rel }),
  clipPickFiles: () =>
    call<{ ok: boolean; paths: { path: string; name: string; sizeMb: number; mtime: number }[] }>("clip_pick_files"),
  clipThumb: (path: string) => call<{ ok: boolean; dataUrl: string }>("clip_thumb", { path }),
  hdCheckEnv: () => call<{ ok: boolean; projectPath: string; missing: string[] }>("hd_check_env"),
  hdGenerateStoryboard: (projectId: string) =>
    call<{ ok: boolean; sceneCount: number; totalDuration: number; scenes: unknown[] }>(
      "hd_generate_storyboard", { projectId }),
  hdGenerateAssets: (projectId: string) =>
    call<{ ok: boolean; assetDir: string }>("hd_generate_assets", { projectId }),
  hdRegenScene: (projectId: string, sceneId: string) =>
    call<{ ok: boolean; sceneId: string }>("hd_regen_scene", { projectId, sceneId }),
  hdGenerateVoice: (projectId: string) => call<{ ok: boolean }>("hd_generate_voice", { projectId }),
  hdRender: (projectId: string, opts?: { ratio?: string; transition?: string; withIntro?: boolean; withBgm?: boolean }) =>
    call<{ ok: boolean }>("hd_render", {
      projectId,
      ratio: opts?.ratio ?? null,
      transition: opts?.transition ?? null,
      withIntro: opts?.withIntro ?? null,
      withBgm: opts?.withBgm ?? null,
    }),
  hdReadImage: (projectId: string, sceneId: string, kind: "text" | "color") =>
    call<string>("hd_read_image", { projectId, sceneId, kind }),
  hdReveal: (projectSlug: string) => call<void>("hd_reveal", { projectSlug }),
  // 智能体优化
  contentOptimizeTopic: (topicId: string, direction: string) =>
    call<{
      ok: boolean;
      original: { title: string; detail: string };
      direction: string;
      candidates: { title: string; reason: string; warning?: string | null }[];
    }>("content_optimize_topic", { topicId, direction }),
  contentApplyTopic: (topicId: string, title: string) =>
    call<unknown[]>("content_apply_topic", { topicId, title }),
  contentOptimizeScript: (projectId: string, direction: string) =>
    call<{
      ok: boolean;
      original: string[];
      optimized: string[];
      note: string;
      warning?: string | null;
      direction: string;
    }>("content_optimize_script", { projectId, direction }),
  contentApplyScript: (projectId: string, lines: string[]) =>
    call<unknown[]>("content_apply_script", { projectId, lines }),
  contentScanExisting: () =>
    call<{ imported: number; slugs: string[]; fixedStuck: number }>("content_scan_existing"),
  contentPublishPack: (projectId: string) =>
    call<{
      projectId: string; slug: string; title: string;
      videoPath: string; videoExists: boolean; coverPath: string | null;
      duration: number; sizeMb: number;
      titles: Record<string, string>;
      desc: string; topics: string; clipboardText: string;
    }>("content_publish_pack", { projectId }),
  contentExportPack: (projectId: string) => call<string>("content_export_pack", { projectId }),
  contentRevealPath: (path: string) => call<void>("content_reveal_path", { path }),
  contentOpenVideo: (path: string) => call<void>("content_open_video", { path }),
  // ===== CreatorHub 发布 =====
  chLogin: (email: string, password: string, base?: string) =>
    call<{ ok: boolean; authDisabled: boolean; message: string }>("ch_login", {
      base: base ?? null, email, password,
    }),
  chLogout: () => call<void>("ch_logout"),
  chHealth: (base?: string) =>
    call<{ running: boolean; status: number; base: string; error?: string }>("ch_health", { base: base ?? null }),
  chAccounts: (base?: string) =>
    call<{ id: number; platform: string; nickname: string; loggedIn: boolean }[]>("ch_accounts", {
      base: base ?? null,
    }),
  chPublish: (args: {
    base?: string; accountId: number; platform: string; title: string;
    desc: string; videoPath: string; topics?: string; runNow?: boolean;
  }) =>
    call<{ ok: boolean; taskId: number; platform: string; executed: boolean; message: string; result?: string }>(
      "ch_publish",
      {
        base: args.base ?? null,
        accountId: args.accountId,
        platform: args.platform,
        title: args.title,
        desc: args.desc,
        videoPath: args.videoPath,
        topics: args.topics ?? null,
        runNow: args.runNow ?? false,
      },
    ),
  chPublishStatus: (base?: string, platform?: string) =>
    call<unknown[]>("ch_publish_status", { base: base ?? null, platform: platform ?? null }),
  wxSend: (text: string, tone?: string, chatTitle?: string) =>
    call<{ ok: boolean; sent: string; chatTitle: string; cleared: boolean }>("wx_send", {
      text,
      tone: tone ?? null,
      chatTitle: chatTitle ?? null,
    }),

  // 全自动回复（白名单）
  wxSelect: (name: string) => call<{ ok: boolean; requested: string; activeChat: string }>("wx_select", { name }),
  wxAutoStatus: () =>
    call<{
      running: boolean;
      config: {
        whitelist: string[]; intervalSecs: number; dailyLimit: number;
        delayMinSecs: number; delayMaxSecs: number; dryRun: boolean;
      };
      logs: { at: string; chat: string; action: string; detail: string }[];
    }>("wx_auto_status"),
  wxAutoConfig: (config: {
    whitelist: string[]; intervalSecs: number; dailyLimit: number;
    delayMinSecs: number; delayMaxSecs: number; dryRun: boolean;
  }) => call<{ ok: boolean }>("wx_auto_config", { config }),
  wxAutoStart: () => call<{ ok: boolean; running: boolean }>("wx_auto_start"),
  wxAutoStop: () => call<void>("wx_auto_stop"),
};

export type Api = typeof api;
