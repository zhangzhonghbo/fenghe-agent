import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Check, ChevronDown, CircleAlert, Loader2, MessageSquare, Play,
  RefreshCw, Send, Settings2, ShieldAlert, Sparkles, Square, Zap, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import { useApp } from "../lib/store";

/**
 * 微信回复 — 一屏完成「谁找我 → 他说什么 → 我回什么」
 *
 * 两种模式：
 *   助手：AI 起草，你点发送（推荐，安全）
 *   自动：白名单自动回复（需谨慎）
 */

type Chat = { name: string; preview: string; unread: string; time?: string; pinned?: boolean; muted?: boolean };
type Msg = { kind: string; text: string };
type Cand = { tone: string; text: string };
type Cfg = {
  whitelist: string[]; intervalSecs: number; dailyLimit: number;
  delayMinSecs: number; delayMaxSecs: number; dryRun: boolean;
};
type LogItem = { at: string; chat: string; action: string; detail: string };

const TONE_COLOR: Record<string, string> = { 简洁: "#3fb950", 详细: "#58a6ff", 安抚: "#d29922" };
const ACTION_STYLE: Record<string, { color: string; label: string }> = {
  start: { color: "#3fb950", label: "启动" },
  stop: { color: "#8b949e", label: "停止" },
  pause: { color: "#d29922", label: "暂停" },
  detect: { color: "#58a6ff", label: "发现" },
  sent: { color: "#3fb950", label: "已发" },
  dry: { color: "#d29922", label: "演练" },
  skip: { color: "#8b949e", label: "跳过" },
  error: { color: "#f85149", label: "错误" },
};

export default function WeChatReply() {
  const toast = useToast();
  const { settings } = useApp();

  const [mode, setMode] = useState<"assist" | "auto">("assist");
  const [status, setStatus] = useState<{ trusted: boolean; wechatRunning: boolean; chatOpen?: boolean; chatTitle?: string } | null>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [active, setActive] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cands, setCands] = useState<Cand[]>([]);
  const [busy, setBusy] = useState<"load" | "gen" | "">("");
  const [sendingKey, setSendingKey] = useState("");
  const [sentOk, setSentOk] = useState("");
  const [manual, setManual] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [lastSentAt, setLastSentAt] = useState("");
  const timer = useRef<number | null>(null);

  // 自动模式状态
  const [autoRunning, setAutoRunning] = useState(false);
  const [cfg, setCfg] = useState<Cfg>({ whitelist: [], intervalSecs: 90, dailyLimit: 30, delayMinSecs: 5, delayMaxSecs: 15, dryRun: true });
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [newName, setNewName] = useState("");

  const ready = status?.trusted && status?.wechatRunning && status?.chatOpen;

  // ---------- 数据加载 ----------
  const refresh = useCallback(async (silent = true) => {
    if (!silent) setBusy("load");
    try {
      const st = await api.wxStatus();
      setStatus(st);
      if (st.trusted && st.wechatRunning) {
        const l = await api.wxChats();
        setChats(l.chats ?? []);
        if (st.chatOpen) {
          const cur = await api.wxCurrent();
          setActive(cur.chatTitle ?? "");
          setMessages(cur.messages ?? []);
        }
      }
    } catch (e) {
      if (!silent) toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setBusy("");
    }
  }, [toast]);

  const refreshAuto = useCallback(async () => {
    try {
      const st = await api.wxAutoStatus();
      setAutoRunning(st.running);
      setCfg(st.config);
      setLogs(st.logs ?? []);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    refresh(false);
    refreshAuto();
    timer.current = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refresh(true);
        if (mode === "auto") refreshAuto();
      }
    }, 3000);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [refresh, refreshAuto, mode]);

  // ---------- 操作 ----------
  async function openChat(name: string) {
    setActive(name);
    setCands([]);
    try {
      await api.wxSelect(name);
      window.setTimeout(() => refresh(true), 700);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function generate() {
    if (!ready) {
      toast("error", "请先在微信里点开一个对话");
      return;
    }
    setBusy("gen");
    setCands([]);
    try {
      const r = await api.wxSuggest();
      setCands(r.candidates ?? []);
      if (!r.candidates?.length) toast("error", "没生成出内容，请重试");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function send(text: string, key: string) {
    if (!text.trim()) return;
    setSendingKey(key);
    try {
      const r = await api.wxSend(text);
      if (r.ok) {
        setSentOk(key);
        setLastSentAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
        toast("ok", `已发送给「${r.chatTitle || active}」`);
        setCands((cs) => cs.filter((_, i) => `c${i}` !== key));
        if (key === "manual") setManual("");
        window.setTimeout(() => { setSentOk(""); refresh(true); }, 1200);
      } else {
        toast("error", "发送可能失败，请到微信确认");
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSendingKey("");
    }
  }

  async function saveCfg(next: Partial<Cfg>) {
    const merged = { ...cfg, ...next };
    setCfg(merged);
    try { await api.wxAutoConfig(merged); } catch { /* ignore */ }
  }

  async function toggleAuto(on: boolean) {
    try {
      if (on) {
        if (cfg.whitelist.length === 0) {
          toast("error", "请先添加至少一个白名单联系人");
          return;
        }
        await saveCfg(cfg);
        await api.wxAutoStart();
        setAutoRunning(true);
        toast("ok", cfg.dryRun ? "已启动（演练模式）" : "已启动自动回复");
      } else {
        await api.wxAutoStop();
        setAutoRunning(false);
        toast("ok", "已停止");
      }
      refreshAuto();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const engineLabel = settings?.llm?.mode === "ollama" ? "本地模型" : "云端模型";
  const unreadTotal = useMemo(() => chats.reduce((n, c) => n + (c.unread ? 1 : 0), 0), [chats]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* ===== 顶栏：模式切换 + 状态 ===== */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[#21262d] px-5 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#3fb950]/15">
            <MessageSquare className="h-4 w-4 text-[#3fb950]" />
          </div>
          <h1 className="text-base font-bold text-[#e6edf3]">微信回复</h1>
        </div>

        {/* 模式切换 */}
        <div className="flex rounded-lg bg-[#161b22] p-0.5">
          <button
            onClick={() => setMode("assist")}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              mode === "assist" ? "bg-[#3fb950] text-[#0a0c10]" : "text-[#8b949e] hover:text-[#e6edf3]"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" /> 助手
          </button>
          <button
            onClick={() => setMode("auto")}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              mode === "auto" ? "bg-[#d29922] text-[#0a0c10]" : "text-[#8b949e] hover:text-[#e6edf3]"
            }`}
          >
            <Zap className="h-3.5 w-3.5" /> 自动
            {autoRunning && <span className="ml-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[#0a0c10]" />}
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-xs">
          <Pill ok={!!status?.trusted} text={status?.trusted ? "已授权" : "未授权"} />
          <Pill ok={!!status?.wechatRunning} text={status?.wechatRunning ? "微信在线" : "微信离线"} />
          {status?.chatOpen && <Pill ok text="对话已打开" />}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full bg-[#161b22] px-2.5 py-1 text-xs text-[#8b949e]">{engineLabel}</span>
          <button
            onClick={() => refresh(false)}
            className="flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1.5 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy === "load" ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* 未就绪提示 */}
      {status && !status.trusted && (
        <Banner tone="error" icon={<CircleAlert className="h-4 w-4" />}
          title="还没有授权辅助功能"
          desc="到 系统设置 → 隐私与安全性 → 辅助功能 勾选 WxBridge，然后点右上角刷新。" />
      )}
      {status?.trusted && !status.wechatRunning && (
        <Banner tone="error" icon={<CircleAlert className="h-4 w-4" />}
          title="微信没有在运行" desc="请先打开微信并登录。" />
      )}

      {/* ===== 主体 ===== */}
      {mode === "assist" ? (
        <div className="flex min-h-0 flex-1">
          {/* 左：会话列表 */}
          <div className="flex w-60 shrink-0 flex-col border-r border-[#21262d]">
            <div className="flex items-center justify-between px-3 py-2 text-xs text-[#6e7681]">
              <span>会话</span>
              {unreadTotal > 0 && <span className="text-[#f85149]">{unreadTotal} 个有未读</span>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {chats.length === 0 && (
                <p className="px-3 py-6 text-center text-xs text-[#6e7681]">没有会话</p>
              )}
              {chats.map((c) => (
                <button
                  key={c.name}
                  onClick={() => openChat(c.name)}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-[#161b22] ${
                    active === c.name ? "bg-[#3fb950]/10" : ""
                  }`}
                >
                  <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white"
                    style={{ background: avatarColor(c.name) }}
                  >
                    {c.name.slice(0, 1)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className={`truncate text-xs ${active === c.name ? "font-bold text-[#e6edf3]" : "text-[#c9d1d9]"}`}>
                        {c.name}
                      </span>
                      {c.unread && <span className="shrink-0 text-[10px] text-[#f85149]">●</span>}
                    </div>
                    <div className="truncate text-[11px] text-[#6e7681]">{c.preview}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 右：对话 + 建议 */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* 对话头部 */}
            <div className="flex shrink-0 items-center gap-2 border-b border-[#21262d] px-4 py-2">
              <span className="truncate text-sm font-bold text-[#e6edf3]">{active || "未选择会话"}</span>
              {ready && (
                <button
                  onClick={generate}
                  disabled={busy === "gen"}
                  className="ml-auto flex items-center gap-2 rounded-lg bg-[#3fb950] px-4 py-2 text-xs font-bold text-[#0a0c10] disabled:opacity-50"
                >
                  {busy === "gen" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {busy === "gen" ? "生成中…" : "生成回复"}
                </button>
              )}
              {lastSentAt && <span className="text-xs text-[#3fb950]">上次发送 {lastSentAt}</span>}
            </div>

            {/* 消息流 */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {messages.length === 0 && (
                <p className="py-10 text-center text-xs text-[#6e7681]">
                  {ready ? "这个对话还没有消息" : "在微信里点开一个对话，这里会显示内容"}
                </p>
              )}
              <div className="space-y-2">
                {messages.map((m, i) => <MsgRow key={i} m={m} />)}
              </div>
            </div>

            {/* AI 建议 */}
            <div className="shrink-0 border-t border-[#21262d] bg-[#0a0c10] px-4 py-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-xs font-bold text-[#8b949e]">建议回复</span>
                {cands.length > 0 && (
                  <button onClick={generate} className="text-xs text-[#3fb950] hover:underline">换一批</button>
                )}
                <span className="ml-auto text-xs text-[#6e7681]">{cands.length ? `${cands.length} 条可选` : ""}</span>
              </div>

              {cands.length === 0 ? (
                <p className="py-3 text-center text-xs text-[#6e7681]">
                  {ready ? "点右上「生成回复」，AI 会读这个对话给 3 条候选" : "—"}
                </p>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {cands.map((c, i) => {
                    const key = `c${i}`;
                    const color = TONE_COLOR[c.tone] ?? "#8b949e";
                    const isSent = sentOk === key;
                    return (
                      <div key={key} className="group flex items-start gap-2 rounded-lg border border-[#21262d] bg-[#0d1117] p-2.5">
                        <span
                          className="mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold"
                          style={{ background: `${color}22`, color }}
                        >
                          {c.tone}
                        </span>
                        <p className="flex-1 text-xs leading-relaxed text-[#e6edf3]">{c.text}</p>
                        <button
                          onClick={() => send(c.text, key)}
                          disabled={!!sendingKey}
                          className={`flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-bold transition ${
                            isSent
                              ? "bg-[#3fb950] text-[#0a0c10]"
                              : "bg-[#3fb950]/15 text-[#3fb950] hover:bg-[#3fb950] hover:text-[#0a0c10]"
                          } disabled:opacity-40`}
                        >
                          {sendingKey === key ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : isSent ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Send className="h-3 w-3" />
                          )}
                          {isSent ? "已发" : "发送"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 手动输入 */}
              <div className="mt-2 flex items-center gap-2">
                <input
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && send(manual, "manual")}
                  placeholder="或者自己写一句…"
                  className="flex-1 rounded-lg border border-[#30363d] bg-[#010409] px-3 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#3fb950]"
                />
                <button
                  onClick={() => send(manual, "manual")}
                  disabled={!manual.trim() || !!sendingKey}
                  className="rounded-lg border border-[#30363d] px-3 py-1.5 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950] disabled:opacity-40"
                >
                  发送
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ===== 自动模式 ===== */
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
          {/* 开关卡片 */}
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-[#d29922]/30 bg-[#d29922]/8 p-4">
            <button
              onClick={() => toggleAuto(!autoRunning)}
              className={`flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold ${
                autoRunning ? "border border-[#f85149]/50 text-[#f85149]" : "bg-[#d29922] text-[#0a0c10]"
              }`}
            >
              {autoRunning ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {autoRunning ? "停止自动回复" : "启动自动回复"}
            </button>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input type="checkbox" checked={cfg.dryRun} onChange={(e) => saveCfg({ dryRun: e.target.checked })} className="accent-[#d29922]" />
              <span className={cfg.dryRun ? "text-[#d29922]" : "font-bold text-[#f85149]"}>
                {cfg.dryRun ? "演练模式（只生成，不发送）" : "⚠️ 真实发送"}
              </span>
            </label>
            <span className="text-xs text-[#8b949e]">
              白名单 {cfg.whitelist.length} 人 · 每 {cfg.intervalSecs}s 检查 · 每日上限 {cfg.dailyLimit} 条
            </span>
            <button
              onClick={() => setShowSettings((v) => !v)}
              className="ml-auto flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1.5 text-xs text-[#8b949e] hover:border-[#d29922]"
            >
              <Settings2 className="h-3.5 w-3.5" /> 设置
              <ChevronDown className={`h-3 w-3 transition ${showSettings ? "rotate-180" : ""}`} />
            </button>
          </div>

          {/* 设置抽屉 */}
          {showSettings && (
            <div className="mb-4 space-y-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
              <div>
                <div className="mb-2 text-xs font-bold text-[#8b949e]">白名单（只回复这些人）</div>
                <div className="mb-2 flex gap-2">
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newName.trim()) {
                        saveCfg({ whitelist: [...cfg.whitelist, newName.trim()] });
                        setNewName("");
                      }
                    }}
                    placeholder="输入微信昵称，回车添加"
                    className="flex-1 rounded-lg border border-[#30363d] bg-[#010409] px-3 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#d29922]"
                  />
                  <button
                    onClick={() => {
                      if (!newName.trim()) return;
                      saveCfg({ whitelist: [...cfg.whitelist, newName.trim()] });
                      setNewName("");
                    }}
                    className="rounded-lg border border-[#30363d] px-3 py-1.5 text-xs text-[#8b949e] hover:border-[#d29922]"
                  >
                    添加
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {cfg.whitelist.length === 0 && <span className="text-xs text-[#6e7681]">还没有联系人</span>}
                  {cfg.whitelist.map((w) => (
                    <span key={w} className="inline-flex items-center gap-1 rounded-full bg-[#161b22] px-2 py-0.5 text-xs text-[#e6edf3]">
                      {w}
                      <button onClick={() => saveCfg({ whitelist: cfg.whitelist.filter((x) => x !== w) })} className="text-[#6e7681] hover:text-[#f85149]">
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                {chats.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <span className="text-[11px] text-[#6e7681]">快速添加：</span>
                    {chats.slice(0, 6).filter((c) => !cfg.whitelist.includes(c.name)).map((c) => (
                      <button
                        key={c.name}
                        onClick={() => saveCfg({ whitelist: [...cfg.whitelist, c.name] })}
                        className="rounded border border-[#30363d] px-1.5 py-0.5 text-[11px] text-[#8b949e] hover:border-[#d29922]"
                      >
                        + {c.name.slice(0, 8)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Num label="检查间隔(秒)" value={cfg.intervalSecs} min={30} max={600} onChange={(v) => saveCfg({ intervalSecs: v })} />
                <Num label="每日上限(条)" value={cfg.dailyLimit} min={1} max={100} onChange={(v) => saveCfg({ dailyLimit: v })} />
                <Num label="延迟下限(秒)" value={cfg.delayMinSecs} min={1} max={120} onChange={(v) => saveCfg({ delayMinSecs: v })} />
                <Num label="延迟上限(秒)" value={cfg.delayMaxSecs} min={1} max={180} onChange={(v) => saveCfg({ delayMaxSecs: v })} />
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-[#f85149]/30 bg-[#f85149]/8 px-3 py-2">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#f85149]" />
                <p className="text-[11px] leading-relaxed text-[#e6edf3]/70">
                  自动回复会切换你微信的当前会话，且<b className="text-[#f85149]">有封号风险</b>。建议先用演练模式跑一天，确认回复质量后再真实发送。
                </p>
              </div>
            </div>
          )}

          {/* 日志 */}
          <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
            <div className="mb-2 flex items-center gap-2">
              <span className="text-xs font-bold text-[#8b949e]">运行日志</span>
              <span className="text-xs text-[#6e7681]">{logs.length} 条</span>
            </div>
            {logs.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#6e7681]">还没有记录，启动后这里会显示每次动作</p>
            ) : (
              <div className="max-h-80 space-y-1 overflow-y-auto">
                {logs.map((l, i) => {
                  const st = ACTION_STYLE[l.action] ?? { color: "#8b949e", label: l.action };
                  return (
                    <div key={i} className="flex items-start gap-2 rounded px-1 py-0.5 text-[11px] hover:bg-[#161b22]">
                      <span className="shrink-0 text-[#6e7681]">{l.at}</span>
                      <span className="shrink-0 rounded px-1.5" style={{ background: `${st.color}22`, color: st.color }}>{st.label}</span>
                      <span className="shrink-0 text-[#c9d1d9]">{l.chat}</span>
                      <span className="text-[#8b949e]">{l.detail}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 底部安全提示（助手模式） */}
      {mode === "assist" && (
        <div className="shrink-0 border-t border-[#21262d] bg-[#0d1117] px-5 py-1.5">
          <p className="text-[11px] text-[#6e7681]">
            <ShieldAlert className="mr-1 inline h-3 w-3" />
            每条都要你点「发送」才发出；只读你当前打开的对话，不会自动切换、不会回复别人。
          </p>
        </div>
      )}
    </div>
  );
}

// ---------- 小组件 ----------
function Pill({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
      ok ? "bg-[#3fb950]/15 text-[#3fb950]" : "bg-[#f85149]/15 text-[#f85149]"
    }`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: "currentColor" }} />
      {text}
    </span>
  );
}

function Banner({ tone, icon, title, desc }: { tone: "error" | "warn"; icon: React.ReactNode; title: string; desc: string }) {
  const color = tone === "error" ? "#f85149" : "#d29922";
  return (
    <div className="mx-5 mt-3 flex items-start gap-2 rounded-lg px-3 py-2" style={{ background: `${color}12`, border: `1px solid ${color}44` }}>
      <span style={{ color }}>{icon}</span>
      <div>
        <div className="text-xs font-bold" style={{ color }}>{title}</div>
        <div className="text-[11px] text-[#e6edf3]/70">{desc}</div>
      </div>
    </div>
  );
}

function MsgRow({ m }: { m: Msg }) {
  if (m.kind === "time") {
    return <div className="py-1 text-center text-[10px] text-[#6e7681]">{m.text}</div>;
  }
  if (m.kind === "media") {
    return <div className="text-[11px] italic text-[#6e7681]">[ {m.text} ]</div>;
  }
  return (
    <div className="flex items-start gap-2">
      <div className="mt-0.5 h-6 w-6 shrink-0 rounded-md bg-[#30363d]" />
      <div className="max-w-[75%] rounded-lg rounded-tl-sm bg-[#161b22] px-3 py-1.5 text-xs leading-relaxed text-[#e6edf3]">
        {m.text}
      </div>
    </div>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="mb-1 block text-[11px] text-[#6e7681]">{label}</label>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
        className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-2 py-1 text-xs text-[#e6edf3] outline-none focus:border-[#d29922]"
      />
    </div>
  );
}

function avatarColor(s: string) {
  const palette = ["#5b8ff9", "#61ddaa", "#f6a623", "#f56a79", "#9270ca", "#2fb1be", "#e86452"];
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return palette[h % palette.length];
}
