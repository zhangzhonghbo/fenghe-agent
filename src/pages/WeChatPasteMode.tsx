import { useState } from "react";
import {
  AlertCircle, Check, ClipboardPaste, Copy, Loader2, MessageSquare, Sparkles,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

/**
 * 粘贴模式：不依赖系统辅助功能/微信桥接，全平台可用。
 *
 * 用法：客户在微信里复制对话 → 粘到这里 → AI 起草 3 条 → 复制走
 * 这是 Windows / Linux 的主路径；macOS 上作为直读模式的兜底。
 */

type Candidate = { tone: string; text: string };

export default function WeChatPasteMode({
  reason,
  onUseDirect,
}: {
  reason?: string;
  onUseDirect?: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [agentId, setAgentId] = useState("");
  const [agents, setAgents] = useState<{ id: string; name: string; emoji: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [copied, setCopied] = useState<number>(-1);

  // 岗位列表（懒加载一次）
  useState(() => {
    api.agentCardList().then((list) => {
      setAgents((list ?? []).filter((a) => a.id.startsWith("wx-"))
        .map((a) => ({ id: a.id, name: a.name, emoji: a.emoji || "🎯" })));
    }).catch(() => {});
  });

  async function generate() {
    if (!text.trim()) {
      toast("error", "先把微信里的对话粘贴进来");
      return;
    }
    setBusy(true);
    setCands([]);
    try {
      const r = await api.wxSuggestText(text, undefined, agentId || undefined);
      setCands(r.candidates ?? []);
      if (!r.candidates?.length) toast("error", "没有生成出可用回复，换个说法再试");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyOne(i: number, t: string) {
    try {
      await navigator.clipboard.writeText(t);
      setCopied(i);
      toast("ok", "已复制，回微信粘贴发送");
      setTimeout(() => setCopied(-1), 1800);
    } catch {
      toast("error", "复制失败，请手动选中复制");
    }
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 顶部 */}
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <MessageSquare size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>微信回复</span>
        <span className="rounded px-2 py-0.5"
          style={{ fontSize: 10.5, background: "var(--accent-soft)", color: "var(--accent)" }}>
          粘贴模式
        </span>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            style={{
              fontSize: 11.5, padding: "4px 8px", borderRadius: 6,
              border: "1px solid var(--line)", background: "var(--surface)",
              color: "var(--text)",
            }}
          >
            <option value="">🎯 通用客服</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>
            ))}
          </select>
          {onUseDirect && (
            <button onClick={onUseDirect} style={{ fontSize: 11, color: "var(--accent)" }}>
              试试直读模式
            </button>
          )}
        </div>
      </div>

      {reason && (
        <div className="flex items-start gap-2 px-5 py-2 shrink-0"
          style={{ background: "rgba(217,138,0,.07)", borderBottom: "1px solid rgba(217,138,0,.2)" }}>
          <AlertCircle size={13} style={{ color: "var(--warn)", marginTop: 2 }} />
          <span style={{ fontSize: 11.5, color: "var(--text-dim)", lineHeight: 1.7 }}>{reason}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 760 }}>
          {/* 步骤提示 */}
          <div className="mb-3 flex items-center gap-2 rounded-lg px-3 py-2"
            style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
            <span style={{ fontSize: 11.5, color: "var(--text-dim)", lineHeight: 1.7 }}>
              <b>怎么用：</b>在微信里按住拖动选中最近的对话 → <b>⌘C 复制</b> → 粘到下面 → 点「生成回复」。
              可以带上「我：」「对方：」前缀，AI 分得更准。
            </span>
          </div>

          {/* 粘贴区 */}
          <div className="relative">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={9}
              placeholder={"客户：你们这个一年多少钱？\n我：分两档，看你要哪种\n客户：先说说有什么区别"}
              style={{
                width: "100%", padding: "12px 14px", fontSize: 13, lineHeight: 1.8,
                borderRadius: 10, border: "1px solid var(--line)",
                background: "var(--surface)", color: "var(--text)",
                outline: "none", resize: "vertical", fontFamily: "inherit",
              }}
            />
            <div className="absolute flex items-center gap-2" style={{ right: 10, top: 10 }}>
              <button
                onClick={async () => {
                  try {
                    const t = await navigator.clipboard.readText();
                    if (t) { setText(t); toast("ok", "已粘贴剪贴板内容"); }
                    else toast("error", "剪贴板是空的");
                  } catch {
                    toast("error", "读取剪贴板被拒绝，请手动 ⌘V 粘贴");
                  }
                }}
                className="flex items-center gap-1 rounded-lg"
                style={{
                  padding: "4px 10px", fontSize: 11,
                  background: "var(--surface-2)", border: "1px solid var(--line)",
                  color: "var(--text-dim)",
                }}
              >
                <ClipboardPaste size={11} /> 读剪贴板
              </button>
            </div>
          </div>

          {/* 生成按钮 */}
          <div className="mt-3 flex items-center gap-2">
            <button
              onClick={generate}
              disabled={busy}
              className="flex items-center gap-2 rounded-lg"
              style={{
                padding: "8px 20px", fontSize: 13, fontWeight: 700,
                background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1,
              }}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {busy ? "起草中…" : "生成回复"}
            </button>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>
              {text.length} 字 · 只读你粘贴的内容，不会碰微信
            </span>
          </div>

          {/* 结果 */}
          {cands.length > 0 && (
            <div className="mt-5">
              <div className="mb-2 flex items-center gap-2">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>建议回复</span>
                <span style={{ fontSize: 11, color: "var(--faint)" }}>{cands.length} 条 · 复制后回微信发送</span>
              </div>
              <div className="flex flex-col gap-2">
                {cands.map((c, i) => (
                  <div key={i} className="rounded-xl p-3.5"
                    style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div className="mb-1.5 flex items-center gap-2">
                      <span className="rounded"
                        style={{
                          padding: "1px 8px", fontSize: 10.5, fontWeight: 700,
                          background: "var(--accent-soft)", color: "var(--accent)",
                        }}>
                        {c.tone}
                      </span>
                      <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{c.text.length} 字</span>
                      <button
                        onClick={() => copyOne(i, c.text)}
                        className="ml-auto flex items-center gap-1 rounded-lg"
                        style={{
                          padding: "4px 12px", fontSize: 11.5, fontWeight: 600,
                          background: copied === i ? "var(--ok)" : "var(--accent)",
                          color: "#fff",
                        }}
                      >
                        {copied === i ? <Check size={11} /> : <Copy size={11} />}
                        {copied === i ? "已复制" : "复制"}
                      </button>
                    </div>
                    <p style={{ fontSize: 13, lineHeight: 1.8, color: "var(--text)", whiteSpace: "pre-wrap" }}>
                      {c.text}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 说明 */}
          <div className="mt-6 rounded-lg px-3 py-2.5"
            style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
            <p style={{ fontSize: 11, lineHeight: 1.9, color: "var(--muted)" }}>
              粘贴模式不需要任何系统授权，也不读你的微信——只有你主动粘贴的内容会被处理。
              <br />macOS 用户可以用「直读模式」省掉复制粘贴这一步。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
