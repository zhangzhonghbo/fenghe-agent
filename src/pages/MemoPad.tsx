import { useCallback, useEffect, useState } from "react";
import {
  Check, Loader2, Notebook, Pin, Plus, Search, Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

type Memo = {
  id: string; title: string; content: string;
  pinned?: boolean; createdAt?: string; updatedAt?: string;
};

export default function MemoPad() {
  const toast = useToast();
  const [memos, setMemos] = useState<Memo[]>([]);
  const [draft, setDraft] = useState("");
  const [titleDraft, setTitleDraft] = useState("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDel, setPendingDel] = useState("");

  const load = useCallback(async () => {
    try {
      const list = await api.memoList();
      setMemos((list ?? []) as Memo[]);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function add() {
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    try {
      const t = titleDraft.trim() || text.split("\n")[0].slice(0, 20);
      await api.memoSave({ id: "", title: t, content: text, pinned: false } as never);
      setDraft("");
      setTitleDraft("");
      toast("ok", "已记下");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function togglePin(m: Memo) {
    try {
      await api.memoTogglePin(m.id);
      load();
    } catch { /* ignore */ }
  }

  async function del(m: Memo) {
    // 第一次点变成「再点一次」，第二次才真删（Tauri 里 window.confirm 会被拦截）
    if (pendingDel !== m.id) {
      setPendingDel(m.id);
      setTimeout(() => setPendingDel((cur) => (cur === m.id ? "" : cur)), 3000);
      return;
    }
    setPendingDel("");
    try {
      await api.memoDelete(m.id);
      toast("ok", "已删除");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const shown = memos
    .filter((m) => !q.trim() || m.title.includes(q) || m.content.includes(q))
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Notebook size={15} style={{ color: "var(--ok)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>备忘本</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>随手记，置顶的排最前</span>
        <span className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>{memos.length} 条</span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 760 }}>
          {/* 快速记 */}
          <div className="mb-4 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <input
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              placeholder="标题（可留空，自动取第一行）"
              style={{
                width: "100%", padding: "6px 10px", marginBottom: 6, fontSize: 12.5,
                borderRadius: 7, border: "1px solid var(--line)",
                background: "var(--surface-2)", color: "var(--text)", outline: "none",
              }}
            />
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") add(); }}
              rows={3}
              placeholder="记点什么…（⌘+Enter 保存）"
              style={{
                width: "100%", padding: "8px 10px", fontSize: 12.5, lineHeight: 1.7,
                borderRadius: 7, border: "1px solid var(--line)",
                background: "var(--surface-2)", color: "var(--text)",
                outline: "none", resize: "vertical", fontFamily: "inherit",
              }}
            />
            <div className="mt-2 flex items-center gap-2">
              <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{draft.length} 字</span>
              <button onClick={add} disabled={busy || !draft.trim()}
                className="ml-auto flex items-center gap-1 rounded-lg"
                style={{
                  padding: "6px 16px", fontSize: 12, fontWeight: 600,
                  background: "var(--ok)", color: "#fff",
                  opacity: busy || !draft.trim() ? 0.5 : 1,
                }}>
                {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} 记下
              </button>
            </div>
          </div>

          {/* 搜索 */}
          {memos.length > 0 && (
            <div className="mb-3 flex items-center gap-1.5 rounded-lg px-2.5"
              style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Search size={12} style={{ color: "var(--faint)" }} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索备忘…"
                style={{ flex: 1, padding: "6px 0", fontSize: 12, background: "transparent", border: "none", outline: "none", color: "var(--text)" }} />
            </div>
          )}

          {/* 列表 */}
          {shown.length === 0 && memos.length === 0 && (
            <div className="rounded-xl py-14 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Notebook size={26} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
              <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>还没有备忘</p>
              <p style={{ fontSize: 11, color: "var(--faint)", marginTop: 4 }}>
                上面写点什么，比如「明天问李姐新店进度」
              </p>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            {shown.map((m) => (
              <div key={m.id} className="rounded-xl p-3"
                style={{
                  background: "var(--surface)",
                  border: `1px solid ${m.pinned ? "var(--warn)" : "var(--line)"}`,
                }}>
                <div className="flex items-center gap-2 mb-1">
                  {m.pinned && <Pin size={11} style={{ color: "var(--warn)" }} />}
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)", flex: 1 }}>{m.title}</span>
                  {m.updatedAt && (
                    <span style={{ fontSize: 10, color: "var(--faint)" }}>
                      {new Date(m.updatedAt).toLocaleDateString("zh-CN")}
                    </span>
                  )}
                  <button onClick={() => togglePin(m)} title={m.pinned ? "取消置顶" : "置顶"}
                    style={{ color: m.pinned ? "var(--warn)" : "var(--faint)" }}>
                    <Pin size={11} />
                  </button>
                  <button onClick={() => { navigator.clipboard.writeText(m.content); toast("ok", "已复制"); }}
                    title="复制" style={{ color: "var(--faint)" }}>
                    <Check size={11} />
                  </button>
                  <button onClick={() => del(m)}
                    title={pendingDel === m.id ? "再点一次确认删除" : "删除"}
                    className="flex items-center gap-0.5 rounded"
                    style={{
                      padding: pendingDel === m.id ? "1px 6px" : 0,
                      fontSize: 10,
                      color: pendingDel === m.id ? "#fff" : "var(--faint)",
                      background: pendingDel === m.id ? "var(--danger)" : "transparent",
                    }}>
                    <Trash2 size={11} />
                    {pendingDel === m.id && "确认"}
                  </button>
                </div>
                <p style={{ fontSize: 12, lineHeight: 1.7, color: "var(--text-dim)", whiteSpace: "pre-wrap" }}>
                  {m.content}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
