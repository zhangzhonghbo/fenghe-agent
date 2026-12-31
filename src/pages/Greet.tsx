import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle, Calendar, Check, ChevronDown, Copy, Loader2, Plus, RefreshCw,
  Send, Settings2, Sparkles, Trash2, UserPlus, Users, X,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 每日问候
 *
 * 设计原则：只提醒、只生成，**绝不自动发送**。
 * 复制出去自己发，避免微信判定营销号。
 */

type Friend = {
  id: string; name: string; honorific: string; tags: string[];
  note: string; lastGreetAt: string; enabled: boolean; toneGroup?: string;
};

const TONE_GROUPS: { key: string; label: string; hint: string }[] = [
  { key: "friend", label: "普通朋友", hint: "自然随意" },
  { key: "elder", label: "长辈", hint: "尊称您、不玩笑" },
  { key: "peer", label: "平辈兄弟", hint: "随意、可玩笑" },
  { key: "female", label: "女性朋友", hint: "温和有分寸" },
  { key: "formal", label: "正式客户", hint: "用您、稳" },
];
type Policy = { tag: string; enabled: boolean; intervalDays: number; dailyMax: number; toneGroup: string };
type Cfg = {
  enabled: boolean; time: string; intervalDays: number;
  dailyMax: number; weeklyMax: number; policies: Policy[];
};
type Pending = {
  id: string; name: string; honorific: string; note: string;
  daysSince: number; neverGreeted: boolean; tag?: string; toneGroup?: string;
};

const STYLE_LABEL: Record<string, string> = {
  应景: "应景", 承接: "承接", 关心: "关心", 简洁: "简洁", 详细: "详细", 安抚: "安抚",
};

export default function Greet() {
  const toast = useToast();
  const [tab, setTab] = useState<"today" | "friends" | "settings">("today");
  const [pending, setPending] = useState<Pending[]>([]);
  const [meta, setMeta] = useState({ totalDue: 0, weekCount: 0, weeklyMax: 3, promptedToday: false });
  const [friends, setFriends] = useState<Friend[]>([]);
  const [cfg, setCfg] = useState<Cfg>({ enabled: true, time: "09:00", intervalDays: 7, dailyMax: 3, weeklyMax: 3, policies: [] });
  const [busy, setBusy] = useState("");
  const [greets, setGreets] = useState<Record<string, { tone: string; text: string }[]>>({});
  /** 人工改稿：key = 好友id#序号 */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState("");
  const [newName, setNewName] = useState("");
  const [events, setEvents] = useState<{ name: string; kind: string; daysAway: number }[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importList, setImportList] = useState<{ name: string; selected: boolean }[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [sendState, setSendState] = useState<Record<string, "sending" | "ok" | "fail">>({});

  const loadAll = useCallback(async () => {
    try {
      const [p, f] = await Promise.all([api.greetPending(), api.friendList()]);
      setPending(p.pending ?? []);
      setMeta({
        totalDue: p.totalDue ?? 0,
        weekCount: p.weekCount ?? 0,
        weeklyMax: p.weeklyMax ?? 3,
        promptedToday: p.promptedToday ?? false,
      });
      setFriends(f.friends ?? []);
      if (f.config) setCfg({ ...f.config, policies: f.config.policies ?? [] });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => {
    api.todayEvent().then((r) => setEvents(r.events ?? [])).catch(() => {});
    loadAll();
    let un: (() => void) | null = null;
    (async () => {
      un = await onEvent("greet-due", () => {
        setTab("today");
        loadAll();
      });
    })();
    return () => un?.();
  }, [loadAll]);

  async function genGreet(f: Pending, style?: string) {
    setBusy(`g-${f.id}`);
    try {
      const r = await api.greetSuggest(f.id, style);
      setGreets((m) => ({ ...m, [f.id]: r.candidates ?? [] }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function genAll() {
    setBusy("all");
    for (const f of pending) {
      try {
        const r = await api.greetSuggest(f.id);
        setGreets((m) => ({ ...m, [f.id]: r.candidates ?? [] }));
      } catch { /* 单个失败不影响其他 */ }
    }
    setBusy("");
  }

  async function markDone(f: Pending) {
    try {
      await api.greetMark(f.id);
      setDone((m) => ({ ...m, [f.id]: true }));
      toast("ok", `已记录：问候了 ${f.honorific || f.name}`);
      loadAll();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function sendGreet(f: Pending, text: string) {
    setSendState((m) => ({ ...m, [f.id]: "sending" }));
    try {
      const r = await api.greetSend(f.id, text);
      if (r.ok) {
        setSendState((m) => ({ ...m, [f.id]: "ok" }));
        setDone((m) => ({ ...m, [f.id]: true }));
        // 发出去一条后，另外两条立即作废——同一个人只发一条
        setGreets((m) => { const n = { ...m }; delete n[f.id]; return n; });
        toast("ok", r.message || "已发送（另外两条已作废）");
        loadAll();
      } else {
        setSendState((m) => ({ ...m, [f.id]: "fail" }));
        toast("error", r.message || "发送失败");
      }
    } catch (e) {
      setSendState((m) => ({ ...m, [f.id]: "fail" }));
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function openImport() {
    setImportBusy(true);
    try {
      const r = await api.wxChats();
      const exist = new Set(friends.map((f) => f.name));
      setImportList((r.chats ?? []).map((c) => ({ name: c.name, selected: !exist.has(c.name) })));
      setImportOpen(true);
    } catch (e) {
      toast("error", "读不到会话列表：请确认微信已打开并授权");
    } finally {
      setImportBusy(false);
    }
  }

  async function doImport() {
    const names = importList.filter((x) => x.selected).map((x) => x.name);
    if (names.length === 0) { setImportOpen(false); return; }
    try {
      const r = await api.friendImport(names);
      toast("ok", `导入 ${r.added} 位朋友`);
      setImportOpen(false);
      loadAll();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function addFriend() {
    if (!newName.trim()) return;
    try {
      await api.friendSave({ id: "", name: newName.trim(), honorific: "", tags: ["朋友"], note: "", lastGreetAt: "", enabled: true });
      setNewName("");
      toast("ok", "已添加");
      loadAll();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 顶部 */}
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Calendar size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>每日问候</span>
        <div className="ml-3 flex items-center gap-1 rounded-lg p-0.5"
          style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
          {([
            ["today", "今天该问候", Calendar],
            ["friends", "朋友管理", Users],
            ["settings", "提醒设置", Settings2],
          ] as const).map(([k, label, Icon]) => (
            <button key={k} onClick={() => setTab(k)}
              className="flex items-center gap-1.5 rounded-md"
              style={{
                padding: "5px 14px", fontSize: 12,
                background: tab === k ? "var(--surface)" : "transparent",
                color: tab === k ? "var(--accent)" : "var(--muted)",
                fontWeight: tab === k ? 700 : 500,
                boxShadow: tab === k ? "0 1px 3px rgba(0,0,0,.08)" : "none",
              }}>
              <Icon size={12} />
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={() => setTab("settings")}
            className="flex items-center gap-1.5 rounded-lg"
            style={{
              padding: "5px 12px", fontSize: 11.5, fontWeight: 600,
              background: tab === "settings" ? "var(--accent)" : "var(--accent-soft)",
              color: tab === "settings" ? "#fff" : "var(--accent)",
              border: "1px solid var(--accent-line)",
            }}>
            <Settings2 size={11} /> 问候节奏设置
          </button>
          <button onClick={loadAll} className="flex items-center gap-1 rounded-lg"
            style={{ padding: "5px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
            <RefreshCw size={11} /> 刷新
          </button>
        </div>
      </div>

      {/* 安全提示 */}
      <div className="flex items-start gap-2 px-5 py-2 shrink-0"
        style={{ background: "rgba(24,160,88,.06)", borderBottom: "1px solid rgba(24,160,88,.18)" }}>
        <Check size={12} style={{ color: "var(--ok)", marginTop: 2, flexShrink: 0 }} />
        <span style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.7 }}>
          这里只提醒、只生成文案。<b style={{ color: "var(--ok)" }}>不会自动发送</b>
          ——自动群发会被微信判定营销号。复制出去自己发，安全。
        </span>
      </div>

      {/* 今日节日/节气 */}
      {events.length > 0 && (
        <div className="flex items-center gap-2 px-5 py-2 shrink-0"
          style={{ background: "var(--accent-soft)", borderBottom: "1px solid var(--accent-line)" }}>
          <Calendar size={12} style={{ color: "var(--accent)" }} />
          <span style={{ fontSize: 11.5, color: "var(--accent)", fontWeight: 600 }}>
            {events[0].daysAway === 0 ? `今天是 ${events[0].name}` :
             events[0].daysAway === 1 ? `明天是 ${events[0].name}` :
             events[0].daysAway === 2 ? `后天是 ${events[0].name}` :
             `${events[0].name} 刚过`}
          </span>
          <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
            生成问候时会自动带一句，不生硬
          </span>
        </div>
      )}

      {/* 批量导入弹窗 */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: "rgba(10,12,20,.45)" }} onClick={() => setImportOpen(false)}>
          <div className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-2xl"
            style={{ background: "var(--surface)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-5 py-3" style={{ borderBottom: "1px solid var(--line)" }}>
              <Users size={14} style={{ color: "var(--accent)" }} />
              <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>从微信会话导入朋友</span>
              <button onClick={() => setImportOpen(false)} className="ml-auto" style={{ color: "var(--faint)" }}>
                <X size={14} />
              </button>
            </div>
            <div className="px-5 py-2" style={{ borderBottom: "1px solid var(--line)", background: "var(--surface-2)" }}>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                只列出微信当前读到的会话（约 10-15 个）。要更多请先在微信里往下滚，再回「微信回复」点刷新。
              </span>
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-2">
              {importList.length === 0 ? (
                <p style={{ fontSize: 12, color: "var(--faint)", textAlign: "center", padding: "20px 0" }}>
                  没有读到会话
                </p>
              ) : (
                importList.map((it, i) => (
                  <label key={it.name} className="flex items-center gap-2.5 rounded-lg px-2 py-2"
                    style={{ cursor: "pointer" }}>
                    <input type="checkbox" checked={it.selected}
                      onChange={(e) => setImportList((l) => l.map((x, j) => j === i ? { ...x, selected: e.target.checked } : x))}
                      style={{ accentColor: "var(--accent)", width: 15, height: 15 }} />
                    <span style={{ fontSize: 12.5, color: "var(--text)" }}>{it.name}</span>
                  </label>
                ))
              )}
            </div>
            <div className="flex items-center gap-2 px-5 py-3" style={{ borderTop: "1px solid var(--line)", background: "var(--surface-2)" }}>
              <button onClick={() => setImportList((l) => l.map((x) => ({ ...x, selected: true })))}
                style={{ fontSize: 11.5, color: "var(--accent)" }}>全选</button>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                已选 {importList.filter((x) => x.selected).length}
              </span>
              <button onClick={doImport} className="ml-auto flex items-center gap-1 rounded-lg"
                style={{ padding: "6px 16px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
                <Check size={11} /> 导入
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 820 }}>

          {/* ===== 今天 ===== */}
          {tab === "today" && (
            <>
              <div className="mb-3 flex items-center gap-3">
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {meta.totalDue > 0
                    ? `有 ${meta.totalDue} 位朋友超过 ${cfg.intervalDays} 天没联系`
                    : "暂时没有需要问候的朋友"}
                </span>
                {meta.totalDue > 0 && (
                  <span style={{ fontSize: 11, color: "var(--faint)" }}>
                    本周已提醒 {meta.weekCount}/{meta.weeklyMax} 次
                  </span>
                )}
                {pending.length > 0 && (
                  <button onClick={genAll} disabled={!!busy}
                    className="ml-auto flex items-center gap-1.5 rounded-lg"
                    style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                    {busy === "all" ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    {busy === "all" ? "生成中…" : "全部生成问候"}
                  </button>
                )}
              </div>

              {pending.length > 0 && (
                <p style={{ fontSize: 10.5, color: "var(--faint)", marginBottom: 8, lineHeight: 1.7 }}>
                  三条是三种说法，<b style={{ color: "var(--text-dim)" }}>选一条发送</b>即可；发出去后另外两条自动作废，同一个人一天只发一条。
                </p>
              )}

              {pending.length === 0 && (
                <div className="rounded-xl py-14 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <Calendar size={26} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
                  <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 4 }}>今天不用问候谁</p>
                  <p style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.8 }}>
                    超过 {cfg.intervalDays} 天没联系的朋友会自动出现在这里<br />
                    也可以去「朋友」页添加
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-3">
                {pending.map((f) => {
                  const list = greets[f.id];
                  const isDone = done[f.id];
                  return (
                    <div key={f.id} className="rounded-xl overflow-hidden"
                      style={{ background: "var(--surface)", border: `1px solid ${isDone ? "var(--ok)" : "var(--line)"}` }}>
                      {/* 头部 */}
                      <div className="flex items-center gap-2.5 px-4 py-3">
                        <div className="flex items-center justify-center rounded-full shrink-0"
                          style={{ width: 32, height: 32, background: "var(--accent)", color: "#fff", fontSize: 13, fontWeight: 700 }}>
                          {(f.honorific || f.name).slice(0, 1)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>
                            {f.honorific || f.name}
                          </div>
                          <div style={{ fontSize: 11, color: "var(--faint)" }}>
                            {f.tag && (
                              <span style={{ color: "var(--accent)", marginRight: 4 }}>[{f.tag}]</span>
                            )}
                            {f.name !== (f.honorific || f.name) && `${f.name} · `}
                            {f.neverGreeted ? "还没问候过" : `${f.daysSince} 天没联系`}
                            {f.note && ` · ${f.note}`}
                          </div>
                        </div>
                        {isDone ? (
                          <span className="flex items-center gap-1" style={{ fontSize: 12, color: "var(--ok)" }}>
                            <Check size={13} /> 已发
                          </span>
                        ) : (
                          <>
                            <button onClick={() => genGreet(f)} disabled={!!busy}
                              className="flex items-center gap-1 rounded-lg"
                              style={{ padding: "5px 12px", fontSize: 11.5, background: "var(--accent-soft)", color: "var(--accent)", border: "1px solid var(--accent-line)" }}>
                              {busy === `g-${f.id}` ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                              生成问候
                            </button>
                            <button onClick={() => markDone(f)}
                              className="flex items-center gap-1 rounded-lg"
                              style={{ padding: "5px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}
                              title="发送后点这里记录">
                              <Check size={11} /> 已发
                            </button>
                          </>
                        )}
                      </div>

                      {sendState[f.id] === "fail" && (
                        <div className="mx-4 mb-2 flex items-start gap-1.5 rounded-lg px-2.5 py-2"
                          style={{ background: "rgba(217,138,0,.08)", border: "1px solid rgba(217,138,0,.25)" }}>
                          <AlertCircle size={11} style={{ color: "var(--warn)", marginTop: 1, flexShrink: 0 }} />
                          <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
                            没找到「{f.honorific || f.name}」的会话。请在微信里搜索打开和他的对话，再点「发送」。
                          </span>
                        </div>
                      )}

                      {/* 候选 */}
                      {list && list.length > 0 && !isDone && (
                        <div className="px-4 pb-3 flex flex-col gap-2" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                          {list.map((c, i) => (
                            <div key={i} className="flex items-start gap-2 rounded-lg p-2.5"
                              style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                              <span className="rounded shrink-0"
                                style={{ padding: "1px 7px", fontSize: 10, fontWeight: 700, background: "var(--accent-soft)", color: "var(--accent)" }}>
                                {STYLE_LABEL[c.tone] ?? c.tone}
                              </span>
                              <textarea
                                value={edits[`${f.id}#${i}`] ?? c.text}
                                onChange={(e) => setEdits((m) => ({ ...m, [`${f.id}#${i}`]: e.target.value }))}
                                rows={3}
                                style={{
                                  flex: 1, fontSize: 12.5, lineHeight: 1.7, color: "var(--text)",
                                  background: "transparent", border: "none", outline: "none",
                                  resize: "vertical", fontFamily: "inherit", padding: 0,
                                }} />
                              <div className="flex flex-col gap-1 shrink-0">
                                <button
                                  onClick={() => sendGreet(f, edits[`${f.id}#${i}`] ?? c.text)}
                                  disabled={sendState[f.id] === "sending"}
                                  className="flex items-center gap-1 rounded"
                                  style={{ padding: "4px 11px", fontSize: 11, fontWeight: 600, background: "var(--ok)", color: "#fff", opacity: sendState[f.id] === "sending" ? 0.6 : 1 }}>
                                  {sendState[f.id] === "sending" ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                                  发送
                                </button>
                                <button onClick={() => { navigator.clipboard.writeText(edits[`${f.id}#${i}`] ?? c.text); toast("ok", "已复制"); }}
                                  className="flex items-center justify-center gap-1 rounded"
                                  style={{ padding: "3px 8px", fontSize: 10, border: "1px solid var(--line)", color: "var(--muted)" }}>
                                  <Copy size={9} /> 复制
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* ===== 朋友 ===== */}
          {tab === "friends" && (
            <>
              <div className="mb-3 flex items-center gap-2">
                <div className="flex flex-1 items-center gap-1.5 rounded-lg px-2.5"
                  style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <UserPlus size={12} style={{ color: "var(--faint)" }} />
                  <input value={newName} onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addFriend()}
                    placeholder="添加朋友：填微信备注名，例如「王总-律所」"
                    style={{ flex: 1, padding: "7px 0", fontSize: 12, background: "transparent", border: "none", outline: "none", color: "var(--text)" }} />
                </div>
                <button onClick={openImport} disabled={importBusy}
                  className="flex items-center gap-1 rounded-lg"
                  style={{ padding: "7px 12px", fontSize: 12, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                  {importBusy ? <Loader2 size={12} className="animate-spin" /> : <Users size={12} />}
                  从会话导入
                </button>
                <button onClick={addFriend} disabled={!newName.trim()}
                  className="flex items-center gap-1 rounded-lg"
                  style={{ padding: "7px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: newName.trim() ? 1 : 0.45 }}>
                  <Plus size={12} /> 添加
                </button>
              </div>
              <p style={{ fontSize: 11, color: "var(--faint)", marginBottom: 10, lineHeight: 1.7 }}>
                尊称会自动从备注名推断（王总-律所 → 王总），推断不准可以手动改。
              </p>

              {friends.length === 0 ? (
                <div className="rounded-xl py-14 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <Users size={26} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
                  <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>还没有朋友，上面添加一个</p>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {friends.map((f) => {
                    const open = expanded === f.id;
                    return (
                      <div key={f.id} className="rounded-lg overflow-hidden"
                        style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                        <button onClick={() => setExpanded(open ? "" : f.id)}
                          className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left">
                          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", minWidth: 60 }}>
                            {f.honorific || "（未设）"}
                          </span>
                          <span className="flex-1 truncate" style={{ fontSize: 11.5, color: "var(--faint)" }}>
                            {f.name}{f.note && ` · ${f.note}`}
                          </span>
                          <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                            {f.lastGreetAt ? new Date(f.lastGreetAt).toLocaleDateString("zh-CN") : "未问候"}
                          </span>
                          <ChevronDown size={13} style={{ color: "var(--faint)", transform: open ? "rotate(180deg)" : "none", transition: ".15s" }} />
                        </button>
                        {open && (
                          <FriendEditor friend={f} onSaved={loadAll} onDeleted={loadAll} toast={toast} />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ===== 设置 ===== */}
          {tab === "settings" && (
            <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <div className="flex items-center gap-2 mb-3">
                <Settings2 size={13} style={{ color: "var(--accent)" }} />
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>提醒设置</span>
              </div>

              <Row label="开启每日提醒">
                <input type="checkbox" checked={cfg.enabled}
                  onChange={(e) => saveCfg({ ...cfg, enabled: e.target.checked })}
                  style={{ accentColor: "var(--accent)", width: 16, height: 16 }} />
              </Row>
              <Row label="提醒时间">
                <input type="time" value={cfg.time}
                  onChange={(e) => saveCfg({ ...cfg, time: e.target.value })}
                  style={{ padding: "4px 8px", fontSize: 12, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)" }} />
              </Row>
              <Row label="多少天没联系就提醒">
                <NumInput value={cfg.intervalDays} min={1} max={90} unit="天"
                  onChange={(v) => saveCfg({ ...cfg, intervalDays: v })} />
              </Row>
              <Row label="每次最多提醒几人">
                <NumInput value={cfg.dailyMax} min={1} max={10} unit="人"
                  onChange={(v) => saveCfg({ ...cfg, dailyMax: v })} />
              </Row>
              <Row label="每周最多提醒几次">
                <NumInput value={cfg.weeklyMax} min={1} max={7} unit="次"
                  onChange={(v) => saveCfg({ ...cfg, weeklyMax: v })} />
              </Row>

              {/* 按标签的策略 */}
              <div className="mt-4">
                <div className="flex items-center gap-2 mb-2">
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>按标签设置</span>
                  <span style={{ fontSize: 11, color: "var(--faint)" }}>
                    不同标签用不同节奏，减少每天的打扰
                  </span>
                </div>
                <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--line)" }}>
                  <div className="flex items-center px-3 py-1.5" style={{ background: "var(--surface-2)", fontSize: 10.5, color: "var(--faint)" }}>
                    <span style={{ width: 66 }}>标签</span>
                    <span style={{ width: 52 }}>问候</span>
                    <span style={{ flex: 1 }}>间隔</span>
                    <span style={{ flex: 1 }}>每天上限</span>
                  </div>
                  {(cfg.policies ?? []).map((pol, i) => (
                    <div key={pol.tag} className="flex items-center px-3 py-1.5"
                      style={{ borderTop: "1px solid var(--line)", background: pol.enabled ? "transparent" : "var(--surface-2)" }}>
                      <span style={{ width: 66, fontSize: 12, color: "var(--text)", fontWeight: 600 }}>{pol.tag}</span>
                      <span style={{ width: 52 }}>
                        <input type="checkbox" checked={pol.enabled}
                          onChange={(e) => {
                            const ps = cfg.policies.map((x, j) => j === i ? { ...x, enabled: e.target.checked } : x);
                            saveCfg({ ...cfg, policies: ps });
                          }}
                          style={{ accentColor: "var(--accent)", width: 14, height: 14 }} />
                      </span>
                      <span style={{ flex: 1 }}>
                        <NumInput value={pol.intervalDays} min={1} max={365} unit="天"
                          onChange={(v) => {
                            const ps = cfg.policies.map((x, j) => j === i ? { ...x, intervalDays: v } : x);
                            saveCfg({ ...cfg, policies: ps });
                          }} />
                      </span>
                      <span style={{ flex: 1 }}>
                        <NumInput value={pol.dailyMax} min={0} max={10} unit="人"
                          onChange={(v) => {
                            const ps = cfg.policies.map((x, j) => j === i ? { ...x, dailyMax: v } : x);
                            saveCfg({ ...cfg, policies: ps });
                          }} />
                      </span>
                    </div>
                  ))}
                </div>
                <p style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 6, lineHeight: 1.7 }}>
                  提示：把「问候」勾掉表示这个标签的人不提醒。默认服务商/其他/未分类不提醒，避免打扰。
                </p>
              </div>

              <div className="mt-4 flex items-start gap-2 rounded-lg px-3 py-2"
                style={{ background: "rgba(217,138,0,.06)", border: "1px solid rgba(217,138,0,.2)" }}>
                <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
                <span style={{ fontSize: 11, lineHeight: 1.75, color: "var(--text-dim)" }}>
                  建议别设太频繁。默认「7 天 + 每次 3 人 + 每周 3 次」，
                  已经是很多人能接受的节奏。天天发容易被删好友。
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  async function saveCfg(next: Cfg) {
    setCfg(next);
    try {
      await api.greetConfigSave(next as unknown as Record<string, unknown>);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center py-2" style={{ borderBottom: "1px solid var(--line)" }}>
      <span style={{ flex: 1, fontSize: 12.5, color: "var(--text-dim)" }}>{label}</span>
      {children}
    </div>
  );
}

function NumInput({ value, min, max, unit, onChange }: { value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-1">
      <input type="number" value={value} min={min} max={max}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
        style={{ width: 56, padding: "4px 8px", fontSize: 12, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", textAlign: "center" }} />
      <span style={{ fontSize: 11.5, color: "var(--faint)" }}>{unit}</span>
    </div>
  );
}

function FriendEditor({ friend, onSaved, onDeleted, toast }: {
  friend: Friend; onSaved: () => void; onDeleted: () => void; toast: (k: "ok" | "error", m: string) => void;
}) {
  const [honorific, setHonorific] = useState(friend.honorific);
  const [note, setNote] = useState(friend.note);
  const [toneGroup, setToneGroup] = useState(friend.toneGroup || "friend");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.friendSave({ ...friend, honorific, note, toneGroup });
      toast("ok", "已保存");
      onSaved();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  return (
    <div className="px-3.5 pb-3" style={{ borderTop: "1px solid var(--line)" }}>
      <div className="mt-2.5 mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>尊称（问候时会这样称呼）</label>
        <input value={honorific} onChange={(e) => setHonorific(e.target.value)}
          placeholder="例如：王总 / 李哥 / 陈律师"
          style={{ width: "100%", padding: "6px 10px", fontSize: 12.5, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
      </div>
      <div className="mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>关系类型（决定说话语气）</label>
        <div className="flex flex-wrap gap-1.5">
          {TONE_GROUPS.map((g) => (
            <button key={g.key} onClick={() => setToneGroup(g.key)}
              title={g.hint}
              className="rounded-lg"
              style={{
                padding: "4px 10px", fontSize: 11.5,
                background: toneGroup === g.key ? "var(--accent)" : "var(--surface-2)",
                color: toneGroup === g.key ? "#fff" : "var(--text-dim)",
                border: `1px solid ${toneGroup === g.key ? "var(--accent)" : "var(--line)"}`,
              }}>
              {g.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-2">
        <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>备注（行业 / 上次聊了什么，问候会更准）</label>
        <input value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="例如：餐饮连锁，上次说在开店"
          style={{ width: "100%", padding: "6px 10px", fontSize: 12.5, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
      </div>
      <div className="flex items-center gap-2">
        <button onClick={async () => {
          // Tauri 里 confirm 会被拦截，直接删
          try { await api.friendDelete(friend.id); onDeleted(); } catch { /* ignore */ }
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
