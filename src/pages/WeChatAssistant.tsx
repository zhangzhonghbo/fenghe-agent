import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check, CircleAlert, Loader2, MessageSquare, RefreshCw, Send, ShieldAlert, Sparkles, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import { useApp } from "../lib/store";

/**
 * 微信助手（半自动 A 版）
 *
 * 工作方式：
 *   你在微信里点开一个对话 → 平台读取该对话 → AI 生成 3 条候选 → 你点「发送」
 *
 * 设计红线：
 *   - 只操作**当前已打开**的聊天，绝不自动切换会话
 *   - 绝不自动发送，每一条都必须由你点击确认
 */

type Msg = { kind: string; text: string };
type Cand = { tone: string; text: string };

const TONE_STYLE: Record<string, string> = {
  简洁: "#3fb950",
  详细: "#58a6ff",
  安抚: "#d29922",
};

export default function WeChatAssistant() {
  const toast = useToast();
  const { settings } = useApp();
  const [status, setStatus] = useState<{
    trusted: boolean;
    wechatRunning: boolean;
    chatOpen?: boolean;
    chatTitle?: string;
  } | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [chatTitle, setChatTitle] = useState("");
  const [cands, setCands] = useState<Cand[]>([]);
  const [busyRead, setBusyRead] = useState(false);
  const [busyGen, setBusyGen] = useState(false);
  const [sending, setSending] = useState<string>("");
  const [extra, setExtra] = useState("");
  const [showExtra, setShowExtra] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setBusyRead(true);
    try {
      const st = await api.wxStatus();
      setStatus(st);
      if (st.trusted && st.wechatRunning && st.chatOpen) {
        const cur = await api.wxCurrent();
        setChatTitle(cur.chatTitle ?? "");
        setMessages(cur.messages ?? []);
      } else {
        setMessages([]);
        setChatTitle(st.chatTitle ?? "");
      }
    } catch (e) {
      if (!silent) toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setBusyRead(false);
    }
  }, [toast]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 自动刷新（2.5s）：只在页面可见且开关打开时
  useEffect(() => {
    if (!autoRefresh) return;
    timer.current = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh(true);
    }, 2500);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [autoRefresh, refresh]);

  async function generate() {
    setBusyGen(true);
    setCands([]);
    try {
      const r = await api.wxSuggest(showExtra ? extra.trim() : undefined);
      setCands(r.candidates ?? []);
      if (!r.candidates?.length) toast("error", "没有生成可用回复，请重试");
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
        toast("ok", `已发送到「${r.chatTitle}」`);
        setCands([]);
        window.setTimeout(() => refresh(true), 800);
      } else {
        toast("error", "发送可能失败，请到微信里确认");
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setSending("");
    }
  }

  const ready = status?.trusted && status?.wechatRunning && status?.chatOpen;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 py-7">
        {/* 头部 */}
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#3fb950]/15">
            <MessageSquare className="h-5 w-5 text-[#3fb950]" />
          </div>
          <div className="flex-1">
            <h1 className="text-lg font-bold text-[#e6edf3]">微信助手</h1>
            <p className="text-xs text-[#8b949e]">在微信里打开对话，这里自动读取并帮你起草回复</p>
          </div>
          {settings?.llm && (
            <span
              className="rounded-full px-2.5 py-1 text-xs"
              style={{
                background: settings.llm.mode === "ollama" ? "#d29922" + "22" : "#58a6ff22",
                color: settings.llm.mode === "ollama" ? "#d29922" : "#58a6ff",
              }}
              title={
                settings.llm.mode === "ollama"
                  ? `本地：${settings.llm.ollamaModel}`
                  : `${settings.llm.byokModel}`
              }
            >
              {settings.llm.mode === "ollama" ? "本地模型" : "云端模型"}
            </span>
          )}
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#8b949e]">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="accent-[#3fb950]"
            />
            自动刷新
          </label>
          <button
            onClick={() => refresh()}
            disabled={busyRead}
            className="flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1.5 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyRead ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>

        {/* 安全声明 */}
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#d29922]/30 bg-[#d29922]/8 px-4 py-2.5">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#d29922]" />
          <p className="text-xs leading-relaxed text-[#e6edf3]/80">
            半自动模式：<span className="font-bold text-[#d29922]">每一条消息都必须你点「发送」才会发出</span>，
            平台只读取你<span className="font-bold">当前打开</span>的那个对话，不会自动切换会话或回复他人。
          </p>
        </div>

        {/* 状态 */}
        {status && (
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <Badge ok={status.trusted} label={status.trusted ? "辅助功能已授权" : "缺少辅助功能权限"} />
            <Badge ok={status.wechatRunning} label={status.wechatRunning ? "微信运行中" : "微信未运行"} />
            <Badge ok={!!status.chatOpen} label={status.chatOpen ? "已打开对话" : "未打开对话"} />
            {chatTitle && (
              <span className="ml-1 rounded bg-[#161b22] px-2 py-0.5 text-[#e6edf3]">当前：{chatTitle}</span>
            )}
          </div>
        )}

        {/* 未就绪提示 */}
        {status && !ready && (
          <div className="mb-4 rounded-xl border border-[#f85149]/30 bg-[#f85149]/8 px-4 py-3">
            <div className="mb-1 flex items-center gap-2 text-sm font-bold text-[#f85149]">
              <CircleAlert className="h-4 w-4" />
              {!status.trusted
                ? "还没有授权辅助功能"
                : !status.wechatRunning
                  ? "微信没有在运行"
                  : "微信里还没打开对话"}
            </div>
            <p className="text-xs leading-relaxed text-[#e6edf3]/70">
              {!status.trusted
                ? "到 系统设置 → 隐私与安全性 → 辅助功能 里勾选 WxBridge，然后点上面的「刷新」。"
                : !status.wechatRunning
                  ? "请先打开微信并登录。"
                  : "在微信里点开一个要回复的对话，这里会自动读出来（不会切换你的会话）。"}
            </p>
          </div>
        )}

        {/* 聊天内容 */}
        {ready && (
          <div className="mb-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-[#8b949e]">对话内容</span>
              <span className="text-xs text-[#6e7681]">{messages.length} 条</span>
            </div>
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {messages.length === 0 && <p className="py-4 text-center text-xs text-[#6e7681]">这个对话还没有消息</p>}
              {messages.map((m, i) => {
                if (m.kind === "time")
                  return (
                    <div key={i} className="py-1 text-center text-xs text-[#6e7681]">
                      {m.text}
                    </div>
                  );
                if (m.kind === "media")
                  return (
                    <div key={i} className="text-xs italic text-[#6e7681]">
                      [ {m.text} ]
                    </div>
                  );
                return (
                  <div
                    key={i}
                    className="rounded-lg bg-[#161b22] px-3 py-2 text-sm leading-relaxed text-[#e6edf3]"
                  >
                    {m.text}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 生成区 */}
        {ready && (
          <div className="mb-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
            <button
              onClick={() => setShowExtra((v) => !v)}
              className="mb-2 text-xs text-[#6e7681] hover:text-[#8b949e]"
            >
              {showExtra ? "− 收起补充背景" : "+ 补充背景（可选，让回复更准）"}
            </button>
            {showExtra && (
              <textarea
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                rows={2}
                placeholder="例如：这个客户是老客户；这单暂时没货"
                className="mb-3 w-full resize-none rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-xs text-[#8b949e] outline-none focus:border-[#3fb950]"
              />
            )}
            <button
              onClick={generate}
              disabled={busyGen}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#3fb950] py-2.5 text-sm font-bold text-[#0a0c10] disabled:opacity-40"
            >
              {busyGen ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {busyGen ? "正在想回复…" : "生成 3 条回复"}
            </button>
          </div>
        )}

        {/* 候选 */}
        {cands.length > 0 && (
          <div className="space-y-3">
            <div className="text-xs font-bold text-[#8b949e]">点「发送」直接发到微信</div>
            {cands.map((c, i) => {
              const color = TONE_STYLE[c.tone] ?? "#8b949e";
              const key = `${i}-${c.tone}`;
              return (
                <div
                  key={key}
                  className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4 transition hover:border-[#3fb950]/50"
                >
                  <div className="mb-2 flex items-center gap-2">
                    <span
                      className="rounded px-2 py-0.5 text-xs font-bold"
                      style={{ background: `${color}22`, color }}
                    >
                      {c.tone}
                    </span>
                    <button
                      onClick={() => send(c.text, key)}
                      disabled={!!sending}
                      className="ml-auto flex items-center gap-1.5 rounded-lg bg-[#3fb950] px-3 py-1.5 text-xs font-bold text-[#0a0c10] disabled:opacity-40"
                    >
                      {sending === key ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      {sending === key ? "发送中" : "发送"}
                    </button>
                    <button
                      onClick={() => setCands((cs) => cs.filter((_, j) => j !== i))}
                      className="rounded-lg border border-[#30363d] p-1.5 text-[#6e7681] hover:text-[#f85149]"
                      title="不要这条"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#e6edf3]">{c.text}</p>
                </div>
              );
            })}
          </div>
        )}

        {/* 提示 */}
        <div className="mt-5 rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2.5">
          <p className="text-xs leading-relaxed text-[#6e7681]">
            回复质量取决于「知识库」里有多少你的真实资料。没有资料时它会倾向说「我确认下」——这是故意设计的，宁可不答也不编。
          </p>
        </div>
      </div>
    </div>
  );
}

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
        ok ? "bg-[#3fb950]/15 text-[#3fb950]" : "bg-[#f85149]/15 text-[#f85149]"
      }`}
    >
      {ok ? <Check className="h-3 w-3" /> : <CircleAlert className="h-3 w-3" />}
      {label}
    </span>
  );
}
