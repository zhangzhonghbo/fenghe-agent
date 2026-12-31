import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle, Check, ChevronDown, Loader2, RefreshCw, Send, Sparkles,
  Target, TrendingUp, Users, Wand2, ClipboardCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 作战台：今日该做什么，一屏看完，批量把关后执行
 *
 * 三条线：跟进（维持关系）/ 转化（推进成交）/ 获客（认识新人）
 */

type Item = {
  stuckReason?: string;
  needsFollowUp?: boolean;
  kind: "follow" | "convert" | "acquire";
  friendId: string;
  name: string;
  honorific: string;
  tag: string;
  reason: string;
  daysSince: number;
};

const KIND_META: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
  follow: { label: "跟进", color: "var(--accent)", icon: <Users size={12} /> },
  convert: { label: "转化", color: "var(--warn)", icon: <Target size={12} /> },
  acquire: { label: "获客", color: "var(--violet)", icon: <TrendingUp size={12} /> },
};

const STUCK_OPTIONS = [
  { key: "", label: "未标注", color: "var(--faint)" },
  { key: "price_no_reply", label: "问价后没回", color: "var(--warn)" },
  { key: "need_think", label: "说要考虑", color: "var(--accent)" },
  { key: "delaying", label: "一直拖", color: "var(--violet)" },
  { key: "no_response", label: "消息不回", color: "var(--muted)" },
  { key: "budget", label: "预算不够", color: "var(--danger)" },
];

export default function WarRoom({ only }: { only?: "follow" | "convert" } = {}) {
  const toast = useToast();
  const [follow, setFollow] = useState<Item[]>([]);
  const [convert, setConvert] = useState<Item[]>([]);
  const [expandFollow, setExpandFollow] = useState(40);
  const [expandConvert, setExpandConvert] = useState(40);
  const [onlyDue, setOnlyDue] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, { tone: string; text: string }[]>>({});
  // 人工改稿：key = 会话+序号，值 = 改后的文字
  const [edits, setEdits] = useState<Record<string, string>>({});
  const editKey = (k: string, j: number) => `${k}#${j}`;
  const textOf = (k: string, j: number, orig: string) => edits[editKey(k, j)] ?? orig;
  const [busy, setBusy] = useState("");
  const [sending, setSending] = useState<Record<string, "sending" | "ok" | "fail" | "wait">>({});
  const [diagBusy, setDiagBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.dailyPlan();
      const f: Item[] = (r.follow ?? []) as Item[];
      const c: Item[] = (r.convert ?? []) as Item[];
      setFollow(only === "convert" ? [] : f);
      setConvert(only === "follow" ? [] : c);
      // 默认只勾前 20 位（避免一次生成上百条，AI 费用失控）
      const sel: Record<string, boolean> = {};
      const vis = only === "convert" ? c : only === "follow" ? f : [...f, ...c];
      vis.slice(0, 20).forEach((it) => { sel[it.friendId] = true; });
      setSelected(sel);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  // 每天一次「该推进了」提醒
  useEffect(() => {
    let un: (() => void) | null = null;
    (async () => {
      un = await onEvent<{ count: number }>("convert-due", (p) => {
        if (p?.count) toast("ok", `有 ${p.count} 位标了卡点的客户该推一下了`);
      });
    })();
    return () => un?.();
  }, [toast]);

  const all = [...follow, ...convert];
  const selectedList = all.filter((it) => selected[it.friendId]);
  const keyOf = (it: Item) => `${it.kind}-${it.friendId}`;

  async function genOne(it: Item) {
    setBusy(keyOf(it));
    try {
      const r = await api.greetSuggest(it.friendId, undefined, it.stuckReason || undefined);
      setDrafts((m) => ({ ...m, [keyOf(it)]: r.candidates ?? [] }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function genSelected() {
    if (selectedList.length > 30) {
      toast("error", `一次最多生成 30 条（已选 ${selectedList.length} 条），请减少选择`);
      return;
    }
    setBusy("all");
    for (const it of selectedList) {
      try {
        const r = await api.greetSuggest(it.friendId, undefined, it.stuckReason || undefined);
        setDrafts((m) => ({ ...m, [keyOf(it)]: r.candidates ?? [] }));
      } catch { /* 单个失败跳过 */ }
    }
    setBusy("");
    toast("ok", `已为 ${selectedList.length} 位生成话术`);
  }

  async function setStuck(it: Item, reason: string) {
    try {
      await api.contactExtraSet(it.friendId, undefined, undefined, reason);
      setConvert((cs) => cs.map((x) => x.friendId === it.friendId ? { ...x, stuckReason: reason } : x));
      setFollow((cs) => cs.map((x) => x.friendId === it.friendId ? { ...x, stuckReason: reason } : x));
      toast("ok", "卡点已记下");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function sendOne(it: Item, text: string) {
    const k = keyOf(it);
    setSending((m) => ({ ...m, [k]: "wait" }));
    try {
      let r = await api.greetSend(it.friendId, text);

      // 需要用户先在微信打开对方：进入等待，打开后自动发送（最多 40 秒）
      if (!r.ok && (r as unknown as { needOpen?: boolean }).needOpen) {
        const who = it.honorific || it.name;
        toast("info", `请在微信里点开「${who}」，打开后自动发送（不用再点按钮）`);
        for (let i = 0; i < 40; i++) {
          await new Promise((res) => setTimeout(res, 1000));
          try {
            const cur = await api.wxCurrent();
            const title = (cur as unknown as { chatTitle?: string }).chatTitle ?? "";
            if (title && (title.includes(who) || who.includes(title))) {
              r = await api.greetSend(it.friendId, text);
              break;
            }
          } catch { /* 微信没开会话，继续等 */ }
        }
      }

      if (r.ok) {
        setSending((m) => ({ ...m, [k]: "ok" }));
        toast("ok", r.message || "已发送");
        load();
      } else {
        setSending((m) => ({ ...m, [k]: "fail" }));
        toast("error", r.message || "发送失败");
      }
    } catch (e) {
      setSending((m) => ({ ...m, [k]: "fail" }));
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function diagnose() {
    setDiagBusy(true);
    try {
      const r = await api.friendDiagnose([]);
      toast("ok", `诊断完成，更新 ${r.updated} 位的阶段`);
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setDiagBusy(false);
    }
  }

  function Section({ title, items, color, expand, setExpand }: {
    title: string; items: Item[]; color: string;
    expand: number; setExpand: (n: number) => void;
  }) {
    if (items.length === 0) return null;
    const shownItems = items.slice(0, expand);
    return (
      <div className="mb-4">
        <div className="mb-2 flex items-center gap-2">
          <span style={{ width: 3, height: 13, background: color, borderRadius: 2 }} />
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{title}</span>
          <span style={{ fontSize: 11, color: "var(--faint)" }}>
            共 {items.length} 项
            {items.length > shownItems.length && `，已显示 ${shownItems.length}`}
          </span>
          {items.length > shownItems.length && (
            <button onClick={() => setExpand(items.length)}
              className="ml-auto rounded"
              style={{ padding: "2px 9px", fontSize: 10.5, color: "var(--accent)", border: "1px solid var(--accent-line)", background: "var(--accent-soft)" }}>
              展开全部 {items.length}
            </button>
          )}
        </div>
        <div className="flex flex-col gap-2">
          {shownItems.map((it) => {
            const k = keyOf(it);
            const on = selected[it.friendId];
            const ds = drafts[k];
            const st = sending[k];
            return (
              <div key={k} className="rounded-xl overflow-hidden"
                style={{ background: "var(--surface)", border: `1px solid ${st === "ok" ? "var(--ok)" : "var(--line)"}`, opacity: st === "ok" ? 0.7 : 1 }}>
                <div className="flex items-start gap-2.5 px-3.5 py-2.5">
                  <input type="checkbox" checked={!!on}
                    onChange={(e) => setSelected((m) => ({ ...m, [it.friendId]: e.target.checked }))}
                    style={{ accentColor: "var(--accent)", width: 15, height: 15, marginTop: 3 }} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
                        {it.honorific || it.name}
                      </span>
                      {it.tag && (
                        <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>
                          {it.tag}
                        </span>
                      )}
                      <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{it.reason}</span>
                    </div>
                    {it.kind === "convert" && (
                      <p style={{ fontSize: 11, color: "var(--warn)", marginTop: 2 }}>
                        已表达意向，建议推一步：约个 10 分钟电话聊具体场景
                      </p>
                    )}
                  </div>
                  {st === "ok" ? (
                    <span className="flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--ok)" }}>
                      <Check size={12} /> 已发
                    </span>
                  ) : (
                    <button onClick={() => genOne(it)} disabled={!!busy}
                      className="flex items-center gap-1 rounded-lg shrink-0"
                      style={{ padding: "4px 10px", fontSize: 11.5, background: "var(--accent-soft)", color: "var(--accent)", border: "1px solid var(--accent-line)" }}>
                      {busy === k ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                      生成
                    </button>
                  )}
                </div>

                {st === "fail" && (
                  <div className="mx-3.5 mb-2 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5"
                    style={{ background: "rgba(217,138,0,.08)" }}>
                    <AlertCircle size={10} style={{ color: "var(--warn)", marginTop: 2 }} />
                    <span style={{ fontSize: 10.5, color: "var(--text-dim)" }}>
                      没找到会话，请在微信里打开对方再试
                    </span>
                  </div>
                )}

                {ds && ds.length > 0 && st !== "ok" && (
                  <div className="px-3.5 pb-2.5 flex flex-col gap-1.5" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                    {ds.map((c, i) => {
                      const val = textOf(k, i, c.text);
                      return (
                        <div key={i} className="rounded-lg px-2.5 py-2" style={{ background: "var(--surface-2)" }}>
                          <div className="flex items-start gap-2">
                            <span className="shrink-0 rounded" style={{ padding: "1px 6px", fontSize: 9.5, fontWeight: 700, background: "var(--accent-soft)", color: "var(--accent)" }}>
                              {c.tone}
                            </span>
                            <textarea
                              value={val}
                              onChange={(e) => setEdits((m) => ({ ...m, [editKey(k, i)]: e.target.value }))}
                              rows={3}
                              style={{
                                flex: 1, fontSize: 12, lineHeight: 1.65, color: "var(--text)",
                                background: "transparent", border: "none", outline: "none",
                                resize: "vertical", fontFamily: "inherit", padding: 0,
                              }} />
                          </div>
                          <div className="mt-1 flex items-center gap-1.5">
                            <span style={{ fontSize: 9, color: "var(--faint)" }}>
                              {edits[editKey(k, i)] !== undefined ? "已改" : "点文字可直接改"}
                            </span>
                            {edits[editKey(k, i)] !== undefined && (
                              <button onClick={() => setEdits((m) => { const n = { ...m }; delete n[editKey(k, i)]; return n; })}
                                style={{ fontSize: 9.5, color: "var(--faint)" }}>还原</button>
                            )}
                            <button onClick={() => navigator.clipboard.writeText(val)}
                              className="rounded"
                              style={{ marginLeft: "auto", padding: "1px 7px", fontSize: 9.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                              复制
                            </button>
                            <button onClick={() => sendOne(it, val)} disabled={st === "sending"}
                              className="flex items-center gap-1 rounded shrink-0"
                              style={{ padding: "3px 10px", fontSize: 11, fontWeight: 600, background: "var(--ok)", color: "#fff" }}>
                              {(st === "sending" || st === "wait") ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                              {st === "wait" ? "等他打开…" : "发送"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {items.length > shownItems.length && (
          <button onClick={() => setExpand(expand + 80)}
            className="mt-2 w-full rounded-lg py-2"
            style={{ fontSize: 11.5, border: "1px solid var(--line)", color: "var(--text-dim)", background: "var(--surface)" }}>
            加载更多（还有 {items.length - shownItems.length} 项）
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <ClipboardCheck size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>作战台</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          今天该做什么，勾选后批量处理
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={diagnose} disabled={diagBusy || !!busy}
            className="flex items-center gap-1.5 rounded-lg"
            style={{ padding: "5px 12px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
            {diagBusy ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />}
            AI 诊断客户阶段
          </button>
          <button onClick={load} className="flex items-center gap-1 rounded-lg"
            style={{ padding: "5px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
            <RefreshCw size={11} /> 刷新
          </button>
          <button onClick={genSelected} disabled={!!busy || selectedList.length === 0}
            className="flex items-center gap-1.5 rounded-lg"
            style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy || selectedList.length === 0 ? 0.5 : 1 }}>
            {busy === "all" ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            为选中 {selectedList.length} 位生成话术
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 840 }}>
          {all.length === 0 ? (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Check size={26} style={{ color: "var(--ok)", margin: "0 auto 8px" }} />
              <p style={{ fontSize: 13, color: "var(--text-dim)" }}>今天没有待办</p>
              <p style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 4, lineHeight: 1.8 }}>
                去「通讯录」分类联系人，或「提醒设置」调一下节奏
              </p>
            </div>
          ) : (
            <>
              <div className="mb-3 flex items-center gap-2">
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  共 {all.length} 项，已选 <b style={{ color: "var(--text)" }}>{selectedList.length}</b>
                </span>
                <button onClick={() => {
                  const sel: Record<string, boolean> = {};
                  all.forEach((it) => { sel[it.friendId] = true; });
                  setSelected(sel);
                }} style={{ fontSize: 11, color: "var(--accent)" }}>全选</button>
                <button onClick={() => setSelected({})}
                  style={{ fontSize: 11, color: "var(--faint)" }}>取消</button>
              </div>
              {convert.filter((c) => c.needsFollowUp).length > 0 && (
                <div className="mb-3 flex items-center gap-2 rounded-lg px-3 py-2"
                  style={{ background: "rgba(229,72,77,.06)", border: "1px solid rgba(229,72,77,.22)" }}>
                  <span style={{ fontSize: 12, color: "var(--danger)", fontWeight: 600 }}>
                    ⏰ 有 {convert.filter((c) => c.needsFollowUp).length} 位标了卡点的客户该推一下了
                  </span>
                  <button onClick={() => setOnlyDue(onlyDue ? false : true)}
                    className="ml-auto rounded"
                    style={{
                      padding: "2px 10px", fontSize: 10.5, fontWeight: 700,
                      background: onlyDue ? "var(--danger)" : "transparent",
                      color: onlyDue ? "#fff" : "var(--danger)",
                      border: "1px solid var(--danger)",
                    }}>
                    {onlyDue ? "显示全部" : "只看这些"}
                  </button>
                </div>
              )}

              <Section title="跟进 · 保持联系" items={follow} color="var(--accent)" expand={expandFollow} setExpand={setExpandFollow} />
              {/* 转化：按卡点分组 */}
              {convert.length > 0 && (
                <div className="mb-4">
                  <div className="mb-2 flex items-center gap-2">
                    <span style={{ width: 3, height: 13, background: "var(--warn)", borderRadius: 2 }} />
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>转化 · 推进成交</span>
                    <span style={{ fontSize: 11, color: "var(--faint)" }}>共 {convert.length} 项，按卡点分组</span>
                    <button onClick={async () => {
                      setBusy("infer");
                      try {
                        const r = await api.convertInferStuck(10);
                        if (r.message) toast("error", r.message);
                        else toast("ok", `识别了 ${r.checked} 位，标好 ${r.updated} 位${r.skipped ? `（${r.skipped} 位聊天打不开）` : ""}`);
                        load();
                      } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                      finally { setBusy(""); }
                    }} disabled={!!busy}
                      className="rounded"
                      style={{ padding: "2px 9px", fontSize: 10.5, fontWeight: 600, color: "var(--violet)", border: "1px solid var(--violet)55", background: "var(--violet)10", opacity: busy ? 0.6 : 1 }}>
                      {busy === "infer" ? "识别中…" : "自动识别卡点"}
                    </button>
                    <button onClick={() => setExpandConvert(9999)}
                      className="rounded"
                      style={{ padding: "2px 9px", fontSize: 10.5, color: "var(--accent)", border: "1px solid var(--accent-line)", background: "var(--accent-soft)" }}>
                      全部展开
                    </button>
                  </div>

                  {STUCK_OPTIONS.map((opt) => {
                    const items = convert.filter((c) => (c.stuckReason || "") === opt.key && (!onlyDue || c.needsFollowUp));
                    if (items.length === 0) return null;
                    const show = items.slice(0, expandConvert >= 9999 ? items.length : 20);
                    return (
                      <div key={opt.key} className="mb-3">
                        <div className="mb-1.5 flex items-center gap-1.5">
                          <span className="rounded-full"
                            style={{ padding: "1px 8px", fontSize: 10.5, fontWeight: 700, background: `${opt.color}18`, color: opt.color, border: `1px solid ${opt.color}44` }}>
                            {opt.label}
                          </span>
                          <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{items.length} 位</span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          {show.map((it) => {
                            const k = keyOf(it);
                            const ds = drafts[k];
                            const st = sending[k];
                            return (
                              <div key={k} className="rounded-xl overflow-hidden"
                                style={{ background: "var(--surface)", border: `1px solid ${st === "ok" ? "var(--ok)" : "var(--line)"}` }}>
                                <div className="flex items-start gap-2.5 px-3 py-2">
                                  <input type="checkbox" checked={!!selected[it.friendId]}
                                    onChange={(e) => setSelected((m) => ({ ...m, [it.friendId]: e.target.checked }))}
                                    style={{ accentColor: "var(--accent)", width: 14, height: 14, marginTop: 4 }} />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{it.honorific || it.name}</span>
                                      {it.tag && <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{it.tag}</span>}
                                      <span style={{ fontSize: 10, color: "var(--faint)" }}>
                                        {it.daysSince >= 0 ? `${it.daysSince} 天没联系` : "还没联系过"}
                                      </span>
                                      {it.needsFollowUp && (
                                        <span className="rounded" style={{ padding: "0 5px", fontSize: 9, fontWeight: 700, background: "rgba(229,72,77,.12)", color: "var(--danger)" }}>
                                          该推了
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-1 flex items-center gap-1.5">
                                      <select value={it.stuckReason || ""}
                                        onChange={(e) => setStuck(it, e.target.value)}
                                        style={{ padding: "1px 6px", fontSize: 10.5, borderRadius: 5, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text-dim)" }}>
                                        {STUCK_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                                      </select>
                                      <button onClick={() => genOne(it)} disabled={!!busy}
                                        className="rounded"
                                        style={{ padding: "2px 9px", fontSize: 10.5, color: "var(--accent)", border: "1px solid var(--accent-line)", background: "var(--accent-soft)" }}>
                                        {busy === k ? "…" : "生成推进话术"}
                                      </button>
                                    </div>
                                    {ds && ds.length > 0 && (
                                      <div className="mt-1.5 flex flex-col gap-1">
                                        {ds.map((c, j) => {
                                          const val = textOf(k, j, c.text);
                                          const changed = edits[editKey(k, j)] !== undefined;
                                          return (
                                            <div key={j} className="rounded px-2 py-1.5" style={{ background: "var(--surface-2)" }}>
                                              <textarea
                                                value={val}
                                                onChange={(e) => setEdits((m) => ({ ...m, [editKey(k, j)]: e.target.value }))}
                                                rows={3}
                                                style={{
                                                  width: "100%", fontSize: 11.5, lineHeight: 1.65, color: "var(--text)",
                                                  background: "transparent", border: "none", outline: "none",
                                                  resize: "vertical", fontFamily: "inherit", padding: 0,
                                                }} />
                                              <div className="mt-1 flex items-center gap-1.5">
                                                {changed ? (
                                                  <span className="rounded" style={{ padding: "0 5px", fontSize: 9, background: "var(--accent-soft)", color: "var(--accent)" }}>
                                                    已改
                                                  </span>
                                                ) : (
                                                  <span style={{ fontSize: 9, color: "var(--faint)" }}>点文字可直接改</span>
                                                )}
                                                {changed && (
                                                  <button onClick={() => setEdits((m) => { const n = { ...m }; delete n[editKey(k, j)]; return n; })}
                                                    style={{ fontSize: 9.5, color: "var(--faint)" }}>还原</button>
                                                )}
                                                <button onClick={() => navigator.clipboard.writeText(val)}
                                                  className="rounded"
                                                  style={{ marginLeft: "auto", padding: "1px 7px", fontSize: 9.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                                                  复制
                                                </button>
                                                <button onClick={() => sendOne(it, val)} disabled={!!st}
                                                  className="shrink-0 rounded"
                                                  style={{ padding: "2px 8px", fontSize: 10, background: st === "ok" ? "var(--ok)" : "var(--accent)", color: "#fff" }}>
                                                  {st === "ok" ? "已发" : st === k ? "…" : "发"}
                                                </button>
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {items.length > show.length && (
                          <button onClick={() => setExpandConvert(9999)}
                            className="mt-1.5 w-full rounded py-1.5"
                            style={{ fontSize: 10.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                            还有 {items.length - show.length} 位，点这里全部展开
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
