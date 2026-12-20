import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, Check, ChevronDown, Download, Loader2, RefreshCw, Sparkles,
  Trash2, Users, Wand2, Search,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 通讯录：提取 → 自动入库 → AI 分类 → 按标签查看
 *
 * 关键设计：提取到的联系人**立刻入库**（标签=未分类），
 * 所以退出页面、重启应用都不会丢。分类只是给它们换标签。
 */

type Friend = {
  id: string; name: string; honorific: string; tags: string[];
  note: string; lastGreetAt: string; enabled: boolean; toneGroup?: string;
};

const CATEGORIES = ["未分类", "客户", "同行", "朋友", "家人", "服务商", "其他"];
const CAT_COLOR: Record<string, string> = {
  未分类: "var(--faint)", 客户: "var(--accent)", 同行: "var(--violet)",
  朋友: "var(--ok)", 家人: "var(--danger)", 服务商: "var(--warn)", 其他: "var(--muted)",
};

export default function Contacts() {
  const toast = useToast();
  const [friends, setFriends] = useState<Friend[]>([]);
  const [busy, setBusy] = useState<"" | "extract" | "classify">("");
  const [progress, setProgress] = useState("");
  const [count, setCount] = useState(0);
  const [totalRows, setTotalRows] = useState(0);
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState("");
  const unlisten = useRef<null | (() => void)>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.friendList();
      setFriends(r.friends ?? []);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => {
    load();
    (async () => {
      const un = await onEvent<{ level: string; message: string; count?: number; totalRows?: number }>(
        "contacts-progress",
        (p) => {
          if (!p) return;
          setProgress(p.message);
          if (typeof p.count === "number") setCount(p.count);
          if (typeof p.totalRows === "number" && p.totalRows > 0) setTotalRows(p.totalRows);
        }
      );
      unlisten.current = un;
    })();
    return () => unlisten.current?.();
  }, [load]);

  async function extractAll() {
    setBusy("extract");
    setProgress("正在切换到通讯录…");
    setCount(0);
    setTotalRows(0);
    try {
      const r = await api.wxContactsExtractAll();
      const names: string[] = r.contacts ?? [];
      if (names.length === 0) {
        toast("error", "没读到联系人，请确认微信已打开并授权辅助功能");
      } else {
        // 立刻入库，保证不丢
        const imp = await api.friendImportRaw(names);
        toast("ok", `提取 ${names.length} 位，新增 ${imp.added} 位（共 ${imp.total} 位）`);
      }
      await load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function classifyUncategorized() {
    let todo = friends.filter((f) => (f.tags?.[0] ?? "未分类") === "未分类").map((f) => f.name);
    let reclassify = false;
    if (todo.length === 0) {
      if (friends.length === 0) { toast("error", "还没有联系人，先提取"); return; }
      // 全部已分类 → 重新分类全部
      todo = friends.map((f) => f.name);
      reclassify = true;
    }
    setBusy("classify");
    setProgress(`AI 正在${reclassify ? "重新" : ""}分类 ${todo.length} 位…`);
    try {
      const r = await api.friendClassify(todo);
      if ((r.items?.length ?? 0) === 0) {
        toast("error", "分类没有返回结果，请重试");
      } else {
        const imp = await api.friendImportClassified(r.items as unknown as Record<string, unknown>[]);
        toast("ok", `分类完成：更新 ${imp.updated} 位，新增 ${imp.added} 位`);
      }
      await load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  const catOf = (f: Friend) => f.tags?.[0] || "未分类";
  const counts: Record<string, number> = {};
  for (const f of friends) {
    const c = catOf(f);
    counts[c] = (counts[c] ?? 0) + 1;
  }

  const shown = friends
    .filter((f) => filter === "全部" || catOf(f) === filter)
    .filter((f) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return f.name.toLowerCase().includes(q)
        || (f.honorific || "").toLowerCase().includes(q)
        || (f.note || "").toLowerCase().includes(q);
    });

  const uncategorized = counts["未分类"] ?? 0;

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 顶部 */}
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Users size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>通讯录</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          共 {friends.length} 位{uncategorized > 0 && `，${uncategorized} 位未分类`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={classifyUncategorized} disabled={!!busy || friends.length === 0}
            className="flex items-center gap-1.5 rounded-lg"
            title={uncategorized === 0 && friends.length > 0 ? "所有人都已分类，点这里重新分类" : "用 AI 给未分类的联系人打标签"}
            style={{
              padding: "6px 13px", fontSize: 12, fontWeight: 600,
              background: "var(--violet)", color: "#fff",
              opacity: busy || friends.length === 0 ? 0.5 : 1,
            }}>
            {busy === "classify" ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
            {busy === "classify"
              ? "分类中…"
              : uncategorized > 0 ? `AI 分类 ${uncategorized} 位` : "重新分类全部"}
          </button>
          <button onClick={extractAll} disabled={!!busy}
            className="flex items-center gap-1.5 rounded-lg"
            style={{ padding: "6px 13px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
            {busy === "extract" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
            {busy === "extract" ? "提取中…" : "提取全部联系人"}
          </button>
          <button onClick={async () => {
            try {
              const r = await api.contactsExportCsv(false);
              toast("ok", `已导出 ${r.count} 位到 ${r.path}`);
              await api.revealFile(r.path).catch(() => {});
            } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
          }} disabled={friends.length === 0}
            className="flex items-center gap-1.5 rounded-lg"
            style={{ padding: "6px 13px", fontSize: 12, fontWeight: 600, border: "1px solid var(--ok)55", color: "var(--ok)", background: "var(--ok)10", opacity: friends.length === 0 ? 0.45 : 1 }}>
            <Download size={12} /> 导出 CSV
          </button>
        </div>
      </div>

      {/* 提示 */}
      <div className="flex items-start gap-2 px-5 py-2 shrink-0"
        style={{ background: "rgba(217,138,0,.06)", borderBottom: "1px solid rgba(217,138,0,.2)" }}>
        <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
        <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
          提取会切到微信「通讯录」并自动往下滚，约 4-6 分钟。期间微信在前台，请不要操作。
          提取到的联系人会**立刻保存**，中途中断也不会丢，再点一次会接着补全。
        </span>
      </div>

      {/* 进度 */}
      {busy && (
        <div className="flex items-center gap-2 px-5 py-2 shrink-0"
          style={{ background: "var(--accent-soft)", borderBottom: "1px solid var(--accent-line)" }}>
          <Loader2 size={12} className="animate-spin" style={{ color: "var(--accent)" }} />
          <span style={{ fontSize: 11.5, color: "var(--accent)" }}>
            {progress}
            {busy === "extract" && totalRows > 0 && `（列表共 ${totalRows} 行）`}
          </span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-5 py-3">
        <div className="mx-auto" style={{ maxWidth: 900 }}>
          {/* 搜索 + 标签筛选 */}
          {friends.length > 0 && (
            <>
              <div className="mb-2 flex items-center gap-1.5 rounded-lg px-2.5"
                style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <Search size={12} style={{ color: "var(--faint)" }} />
                <input value={query} onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索名字 / 尊称 / 备注…"
                  style={{ flex: 1, padding: "6px 0", fontSize: 12, background: "transparent", border: "none", outline: "none", color: "var(--text)" }} />
                {query && (
                  <button onClick={() => setQuery("")} style={{ fontSize: 11, color: "var(--faint)" }}>清空</button>
                )}
              </div>

              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                {["全部", ...CATEGORIES.filter((c) => (counts[c] ?? 0) > 0)].map((c) => {
                  const n = c === "全部" ? friends.length : (counts[c] ?? 0);
                  const on = filter === c;
                  return (
                    <button key={c} onClick={() => setFilter(c)}
                      className="rounded-full"
                      style={{
                        padding: "3px 12px", fontSize: 11.5,
                        background: on ? (CAT_COLOR[c] ?? "var(--accent)") : "var(--surface)",
                        color: on ? "#fff" : "var(--text-dim)",
                        border: `1px solid ${on ? "transparent" : "var(--line)"}`,
                        fontWeight: on ? 700 : 500,
                      }}>
                      {c} {n}
                    </button>
                  );
                })}
                <span className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>
                  显示 {shown.length} 位
                </span>
              </div>

              {/* 列表 */}
              <div className="flex flex-col gap-1">
                {shown.map((f) => {
                  const cat = catOf(f);
                  const open = expanded === f.id;
                  return (
                    <div key={f.id} className="rounded-lg overflow-hidden"
                      style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                      <button onClick={() => setExpanded(open ? "" : f.id)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left">
                        <span className="shrink-0 rounded"
                          style={{
                            padding: "1px 7px", fontSize: 10, fontWeight: 700,
                            background: `${CAT_COLOR[cat] ?? "var(--muted)"}14`,
                            color: CAT_COLOR[cat] ?? "var(--muted)",
                          }}>
                          {cat}
                        </span>
                        <span className="min-w-0" style={{ fontSize: 12.5, color: "var(--text)", flex: 1 }}>
                          {f.honorific || f.name}
                          {f.honorific && (
                            <span style={{ fontSize: 11, color: "var(--faint)", marginLeft: 6 }}>{f.name}</span>
                          )}
                        </span>
                        {f.note && (
                          <span className="truncate" style={{ fontSize: 10.5, color: "var(--faint)", maxWidth: 200 }}>
                            {f.note}
                          </span>
                        )}
                        <ChevronDown size={12} style={{ color: "var(--faint)", transform: open ? "rotate(180deg)" : "none", transition: ".15s" }} />
                      </button>
                      {open && (
                        <Editor friend={f} onSaved={load} toast={toast} />
                      )}
                    </div>
                  );
                })}
              </div>

              {shown.length === 0 && (
                <p style={{ fontSize: 12, color: "var(--faint)", textAlign: "center", padding: "24px 0" }}>
                  这个标签下没有联系人
                </p>
              )}
            </>
          )}

          {/* 空状态 */}
          {friends.length === 0 && !busy && (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Users size={28} style={{ color: "var(--faint)", margin: "0 auto 10px" }} />
              <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 6 }}>还没有联系人</p>
              <p style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.9 }}>
                点右上「提取全部联系人」，从微信通讯录读取所有人<br />
                读完会立刻保存，然后可以「AI 分类」打上客户/同行/朋友等标签
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Editor({ friend, onSaved, toast }: {
  friend: Friend; onSaved: () => void; toast: (k: "ok" | "error", m: string) => void;
}) {
  const [honorific, setHonorific] = useState(friend.honorific);
  const [note, setNote] = useState(friend.note);
  const [cat, setCat] = useState(friend.tags?.[0] ?? "未分类");
  const [saving, setSaving] = useState(false);
  const [phone, setPhone] = useState("");
  const [wxid, setWxid] = useState("");

  useEffect(() => {
    api.contactExtraAll()
      .then((r) => {
        const e = r.map?.[friend.id];
        if (e) { setPhone(e.phone ?? ""); setWxid(e.wechatId ?? ""); }
      })
      .catch(() => {});
  }, [friend.id]);

  async function save() {
    setSaving(true);
    try {
      await api.friendSave({ ...friend, honorific, note, tags: [cat] });
      await api.contactExtraSet(friend.id, phone, wxid);
      toast("ok", "已保存");
      onSaved();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  return (
    <div className="px-3 pb-3" style={{ borderTop: "1px solid var(--line)" }}>
      <div className="mt-2.5 mb-2 grid gap-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <div>
          <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>手机号</label>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="138…"
            style={{ width: "100%", padding: "5px 9px", fontSize: 12, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>微信号</label>
          <input value={wxid} onChange={(e) => setWxid(e.target.value)} placeholder="wxid 或自定义号"
            style={{ width: "100%", padding: "5px 9px", fontSize: 12, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
        </div>
      </div>

      <div className="mt-2.5 mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>标签</label>
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button key={c} onClick={() => setCat(c)}
              className="rounded-lg"
              style={{
                padding: "3px 10px", fontSize: 11.5,
                background: cat === c ? (CAT_COLOR[c] ?? "var(--accent)") : "var(--surface-2)",
                color: cat === c ? "#fff" : "var(--text-dim)",
                border: `1px solid ${cat === c ? "transparent" : "var(--line)"}`,
              }}>
              {c}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>尊称</label>
        <input value={honorific} onChange={(e) => setHonorific(e.target.value)}
          placeholder="王总 / 李姐 / 陈律师"
          style={{ width: "100%", padding: "6px 10px", fontSize: 12.5, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
      </div>
      <div className="mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>备注</label>
        <input value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="行业 / 上次聊了什么"
          style={{ width: "100%", padding: "6px 10px", fontSize: 12.5, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
      </div>
      <div className="flex items-center gap-2">
        <button onClick={async () => {
          // Tauri 里 confirm 会被拦截，直接删（误删可重新提取）
          try { await api.friendDelete(friend.id); onSaved(); } catch { /* ignore */ }
        }} className="flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--danger)" }}>
          <Trash2 size={11} /> 删除
        </button>
        <button onClick={save} disabled={saving}
          className="ml-auto flex items-center gap-1 rounded-lg"
          style={{ padding: "5px 16px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
          {saving ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} 保存
        </button>
      </div>
    </div>
  );
}
