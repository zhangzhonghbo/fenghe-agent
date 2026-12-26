import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, Check, ChevronDown, Loader2, MessageSquare, Play, RefreshCw,
  Copy, History, Search, Send, Settings2, ShieldAlert, Sparkles, Square, X, Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import { useApp } from "../lib/store";
import WeChatPasteMode from "./WeChatPasteMode";

type Chat = { name: string; preview: string; unread: string; time?: string; pinned?: boolean; muted?: boolean };
type Msg = { kind: string; text: string };
type Cand = { tone: string; text: string };
type Cfg = {
  whitelist: string[]; intervalSecs: number; dailyLimit: number;
  delayMinSecs: number; delayMaxSecs: number; dryRun: boolean;
};
type LogItem = { at: string; chat: string; action: string; detail: string };

const TONE_COLOR: Record<string, string> = {
  简洁: "var(--ok)", 详细: "var(--accent)", 安抚: "var(--warn)",
};
const ACTION_LABEL: Record<string, { color: string; label: string }> = {
  start: { color: "var(--ok)", label: "启动" },
  stop: { color: "var(--muted)", label: "停止" },
  pause: { color: "var(--warn)", label: "暂停" },
  detect: { color: "var(--accent)", label: "发现" },
  sent: { color: "var(--ok)", label: "已发" },
  dry: { color: "var(--warn)", label: "演练" },
  skip: { color: "var(--muted)", label: "跳过" },
  error: { color: "var(--danger)", label: "错误" },
};

function DirectMode() {
  const toast = useToast();
  const { settings } = useApp();

  const [mode, setMode] = useState<"assist" | "auto">("assist");
  const [status, setStatus] = useState<{ trusted: boolean; wechatRunning: boolean; chatOpen?: boolean; chatTitle?: string } | null>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [active, setActive] = useState("");
  // 会话搜索（只过滤已读到的会话）
  const [chatQuery, setChatQuery] = useState("");
  // 建议回复：可编辑
  const [editingIdx, setEditingIdx] = useState(-1);
  const [editDraft, setEditDraft] = useState("");
  // 会话翻页
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreExhausted, setMoreExhausted] = useState(false);
  // 单条重生成中
  const [regenKey, setRegenKey] = useState("");
  // 发送历史
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<{ id: string; chatTitle: string; text: string; tone: string; at: string }[]>([]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cands, setCands] = useState<Cand[]>([]);
  const [busy, setBusy] = useState<"load" | "gen" | "reconnect" | "">("");
  const [sendingKey, setSendingKey] = useState("");
  const [sentOk, setSentOk] = useState("");
  const [manual, setManual] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [lastSentAt, setLastSentAt] = useState("");
  const [err, setErr] = useState("");
  const [switching, setSwitching] = useState("");
  const [agents, setAgents] = useState<{ id: string; name: string; emoji: string; systemExtra?: string }[]>([]);
  const [agentId, setAgentId] = useState("wx-presale");
  const [showAgents, setShowAgents] = useState(false);
  const [showObj, setShowObj] = useState(false);
  const [objList, setObjList] = useState<{ id: string; question: string; answer: string; category: string; hits: number }[]>([]);
  const [objQ, setObjQ] = useState("");
  const [objA, setObjA] = useState("");
  const timer = useRef<number | null>(null);

  const [autoRunning, setAutoRunning] = useState(false);
  const [cfg, setCfg] = useState<Cfg>({ whitelist: [], intervalSecs: 90, dailyLimit: 30, delayMinSecs: 5, delayMaxSecs: 15, dryRun: true });
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [newName, setNewName] = useState("");

  const ready = !!(status?.trusted && status?.wechatRunning && status?.chatOpen);

  // 会话过滤（前端本地搜索，只作用于已读到的会话）
  const filteredChats = chatQuery.trim()
    ? chats.filter((c) => c.name.toLowerCase().includes(chatQuery.trim().toLowerCase()))
    : chats;

  const refresh = useCallback(async (silent = true) => {
    if (!silent) setBusy("load");
    try {
      const st = await api.wxStatus();
      setStatus(st);
      if (st.trusted && st.wechatRunning) {
        try {
          const l = await api.wxChats();
          setChats(l.chats ?? []);
          setErr("");
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e));
        }
        if (st.chatOpen) {
          try {
            const cur = await api.wxCurrent();
            setActive(cur.chatTitle ?? "");
            setMessages(cur.messages ?? []);
          } catch { /* 忽略单次失败 */ }
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setBusy("");
    }
  }, []);

  async function reconnect() {
    setBusy("reconnect");
    try {
      const r = await api.wxRestartBridge();
      const st = r.status as { trusted?: boolean; wechatRunning?: boolean };
      setStatus((s) => ({ ...(s ?? { trusted: false, wechatRunning: false }), ...st }));
      setErr("");
      toast("ok", r.restarted ? "桥接已重启并连上" : "连接正常");
      await refresh(true);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setErr(e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  // 断线时每 12 秒自动重试一次
  useEffect(() => {
    if (!err && status?.trusted) return;
    const t = window.setInterval(() => { refresh(true); }, 12000);
    return () => window.clearInterval(t);
  }, [err, status?.trusted, refresh]);

  // 加载更多会话（滚动微信列表后读取）
  const loadMoreChats = useCallback(async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.wxChatsScroll(4);
      const incoming = r.chats ?? [];
      setChats((prev) => {
        const seen = new Set(prev.map((x) => x.name));
        const add = incoming.filter((c) => !seen.has(c.name));
        if (add.length === 0) setMoreExhausted(true);
        return [...prev, ...add];
      });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, toast]);

  // 单条重生成 / 真人化
  const rewriteOne = useCallback(async (idx: number, mode: "regen" | "human" | "shorter") => {
    const c = cands[idx];
    if (!c) return;
    const key = `rw${idx}`;
    setRegenKey(key);
    try {
      const ctx = messages.map((m) => `${m.kind === "out" ? "我" : "对方"}：${m.text}`).join("\n");
      const lastIn = [...messages].reverse().find((m) => m.kind !== "out")?.text ?? "";
      const r = await api.wxSuggestOne({
        context: ctx,
        lastText: lastIn,
        tone: c.tone,
        mode,
      });
      setCands((cs) => cs.map((x, j) => (j === idx ? { ...x, text: r.text } : x)));
      if (mode === "human") toast("ok", "已改得更像真人");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setRegenKey("");
    }
  }, [cands, messages, toast]);

  // 发送历史
  const loadHistory = useCallback(async () => {
    try {
      const r = await api.wxHistory(100);
      setHistory(r.items ?? []);
    } catch { /* 历史读取失败不影响主流程 */ }
  }, []);

  const refreshAuto = useCallback(async () => {
    try {
      const st = await api.wxAutoStatus();
      setAutoRunning(st.running);
      setCfg(st.config);
      setLogs(st.logs ?? []);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    api.objectionList().then(setObjList).catch(() => {});
    api.agentCardList()
      .then((list) => setAgents((list ?? []).filter((a) => a.id.startsWith("wx-"))))
      .catch(() => {});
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

  async function openChat(name: string) {
    if (switching) return;
    setActive(name);
    setCands([]);
    setMessages([]);
    setSwitching(name);
    try {
      await api.wxSelect(name);
      // 微信切换会话需要 2-4 秒（含校验与回退点击），轮询直到右边内容真的对上
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 400));
        try {
          const cur = await api.wxCurrent();
          if (cur.chatTitle === name) {
            setActive(cur.chatTitle);
            setMessages(cur.messages ?? []);
            break;
          }
        } catch { /* 继续等 */ }
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSwitching("");
    }
  }

  async function generate() {
    if (!ready) { toast("error", "请先在微信里点开一个对话"); return; }
    setBusy("gen"); setCands([]);
    try {
      const r = await api.wxSuggest(undefined, agentId);
      setCands(r.candidates ?? []);
      if (!r.candidates?.length) toast("error", "没生成出内容，请重试");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function send(text: string, key: string) {
    if (!text.trim()) return;
    setSendingKey(key);
    try {
      // key 形如 c0 / c1 / manual，据此取 tone
      const idx = key.startsWith("c") ? Number(key.slice(1)) : -1;
      const tone = idx >= 0 ? (cands[idx]?.tone ?? "") : "手动";
      const r = await api.wxSend(text, tone, active);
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
    } finally { setSendingKey(""); }
  }

  async function saveCfg(next: Partial<Cfg>) {
    const merged = { ...cfg, ...next };
    setCfg(merged);
    try { await api.wxAutoConfig(merged); } catch { /* ignore */ }
  }

  async function toggleAuto(on: boolean) {
    try {
      if (on) {
        if (cfg.whitelist.length === 0) { toast("error", "请先添加至少一个白名单联系人"); return; }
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

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ background: "var(--bg-page)" }}>
      {/* 顶栏 */}
      <div
        className="flex items-center gap-3 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}
      >
        <div className="flex items-center gap-2">
          <div
            className="flex items-center justify-center rounded-lg"
            style={{ width: 32, height: 32, background: "var(--accent-soft)" }}
          >
            <MessageSquare size={16} style={{ color: "var(--accent)" }} />
          </div>
          <h1 style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>微信回复</h1>
        </div>

        {/* 模式切换 */}
        <div className="flex rounded-lg p-0.5" style={{ background: "var(--surface-3)" }}>
          <button
            onClick={() => setMode("assist")}
            className="flex items-center gap-1.5 rounded-md px-3 py-1.5 transition"
            style={{
              fontSize: 12, fontWeight: 600,
              background: mode === "assist" ? "var(--accent)" : "transparent",
              color: mode === "assist" ? "var(--accent-ink)" : "var(--muted)",
            }}
          >
            <Sparkles size={13} /> 助手
          </button>
          <button
            onClick={() => setMode("auto")}
            className="flex items-center gap-1.5 rounded-md px-3 py-1.5 transition"
            style={{
              fontSize: 12, fontWeight: 600,
              background: mode === "auto" ? "var(--warn)" : "transparent",
              color: mode === "auto" ? "#fff" : "var(--muted)",
            }}
          >
            <Zap size={13} /> 自动
            {autoRunning && <span className="ml-0.5 rounded-full" style={{ width: 6, height: 6, background: "#fff" }} />}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <Pill ok={!!status?.trusted} text={status?.trusted ? "已授权" : "未授权"} />
          <Pill ok={!!status?.wechatRunning} text={status?.wechatRunning ? "微信在线" : "微信离线"} />
          {status?.chatOpen && <Pill ok text="对话已打开" />}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full px-2.5 py-1" style={{ fontSize: 11, background: "var(--surface-3)", color: "var(--muted)" }}>
            {engineLabel}
          </span>
          <button
            onClick={() => setShowObj((v) => !v)}
            className="flex items-center gap-1 rounded-lg"
            style={{
              padding: "4px 10px", fontSize: 11.5,
              background: showObj ? "var(--accent-soft)" : "transparent",
              color: showObj ? "var(--accent)" : "var(--muted)",
              border: "1px solid var(--line)",
            }}
            title="客户刁难问题的标准应对"
          >
            <ShieldAlert size={12} /> 异议库 {objList.length > 0 && `(${objList.length})`}
          </button>
          <button
            onClick={() => { setShowHistory((v) => !v); if (!showHistory) loadHistory(); }}
            className="flex items-center gap-1 rounded-lg"
            style={{
              padding: "4px 10px", fontSize: 11.5,
              background: showHistory ? "var(--accent-soft)" : "transparent",
              color: showHistory ? "var(--accent)" : "var(--muted)",
              border: "1px solid var(--line)",
            }}
            title="查看已发送的消息记录"
          >
            <History size={12} /> 历史
          </button>
          <button
            onClick={() => refresh(false)}
            className="flex items-center justify-center rounded-lg"
            style={{ width: 30, height: 30, border: "1px solid var(--line)", color: "var(--muted)" }}
            title="刷新"
          >
            <RefreshCw size={14} className={busy === "load" ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* 错误 / 未授权提示 */}
      {err && (
        <div
          className="flex items-start gap-2 px-5 py-2 shrink-0"
          style={{ background: "rgba(229,72,77,.08)", borderBottom: "1px solid rgba(229,72,77,.2)" }}
        >
          <AlertCircle size={14} style={{ color: "var(--danger)", marginTop: 2 }} />
          <span style={{ fontSize: 12, color: "var(--danger)", flex: 1 }}>{err}</span>
          <button onClick={reconnect} disabled={busy === "reconnect"}
            className="shrink-0 rounded-lg"
            style={{ padding: "3px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--danger)", color: "#fff", opacity: busy === "reconnect" ? 0.6 : 1 }}>
            {busy === "reconnect" ? "重连中…" : "重新连接"}
          </button>
        </div>
      )}
      {status && !status.trusted && (
        <Tip
          color="var(--danger)"
          title="还没有授权辅助功能"
          desc="打开 系统设置 → 隐私与安全性 → 辅助功能，勾选 WxBridge 后点右上角刷新。"
        />
      )}
      {status?.trusted && !status.wechatRunning && (
        <Tip color="var(--danger)" title="微信没有在运行" desc="请先打开微信并登录。" />
      )}

      {/* 发送历史抽屉 */}
      {showHistory && (
        <div
          className="shrink-0 px-5 py-3"
          style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--line)", maxHeight: 300, overflowY: "auto" }}
        >
          <div className="flex items-center gap-2 mb-2">
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>发送历史</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>{history.length} 条</span>
            {history.length > 0 && (
              <button
                onClick={async () => {
                  // Tauri 里 confirm 会被拦截，直接清空
                  try { await api.wxHistoryClear(); setHistory([]); toast("ok", "已清空"); } catch { /* ignore */ }
                }}
                className="ml-auto"
                style={{ fontSize: 11, color: "var(--danger)" }}
              >
                清空
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--faint)", padding: "12px 0", textAlign: "center" }}>
              还没有发送记录
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {history.map((h) => (
                <div key={h.id} className="flex items-start gap-2 rounded-lg px-3 py-2"
                  style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)" }}>
                        {h.chatTitle || "当前会话"}
                      </span>
                      {h.tone && (
                        <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--accent-soft)", color: "var(--accent)" }}>
                          {h.tone}
                        </span>
                      )}
                      <span style={{ fontSize: 10, color: "var(--faint)", marginLeft: "auto" }}>
                        {new Date(h.at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <p style={{ fontSize: 12, color: "var(--text)", marginTop: 2, lineHeight: 1.6 }}>{h.text}</p>
                  </div>
                  <button
                    onClick={() => { navigator.clipboard.writeText(h.text); toast("ok", "已复制"); }}
                    title="复制"
                    style={{ color: "var(--faint)", flexShrink: 0 }}
                  >
                    <Copy size={11} />
                  </button>
                  <button
                    onClick={async () => {
                      try { await api.wxHistoryDelete(h.id); loadHistory(); } catch { /* ignore */ }
                    }}
                    title="删除这条记录"
                    style={{ color: "var(--faint)", flexShrink: 0 }}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 异议库抽屉 */}
      {showObj && (
        <div
          className="shrink-0 px-5 py-3"
          style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--line)", maxHeight: 260, overflowY: "auto" }}
        >
          <div className="flex items-center gap-2 mb-2">
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>异议库</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>客户刁难时 AI 会参考这里的答案</span>
          </div>
          <div className="flex gap-2 mb-2">
            <input
              value={objQ}
              onChange={(e) => setObjQ(e.target.value)}
              placeholder="客户的话，例如：太贵了"
              style={{ flex: 1, padding: "6px 10px", fontSize: 12, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }}
            />
            <input
              value={objA}
              onChange={(e) => setObjA(e.target.value)}
              placeholder="你的标准回复"
              style={{ flex: 1.4, padding: "6px 10px", fontSize: 12, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }}
            />
            <button
              className="btn primary sm"
              disabled={!objQ.trim() || !objA.trim()}
              onClick={async () => {
                try {
                  const list = await api.objectionSave({ id: "", question: objQ.trim(), answer: objA.trim(), category: "其他" });
                  setObjList(list);
                  setObjQ(""); setObjA("");
                  toast("ok", "已加入异议库");
                } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
              }}
            >
              添加
            </button>
          </div>
          <div className="flex flex-col gap-1">
            {objList.length === 0 && <span style={{ fontSize: 12, color: "var(--faint)" }}>还没有异议条目</span>}
            {objList.map((o) => (
              <div
                key={o.id}
                className="flex items-start gap-2 rounded-lg"
                style={{ padding: "6px 10px", background: "var(--surface)", border: "1px solid var(--line)" }}
              >
                <span style={{ padding: "0 6px", fontSize: 10, fontWeight: 700, borderRadius: 4, background: "var(--accent-soft)", color: "var(--accent)", flexShrink: 0 }}>
                  {o.category}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>{o.question}</div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 1 }}>{o.answer}</div>
                </div>
                <button
                  onClick={async () => {
                    try { setObjList(await api.objectionDelete(o.id)); } catch { /* ignore */ }
                  }}
                  style={{ color: "var(--faint)", flexShrink: 0 }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 主体 */}
      {mode === "assist" ? (
        <div className="flex flex-1 min-h-0">
          {/* 左：会话 */}
          <div
            className="flex flex-col shrink-0"
            style={{ width: 232, background: "var(--surface)", borderRight: "1px solid var(--line)" }}
          >
            <div className="flex items-center justify-between px-3 py-2 shrink-0" style={{ borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-dim)" }}>会话</span>
              <div className="flex items-center gap-1.5">
                <span style={{ fontSize: 11, color: "var(--faint)" }}>
                  {chatQuery ? `${filteredChats.length}/${chats.length}` : chats.length}
                </span>
                <button
                  onClick={() => refresh(false)}
                  title="重新读取微信会话列表"
                  style={{ color: "var(--muted)", display: "flex", alignItems: "center" }}
                >
                  <RefreshCw size={12} className={busy === "load" ? "animate-spin" : ""} />
                </button>
              </div>
            </div>

            {/* 搜索框 */}
            <div className="px-2 py-1.5 shrink-0" style={{ borderBottom: "1px solid var(--line)" }}>
              <div className="flex items-center gap-1.5 rounded-md px-2"
                style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                <Search size={12} style={{ color: "var(--faint)", flexShrink: 0 }} />
                <input
                  value={chatQuery}
                  onChange={(e) => setChatQuery(e.target.value)}
                  placeholder="搜索联系人…"
                  style={{
                    flex: 1, minWidth: 0, padding: "5px 0", fontSize: 12,
                    background: "transparent", border: "none", outline: "none",
                    color: "var(--text)",
                  }}
                />
                {chatQuery && (
                  <button onClick={() => setChatQuery("")} style={{ color: "var(--faint)", display: "flex" }}>
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>

            <div className="chat-scroll flex-1 min-h-0 overflow-y-auto">
              {chats.length === 0 && (
                <p className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--faint)" }}>
                  {status?.trusted ? "没有读到会话" : "等待授权…"}
                </p>
              )}
              {chats.length > 0 && filteredChats.length === 0 && (
                <p className="px-3 py-6 text-center" style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.7 }}>
                  没有匹配「{chatQuery}」的会话<br />
                  <span style={{ fontSize: 10.5 }}>只能搜已读到的会话</span>
                </p>
              )}
              {filteredChats.map((c) => {
                const on = active === c.name;
                return (
                  <button
                    key={c.name}
                    onClick={() => openChat(c.name)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left transition"
                    style={{ background: on ? "var(--accent-soft)" : "transparent", borderLeft: on ? "3px solid var(--accent)" : "3px solid transparent" }}
                  >
                    <div
                      className="flex items-center justify-center rounded-md shrink-0"
                      style={{ width: 30, height: 30, background: avatarColor(c.name), color: "#fff", fontSize: 12, fontWeight: 600 }}
                    >
                      {c.name.slice(0, 1)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate" style={{ fontSize: 12.5, fontWeight: on ? 700 : 500, color: "var(--text)" }}>
                          {c.name}
                        </span>
                        {c.unread && <span style={{ width: 6, height: 6, borderRadius: 3, background: "var(--danger)" }} />}
                      </div>
                      <div className="truncate" style={{ fontSize: 11, color: "var(--faint)" }}>{c.preview}</div>
                    </div>
                  </button>
                );
              })}

              {/* 加载更多：滚动微信会话列表读取下一页 */}
              {chats.length > 0 && (
                <div className="px-2 py-2">
                  <button
                    onClick={loadMoreChats}
                    disabled={loadingMore || moreExhausted}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg"
                    style={{
                      padding: "6px 0", fontSize: 11.5,
                      background: "var(--surface-2)",
                      border: "1px dashed var(--line-strong)",
                      color: moreExhausted ? "var(--faint)" : "var(--accent)",
                      opacity: loadingMore ? 0.6 : 1,
                    }}
                  >
                    {loadingMore ? <Loader2 size={11} className="animate-spin" /> : null}
                    {moreExhausted ? "没有更多了" : loadingMore ? "正在读取下一页…" : "加载更多会话"}
                  </button>
                  {!moreExhausted && (
                    <p style={{ fontSize: 9.5, color: "var(--faint)", textAlign: "center", marginTop: 4, lineHeight: 1.5 }}>
                      会滚动微信会话列表
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 右：对话 + 建议 */}
          <div className="flex flex-col flex-1 min-w-0">
            {/* 对话头 */}
            <div
              className="flex items-center gap-3 px-4 py-2.5 shrink-0"
              style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}
            >
              <span className="truncate" style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
                {active || "未选择会话"}
              </span>
              {/* 岗位选择器 */}
              <div className="relative">
                <button
                  onClick={() => setShowAgents((v) => !v)}
                  className="flex items-center gap-1 rounded-lg"
                  style={{
                    padding: "4px 10px", fontSize: 11.5, fontWeight: 600,
                    background: "var(--accent-soft)", color: "var(--accent)",
                    border: "1px solid var(--accent-line)",
                  }}
                  title="切换客服岗位，AI 会用不同的策略回复"
                >
                  {agents.find((a) => a.id === agentId)?.emoji ?? "🎯"}{" "}
                  {agents.find((a) => a.id === agentId)?.name ?? "通用客服"}
                  <ChevronDown size={11} />
                </button>
                {showAgents && (
                  <div
                    className="absolute z-20 mt-1 rounded-lg py-1"
                    style={{
                      top: "100%", left: 0, minWidth: 190,
                      background: "var(--surface)", border: "1px solid var(--line)",
                      boxShadow: "var(--shadow-2)",
                    }}
                  >
                    {agents.length === 0 && (
                      <div style={{ padding: "8px 12px", fontSize: 11.5, color: "var(--faint)" }}>没有微信岗位智能体</div>
                    )}
                    {agents.map((a) => (
                      <button
                        key={a.id}
                        onClick={() => { setAgentId(a.id); setShowAgents(false); setCands([]); }}
                        className="flex w-full items-center gap-2 text-left"
                        style={{
                          padding: "7px 12px", fontSize: 12,
                          background: a.id === agentId ? "var(--accent-soft)" : "transparent",
                          color: a.id === agentId ? "var(--accent)" : "var(--text)",
                        }}
                      >
                        <span>{a.emoji}</span>
                        <span style={{ fontWeight: a.id === agentId ? 700 : 500 }}>{a.name}</span>
                        {a.id === agentId && <Check size={12} style={{ marginLeft: "auto" }} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {switching && (
                <span className="flex items-center gap-1" style={{ fontSize: 11, color: "var(--accent)" }}>
                  <Loader2 size={11} className="animate-spin" /> 正在切换微信会话…
                </span>
              )}
              {lastSentAt && <span style={{ fontSize: 11, color: "var(--ok)" }}>上次发送 {lastSentAt}</span>}
              <button
                onClick={generate}
                disabled={busy === "gen" || !ready}
                className="ml-auto flex items-center gap-2 rounded-lg px-4 py-2 transition"
                style={{
                  fontSize: 13, fontWeight: 600,
                  background: ready ? "var(--accent)" : "var(--surface-3)",
                  color: ready ? "#fff" : "var(--faint)",
                  cursor: ready ? "pointer" : "not-allowed",
                  boxShadow: ready ? "var(--shadow-glow)" : "none",
                }}
              >
                {busy === "gen" ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {busy === "gen" ? "生成中…" : "生成回复"}
              </button>
            </div>

            {/* 消息流 */}
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
              {switching && messages.length === 0 ? (
                <div className="py-12 text-center">
                  <Loader2 size={20} className="animate-spin mx-auto mb-2" style={{ color: "var(--accent)" }} />
                  <p style={{ fontSize: 12, color: "var(--muted)" }}>正在切换到「{switching}」…</p>
                  <p style={{ fontSize: 11, color: "var(--faint)" }}>微信窗口会短暂闪一下，随后自动切回</p>
                </div>
              ) : messages.length === 0 ? (
                <p className="py-12 text-center" style={{ fontSize: 12, color: "var(--faint)" }}>
                  {ready ? "这个对话还没有消息" : "在微信里点开一个对话，这里会同步显示"}
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {messages.map((m, i) => <MsgRow key={i} m={m} />)}
                </div>
              )}
            </div>

            {/* 建议区 */}
            <div
              className="shrink-0 px-4 py-3"
              style={{ background: "var(--surface)", borderTop: "1px solid var(--line)" }}
            >
              <div className="flex items-center gap-2 mb-2">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>建议回复</span>
                {cands.length > 0 && (
                  <button onClick={generate} style={{ fontSize: 11, color: "var(--accent)" }}>换一批</button>
                )}
                <span className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>
                  {cands.length ? `${cands.length} 条可选` : ""}
                </span>
              </div>

              {cands.length === 0 ? (
                <p className="py-3 text-center" style={{ fontSize: 12, color: "var(--faint)" }}>
                  {ready ? "点右上「生成回复」，AI 会读这个对话给 3 条候选" : "—"}
                </p>
              ) : (
                <div className="flex flex-col gap-2" style={{ maxHeight: 200, overflowY: "auto" }}>
                  {cands.map((c, i) => {
                    const key = `c${i}`;
                    const color = TONE_COLOR[c.tone] ?? "var(--muted)";
                    const isSent = sentOk === key;
                    return (
                      <div
                        key={key}
                        className="flex items-start gap-2 rounded-lg p-2.5"
                        style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}
                      >
                        <span
                          className="rounded shrink-0"
                          style={{ padding: "2px 6px", fontSize: 10, fontWeight: 700, background: `${color}1a`, color }}
                        >
                          {c.tone}
                        </span>
                        {editingIdx === i ? (
                          /* 编辑态：改完再发 */
                          <div className="flex-1 min-w-0">
                            <textarea
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              autoFocus
                              rows={3}
                              style={{
                                width: "100%", padding: "6px 8px", fontSize: 12.5,
                                lineHeight: 1.65, borderRadius: 6,
                                border: "1px solid var(--accent)", outline: "none",
                                background: "var(--surface)", color: "var(--text)",
                                resize: "vertical", fontFamily: "inherit",
                              }}
                            />
                            <div className="mt-1 flex items-center gap-1.5">
                              <button
                                onClick={() => {
                                  if (editDraft.trim()) setCands((cs) => cs.map((x, j) => (j === i ? { ...x, text: editDraft } : x)));
                                  setEditingIdx(-1);
                                }}
                                className="rounded"
                                style={{ padding: "3px 10px", fontSize: 11, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                              >
                                保存
                              </button>
                              <button
                                onClick={() => setEditingIdx(-1)}
                                className="rounded"
                                style={{ padding: "3px 10px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)" }}
                              >
                                取消
                              </button>
                              <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{editDraft.length} 字</span>
                            </div>
                          </div>
                        ) : (
                          /* 展示态：点文字即可编辑 */
                          <p
                            className="flex-1"
                            onClick={() => { setEditingIdx(i); setEditDraft(c.text); }}
                            title="点一下可以修改"
                            style={{ fontSize: 12.5, lineHeight: 1.65, color: "var(--text)", cursor: "text" }}
                          >
                            {c.text}
                          </p>
                        )}
                        {editingIdx !== i && (
                          <div className="flex flex-col gap-1 shrink-0">
                            <div className="flex gap-1">
                              <button
                                onClick={() => rewriteOne(i, "human")}
                                disabled={!!regenKey || !!sendingKey}
                                title="改得更像真人（去 AI 味）"
                                className="flex items-center rounded-md"
                                style={{
                                  padding: "4px 7px", fontSize: 10.5,
                                  border: "1px solid var(--violet)44", color: "var(--violet)",
                                  background: "var(--violet)10", opacity: regenKey ? 0.5 : 1,
                                }}
                              >
                                {regenKey === `rw${i}` ? <Loader2 size={10} className="animate-spin" /> : <Sparkles size={10} />}
                                真人
                              </button>
                              <button
                                onClick={() => rewriteOne(i, "regen")}
                                disabled={!!regenKey || !!sendingKey}
                                title="换一条同风格"
                                className="flex items-center rounded-md"
                                style={{ padding: "4px 7px", border: "1px solid var(--line)", color: "var(--muted)", opacity: regenKey ? 0.5 : 1 }}
                              >
                                <RefreshCw size={10} />
                              </button>
                              <button
                                onClick={() => { navigator.clipboard.writeText(c.text); toast("ok", "已复制"); }}
                                title="复制这条"
                                className="flex items-center rounded-md"
                                style={{ padding: "4px 7px", border: "1px solid var(--line)", color: "var(--muted)" }}
                              >
                                <Copy size={10} />
                              </button>
                            </div>
                          </div>
                        )}
                        <button
                          onClick={() => send(c.text, key)}
                          disabled={!!sendingKey || editingIdx === i}
                          className="flex items-center gap-1 rounded-md shrink-0 transition"
                          style={{
                            padding: "5px 10px", fontSize: 11.5, fontWeight: 600,
                            background: isSent ? "var(--ok)" : "var(--accent-soft)",
                            color: isSent ? "#fff" : "var(--accent)",
                            opacity: sendingKey && sendingKey !== key ? 0.4 : (editingIdx === i ? 0.4 : 1),
                          }}
                        >
                          {sendingKey === key ? <Loader2 size={12} className="animate-spin" /> : isSent ? <Check size={12} /> : <Send size={12} />}
                          {isSent ? "已发" : "发送"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 手动输入 */}
              <div className="flex items-center gap-2 mt-2">
                <input
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && send(manual, "manual")}
                  placeholder="或者自己写一句…"
                  className="flex-1 rounded-lg"
                  style={{
                    padding: "7px 10px", fontSize: 12.5, color: "var(--text)",
                    background: "var(--surface-2)", border: "1px solid var(--line)", outline: "none",
                  }}
                />
                <button
                  onClick={() => send(manual, "manual")}
                  disabled={!manual.trim() || !!sendingKey}
                  className="rounded-lg"
                  style={{
                    padding: "7px 14px", fontSize: 12, fontWeight: 600,
                    border: "1px solid var(--line-strong)",
                    color: manual.trim() ? "var(--text)" : "var(--faint)",
                    background: "var(--surface)",
                  }}
                >
                  发送
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ===== 自动模式 ===== */
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          <div
            className="flex flex-wrap items-center gap-3 rounded-xl p-4 mb-4"
            style={{ background: "var(--surface)", border: "1px solid var(--line)" }}
          >
            <button
              onClick={() => toggleAuto(!autoRunning)}
              className="flex items-center gap-2 rounded-lg px-4 py-2.5"
              style={{
                fontSize: 13, fontWeight: 700,
                background: autoRunning ? "rgba(229,72,77,.1)" : "var(--warn)",
                color: autoRunning ? "var(--danger)" : "#fff",
                border: autoRunning ? "1px solid rgba(229,72,77,.4)" : "none",
              }}
            >
              {autoRunning ? <Square size={14} /> : <Play size={14} />}
              {autoRunning ? "停止自动回复" : "启动自动回复"}
            </button>

            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={cfg.dryRun} onChange={(e) => saveCfg({ dryRun: e.target.checked })} style={{ accentColor: "var(--warn)" }} />
              <span style={{ fontSize: 12, fontWeight: 600, color: cfg.dryRun ? "var(--warn)" : "var(--danger)" }}>
                {cfg.dryRun ? "演练模式（只生成不发送）" : "⚠️ 真实发送"}
              </span>
            </label>

            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              白名单 {cfg.whitelist.length} 人 · 每 {cfg.intervalSecs}s 检查 · 每日 ≤{cfg.dailyLimit} 条
            </span>

            <button
              onClick={() => setShowSettings((v) => !v)}
              className="ml-auto flex items-center gap-1 rounded-lg px-2.5 py-1.5"
              style={{ fontSize: 12, border: "1px solid var(--line)", color: "var(--muted)" }}
            >
              <Settings2 size={13} /> 设置
              <ChevronDown size={12} style={{ transform: showSettings ? "rotate(180deg)" : "none", transition: ".15s" }} />
            </button>
          </div>

          {showSettings && (
            <div className="rounded-xl p-4 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <div className="mb-2" style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>
                白名单（只回复这些人）
              </div>
              <div className="flex gap-2 mb-2">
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
                  className="flex-1 rounded-lg"
                  style={{ padding: "7px 10px", fontSize: 12.5, background: "var(--surface-2)", border: "1px solid var(--line)", color: "var(--text)", outline: "none" }}
                />
                <button
                  onClick={() => {
                    if (!newName.trim()) return;
                    saveCfg({ whitelist: [...cfg.whitelist, newName.trim()] });
                    setNewName("");
                  }}
                  className="rounded-lg"
                  style={{ padding: "7px 14px", fontSize: 12, border: "1px solid var(--line-strong)", color: "var(--text)" }}
                >
                  添加
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5 mb-2">
                {cfg.whitelist.length === 0 && <span style={{ fontSize: 12, color: "var(--faint)" }}>还没有联系人</span>}
                {cfg.whitelist.map((w) => (
                  <span
                    key={w}
                    className="inline-flex items-center gap-1 rounded-full"
                    style={{ padding: "3px 10px", fontSize: 12, background: "var(--surface-3)", color: "var(--text)" }}
                  >
                    {w}
                    <button onClick={() => saveCfg({ whitelist: cfg.whitelist.filter((x) => x !== w) })} style={{ color: "var(--muted)" }}>
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>

              {chats.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 mb-3">
                  <span style={{ fontSize: 11, color: "var(--faint)" }}>快速添加：</span>
                  {chats.slice(0, 8).filter((c) => !cfg.whitelist.includes(c.name)).map((c) => (
                    <button
                      key={c.name}
                      onClick={() => saveCfg({ whitelist: [...cfg.whitelist, c.name] })}
                      className="rounded"
                      style={{ padding: "2px 8px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)" }}
                    >
                      + {c.name.slice(0, 10)}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-4 gap-3">
                <Num label="检查间隔(秒)" value={cfg.intervalSecs} min={30} max={600} onChange={(v) => saveCfg({ intervalSecs: v })} />
                <Num label="每日上限(条)" value={cfg.dailyLimit} min={1} max={100} onChange={(v) => saveCfg({ dailyLimit: v })} />
                <Num label="延迟下限(秒)" value={cfg.delayMinSecs} min={1} max={120} onChange={(v) => saveCfg({ delayMinSecs: v })} />
                <Num label="延迟上限(秒)" value={cfg.delayMaxSecs} min={1} max={180} onChange={(v) => saveCfg({ delayMaxSecs: v })} />
              </div>

              <div
                className="flex items-start gap-2 rounded-lg mt-3 px-3 py-2"
                style={{ background: "rgba(229,72,77,.06)", border: "1px solid rgba(229,72,77,.2)" }}
              >
                <ShieldAlert size={13} style={{ color: "var(--danger)", marginTop: 2, flexShrink: 0 }} />
                <p style={{ fontSize: 11.5, lineHeight: 1.7, color: "var(--text-dim)" }}>
                  自动回复会切换微信当前会话，<b style={{ color: "var(--danger)" }}>有封号风险</b>。建议先用演练模式跑一天，确认质量后再真实发送。
                </p>
              </div>
            </div>
          )}

          <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <div className="flex items-center gap-2 mb-2">
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>运行日志</span>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>{logs.length} 条</span>
            </div>
            {logs.length === 0 ? (
              <p className="py-8 text-center" style={{ fontSize: 12, color: "var(--faint)" }}>
                还没有记录，启动后这里会显示每次动作
              </p>
            ) : (
              <div className="flex flex-col gap-0.5" style={{ maxHeight: 320, overflowY: "auto" }}>
                {logs.map((l, i) => {
                  const st = ACTION_LABEL[l.action] ?? { color: "var(--muted)", label: l.action };
                  return (
                    <div key={i} className="flex items-start gap-2 rounded px-1 py-0.5" style={{ fontSize: 11.5 }}>
                      <span style={{ color: "var(--faint)", flexShrink: 0 }}>{l.at}</span>
                      <span className="rounded shrink-0" style={{ padding: "0 6px", background: `${st.color}1a`, color: st.color }}>{st.label}</span>
                      <span style={{ color: "var(--text)", flexShrink: 0 }}>{l.chat}</span>
                      <span style={{ color: "var(--muted)" }}>{l.detail}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 底部提示 */}
      {mode === "assist" && (
        <div className="shrink-0 px-5 py-1.5" style={{ background: "var(--surface)", borderTop: "1px solid var(--line)" }}>
          <p className="flex items-center gap-1" style={{ fontSize: 11, color: "var(--faint)" }}>
            <ShieldAlert size={11} />
            每条都要你点「发送」才发出；只读你当前打开的对话，不会自动切换、不会回复别人。
          </p>
        </div>
      )}
    </div>
  );
}

function Pill({ ok, text }: { ok: boolean; text: string }) {
  const c = ok ? "var(--ok)" : "var(--danger)";
  return (
    <span className="inline-flex items-center gap-1 rounded-full" style={{ padding: "2px 8px", fontSize: 11, background: `${c}14`, color: c }}>
      <span className="rounded-full" style={{ width: 5, height: 5, background: c }} />
      {text}
    </span>
  );
}

function Tip({ color, title, desc }: { color: string; title: string; desc: string }) {
  return (
    <div className="flex items-start gap-2 px-5 py-2.5 shrink-0" style={{ background: `${color}0d`, borderBottom: `1px solid ${color}33` }}>
      <AlertCircle size={14} style={{ color, marginTop: 2 }} />
      <div>
        <div style={{ fontSize: 12, fontWeight: 700, color }}>{title}</div>
        <div style={{ fontSize: 11.5, color: "var(--text-dim)" }}>{desc}</div>
      </div>
    </div>
  );
}

function MsgRow({ m }: { m: Msg }) {
  if (m.kind === "time") {
    return <div className="text-center py-1" style={{ fontSize: 10.5, color: "var(--faint)" }}>{m.text}</div>;
  }
  if (m.kind === "media") {
    return <div style={{ fontSize: 11, fontStyle: "italic", color: "var(--faint)" }}>[ {m.text} ]</div>;
  }
  return (
    <div className="flex items-start gap-2">
      <div className="rounded-md shrink-0" style={{ width: 24, height: 24, background: "var(--surface-3)", marginTop: 2 }} />
      <div
        className="rounded-lg"
        style={{
          maxWidth: "72%", padding: "7px 11px", fontSize: 12.5, lineHeight: 1.65,
          background: "var(--surface-2)", border: "1px solid var(--line)", color: "var(--text)",
        }}
      >
        {m.text}
      </div>
    </div>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="block mb-1" style={{ fontSize: 11, color: "var(--muted)" }}>{label}</label>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
        className="w-full rounded-lg"
        style={{ padding: "5px 8px", fontSize: 12, background: "var(--surface-2)", border: "1px solid var(--line)", color: "var(--text)", outline: "none" }}
      />
    </div>
  );
}

function avatarColor(s: string) {
  const palette = ["#1058f8", "#18a058", "#d98a00", "#e5484d", "#7c5cf0", "#0a9aa8", "#d9622b"];
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return palette[h % palette.length];
}

/**
 * 平台分流：
 * - macOS：直读模式（辅助功能读微信）
 * - 其他平台：粘贴模式（无系统依赖）
 * macOS 上也允许手动切到粘贴模式（授权失败时的兜底）。
 */
export default function WeChatReply() {
  const [mode, setMode] = useState<"auto" | "paste">("auto");
  const [canRead, setCanRead] = useState<boolean | null>(null);

  useEffect(() => {
    api.appPlatform()
      .then((p) => setCanRead(p.canReadWeChat))
      .catch(() => setCanRead(false));
  }, []);

  if (canRead === null) return null;

  const usePaste = mode === "paste" || !canRead;

  if (usePaste) {
    return (
      <WeChatPasteMode
        reason={
          canRead
            ? "已切换到粘贴模式。直读模式需要授权辅助功能，粘贴模式不需要任何权限。"
            : "当前系统不支持直接读取微信窗口，已自动使用粘贴模式——功能完全一样，只多一步复制粘贴。"
        }
        onUseDirect={canRead ? () => setMode("auto") : undefined}
      />
    );
  }

  return <DirectMode />;
}
