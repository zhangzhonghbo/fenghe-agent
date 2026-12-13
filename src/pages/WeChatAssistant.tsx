import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleAlert, Loader2, RefreshCw, ShieldAlert, Sparkles, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import { useApp } from "../lib/store";
import PhoneMock, { BubbleCandidate, ToneBadge } from "../components/PhoneMock";

/**
 * 微信助手（A 版·半自动）
 * 左边：手机模拟器，还原真实微信界面
 * 右边：AI 起草面板，点一下即发送
 */

type Msg = { kind: string; text: string };
type Cand = { tone: string; text: string };
type Chat = { name: string; preview: string; unread: string; time?: string; pinned?: boolean };

const TONE_COLOR: Record<string, string> = { 简洁: "#3fb950", 详细: "#58a6ff", 安抚: "#d29922" };

export default function WeChatAssistant() {
  const toast = useToast();
  const { settings } = useApp();
  const [status, setStatus] = useState<{ trusted: boolean; wechatRunning: boolean; chatOpen?: boolean; chatTitle?: string } | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [chatTitle, setChatTitle] = useState("");
  const [chats, setChats] = useState<Chat[]>([]);
  const [view, setView] = useState<"list" | "chat">("chat");
  const [cands, setCands] = useState<Cand[]>([]);
  const [busyGen, setBusyGen] = useState(false);
  const [sending, setSending] = useState("");
  const [draft, setDraft] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(false);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const st = await api.wxStatus();
      setStatus(st);
      if (st.trusted && st.wechatRunning) {
        const cur = await api.wxCurrent();
        setChatTitle(cur.chatTitle ?? "");
        setMessages(cur.messages ?? []);
        if (view === "list") {
          const l = await api.wxChats();
          setChats(l.chats ?? []);
        }
      } else {
        setMessages([]);
      }
    } catch (e) {
      if (!silent) toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [toast, view]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    timer.current = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh(true);
    }, 2500);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [autoRefresh, refresh]);

  async function openChat(name: string) {
    try {
      await api.wxSelect(name);
      setView("chat");
      setCands([]);
      window.setTimeout(() => refresh(true), 900);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function generate() {
    setBusyGen(true);
    setCands([]);
    try {
      const r = await api.wxSuggest();
      setCands(r.candidates ?? []);
      if (!r.candidates?.length) toast("error", "没有生成可用回复");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusyGen(false);
    }
  }

  async function send(text: string, key: string) {
    setSending(key);
    try {
      const r = await api.wxSend(text);
      if (r.ok) {
        toast("ok", "已发送");
        setCands((cs) => cs.filter((_, i) => `${i}` !== key));
        setDraft("");
        window.setTimeout(() => refresh(true), 900);
      } else toast("error", "发送可能失败，请到微信确认");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSending("");
    }
  }

  const ready = status?.trusted && status?.wechatRunning && status?.chatOpen;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-6 py-6">
        {/* 头部 */}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <h1 className="text-lg font-bold text-[#e6edf3]">微信助手</h1>
            <p className="text-xs text-[#8b949e]">在微信里打开对话，这里同步显示，AI 帮你起草，点一下就发</p>
          </div>
          {settings?.llm && (
            <span
              className="rounded-full px-2.5 py-1 text-xs"
              style={{
                background: settings.llm.mode === "ollama" ? "#d2992222" : "#58a6ff22",
                color: settings.llm.mode === "ollama" ? "#d29922" : "#58a6ff",
              }}
            >
              {settings.llm.mode === "ollama" ? "本地模型" : "云端模型"}
            </span>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#8b949e]">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} className="accent-[#3fb950]" />
            自动刷新
          </label>
          <button
            onClick={() => refresh()}
            disabled={loading}
            className="flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1.5 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>

        {/* 状态条 */}
        {status && (
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <ToneBadge ok={status.trusted} label={status.trusted ? "辅助功能已授权" : "缺少权限"} />
            <ToneBadge ok={status.wechatRunning} label={status.wechatRunning ? "微信运行中" : "微信未运行"} />
            <ToneBadge ok={!!status.chatOpen} label={status.chatOpen ? "已打开对话" : "未打开对话"} />
          </div>
        )}

        {/* 主操作栏：始终置顶，不用滚动就能看到 */}
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-[#3fb950]/40 bg-[#3fb950]/8 p-3">
          <button
            onClick={generate}
            disabled={busyGen}
            className="flex items-center gap-2 rounded-lg bg-[#3fb950] px-5 py-2.5 text-sm font-bold text-[#0a0c10] disabled:opacity-50"
          >
            {busyGen ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {busyGen ? "正在生成…" : "生成 3 条回复"}
          </button>
          {!ready && (
            <span className="text-xs text-[#d29922]">
              {!status?.trusted ? "⚠️ 需要先授权辅助功能" : !status?.wechatRunning ? "⚠️ 微信没打开" : "⚠️ 请先在微信里点开一个对话"}
            </span>
          )}
          {ready && cands.length === 0 && !busyGen && (
            <span className="text-xs text-[#8b949e]">点左边按钮，AI 会读当前对话（{chatTitle || "未知"}）并给 3 条候选</span>
          )}
          {cands.length > 0 && (
            <span className="text-xs text-[#3fb950]">已生成 {cands.length} 条，挑一条点「发送」</span>
          )}
        </div>

        {status && !ready && (
          <div className="mb-4 rounded-xl border border-[#f85149]/30 bg-[#f85149]/8 px-4 py-3">
            <div className="mb-1 flex items-center gap-2 text-sm font-bold text-[#f85149]">
              <CircleAlert className="h-4 w-4" />
              {!status.trusted ? "还没有授权辅助功能" : !status.wechatRunning ? "微信没有在运行" : "微信里还没打开对话"}
            </div>
            <p className="text-xs text-[#e6edf3]/70">
              {!status.trusted
                ? "到 系统设置 → 隐私与安全性 → 辅助功能 勾选 WxBridge，然后点刷新。"
                : !status.wechatRunning
                ? "请先打开微信并登录。"
                : "在微信里点开一个要回复的对话。"}
            </p>
          </div>
        )}

        {/* 主体：手机 + 面板 */}
        <div className="flex flex-wrap items-start gap-5">
          {/* 手机 */}
          <div className="shrink-0">
            <PhoneMock
              chats={chats}
              activeChat={chatTitle}
              messages={messages}
              mode={view}
              onSelectChat={openChat}
              onBack={() => setView("list")}
              draft={draft}
              onDraftChange={setDraft}
              onSend={(t) => send(t, "manual")}
              sending={!!sending}
              badge={ready ? "实时" : undefined}
            />
            <div className="mt-2 flex justify-center gap-2">
              <button
                onClick={() => setView("list")}
                className={`rounded-lg px-3 py-1 text-xs ${view === "list" ? "bg-[#3fb950]/20 text-[#3fb950]" : "text-[#6e7681] hover:text-[#8b949e]"}`}
              >
                会话列表
              </button>
              <button
                onClick={() => setView("chat")}
                className={`rounded-lg px-3 py-1 text-xs ${view === "chat" ? "bg-[#3fb950]/20 text-[#3fb950]" : "text-[#6e7681] hover:text-[#8b949e]"}`}
              >
                当前聊天
              </button>
            </div>
          </div>

          {/* 右侧面板 */}
          <div className="min-w-[320px] flex-1 space-y-4">
            {/* AI 起草 */}
            <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
              <div className="mb-3 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#3fb950]" />
                <span className="text-sm font-bold text-[#e6edf3]">AI 起草</span>
                {chatTitle && <span className="ml-auto truncate text-xs text-[#6e7681]">当前：{chatTitle}</span>}
              </div>
              {cands.length === 0 && (
                <p className="py-8 text-center text-xs text-[#6e7681]">
                  点页面顶部的「生成 3 条回复」
                </p>
              )}

              <div className="space-y-3">
                {cands.map((c, i) => (
                  <div key={i} className="rounded-lg border border-[#21262d] bg-[#010409] p-2.5">
                    <div className="mb-1.5 flex items-center gap-2">
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                        style={{ background: `${TONE_COLOR[c.tone] ?? "#8b949e"}22`, color: TONE_COLOR[c.tone] ?? "#8b949e" }}
                      >
                        {c.tone}
                      </span>
                      <button
                        onClick={() => setCands((cs) => cs.filter((_, j) => j !== i))}
                        className="ml-auto text-[#6e7681] hover:text-[#f85149]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    <BubbleCandidate
                      tone={c.tone}
                      text={c.text}
                      onSend={() => send(c.text, `${i}`)}
                      sending={sending === `${i}`}
                      disabled={!ready}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* 说明 */}
            <div className="flex items-start gap-2 rounded-xl border border-[#d29922]/30 bg-[#d29922]/8 px-4 py-3">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#d29922]" />
              <p className="text-xs leading-relaxed text-[#e6edf3]/80">
                半自动模式：<b className="text-[#d29922]">每条都要你点发送</b>才发出。只读取你当前打开的对话，不会自动切换、不会回复别人。
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
