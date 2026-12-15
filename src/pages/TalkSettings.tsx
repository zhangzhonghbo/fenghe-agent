import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, Loader2, Plus, Sparkles, Trash2, X, Zap } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

/**
 * 话术设置（精简版专用）
 * 把「岗位策略」和「异议库」合到一页，客户不用去智能体页
 */

type Agent = { id: string; name: string; emoji: string; systemExtra: string; description: string };
type Objection = { id: string; question: string; answer: string; category: string; hits: number };

const CATEGORIES = ["价格", "时机", "信任", "效果", "对比", "其他"];

export default function TalkSettings() {
  const toast = useToast();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [objections, setObjections] = useState<Objection[]>([]);
  const [editing, setEditing] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [newQ, setNewQ] = useState("");
  const [newA, setNewA] = useState("");
  const [newCat, setNewCat] = useState("其他");

  const load = useCallback(async () => {
    try {
      const [list, objs] = await Promise.all([
        api.agentCardList(),
        api.objectionList(),
      ]);
      setAgents((list ?? []).filter((a) => a.id.startsWith("wx-")) as Agent[]);
      setObjections(objs ?? []);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  function startEdit(a: Agent) {
    setEditing(a.id);
    setDraft(a.systemExtra);
  }

  async function saveAgent(a: Agent) {
    setSaving(true);
    try {
      await api.agentCardSave({ ...a, systemExtra: draft } as never);
      toast("ok", `「${a.name}」已保存`);
      setEditing("");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  async function addObjection() {
    if (!newQ.trim() || !newA.trim()) return;
    try {
      const list = await api.objectionSave({ id: "", question: newQ.trim(), answer: newA.trim(), category: newCat });
      setObjections(list);
      setNewQ(""); setNewA("");
      toast("ok", "已加入异议库");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="h-full overflow-y-auto" style={{ background: "var(--bg-page)" }}>
      <div className="mx-auto max-w-4xl px-6 py-6">
        <h1 style={{ fontSize: 17, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>话术设置</h1>
        <p style={{ fontSize: 12, color: "var(--muted)", marginBottom: 20, lineHeight: 1.7 }}>
          客服在不同情况下要用不同策略。这里定义「岗位」和「客户异议」，
          AI 回复时会自动挑对应的那一套。
        </p>

        {/* ===== 岗位策略 ===== */}
        <section className="mb-6">
          <div className="mb-2 flex items-center gap-2">
            <Sparkles size={14} style={{ color: "var(--accent)" }} />
            <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>岗位策略</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>
              回复时选哪个岗位，就用哪套策略
            </span>
          </div>

          <div className="space-y-2">
            {agents.map((a) => {
              const open = editing === a.id;
              return (
                <div key={a.id} className="rounded-xl overflow-hidden"
                  style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <button
                    onClick={() => (open ? setEditing("") : startEdit(a))}
                    className="flex w-full items-center gap-2.5 px-4 py-3 text-left"
                  >
                    <span style={{ fontSize: 16 }}>{a.emoji}</span>
                    <div className="flex-1 min-w-0">
                      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{a.name}</div>
                      <div className="truncate" style={{ fontSize: 11, color: "var(--faint)" }}>
                        {a.description}
                      </div>
                    </div>
                    <ChevronDown
                      size={14}
                      style={{
                        color: "var(--faint)",
                        transform: open ? "rotate(180deg)" : "none",
                        transition: ".15s",
                      }}
                    />
                  </button>

                  {open && (
                    <div className="px-4 pb-3" style={{ borderTop: "1px solid var(--line)" }}>
                      <div style={{ fontSize: 11, color: "var(--muted)", margin: "10px 0 6px", lineHeight: 1.6 }}>
                        这是给 AI 的指令。写得越具体，回复越符合你的风格。
                        <br />例：「绝不降价」「先共情再谈事」「不要提价格」
                      </div>
                      <textarea
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        rows={8}
                        style={{
                          width: "100%", padding: "9px 12px", fontSize: 12.5, lineHeight: 1.75,
                          borderRadius: 8, border: "1px solid var(--line)",
                          background: "var(--surface-2)", color: "var(--text)",
                          outline: "none", resize: "vertical", fontFamily: "inherit",
                        }}
                      />
                      <div className="mt-2 flex items-center gap-2">
                        <span style={{ fontSize: 11, color: "var(--faint)" }}>{draft.length} 字</span>
                        <button
                          onClick={() => setEditing("")}
                          className="ml-auto rounded-lg"
                          style={{ padding: "5px 14px", fontSize: 12, border: "1px solid var(--line)", color: "var(--muted)" }}
                        >
                          取消
                        </button>
                        <button
                          onClick={() => saveAgent(a)}
                          disabled={saving}
                          className="flex items-center gap-1 rounded-lg"
                          style={{ padding: "5px 16px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                        >
                          {saving ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                          保存
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {agents.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--faint)", padding: "16px 0", textAlign: "center" }}>
                正在加载…
              </p>
            )}
          </div>
        </section>

        {/* ===== 异议库 ===== */}
        <section>
          <div className="mb-2 flex items-center gap-2">
            <Zap size={14} style={{ color: "var(--warn)" }} />
            <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>客户异议库</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>
              客户刁难时，AI 会参考这里你验证过的答案
            </span>
          </div>

          <div className="rounded-xl p-4 mb-2" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <div className="flex gap-2 mb-2">
              <input
                value={newQ}
                onChange={(e) => setNewQ(e.target.value)}
                placeholder="客户会怎么说？例如：太贵了"
                style={{
                  flex: 1, padding: "7px 11px", fontSize: 12.5, borderRadius: 8,
                  border: "1px solid var(--line)", background: "var(--surface-2)",
                  color: "var(--text)", outline: "none",
                }}
              />
              <select
                value={newCat}
                onChange={(e) => setNewCat(e.target.value)}
                style={{
                  padding: "7px 10px", fontSize: 12, borderRadius: 8,
                  border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)",
                }}
              >
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <textarea
              value={newA}
              onChange={(e) => setNewA(e.target.value)}
              rows={2}
              placeholder="你怎么回？写你实际验证过有效的说法"
              style={{
                width: "100%", padding: "7px 11px", fontSize: 12.5, lineHeight: 1.7,
                borderRadius: 8, border: "1px solid var(--line)",
                background: "var(--surface-2)", color: "var(--text)",
                outline: "none", resize: "vertical", fontFamily: "inherit",
              }}
            />
            <button
              onClick={addObjection}
              disabled={!newQ.trim() || !newA.trim()}
              className="mt-2 flex items-center gap-1.5 rounded-lg"
              style={{
                padding: "6px 16px", fontSize: 12, fontWeight: 600,
                background: "var(--warn)", color: "#fff",
                opacity: !newQ.trim() || !newA.trim() ? 0.45 : 1,
              }}
            >
              <Plus size={12} /> 添加
            </button>
          </div>

          <div className="space-y-1.5">
            {objections.map((o) => (
              <div key={o.id} className="flex items-start gap-2.5 rounded-lg px-3 py-2.5"
                style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <span className="shrink-0 rounded" style={{
                  padding: "1px 7px", fontSize: 10, fontWeight: 700,
                  background: "var(--warn)14", color: "var(--warn)",
                }}>
                  {o.category}
                </span>
                <div className="flex-1 min-w-0">
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>{o.question}</div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2, lineHeight: 1.6 }}>
                    {o.answer}
                  </div>
                </div>
                <button
                  onClick={async () => {
                    try { setObjections(await api.objectionDelete(o.id)); } catch { /* ignore */ }
                  }}
                  style={{ color: "var(--faint)", flexShrink: 0 }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            {objections.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--faint)", padding: "16px 0", textAlign: "center" }}>
                还没有异议条目，加一条试试
              </p>
            )}
          </div>
        </section>

        {/* 提示 */}
        <div className="mt-6 rounded-lg px-4 py-3"
          style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
          <p style={{ fontSize: 11.5, lineHeight: 1.9, color: "var(--muted)" }}>
            <b>怎么用</b>：在「微信回复」页选一个岗位 → 点「生成回复」→ AI 按该岗位策略 + 匹配到的异议库条目来写。<br />
            写得越具体、越像你平时说话，AI 学得越准。
          </p>
        </div>
      </div>
    </div>
  );
}
