import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircle, Send, Sparkles, X } from "lucide-react";
import { api } from "../lib/api";

/**
 * 浮动 AI 助手：右下角小气泡，任何页面都能点开问
 * 带数字分身（知识库）上下文
 */

type Msg = { role: "user" | "assistant"; content: string };

const QUICK = ["今天该做什么", "帮我写条朋友圈", "怎么回「太贵了」"];

export default function AssistantFab() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [msgs, busy]);

  async function ask(text?: string) {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    setInput("");
    const next: Msg[] = [...msgs, { role: "user", content: q }];
    setMsgs(next);
    setBusy(true);
    try {
      const r = await api.assistantAsk(q, msgs.slice(-8));
      setMsgs([...next, { role: "assistant", content: r.answer }]);
    } catch (e) {
      setMsgs([...next, { role: "assistant", content: `出错了：${e instanceof Error ? e.message : String(e)}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* 面板 */}
      {open && (
        <div
          className="fixed z-40 flex flex-col overflow-hidden rounded-2xl"
          style={{
            right: 20, bottom: 84, width: 380, height: 520,
            background: "var(--surface)",
            boxShadow: "0 12px 40px rgba(0,0,0,.22)",
            border: "1px solid var(--line)",
          }}
        >
          {/* 头 */}
          <div className="flex items-center gap-2 px-3.5 py-2.5 shrink-0"
            style={{ background: "var(--accent)", color: "#fff" }}>
            <Sparkles size={14} />
            <span style={{ fontSize: 13, fontWeight: 700 }}>AI 助手</span>
            <span style={{ fontSize: 10.5, opacity: 0.85 }}>带你的数字分身</span>
            <div className="ml-auto flex items-center gap-1.5">
              {msgs.length > 0 && (
                <button onClick={() => setMsgs([])} style={{ fontSize: 10.5, opacity: 0.85 }}>清空</button>
              )}
              <button onClick={() => setOpen(false)} style={{ display: "flex" }}>
                <X size={14} />
              </button>
            </div>
          </div>

          {/* 消息 */}
          <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-3">
            {msgs.length === 0 && (
              <div className="py-4">
                <p style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 10, lineHeight: 1.8 }}>
                  有什么要问的？我带着你的产品资料和话术，随时能答。
                </p>
                <div className="flex flex-col gap-1.5">
                  {QUICK.map((q) => (
                    <button key={q} onClick={() => ask(q)}
                      className="rounded-lg px-2.5 py-2 text-left"
                      style={{ fontSize: 11.5, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-2">
              {msgs.map((m, i) => (
                <div key={i} className="flex" style={{ justifyContent: m.role === "user" ? "flex-end" : "flex-start" }}>
                  <div
                    className="rounded-xl px-3 py-2"
                    style={{
                      maxWidth: "85%",
                      fontSize: 12, lineHeight: 1.7,
                      background: m.role === "user" ? "var(--accent)" : "var(--surface-2)",
                      color: m.role === "user" ? "#fff" : "var(--text)",
                      whiteSpace: "pre-wrap",
                    }}>
                    {m.content}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--faint)" }}>
                  <Loader2 size={11} className="animate-spin" /> 想一下…
                </div>
              )}
            </div>
          </div>

          {/* 输入 */}
          <div className="flex items-center gap-1.5 px-2.5 py-2 shrink-0"
            style={{ borderTop: "1px solid var(--line)" }}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }}
              placeholder="问点什么…"
              style={{
                flex: 1, padding: "7px 10px", fontSize: 12, borderRadius: 8,
                border: "1px solid var(--line)", background: "var(--surface-2)",
                color: "var(--text)", outline: "none",
              }}
            />
            <button onClick={() => ask()} disabled={busy || !input.trim()}
              className="flex items-center justify-center rounded-lg"
              style={{
                width: 30, height: 30, background: "var(--accent)", color: "#fff",
                opacity: busy || !input.trim() ? 0.45 : 1,
              }}>
              <Send size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 气泡 */}
      <button
        onClick={() => setOpen((v) => !v)}
        className="fixed z-40 flex items-center justify-center rounded-full"
        style={{
          right: 20, bottom: 20, width: 52, height: 52,
          background: open ? "var(--surface)" : "var(--accent)",
          color: open ? "var(--accent)" : "#fff",
          boxShadow: "0 6px 20px rgba(16,88,248,.32)",
          border: open ? "1px solid var(--accent-line)" : "none",
        }}
        title="AI 助手"
      >
        {open ? <X size={20} /> : <MessageCircle size={20} />}
      </button>
    </>
  );
}
