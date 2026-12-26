import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, Bot, Check, Clock, Loader2, Phone, RefreshCw, Send, Settings2, SkipForward, Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

type Cfg = {
  enabled: boolean; autoSend: boolean; intervalMin: number;
  windowStart: string; windowEnd: string; dailyMax: number;
  whitelist: string[]; autoBatch: number;
};
type Item = { chatName: string; preview: string; unread: string; tag: string; stage: string; status: string };
type Msg = { kind: string; text: string };

const STAGE_CN: Record<string, string> = {
  stranger: "陌生", known: "认识", trust: "信任", intent: "意向", deal: "成交", repurchase: "复购",
};

/** 微信 AI 私助：盯着客户来问，准备好回复（草稿/自动开关） */
export default function WxAssist() {
  const toast = useToast();
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [queue, setQueue] = useState<Item[]>([]);
  const [sentToday, setSentToday] = useState(0);
  const [lastScan, setLastScan] = useState("");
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
      setLastScan(r.lastScan ?? "");
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  // 开启后按间隔自动巡检（草稿模式只入队；自动模式会直接发）
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (!cfg?.enabled) return;
    const ms = Math.max(3, cfg.intervalMin) * 60_000;
    timer.current = window.setInterval(async () => {
      try {
        await api.wxAssistScan();
        if (cfg.autoSend) await api.wxAssistAuto();
        load();
      } catch { /* 静默 */ }
    }, ms);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [cfg?.enabled, cfg?.autoSend, cfg?.intervalMin, load]);

  async function saveCfg(patch: Partial<Cfg>) {
    if (!cfg) return;
    const next = { ...cfg, ...patch };
    setCfg(next);
    try { await api.wxAssistSet(next); toast("ok", "已保存"); }
    catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  async function scan() {
    setBusy("scan");
    try {
      const r = await api.wxAssistScan();
      if (r.note) toast("error", r.note);
      else toast("ok", `扫描完成，新增 ${r.added} 条待处理`);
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

        <button onClick={() => cfg && saveCfg({ enabled: !cfg.enabled })}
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

        <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
          每 {cfg?.intervalMin ?? 15} 分钟巡检 · {cfg?.windowStart}-{cfg?.windowEnd} · 今日已回 {sentToday}/{cfg?.dailyMax}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={() => setShowCfg((v) => !v)} className="rounded-lg"
            style={{ padding: "4px 10px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)", display: "flex", alignItems: "center", gap: 4 }}>
            <Settings2 size={11} /> 设置
          </button>
          <button onClick={scan} disabled={!!busy}
            className="flex items-center gap-1 rounded-lg"
            style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
            {busy === "scan" ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} 立即巡检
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
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 10.5, color: "var(--faint)" }}>每轮自动处理</span>
            <input type="number" min={1} max={10} value={cfg.autoBatch} onChange={(e) => saveCfg({ autoBatch: Number(e.target.value) || 3 })}
              style={{ width: 80, padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }} />
          </label>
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

          <p className="mt-4 flex items-center justify-center gap-1" style={{ fontSize: 10.5, color: "var(--faint)" }}>
            <Clock size={10} />
            {lastScan ? `上次巡检：${new Date(lastScan).toLocaleTimeString("zh-CN")}` : "还没巡检过"}
          </p>
        </div>
      </div>
    </div>
  );
}
