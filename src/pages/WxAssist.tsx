import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, Bot, Check, Clock, Loader2, Phone, RefreshCw, Send, Settings2, SkipForward, Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

type Cfg = {
  enabled: boolean; autoSend: boolean; intervalMin: number;
  windowStart: string; windowEnd: string; dailyMax: number;
  whitelist: string[]; autoBatch: number; onlyCustomers: boolean;
};
type Item = { chatName: string; preview: string; unread: string; tag: string; stage: string; status: string };
type Msg = { kind: string; text: string };

const STAGE_CN: Record<string, string> = {
  stranger: "陌生", known: "认识", trust: "信任", intent: "意向", deal: "成交", repurchase: "复购",
};

/** 微信 AI 私助：盯着客户来问，准备好回复（草稿/自动开关） */
export default function WxAssist() {
  const toast = useToast();
  const [follow, setFollow] = useState<boolean>(() => {
    try { return localStorage.getItem("fh_wx_follow") !== "0"; } catch { return true; }
  });
  const seenRef = useRef<Record<string, string>>({});

  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [queue, setQueue] = useState<Item[]>([]);
  const [sentToday, setSentToday] = useState(0);
  const [lastScan, setLastScan] = useState("");
  const [newWhite, setNewWhite] = useState("");
  const [chatOptions, setChatOptions] = useState<{ name: string; unread?: string }[]>([]);
  const [showPick, setShowPick] = useState(false);
  const [whiteQ, setWhiteQ] = useState("");
  const [allFriends, setAllFriends] = useState<{ name: string; tag: string; stage: string }[]>([]);
  const [busy, setBusy] = useState("");
  const [openChat, setOpenChat] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cands, setCands] = useState<{ text: string; tone?: string }[]>([]);
  const [inviteLevel, setInviteLevel] = useState("");
  const [editing, setEditing] = useState<Record<number, string>>({});
  const [showCfg, setShowCfg] = useState(false);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.wxAssistGet();
      setCfg(r.config);
      setQueue(r.queue ?? []);
      setSentToday(r.sentToday ?? 0);
      setNotifyDiag((r as unknown as { notifyDiag?: string }).notifyDiag ?? "");
      setLastScan(r.lastScan ?? "");
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  // 自动跟随：每 10 秒看一次微信当前会话，客户发新消息就立刻准备回复
  useEffect(() => {
    if (!follow) return;
    const tick = async () => {
      try {
        const cur = await api.wxCurrent();
        const title = (cur as unknown as { chatTitle?: string }).chatTitle ?? "";
        if (!title || title.includes("群")) return;
        const msgs = ((cur as unknown as { messages?: { kind: string; text: string }[] }).messages ?? [])
          .filter((m) => m.kind === "text");
        const last = msgs.length ? msgs[msgs.length - 1].text.trim() : "";
        if (!last) return;
        if (seenRef.current[title] === last) return;
        const first = !(title in seenRef.current);
        seenRef.current[title] = last;
        if (first) return; // 第一次只记录，不打扰
        if (openChat === title) return;
        await openAndDraft({ chatName: title, preview: last, unread: "", tag: "", stage: "", status: "pending" });
        toast("ok", `「${title}」来新消息，已准备好回复`);
      } catch { /* 微信不在或没开会话，忽略 */ }
    };
    const t = window.setInterval(tick, 10000);
    return () => window.clearInterval(t);
  }, [follow, openChat]);

  // 开启后按间隔自动巡检（草稿模式只入队；自动模式会直接发）
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (!cfg?.enabled) return;
    const ms = Math.max(3, cfg.intervalMin) * 60_000;
    // 后端已经在自己跑，这里只负责刷新界面
    timer.current = window.setInterval(() => { load(); }, ms);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [cfg?.enabled, cfg?.autoSend, cfg?.intervalMin, load]);

  async function saveCfg(patch: Partial<Cfg>) {
    if (!cfg) return;
    const next = { ...cfg, ...patch };
    setCfg(next);
    try { await api.wxAssistSet(next); toast("ok", "已保存"); }
    catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  async function addWhite(name: string) {
    if (!cfg) return;
    const n = name.trim();
    if (!n) return;
    if (cfg.whitelist.includes(n)) { toast("error", "已经在名单里了"); return; }
    await saveCfg({ whitelist: [...cfg.whitelist, n] });
    setNewWhite("");
  }

  async function removeWhite(name: string) {
    if (!cfg) return;
    await saveCfg({ whitelist: cfg.whitelist.filter((x) => x !== name) });
  }

  async function loadFriends() {
    if (allFriends.length > 0) return;
    try {
      const r = await api.friendList();
      setAllFriends(((r.friends ?? []) as unknown as { name: string; tags?: string[]; stage?: string }[]).map((f) => ({
        name: f.name,
        tag: f.tags?.[0] ?? "未分类",
        stage: f.stage ?? "",
      })));
    } catch { /* ignore */ }
  }

  async function loadChatOptions() {
    try {
      const r = await api.wxChats();
      const list = ((r as unknown as { chats?: { name: string; unread?: string }[] }).chats ?? [])
        .filter((c) => !c.name.includes("群"))
        .slice(0, 60);
      setChatOptions(list);
      setShowPick(true);
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  const [diag, setDiag] = useState("");
  const [notifyDiag, setNotifyDiag] = useState("");

  async function checkNotify() {
    try {
      const r = await api.wxNotifyDebug();
      if (!r.ok) {
        toast("error", `${r.error ?? "读不到通知库"}${r.hint ? " · " + r.hint : ""}`);
        return;
      }
      const first = r.samples?.[0]?.keys?.slice(0, 6).join(" | ") ?? "";
      toast("ok", `通知库可读，最近 ${r.count} 条微信通知`);
      if (first) setDiag("通知字段: " + first);
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  async function grabCurrent() {
    setBusy("grab");
    try {
      const r = await api.wxAssistGrab();
      toast("ok", `已抓取「${r.chat}」`);
      load();
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  async function scan() {
    setBusy("scan");
    try {
      const r = await api.wxAssistRunNow();
      if (r.skipped) toast("error", r.skipped);
      else if ((r.sent ?? 0) > 0) toast("ok", `已自动回 ${r.sent} 条，新增 ${r.added ?? 0} 条待处理`);
      else toast("ok", `巡检完成，新增 ${r.added ?? 0} 条待处理`);
      if (r.scan) {
        setDiag(`扫到 ${r.scan.seen ?? 0} 个会话 · 群聊跳过 ${r.scan.skipGroup ?? 0} · 不在名单 ${r.scan.skipNoWhite ?? 0} · 无未读 ${r.scan.skipNoUnread ?? 0}`);
      }
      if ((r.errors ?? []).length > 0) toast("error", (r.errors ?? []).join("；"));
      load();
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  async function openAndDraft(item: Item) {
    setBusy(item.chatName);
    setOpenChat(item.chatName);
    setCands([]);
    setEditing({});
    try {
      const r = await api.wxAssistRead(item.chatName);
      setMessages(r.messages ?? []);
      const d = await api.wxAssistDraft(item.chatName, r.messages ?? []);
      setCands(d.candidates ?? []);
      setInviteLevel(d.inviteLevel ?? "");
      if ((d.candidates ?? []).length === 0) toast("error", "没生成出回复，重试一次");
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  async function send(chat: string, text: string, idx: number) {
    const real = editing[idx] ?? text;
    setBusy("send-" + chat);
    try {
      await api.wxAssistSend(chat, real, inviteLevel === "phone");
      toast("ok", "已发送");
      setOpenChat("");
      setCands([]);
      load();
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  async function skip(chat: string) {
    try { await api.wxAssistSkip(chat); load(); }
    catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  const openItem = queue.find((q) => q.chatName === openChat);

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 头部 */}
      <div className="flex flex-wrap items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Bot size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>微信 AI 私助</span>

        <button onClick={async () => {
          if (!cfg) return;
          const next = !cfg.enabled;
          await saveCfg({ enabled: next });
          if (next) { try { await api.wxAssistRunNow(); load(); } catch { /* ignore */ } }
        }}
          className="ml-2 flex items-center gap-1.5 rounded-full"
          style={{
            padding: "3px 14px", fontSize: 11.5, fontWeight: 700,
            background: cfg?.enabled ? "var(--ok)" : "var(--surface-3)",
            color: cfg?.enabled ? "#fff" : "var(--faint)",
          }}>
          {cfg?.enabled ? "● 已开启" : "○ 已关闭"}
        </button>

        <button onClick={() => cfg && saveCfg({ autoSend: !cfg.autoSend })}
          className="flex items-center gap-1.5 rounded-full"
          style={{
            padding: "3px 14px", fontSize: 11.5, fontWeight: 700,
            background: cfg?.autoSend ? "var(--danger)" : "var(--surface-2)",
            color: cfg?.autoSend ? "#fff" : "var(--muted)",
            border: "1px solid var(--line)",
          }}>
          {cfg?.autoSend ? "⚡ 自动发送" : "✍ 草稿模式"}
        </button>

        <button onClick={() => {
          const next = !follow;
          setFollow(next);
          try { localStorage.setItem("fh_wx_follow", next ? "1" : "0"); } catch { /* ignore */ }
          toast(next ? "ok" : "info", next ? "已开启跟随（后台也生效，不用开着本页）" : "已关闭前台跟随（后台仍会扫描）");
        }}
          className="flex items-center gap-1 rounded-full"
          style={{
            padding: "3px 12px", fontSize: 11, fontWeight: 700,
            background: follow ? "var(--violet)" : "var(--surface-2)",
            color: follow ? "#fff" : "var(--muted)",
            border: "1px solid var(--line)",
          }}>
          {follow ? "👀 跟随中" : "👀 跟随当前会话"}
        </button>

        <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
          每 {cfg?.intervalMin ?? 15} 分钟巡检 · {cfg?.windowStart}-{cfg?.windowEnd} · 今日已回 {sentToday}/{cfg?.dailyMax}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={() => setShowCfg((v) => !v)} className="rounded-lg"
            style={{ padding: "4px 10px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)", display: "flex", alignItems: "center", gap: 4 }}>
            <Settings2 size={11} /> 设置
          </button>
          <button onClick={grabCurrent} disabled={!!busy}
            className="rounded-lg"
            style={{ padding: "4px 10px", fontSize: 11, border: "1px solid var(--violet)55", color: "var(--violet)", background: "var(--violet)10" }}>
            抓当前会话
          </button>
          <button onClick={scan} disabled={!!busy}
            className="flex items-center gap-1 rounded-lg"
            style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
            {busy === "scan" ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} 立即跑一轮
          </button>
        </div>
      </div>

      {/* 设置面板 */}
      {showCfg && cfg && (
        <div className="px-5 py-3 shrink-0 flex flex-wrap items-end gap-3"
          style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--line)" }}>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>巡检间隔（分钟）</span>
            <input type="number" min={3} value={cfg.intervalMin}
              onChange={(e) => saveCfg({ intervalMin: Number(e.target.value) || 15 })}
              style={{ width: 80, padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>开始</span>
            <input type="time" value={cfg.windowStart} onChange={(e) => saveCfg({ windowStart: e.target.value })}
              style={{ padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>结束</span>
            <input type="time" value={cfg.windowEnd} onChange={(e) => saveCfg({ windowEnd: e.target.value })}
              style={{ padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>每日上限</span>
            <input type="number" min={1} value={cfg.dailyMax} onChange={(e) => saveCfg({ dailyMax: Number(e.target.value) || 20 })}
              style={{ width: 80, padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
          <label className="flex items-center gap-1.5" style={{ cursor: "pointer", paddingBottom: 4 }}>
            <input type="checkbox" checked={!!cfg.onlyCustomers}
              onChange={(e) => saveCfg({ onlyCustomers: e.target.checked })}
              style={{ accentColor: "var(--violet)", width: 13, height: 13 }} />
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>只回「客户」标签</span>
            <span style={{ fontSize: 10, color: "var(--faint)" }}>
              （默认：客户+朋友+家人都回）
            </span>
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>每轮自动处理</span>
            <input type="number" min={1} max={10} value={cfg.autoBatch} onChange={(e) => saveCfg({ autoBatch: Number(e.target.value) || 3 })}
              style={{ width: 80, padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
          {/* 通知权限检查 */}
          <div style={{ width: "100%", marginTop: 6, paddingTop: 8, borderTop: "1px solid var(--line)" }}>
            <div className="flex items-center gap-2">
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)" }}>通知读取（更可靠的发现方式）</span>
              <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                客户发消息时系统会记通知，读它就不依赖微信窗口
              </span>
              <button onClick={checkNotify} className="ml-auto rounded"
                style={{ padding: "3px 11px", fontSize: 10.5, fontWeight: 600, background: "var(--violet)", color: "#fff" }}>
                检查权限
              </button>
            </div>
            <p style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 4, lineHeight: 1.7 }}>
              需要在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」里勾选本软件和 WxBridge，然后重启软件。
              {notifyDiag && <><br /><b style={{ color: notifyDiag.includes("读到") ? "var(--ok)" : "var(--warn)" }}>当前状态：{notifyDiag}</b></>}
            </p>
          </div>

          {/* 手动白名单 */}
          <div style={{ width: "100%", marginTop: 6, paddingTop: 8, borderTop: "1px solid var(--line)" }}>
            <div className="flex items-center gap-2 mb-1.5">
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)" }}>手动白名单</span>
              <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                名单里的人一定会被回复（不受标签限制）
              </span>
              <button onClick={loadChatOptions} className="ml-auto" style={{ fontSize: 10.5, color: "var(--accent)" }}>
                从最近会话里选
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <input value={newWhite} onChange={(e) => setNewWhite(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addWhite(newWhite); }}
                placeholder="输入微信备注名，回车添加"
                style={{ flex: 1, maxWidth: 320, padding: "4px 9px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }} />
              <button onClick={() => addWhite(newWhite)} disabled={!newWhite.trim()}
                className="rounded"
                style={{ padding: "4px 12px", fontSize: 11, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: newWhite.trim() ? 1 : 0.45 }}>
                添加
              </button>
            </div>
            {cfg.whitelist.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {cfg.whitelist.map((w) => (
                  <span key={w} className="flex items-center gap-1 rounded-full"
                    style={{ padding: "1px 9px", fontSize: 10.5, background: "var(--accent-soft)", color: "var(--accent)", border: "1px solid var(--accent-line)" }}>
                    {w}
                    <button onClick={() => removeWhite(w)} style={{ color: "var(--danger)" }}>×</button>
                  </span>
                ))}
              </div>
            )}
            {cfg.whitelist.length === 0 && (
              <p style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 4 }}>
                还没加人。不加也行——标签为客户、或阶段为意向/信任/成交的人会自动进名单。
              </p>
            )}

            {showPick && (
              <div className="mt-2 rounded-lg p-2" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <input value={whiteQ} onChange={(e) => { setWhiteQ(e.target.value); loadFriends(); }}
                  placeholder="搜通讯录（1000+ 人里找）"
                  style={{ width: "100%", padding: "4px 9px", marginBottom: 6, fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
                {whiteQ.trim() && (
                  <div className="mb-2 flex flex-col gap-0.5" style={{ maxHeight: 150, overflowY: "auto" }}>
                    {allFriends
                      .filter((f) => f.name.includes(whiteQ.trim()) && !cfg.whitelist.includes(f.name))
                      .slice(0, 20)
                      .map((f) => (
                        <button key={f.name} onClick={() => addWhite(f.name)}
                          className="flex items-center gap-1.5 rounded px-2 py-1 text-left"
                          style={{ background: "var(--surface-2)", color: "var(--text-dim)" }}>
                          <span className="truncate" style={{ fontSize: 11, flex: 1 }}>{f.name}</span>
                          <span style={{ fontSize: 9, color: "var(--faint)" }}>{f.tag}{f.stage ? ` · ${STAGE_CN[f.stage] ?? f.stage}` : ""}</span>
                          <span style={{ fontSize: 10, color: "var(--accent)" }}>添加</span>
                        </button>
                      ))}
                    {allFriends.filter((f) => f.name.includes(whiteQ.trim())).length === 0 && (
                      <span style={{ fontSize: 10.5, color: "var(--faint)" }}>没找到（先在通讯录提取）</span>
                    )}
                  </div>
                )}
                <div style={{ maxHeight: 120, overflowY: "auto" }}>
                <div className="flex items-center gap-2 mb-1">
                  <span style={{ fontSize: 10.5, color: "var(--faint)" }}>点一下加进名单</span>
                  <button onClick={() => setShowPick(false)} className="ml-auto" style={{ fontSize: 10, color: "var(--faint)" }}>关闭</button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {chatOptions
                    .filter((c) => !cfg.whitelist.includes(c.name))
                    .map((c) => (
                      <button key={c.name} onClick={() => addWhite(c.name)}
                        className="rounded-full"
                        style={{ padding: "2px 9px", fontSize: 10.5, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                        + {c.name}
                      </button>
                    ))}
                  {chatOptions.filter((c) => !cfg.whitelist.includes(c.name)).length === 0 && (
                    <span style={{ fontSize: 10.5, color: "var(--faint)" }}>最近会话都已经加过了</span>
                  )}
                </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 提示 */}
      <div className="flex items-start gap-2 px-5 py-2 shrink-0"
        style={{ background: "rgba(217,138,0,.06)", borderBottom: "1px solid rgba(217,138,0,.2)" }}>
        <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
        <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
          只跟<b>标签为客户</b>或<b>阶段为意向/信任/成交</b>的人说话，群里一律不回。
          草稿模式下每条都要你点发送；自动发送会受时间窗和每日上限约束。
        </span>
      </div>

      {/* 主区 */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 820 }}>
          {openChat && (
            <div className="mb-4 rounded-xl overflow-hidden" style={{ background: "var(--surface)", border: "1px solid var(--accent)" }}>
              <div className="flex items-center gap-2 px-4 py-2.5" style={{ borderBottom: "1px solid var(--line)" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{openChat}</span>
                {openItem && (
                  <>
                    {openItem.tag && <span className="rounded" style={{ padding: "0 6px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{openItem.tag}</span>}
                    {openItem.stage && <span className="rounded" style={{ padding: "0 6px", fontSize: 9.5, background: "var(--violet)14", color: "var(--violet)" }}>{STAGE_CN[openItem.stage] ?? openItem.stage}</span>}
                  </>
                )}
                {inviteLevel === "phone" && (
                  <span className="flex items-center gap-1 rounded-full" style={{ padding: "0 8px", fontSize: 9.5, fontWeight: 700, background: "var(--danger)14", color: "var(--danger)" }}>
                    <Phone size={9} /> 本次含约电话
                  </span>
                )}
                <button onClick={() => setOpenChat("")} className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>收起</button>
              </div>

              {/* 对话 */}
              <div className="px-4 py-3" style={{ maxHeight: 200, overflowY: "auto", background: "var(--surface-2)" }}>
                {messages.filter((m) => m.kind === "text" || m.kind === "media").map((m, i) => (
                  <div key={i} style={{ fontSize: 11.5, color: m.kind === "media" ? "var(--faint)" : "var(--text-dim)", lineHeight: 1.8, fontStyle: m.kind === "media" ? "italic" : "normal" }}>
                    {m.kind === "media" ? `[${m.text}]` : m.text}
                  </div>
                ))}
              </div>

              {/* 候选 */}
              <div className="px-4 py-3">
                {busy === openChat ? (
                  <div className="flex items-center gap-2" style={{ fontSize: 12, color: "var(--faint)" }}>
                    <Loader2 size={12} className="animate-spin" /> 正在读对话并生成…
                  </div>
                ) : cands.length === 0 ? (
                  <p style={{ fontSize: 11.5, color: "var(--faint)" }}>没有生成内容，点上面的聊天卡重试</p>
                ) : (
                  cands.map((c, i) => (
                    <div key={i} className="mb-2 rounded-lg p-2.5" style={{ background: "var(--surface-2)" }}>
                      <textarea
                        value={editing[i] ?? c.text}
                        onChange={(e) => setEditing((m) => ({ ...m, [i]: e.target.value }))}
                        rows={3}
                        style={{
                          width: "100%", padding: "6px 9px", fontSize: 12.5, lineHeight: 1.75,
                          borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface)",
                          color: "var(--text)", outline: "none", resize: "vertical", fontFamily: "inherit",
                        }} />
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <button onClick={() => navigator.clipboard.writeText(editing[i] ?? c.text)}
                          className="rounded"
                          style={{ padding: "2px 9px", fontSize: 10.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
                          复制
                        </button>
                        <button onClick={() => send(openChat, c.text, i)} disabled={!!busy}
                          className="ml-auto flex items-center gap-1 rounded"
                          style={{ padding: "3px 14px", fontSize: 11, fontWeight: 700, background: "var(--ok)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                          {busy === "send-" + openChat ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />} 发送
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* 队列 */}
          <div className="mb-2 flex items-center gap-2">
            <span style={{ width: 3, height: 13, background: "var(--accent)", borderRadius: 2 }} />
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>待处理</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>{queue.length} 条</span>
          </div>

          {queue.length === 0 ? (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Check size={24} style={{ color: "var(--ok)", margin: "0 auto 8px" }} />
              <p style={{ fontSize: 13, color: "var(--text-dim)" }}>没有待回的客户</p>
              <p style={{ fontSize: 11, color: "var(--faint)", marginTop: 6, lineHeight: 1.9 }}>
                {cfg?.enabled ? "开着助手，有客户来问会自动出现在这里" : "先点上面的开关把助手打开"}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {queue.map((q) => (
                <div key={q.chatName} className="rounded-xl px-3.5 py-2.5"
                  style={{ background: "var(--surface)", border: `1px solid ${openChat === q.chatName ? "var(--accent)" : "var(--line)"}` }}>
                  <div className="flex items-center gap-2">
                    {q.unread && <span style={{ fontSize: 9, color: "var(--danger)" }}>●</span>}
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{q.chatName}</span>
                    {q.tag && <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{q.tag}</span>}
                    {q.stage && <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--violet)14", color: "var(--violet)" }}>{STAGE_CN[q.stage] ?? q.stage}</span>}
                    <span className="ml-auto" style={{ fontSize: 10, color: "var(--faint)" }}>{q.unread}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="truncate" style={{ fontSize: 11.5, color: "var(--text-dim)", flex: 1 }}>{q.preview}</span>
                    <button onClick={() => skip(q.chatName)}
                      className="flex items-center gap-1 rounded shrink-0"
                      style={{ padding: "2px 9px", fontSize: 10.5, color: "var(--faint)", border: "1px solid var(--line)" }}>
                      <SkipForward size={9} /> 跳过
                    </button>
                    <button onClick={() => openAndDraft(q)} disabled={!!busy}
                      className="flex items-center gap-1 rounded shrink-0"
                      style={{ padding: "3px 12px", fontSize: 11, fontWeight: 700, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                      {busy === q.chatName ? <Loader2 size={10} className="animate-spin" /> : <Zap size={10} />}
                      读并回
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {diag && (
            <p className="mt-3 text-center" style={{ fontSize: 10.5, color: "var(--faint)" }}>{diag}</p>
          )}
          <p className="mt-4 flex items-center justify-center gap-1" style={{ fontSize: 10.5, color: "var(--faint)" }}>
            <Clock size={10} />
            {lastScan ? `上次巡检：${new Date(lastScan).toLocaleTimeString("zh-CN")}` : "还没巡检过"}
          </p>
        </div>
      </div>
    </div>
  );
}
