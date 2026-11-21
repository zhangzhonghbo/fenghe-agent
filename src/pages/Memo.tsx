import { useCallback, useEffect, useMemo, useState } from "react";
import { Pin, PinOff, Plus, Save, Search, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { Markdown, useToast } from "../components/UI";
import type { MemoItem } from "../lib/types";

const EMPTY: MemoItem = {
  id: "",
  title: "",
  content: "",
  pinned: false,
  tags: [],
  source: "",
  createdAt: "",
  updatedAt: "",
};

/**
 * 工作备忘：重要信息备档。
 * 左列表（置顶/搜索）+ 右编辑器（Markdown 实时预览）；本地 memo.json 永不上传。
 */
export default function Memo() {
  const toast = useToast();
  const [items, setItems] = useState<MemoItem[]>([]);
  const [activeId, setActiveId] = useState("");
  const [draft, setDraft] = useState<MemoItem>({ ...EMPTY });
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState(false);
  const [dirty, setDirty] = useState(false);

  // 定时任务卡片「产物」chip 跳转：等数据加载后自动选中指定备忘
  useEffect(() => {
    const target = sessionStorage.getItem("fh-memo-highlight");
    if (!target || items.length === 0) return;
    sessionStorage.removeItem("fh-memo-highlight");
    const hit = items.find((m) => m.id === target);
    if (hit) select(hit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);

  useEffect(() => {
    api.memoList().then((list) => {
      setItems(list);
      if (list.length) select(list[0]);
    }).catch(() => {});
  }, []);

  function select(m: MemoItem) {
    setActiveId(m.id);
    setDraft({ ...m });
    setDirty(false);
  }

  function newMemo() {
    setActiveId("");
    setDraft({ ...EMPTY, title: "", content: "" });
    setDirty(false);
    setPreview(false);
  }

  const save = useCallback(async () => {
    if (!draft.title.trim() && !draft.content.trim()) {
      toast("info", "空备忘不用保存");
      return;
    }
    try {
      const saved = await api.memoSave({
        ...draft,
        title: draft.title.trim() || draft.content.trim().split("\n")[0].slice(0, 30),
      });
      setItems((prev) => {
        const others = prev.filter((m) => m.id !== saved.id);
        const next = [saved, ...others];
        next.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
        return next;
      });
      setActiveId(saved.id);
      setDraft(saved);
      setDirty(false);
      toast("ok", "备忘已保存");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [draft]);

  async function del(m: MemoItem) {
    try {
      await api.memoDelete(m.id);
      setItems((prev) => prev.filter((x) => x.id !== m.id));
      if (activeId === m.id) newMemo();
      toast("info", "已删除");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function togglePin(m: MemoItem) {
    try {
      const next = await api.memoTogglePin(m.id);
      setItems(next);
      if (activeId === m.id) setDraft((d) => ({ ...d, pinned: !m.pinned }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q) ||
        m.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [items, query]);

  const pinnedList = filtered.filter((m) => m.pinned);
  const restList = filtered.filter((m) => !m.pinned);

  function rowOf(m: MemoItem) {
    const active = m.id === activeId;
    return (
      <div
        key={m.id}
        className={`memo-row ${active ? "active" : ""}`}
        onClick={() => {
          select(m);
        }}
      >
        <div className="memo-row-main">
          <div className="memo-row-title">
            {m.pinned && <Pin size={11} style={{ color: "var(--accent)", flexShrink: 0 }} />}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {m.title || "无标题"}
            </span>
          </div>
          <div className="memo-row-meta">
            {m.source ? <span className="memo-src">{m.source}</span> : null}
            <span>{(m.updatedAt || "").slice(5, 10).replace("-", "/")}</span>
          </div>
        </div>
        <div className="memo-row-ops" onClick={(e) => e.stopPropagation()}>
          <button title={m.pinned ? "取消置顶" : "置顶"} onClick={() => togglePin(m)}>
            {m.pinned ? <PinOff size={12} /> : <Pin size={12} />}
          </button>
          <button title="删除" onClick={() => del(m)}>
            <Trash2 size={12} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="memo-page">
      {/* 左：列表 */}
      <div className="memo-list">
        <div className="memo-list-head">
          <div className="memo-search">
            <Search size={13} />
            <input placeholder="搜索备忘…" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && <X size={12} style={{ cursor: "pointer" }} onClick={() => setQuery("")} />}
          </div>
          <button className="btn primary sm" style={{ height: 28, flexShrink: 0 }} onClick={newMemo}>
            <Plus size={13} />
            新备忘
          </button>
        </div>
        <div className="memo-rows">
          {pinnedList.length > 0 && <div className="memo-group">置顶</div>}
          {pinnedList.map(rowOf)}
          {restList.length > 0 && (pinnedList.length > 0 || query) && <div className="memo-group">全部</div>}
          {restList.map(rowOf)}
          {filtered.length === 0 && (
            <div className="empty" style={{ padding: "32px 16px", textAlign: "center" }}>
              <div className="empty-title">还没有备忘</div>
              <div className="empty-desc">点「新备忘」创建，或在问AI/办公/开发的回答卡片上点「📌 存入备忘」一键摘录</div>
            </div>
          )}
        </div>
      </div>

      {/* 右：编辑器 */}
      <div className="memo-editor">
        <div className="memo-editor-head">
          <input
            className="memo-title-input"
            placeholder="标题"
            value={draft.title}
            onChange={(e) => {
              setDraft({ ...draft, title: e.target.value });
              setDirty(true);
            }}
          />
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            <button className="btn ghost sm" onClick={() => setPreview((v) => !v)}>
              {preview ? "编辑" : "预览"}
            </button>
            <button className="btn primary sm" onClick={save} disabled={!dirty}>
              <Save size={13} />
              保存
            </button>
          </div>
        </div>
        {draft.source && (
          <div className="memo-source-line">来源：{draft.source}</div>
        )}
        {preview ? (
          <div className="memo-preview md-body">
            <Markdown text={draft.content || "（空）"} />
          </div>
        ) : (
          <textarea
            className="memo-content-input"
            placeholder="用 Markdown 记录重要信息：接口地址、账号参数、结论要点、踩坑记录…"
            value={draft.content}
            onChange={(e) => {
              setDraft({ ...draft, content: e.target.value });
              setDirty(true);
            }}
          />
        )}
        <div className="memo-foot">
          {dirty ? "有未保存的修改" : activeId ? "已保存" : "新备忘"}
          <span style={{ opacity: 0.5 }}>· 数据仅存本机，不上传</span>
        </div>
      </div>
    </div>
  );
}
