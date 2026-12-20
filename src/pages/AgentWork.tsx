import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft, Check, ChevronRight, Loader2, Search, Sparkles, Target, Users, Wand2,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import Greet from "./Greet";
import GroupOps from "./GroupOps";
import WarRoom from "./WarRoom";

/**
 * 岗位作战台：每个智能体一个独立工作台
 * - hunter  获客猎人
 * - chat    闲聊跟进（已并入每日问候）
 * - host    群主助理
 * - moments 朋友圈策划
 * - stage   客户阶段诊断
 * - convert 转化推进
 */

type Props = { agentId: string; onBack: () => void };

const META: Record<string, { emoji: string; name: string; desc: string; color: string }> = {
  hunter: { emoji: "🏹", name: "获客猎人", desc: "从群聊和未分类联系人里找值得认识的人", color: "var(--violet)" },
  chat: { emoji: "💬", name: "闲聊跟进", desc: "找自然的搭话点，维持关系不推销", color: "var(--accent)" },
  host: { emoji: "🎪", name: "群主助理", desc: "群里找机会、拟发言", color: "var(--warn)" },
  moments: { emoji: "🌱", name: "朋友圈策划", desc: "每天一条正能量，配好图", color: "var(--ok)" },
  stage: { emoji: "📊", name: "客户阶段诊断", desc: "判断每个客户在漏斗哪一层", color: "var(--accent-2)" },
  convert: { emoji: "🤝", name: "转化推进", desc: "对已表达意向的人，推进一步", color: "var(--danger)" },
};

export default function AgentWork({ agentId, onBack }: Props) {
  const meta = META[agentId] ?? META.chat;

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 岗位抬头 */}
      <div className="flex items-center gap-2.5 px-5 py-2.5 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <button onClick={onBack} className="flex items-center gap-1"
          style={{ fontSize: 12, color: "var(--muted)" }}>
          <ArrowLeft size={13} /> 智能体
        </button>
        <span style={{ width: 1, height: 14, background: "var(--line)" }} />
        <span style={{ fontSize: 16 }}>{meta.emoji}</span>
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>{meta.name}</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>{meta.desc}</span>
        <span className="ml-auto rounded px-2 py-0.5"
          style={{ fontSize: 10, background: `${meta.color}14`, color: meta.color, fontWeight: 700 }}>
          作战台
        </span>
      </div>

      <div className="flex-1 min-h-0">
        {agentId === "chat" && <Greet />}
        {agentId === "host" && <GroupOps initialTab="group" />}
        {agentId === "moments" && <GroupOps initialTab="moments" />}
        {agentId === "convert" && <WarRoom only="convert" />}
        {agentId === "stage" && <StageBoard />}
        {agentId === "hunter" && <HunterBoard />}
      </div>
    </div>
  );
}

// ==================== 客户阶段诊断台 ====================

type StageRow = { stage: string; label: string; count: number; color: string };
const STAGE_ORDER: { key: string; label: string; color: string }[] = [
  { key: "", label: "未诊断", color: "var(--faint)" },
  { key: "stranger", label: "陌生", color: "var(--muted)" },
  { key: "known", label: "认识", color: "var(--accent)" },
  { key: "trust", label: "信任", color: "var(--violet)" },
  { key: "intent", label: "意向", color: "var(--warn)" },
  { key: "deal", label: "成交", color: "var(--ok)" },
  { key: "repurchase", label: "复购", color: "var(--danger)" },
];

function StageBoard() {
  const toast = useToast();
  const [rows, setRows] = useState<StageRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [intents, setIntents] = useState<{ id: string; name: string; honorific: string }[]>([]);
  // 所有联系人 + 当前展开的阶段
  const [all, setAll] = useState<{ id: string; name: string; honorific: string; note: string; stage: string; tag: string }[]>([]);
  const [openStage, setOpenStage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.friendList();
      const friends = (r.friends ?? []) as { id: string; name: string; honorific: string; stage?: string }[];
      const counts: Record<string, number> = {};
      friends.forEach((f) => {
        const k = f.stage || "";
        counts[k] = (counts[k] ?? 0) + 1;
      });
      setRows(STAGE_ORDER.map((s) => ({ stage: s.key, label: s.label, color: s.color, count: counts[s.key] ?? 0 })));
      setAll(friends.map((f) => ({
        id: f.id, name: f.name, honorific: f.honorific || "",
        note: (f as { note?: string }).note || "",
        stage: f.stage || "",
        tag: ((f as { tags?: string[] }).tags?.[0]) || "未分类",
      })));
      setIntents(friends.filter((f) => f.stage === "intent").map((f) => ({ id: f.id, name: f.name, honorific: f.honorific })));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const undiagnosed = rows.find((r) => r.stage === "")?.count ?? 0;
  const total = rows.reduce((n, r) => n + r.count, 0);

  const [progress, setProgress] = useState("");

  async function diagnose() {
    setBusy(true);
    let done = 0;
    try {
      // 循环批量：每次后端只处理 25 个未诊断的，直到 remaining = 0
      for (let i = 0; i < 40; i++) {
        const r = await api.friendDiagnose([]);
        done += r.updated ?? 0;
        setProgress(`已诊断 ${done} 位${r.remaining ? `，还剩 ${r.remaining} 位…` : ""}`);
        if (!r.remaining || (r.updated ?? 0) === 0) break;
      }
      toast("ok", `诊断完成，共更新 ${done} 位`);
      setProgress("");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="h-full overflow-y-auto px-5 py-4" style={{ background: "var(--bg)" }}>
      <div className="mx-auto" style={{ maxWidth: 760 }}>
        <div className="mb-3 flex items-center gap-2">
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
            共 {total} 位联系人，{undiagnosed} 位未诊断
          </span>
          <button onClick={diagnose} disabled={busy}
            className="ml-auto flex items-center gap-1.5 rounded-lg"
            style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
            {busy ? (progress || "诊断中…") : undiagnosed > 0 ? `诊断剩余 ${undiagnosed} 位` : "全部已诊断"}
          </button>
        </div>

        {/* 漏斗 */}
        <div className="mb-4 rounded-xl p-3.5" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)", marginBottom: 10 }}>销售漏斗</div>
          {rows.map((r) => {
            const pct = total > 0 ? (r.count / total) * 100 : 0;
            return (
              <button
                key={r.label}
                onClick={() => setOpenStage(openStage === r.stage ? null : r.stage)}
                className="mb-2 w-full text-left"
                style={{
                  padding: "5px 7px", borderRadius: 7,
                  background: openStage === r.stage ? "var(--surface-2)" : "transparent",
                  border: `1px solid ${openStage === r.stage ? r.color : "transparent"}`,
                }}
              >
                <div className="flex items-center gap-2 mb-1">
                  <span style={{ width: 52, fontSize: 11.5, color: "var(--text-dim)" }}>{r.label}</span>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: r.color }}>{r.count}</span>
                  <span style={{ fontSize: 10, color: "var(--faint)" }}>{pct.toFixed(1)}%</span>
                  {r.count > 0 && (
                    <span className="ml-auto" style={{ fontSize: 10, color: "var(--faint)" }}>
                      {openStage === r.stage ? "收起 ▲" : "看名单 ▼"}
                    </span>
                  )}
                </div>
                <div style={{ height: 6, borderRadius: 3, background: "var(--surface-3)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(0.5, pct)}%`, height: "100%", background: r.color, borderRadius: 3 }} />
                </div>
              </button>
            );
          })}
        </div>

        {/* 某个阶段的人员名单 */}
        {openStage !== null && (
          <div className="mb-4 rounded-xl p-3.5" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <div className="flex items-center gap-2 mb-2">
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>
                「{rows.find((r) => r.stage === openStage)?.label ?? ""}」名单
              </span>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                {all.filter((f) => f.stage === openStage).length} 位
              </span>
              <button onClick={() => setOpenStage(null)} className="ml-auto"
                style={{ fontSize: 11, color: "var(--muted)" }}>关闭</button>
            </div>
            <div className="flex flex-col gap-1" style={{ maxHeight: 320, overflowY: "auto" }}>
              {all.filter((f) => f.stage === openStage).map((f) => (
                <div key={f.id} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
                  style={{ background: "var(--surface-2)" }}>
                  <span style={{ fontSize: 12.5, color: "var(--text)", flex: 1, minWidth: 0 }}>
                    {f.honorific || f.name}
                    {f.honorific && <span style={{ fontSize: 10.5, color: "var(--faint)", marginLeft: 5 }}>{f.name}</span>}
                  </span>
                  <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{f.tag}</span>
                  {f.note && <span className="truncate" style={{ fontSize: 10.5, color: "var(--faint)", maxWidth: 160 }}>{f.note}</span>}
                </div>
              ))}
              {all.filter((f) => f.stage === openStage).length === 0 && (
                <p style={{ fontSize: 11.5, color: "var(--faint)", padding: "8px 0" }}>这个阶段还没有人</p>
              )}
            </div>
          </div>
        )}

        {/* 意向客户 → 转转化推进 */}
        <div className="rounded-xl p-3.5" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
          <div className="flex items-center gap-2 mb-2">
            <Target size={13} style={{ color: "var(--warn)" }} />
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>意向客户（可直接推进）</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>{intents.length} 位</span>
          </div>
          {intents.length === 0 ? (
            <p style={{ fontSize: 11.5, color: "var(--faint)", padding: "10px 0" }}>
              还没有判为「意向」的客户。先点「开始诊断」
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              {intents.slice(0, 12).map((f) => (
                <div key={f.id} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
                  style={{ background: "var(--surface-2)" }}>
                  <span style={{ fontSize: 12.5, color: "var(--text)", flex: 1 }}>
                    {f.honorific || f.name}
                  </span>
                  <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                    去「转化推进」处理
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== 获客猎人台 ====================

type Cand = { id: string; name: string; honorific: string; note: string; tag: string };

function HunterBoard() {
  const toast = useToast();
  const [cands, setCands] = useState<Cand[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [q, setQ] = useState("");
  const [confirmSend, setConfirmSend] = useState("");
  const [showCount, setShowCount] = useState(80);

  const load = useCallback(async () => {
    try {
      const r = await api.friendList();
      const friends = (r.friends ?? []) as { id: string; name: string; honorific: string; note: string; tags?: string[] }[];
      // 获客候选：未分类 / 其他，且还没联系过
      const pool = friends
        .filter((f) => {
          const t = f.tags?.[0] ?? "未分类";
          return t === "未分类" || t === "其他";
        })
        .map((f) => ({
          id: f.id, name: f.name, honorific: f.honorific,
          note: f.note, tag: f.tags?.[0] ?? "未分类",
        }));
      setCands(pool);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function genOpener(c: Cand) {
    setBusy(c.id);
    try {
      const r = await api.greetSuggest(c.id, "curious");
      const first = (r.candidates ?? [])[0];
      if (first) setDrafts((m) => ({ ...m, [c.id]: first.text }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function sendTo(c: Cand) {
    const text = drafts[c.id];
    if (!text) return;
    // 二次确认（防误发）
    if (confirmSend !== c.id) {
      setConfirmSend(c.id);
      setTimeout(() => setConfirmSend((cur) => (cur === c.id ? "" : cur)), 4000);
      return;
    }
    setConfirmSend("");
    setBusy(c.id);
    try {
      const r = await api.wxSendTo(c.name, text);
      toast("ok", `已发给「${r.chatTitle}」`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  const filtered = cands.filter((c) => !q.trim() || c.name.includes(q) || c.note.includes(q));
  const shown = filtered.slice(0, showCount);

  return (
    <div className="h-full overflow-y-auto px-5 py-4" style={{ background: "var(--bg)" }}>
      <div className="mx-auto" style={{ maxWidth: 760 }}>
        <div className="mb-3 flex items-start gap-2 rounded-lg px-3 py-2"
          style={{ background: "rgba(124,92,255,.06)", border: "1px solid rgba(124,92,255,.2)" }}>
          <span style={{ fontSize: 11, lineHeight: 1.75, color: "var(--text-dim)" }}>
            <b>不自动加好友。</b>这里从「未分类 / 其他」的人里挑出值得认识的，帮你写好第一句，
            你自己去微信加——这样最安全。
          </span>
        </div>

        <div className="mb-3 flex items-center gap-1.5 rounded-lg px-2.5"
          style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
          <Search size={12} style={{ color: "var(--faint)" }} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索候选人…"
            style={{ flex: 1, padding: "6px 0", fontSize: 12, background: "transparent", border: "none", outline: "none", color: "var(--text)" }} />
          <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{shown.length} 人</span>
        </div>

        {shown.length === 0 && (
          <div className="rounded-xl py-14 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <Users size={24} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
            <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>没有待开发的候选人</p>
            <p style={{ fontSize: 11, color: "var(--faint)", marginTop: 4 }}>
              去「通讯录」提取并分类后，未分类的人会出现在这里
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {shown.map((c) => (
            <div key={c.id} className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{c.honorific || c.name}</span>
                <span className="rounded" style={{ padding: "0 6px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{c.tag}</span>
                {c.note && <span className="truncate" style={{ fontSize: 10.5, color: "var(--faint)", flex: 1 }}>{c.note}</span>}
                <button onClick={() => genOpener(c)} disabled={!!busy}
                  className="ml-auto flex items-center gap-1 rounded-lg shrink-0"
                  style={{ padding: "4px 10px", fontSize: 11.5, background: "var(--violet)14", color: "var(--violet)", border: "1px solid var(--violet)44" }}>
                  {busy === c.id ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                  写开场白
                </button>
              </div>
              {drafts[c.id] && (
                <div className="mt-2 rounded-lg px-2.5 py-2" style={{ background: "var(--surface-2)" }}>
                  <p style={{ fontSize: 12, lineHeight: 1.7, color: "var(--text)" }}>{drafts[c.id]}</p>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <button onClick={() => { navigator.clipboard.writeText(drafts[c.id]); toast("ok", "已复制"); }}
                      className="rounded"
                      style={{ padding: "3px 10px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)" }}>
                      复制
                    </button>
                    <button onClick={() => sendTo(c)} disabled={busy === c.id}
                      className="rounded"
                      style={{
                        padding: "3px 12px", fontSize: 11, fontWeight: 600,
                        background: confirmSend === c.id ? "var(--danger)" : "var(--ok)",
                        color: "#fff", opacity: busy === c.id ? 0.6 : 1,
                      }}>
                      {busy === c.id ? "发送中…" : confirmSend === c.id ? "确认发送？" : "发送"}
                    </button>
                    <span style={{ fontSize: 10, color: "var(--faint)" }}>
                      需要他在你的最近会话里
                    </span>
                  </div>
                </div>
              )}
            </div>
          ))}
                </div>

        {filtered.length > shown.length && (
          <button onClick={() => setShowCount((n) => n + 100)}
            className="mt-3 w-full rounded-lg py-2.5"
            style={{ fontSize: 12, border: "1px solid var(--line)", color: "var(--text-dim)", background: "var(--surface)" }}>
            加载更多（还有 {filtered.length - shown.length} 人）
          </button>
        )}
        <p className="mt-2 text-center" style={{ fontSize: 10.5, color: "var(--faint)" }}>
          共 {filtered.length} 位候选（未分类 + 其他）{q.trim() ? "· 已筛选" : ""}
        </p>
      </div>
    </div>
  );
}
