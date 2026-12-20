import { useCallback, useEffect, useState } from "react";
import {
  Bot, Check, ChevronDown, Loader2, Save, Sparkles, Users, Wand2, Briefcase,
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

export default function AgentList() {
  const toast = useToast();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [openId, setOpenId] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await api.agentCardList();
      setAgents((list ?? []) as Agent[]);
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
