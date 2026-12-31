import { useEffect, useRef, useState } from "react";
import {
  ClipboardPaste, Copy, Sparkles, Loader2, Trash2, History, ShieldCheck, CircleAlert, Wand2,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import type { ReplyDraft } from "../lib/types";

/**
 * 回复助手：粘贴客户消息 → 生成 3 条候选 → 你复制后手动发出。
 *
 * 设计红线：本页**永不自动发送**，也不与微信进程交互。
 * 输入来自你粘贴的文字，输出复制到剪贴板，发送永远由你在微信里手动完成。
 */

const TONE_STYLE: Record<string, { color: string; desc: string }> = {
  简洁: { color: "#3fb950", desc: "20-40 字，直接给结论或下一步" },
  详细: { color: "#58a6ff", desc: "60-100 字，给理由和具体动作" },
  安抚: { color: "#d29922", desc: "先接住情绪，再谈方案" },
};

export default function ReplyAssist() {
  const toast = useToast();
  const [incoming, setIncoming] = useState("");
  const [extra, setExtra] = useState("");
  const [showExtra, setShowExtra] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const [history, setHistory] = useState<ReplyDraft[]>([]);
  const [copied, setCopied] = useState<string>("");
  /** 人工改稿：key -> 改后的文字 */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    api.replyAssistHistory().then(setHistory).catch(() => {});
  }, []);

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast("error", "剪贴板是空的，请先在微信里复制客户的消息");
        return;
      }
      setIncoming(text.trim());
      toast("ok", `已粘贴 ${text.trim().length} 字`);
      inputRef.current?.focus();
    } catch {
      toast("error", "读取剪贴板失败，请手动粘贴（Cmd+V）");
      inputRef.current?.focus();
    }
  }

  async function generate() {
    if (!incoming.trim()) {
      toast("error", "请先粘贴客户的消息");
      return;
    }
    setBusy(true);
    setDraft(null);
    try {
      const d = await api.replyAssistGenerate(incoming.trim(), showExtra ? extra.trim() : undefined);
      setDraft(d);
      const list = await api.replyAssistSave(d);
      setHistory(list);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(""), 1800);
      toast("ok", "已复制，切到微信 Cmd+V 发出");
    } catch {
      toast("error", "复制失败，请手动选中复制");
    }
  }

  async function clearHistory() {
    try {
      await api.replyAssistClear();
      setHistory([]);
      toast("ok", "历史已清空");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-8">
        {/* 头部 */}
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#3fb950]/15">
            <Wand2 className="h-5 w-5 text-[#3fb950]" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#e6edf3]">回复助手</h1>
            <p className="text-xs text-[#8b949e]">粘贴客户消息，给你 3 条可以直接发的回复</p>
          </div>
        </div>

        {/* 安全声明 */}
        <div className="mb-5 flex items-start gap-2 rounded-xl border border-[#3fb950]/30 bg-[#3fb950]/8 px-4 py-3">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#3fb950]" />
          <p className="text-xs leading-relaxed text-[#e6edf3]/80">
            本工具<span className="font-bold text-[#3fb950]">不会自动发送任何消息</span>，也不读取微信数据。
            它只处理你粘贴进来的文字，回复由你自己复制后在微信里发出——所以没有封号风险。
          </p>
        </div>

        {/* 输入区 */}
        <div className="mb-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold text-[#8b949e]">客户发来的消息</span>
            <button
              onClick={pasteFromClipboard}
              className="flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
            >
              <ClipboardPaste className="h-3.5 w-3.5" /> 从剪贴板粘贴
            </button>
          </div>
          <textarea
            ref={inputRef}
            value={incoming}
            onChange={(e) => setIncoming(e.target.value)}
            rows={4}
            placeholder="在微信里选中客户的消息 → Cmd+C → 点上面的「从剪贴板粘贴」，或直接粘贴到这里"
            className="w-full resize-none rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm leading-relaxed text-[#e6edf3] outline-none focus:border-[#3fb950]"
          />
          <div className="mt-1 text-right text-xs text-[#6e7681]">{incoming.trim().length} 字</div>

          {/* 补充背景（可选） */}
          <div className="mt-3 border-t border-[#21262d] pt-3">
            <button
              onClick={() => setShowExtra((v) => !v)}
              className="text-xs text-[#6e7681] hover:text-[#8b949e]"
            >
              {showExtra ? "− 收起补充背景" : "+ 补充背景（可选，让回复更准）"}
            </button>
            {showExtra && (
              <textarea
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                rows={2}
                placeholder="例如：这个客户是老客户，已经用了两年；或者：这个单子我们暂时没货"
                className="mt-2 w-full resize-none rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-xs text-[#8b949e] outline-none focus:border-[#3fb950]"
              />
            )}
          </div>

          <button
            onClick={generate}
            disabled={busy || !incoming.trim()}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[#3fb950] py-2.5 text-sm font-bold text-[#0a0c10] disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {busy ? "正在想回复…" : "生成 3 条回复"}
          </button>
        </div>

        {/* 候选 */}
        {draft && (
          <div className="mb-6 space-y-3">
            <div className="text-xs font-bold text-[#8b949e]">复制一条，切到微信发出去</div>
            {draft.candidates.map((c, i) => {
              const style = TONE_STYLE[c.tone] ?? { color: "#8b949e", desc: "" };
              const key = `${draft.id}-${i}`;
              return (
                <div
                  key={key}
                  className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4 transition hover:border-[#3fb950]/50"
                >
                  <div className="mb-2 flex items-center gap-2">
                    <span
                      className="rounded px-2 py-0.5 text-xs font-bold"
                      style={{ background: `${style.color}22`, color: style.color }}
                    >
                      {c.tone}
                    </span>
                    <span className="text-xs text-[#6e7681]">{style.desc}</span>
                    <button
                      onClick={() => copyText(edits[key] ?? c.text, key)}
                      className="ml-auto flex items-center gap-1 rounded-lg border border-[#30363d] px-2.5 py-1 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copied === key ? "已复制" : "复制"}
                    </button>
                  </div>
                  <textarea
                    value={edits[key] ?? c.text}
                    onChange={(e) => setEdits((m) => ({ ...m, [key]: e.target.value }))}
                    rows={3}
                    className="w-full rounded-lg border border-[#30363d] bg-[#0d1117] px-2.5 py-2 text-sm leading-relaxed text-[#e6edf3] outline-none focus:border-[#3fb950]"
                    style={{ resize: "vertical", fontFamily: "inherit" }}
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* 历史 */}
        {history.length > 0 && (
          <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
            <div className="mb-3 flex items-center gap-2">
              <History className="h-4 w-4 text-[#8b949e]" />
              <span className="text-xs font-bold text-[#8b949e]">最近回复</span>
              <button
                onClick={clearHistory}
                className="ml-auto flex items-center gap-1 text-xs text-[#6e7681] hover:text-[#f85149]"
              >
                <Trash2 className="h-3.5 w-3.5" /> 清空
              </button>
            </div>
            <div className="space-y-2">
              {history.slice(0, 8).map((h) => (
                <div key={h.id} className="rounded-lg border border-[#21262d] bg-[#010409] p-3">
                  <div className="mb-1 text-xs text-[#6e7681]">
                    {h.at.slice(0, 16).replace("T", " ")} · {h.incoming.slice(0, 40)}
                    {h.incoming.length > 40 ? "…" : ""}
                  </div>
                  {h.candidates[0] && (
                    <div className="flex items-start gap-2">
                      <p className="flex-1 text-xs leading-relaxed text-[#8b949e]">{h.candidates[0].text}</p>
                      <button
                        onClick={() => copyText(h.candidates[0].text, `h-${h.id}`)}
                        className="shrink-0 rounded border border-[#30363d] px-2 py-0.5 text-xs text-[#6e7681] hover:text-[#3fb950]"
                      >
                        {copied === `h-${h.id}` ? "已复制" : "复制"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 使用提示 */}
        <div className="mt-5 flex items-start gap-2 rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2.5">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6e7681]" />
          <p className="text-xs leading-relaxed text-[#6e7681]">
            回复质量取决于「知识库」里有多少你的真实资料。去「知识库」导入产品介绍、价格口径、常见问题，
            回复会明显更准；没有资料时它会倾向于说「我确认下」，这是故意的——宁可不答，也不编。
          </p>
        </div>
      </div>
    </div>
  );
}
