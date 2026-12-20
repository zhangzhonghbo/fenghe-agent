import { useCallback, useEffect, useState } from "react";
import {
  Bot, Check, ChevronDown, ChevronRight, Loader2, Save, Sparkles, Users, Wand2, Briefcase,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

/**
 * 智能体：把所有岗位集中展示，可查看/编辑每个岗位的指令
 * 分三组：微信回复岗位 / 经营岗位（三线六岗）/ 内容岗位
 */

type Agent = {
  id: string; name: string; emoji: string;
  description: string; systemExtra: string;
  hidden?: boolean;
};

const WORKSPACES: { key: string; emoji: string; name: string; desc: string; color: string }[] = [
  { key: "hunter", emoji: "🏹", name: "获客猎人", desc: "找值得认识的人 + 开场白", color: "var(--violet)" },
  { key: "chat", emoji: "💬", name: "闲聊跟进", desc: "每日问候 + 自然搭话", color: "var(--accent)" },
  { key: "host", emoji: "🎪", name: "群主助理", desc: "群里找机会 + 拟发言", color: "var(--warn)" },
  { key: "moments", emoji: "🌱", name: "朋友圈策划", desc: "每天一条正能量 + 配图", color: "var(--ok)" },
  { key: "stage", emoji: "📊", name: "客户阶段诊断", desc: "看销售漏斗 + 批量诊断", color: "var(--accent-2)" },
  { key: "convert", emoji: "🤝", name: "转化推进", desc: "推进意向客户成交", color: "var(--danger)" },
];

const GROUPS: { key: string; label: string; prefix: string; desc: string; color: string; icon: React.ReactNode }[] = [
  {
    key: "wx", label: "微信回复岗位", prefix: "wx-", color: "var(--accent)",
    desc: "你在微信里回复客户时，AI 用哪套策略",
    icon: <Users size={14} />,
  },
  {
    key: "op", label: "经营岗位（三线六岗）", prefix: "op-", color: "var(--violet)",
    desc: "获客 / 培育 / 转化三条线，帮你看全局",
    icon: <Briefcase size={14} />,
  },
  {
    key: "ct", label: "内容岗位", prefix: "ct-", color: "var(--ok)",
    desc: "做选题和文案时用",
    icon: <Sparkles size={14} />,
  },
];

export default function AgentList({ onOpen }: { onOpen?: (id: string) => void } = {}) {
  const toast = useToast();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await api.agentCardList();
      setAgents((list ?? []) as Agent[]);
      // 各作战台今日待办数
      const c: Record<string, number> = {};
      try {
        const p = await api.greetPending();
        c.chat = (p.pending ?? []).length;
      } catch { /* ignore */ }
      try {
        const pl = await api.dailyPlan();
        c.convert = ((pl.convert ?? []) as unknown[]).length;
      } catch { /* ignore */ }
      try {
        const f = await api.friendList();
        const fs = (f.friends ?? []) as { stage?: string; tags?: string[] }[];
        c.stage = fs.filter((x) => !x.stage).length;
        c.hunter = fs.filter((x) => {
          const t = x.tags?.[0] ?? "未分类";
          return t === "未分类" || t === "其他";
        }).length;
      } catch { /* ignore */ }
      setCounts(c);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function save(a: Agent) {
    setSaving(true);
    try {
      await api.agentCardSave({ ...a, systemExtra: draft } as never);
      toast("ok", `「${a.name}」已保存`);
      setOpenId("");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Bot size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>智能体</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          每个岗位就是一套说话策略，可自己改
        </span>
        <span className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>
          共 {agents.filter((a) => a.id.startsWith("wx-") || a.id.startsWith("op-") || a.id.startsWith("ct-")).length} 个
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 820 }}>
          {/* 六个岗位作战台入口 */}
          <section className="mb-5">
            <div className="mb-2 flex items-center gap-2">
              <span style={{ width: 3, height: 14, background: "var(--violet)", borderRadius: 2 }} />
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>岗位作战台</span>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>点进去就是它今天该干的活</span>
            </div>
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
              {WORKSPACES.map((w) => {
                const n = counts[w.key] ?? 0;
                return (
                  <button key={w.key} onClick={() => onOpen?.(w.key)}
                    className="rounded-xl p-3 text-left transition"
                    style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div className="flex items-center gap-2 mb-1">
                      <span style={{ fontSize: 16 }}>{w.emoji}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{w.name}</span>
                      {n > 0 && (
                        <span className="ml-auto rounded-full"
                          style={{ padding: "0 7px", fontSize: 10, fontWeight: 700, background: `${w.color}18`, color: w.color }}>
                          {n}
                        </span>
                      )}
                      <ChevronRight size={13} style={{ color: "var(--faint)", marginLeft: n > 0 ? 0 : "auto" }} />
                    </div>
                    <p style={{ fontSize: 10.5, color: "var(--faint)", lineHeight: 1.6 }}>{w.desc}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {GROUPS.map((g) => {
            const list = agents.filter((a) => a.id.startsWith(g.prefix));
            if (list.length === 0) return null;
            return (
              <section key={g.key} className="mb-5">
                <div className="mb-2 flex items-center gap-2">
                  <span style={{ width: 3, height: 14, background: g.color, borderRadius: 2 }} />
                  <span style={{ color: g.color, display: "flex" }}>{g.icon}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{g.label}</span>
                  <span style={{ fontSize: 11, color: "var(--faint)" }}>{g.desc}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {list.map((a) => {
                    const open = openId === a.id;
                    return (
                      <div key={a.id} className="rounded-xl overflow-hidden"
                        style={{ background: "var(--surface)", border: `1px solid ${open ? g.color : "var(--line)"}` }}>
                        <button onClick={() => {
                          if (open) { setOpenId(""); }
                          else { setOpenId(a.id); setDraft(a.systemExtra); }
                        }} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left">
                          <span style={{ fontSize: 17 }}>{a.emoji || "🤖"}</span>
                          <div className="flex-1 min-w-0">
                            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{a.name}</div>
                            <div className="truncate" style={{ fontSize: 11, color: "var(--faint)" }}>
                              {a.description}
                            </div>
                          </div>
                          <ChevronDown size={13}
                            style={{ color: "var(--faint)", transform: open ? "rotate(180deg)" : "none", transition: ".15s" }} />
                        </button>
                        {open && (
                          <div className="px-3.5 pb-3" style={{ borderTop: "1px solid var(--line)" }}>
                            <p style={{ fontSize: 11, color: "var(--muted)", margin: "9px 0 6px", lineHeight: 1.7 }}>
                              这是给 AI 的岗位指令。写得越具体，它的判断越像你。
                            </p>
                            <textarea
                              value={draft}
                              onChange={(e) => setDraft(e.target.value)}
                              rows={10}
                              style={{
                                width: "100%", padding: "9px 12px", fontSize: 12.5, lineHeight: 1.75,
                                borderRadius: 8, border: "1px solid var(--line)",
                                background: "var(--surface-2)", color: "var(--text)",
                                outline: "none", resize: "vertical", fontFamily: "inherit",
                              }}
                            />
                            <div className="mt-2 flex items-center gap-2">
                              <span style={{ fontSize: 11, color: "var(--faint)" }}>{draft.length} 字</span>
                              <button onClick={() => setOpenId("")}
                                className="ml-auto rounded-lg"
                                style={{ padding: "5px 14px", fontSize: 12, border: "1px solid var(--line)", color: "var(--muted)" }}>
                                取消
                              </button>
                              <button onClick={() => save(a)} disabled={saving}
                                className="flex items-center gap-1 rounded-lg"
                                style={{ padding: "5px 16px", fontSize: 12, fontWeight: 600, background: g.color, color: "#fff" }}>
                                {saving ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} 保存
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
