import { useEffect, useState } from "react";
import { Bot, Clock, Pencil, Play, Plus, Trash2, Zap, Loader2, Sparkles } from "lucide-react";
import type { RouteKey } from "../App";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import type { AgentCard, ScheduleItem } from "../lib/types";

/**
 * 智能体页：员工卡片（技能组合+引擎+岗位指令）+ 定时任务管理。
 * 点卡片 → 带着智能体配置进入对应工作台。
 */
const WEEK_CN: Record<number, string> = { 1: "一", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六", 7: "日" };

export default function Agents({ onNavigate }: { onNavigate: (r: RouteKey) => void }) {
  const toast = useToast();
  const [showHidden, setShowHidden] = useState(false);
  const [cards, setCards] = useState<AgentCard[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [editing, setEditing] = useState<AgentCard | null>(null);
  const [schedOpen, setSchedOpen] = useState(false);
  const [schedDraft, setSchedDraft] = useState<ScheduleItem | null>(null);
  const [optLoading, setOptLoading] = useState(false);
  const [optResult, setOptResult] = useState("");

  const load = () => {
    api.agentCardList().then(setCards).catch(() => {});
    api.scheduleList().then(setSchedules).catch(() => {});
  };
  useEffect(load, []);
  useEffect(() => {
    if (schedOpen) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [schedOpen]);

  function run(agent: AgentCard) {
    sessionStorage.setItem(
      "fh-agent-launch",
      JSON.stringify({ agentId: agent.id, skills: agent.skills, engine: agent.engine, webProvider: agent.webProvider, systemExtra: agent.systemExtra, at: Date.now() })
    );
    const r = agent.workspace === "devenv" ? "devenv" : agent.workspace === "office" ? "office" : "chat";
    onNavigate(r as RouteKey);
  }

  async function del(agent: AgentCard) {
    await api.agentCardDelete(agent.id).catch(() => {});
    load();
    toast("info", "已删除");
  }

  async function saveCard() {
    if (!editing) return;
    if (!editing.name.trim()) {
      toast("error", "请填写名称");
      return;
    }
    try {
      await api.agentCardSave(editing);
      setEditing(null);
      load();
      toast("ok", "智能体已保存");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function toggleSched(s: ScheduleItem) {
    setSchedules(await api.scheduleToggle(s.id).catch(() => schedules));
  }

  async function saveSched() {
    if (!schedDraft) return;
    if (!schedDraft.name.trim() || !schedDraft.prompt.trim()) {
      toast("error", "请填写名称和执行内容");
      return;
    }
    try {
      await api.scheduleSave(schedDraft);
      setSchedDraft(null);
      load();
      toast("ok", "定时任务已保存，到点自动执行");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const enabledCount = schedules.filter((s) => s.status === "enabled").length;

  return (
    <div className="agents-page">
      <div className="agents-head">
        <div>
          <h2 className="page-title">智能体</h2>
          <div className="page-sub">每个智能体 = 技能组合 + 默认引擎 + 岗位指令，点卡片即开工</div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn ghost sm" onClick={() => setSchedOpen((v) => !v)}>
            <Clock size={13} />
            定时任务{enabledCount ? `（${enabledCount} 个启用）` : ""}
          </button>
          <button className="btn primary sm" onClick={() => setEditing({ id: "", name: "", emoji: "🤖", description: "", skills: [], engine: "web", webProvider: "yuanbao", systemExtra: "", workspace: "chat", builtin: false, createdAt: "", updatedAt: "" })}>
            <Plus size={13} />
            新建智能体
          </button>
        </div>
      </div>

      {/* 定时任务面板 */}
      {schedOpen && (
        <div className="dash-section">
          <div className="dash-section-head">
            <Zap size={14} />
            <b>定时任务</b>
            <button
              className="btn ghost sm"
              style={{ height: 24, marginLeft: "auto" }}
              onClick={() =>
                setSchedDraft({
                  id: "", name: "", kind: "daily", dailyTime: "08:00", intervalMins: 60,
                  prompt: "", workspace: "chat", engine: "web", webProvider: "yuanbao",
                  status: "enabled", lastRunAt: "", lastResult: "", createdAt: "", runState: "idle",
                })
              }
            >
              <Plus size={12} />
              新建
            </button>
          </div>
          {schedules.length === 0 ? (
            <div className="empty" style={{ padding: "20px 16px" }}>
              <div className="empty-title">还没有定时任务</div>
              <div className="empty-desc">例如：每天 8:00「汇总今天的科技新闻要点并写入备忘」</div>
            </div>
          ) : (
            schedules.map((s) => (
              <div key={s.id} className="task-card" style={{ cursor: "default" }}>
                <div className={`task-card-icon ${s.runState === "running" ? "running" : s.status === "enabled" ? "done" : ""}`}>
                  {s.runState === "running" ? <Loader2 size={15} className="spin" /> : <Clock size={15} />}
                </div>
                <div className="task-card-main">
                  <div className="task-card-title">
                    {s.name}
                    <span className="task-status running" style={{ marginLeft: 8 }}>
                      {s.kind === "daily" ? `每天 ${s.dailyTime}` : s.kind === "weekly" ? `每周${WEEK_CN[s.weeklyDay ?? 1]} ${s.dailyTime}` : `每 ${s.intervalMins} 分钟`}
                    </span>
                    {s.runState === "running" && (
                      <span className="task-status running" style={{ marginLeft: 6, color: "var(--accent)" }}>
                        执行中…
                      </span>
                    )}
                    {s.runState === "cancelling" && (
                      <span className="task-status" style={{ marginLeft: 6, color: "var(--warning, #e6a23c)" }}>
                        中止中…
                      </span>
                    )}
                    {s.status === "disabled" && (
                      <span className="task-status" style={{ marginLeft: 6, color: "var(--faint)" }}>
                        已暂停
                      </span>
                    )}
                  </div>
                  <div className="task-card-sub">{s.prompt.slice(0, 60)}</div>
                  <div className="task-card-sub" style={{ fontSize: 11 }}>
                    {s.lastRunAt && <>上次：{s.lastRunAt.slice(5, 16).replace("T", " ")} · </>}
                    {s.status === "enabled" && s.runState === "idle" && (s.kind === "daily" ? <>下次：每天 {s.dailyTime}</> : s.kind === "weekly" ? <>下次：每周{WEEK_CN[s.weeklyDay ?? 1]} {s.dailyTime}</> : <>间隔 {s.intervalMins} 分钟</>)}
                  </div>
                  {s.lastResult && <div className="task-summary">{s.lastResult}</div>}
                  {s.lastArtifacts && s.lastArtifacts.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                      {s.lastArtifacts.slice(0, 4).map((a, i) => {
                        const [head, label] = a.split("|");
                        const isMemo = head.startsWith("memo:");
                        const id = head.slice(head.indexOf(":") + 1);
                        return (
                          <span
                            key={i}
                            className="quick-chip"
                            style={{ fontSize: 11, height: 22, color: isMemo ? "var(--accent)" : "var(--ok)" }}
                            title={isMemo ? "打开工作备忘" : "打开预览中心"}
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (isMemo) {
                                // 跳转备忘页
                                window.location.hash = "#/memo";
                                sessionStorage.setItem("fh-memo-highlight", id);
                              } else {
                                // file: 格式 "file:outputs/x/y.md|y.md"——跳预览用完整路径（head 里）而非显示名（label）
                                const path = head.slice("file:".length);
                                sessionStorage.setItem("fh-preview-target", path || label || id);
                                window.location.hash = "#/preview";
                              }
                            }}
                          >
                            {isMemo ? "📝 " : "📄 "}
                            {label || id}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
                {s.runState === "running" || s.runState === "cancelling" ? (
                  <button
                    className="btn ghost sm"
                    style={{ height: 24, color: "var(--danger)" }}
                    onClick={async () => {
                      await api.scheduleCancel(s.id).catch(() => {});
                      load();
                    }}
                  >
                    中止
                  </button>
                ) : (
                  <>
                    <button
                      className="btn primary sm"
                      style={{ height: 24 }}
                      onClick={async () => {
                        try {
                          await api.scheduleRunNow(s.id);
                          toast("ok", "已触发执行");
                          setTimeout(load, 800);
                        } catch (e) {
                          toast("error", e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      立即跑
                    </button>
                    <button className="btn ghost sm" style={{ height: 24 }} onClick={() => toggleSched(s)}>
                      {s.status === "enabled" ? "暂停" : "继续"}
                    </button>
                    <button className="btn ghost sm" style={{ height: 24 }} onClick={() => setSchedDraft({ ...s })}>
                      <Pencil size={12} />
                    </button>
                  </>
                )}
                <button
                  className="btn ghost sm"
                  style={{ height: 24, color: "var(--danger)" }}
                  onClick={async () => {
                    await api.scheduleDelete(s.id).catch(() => {});
                    load();
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* 卡片网格 */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-dim)" }}>
          我的智能体（{cards.filter((a) => showHidden || !a.hidden).length}）
        </span>
        {cards.some((a) => a.hidden) && (
          <button
            className="btn ghost sm"
            style={{ fontSize: 11.5 }}
            onClick={() => setShowHidden((v) => !v)}
          >
            {showHidden ? "只显示常用的" : `显示全部（+${cards.filter((a) => a.hidden).length}）`}
          </button>
        )}
      </div>
      <div className="agents-grid">
        {cards.filter((a) => showHidden || !a.hidden).map((a) => (
          <div key={a.id} className="agent-card" onClick={() => run(a)}>
            <div className="agent-card-emoji">{a.emoji}</div>
            <div className="agent-card-name">
              {a.name}
              {a.builtin && <span className="agent-badge">内置</span>}
            </div>
            <div className="agent-card-desc">{a.description}</div>
            <div className="agent-card-meta">
              <span>{a.workspace === "devenv" ? "💻 开发台" : a.workspace === "office" ? "📄 办公台" : "💬 对话"}</span>
              <span>·</span>
              <span>{a.engine === "web" ? `🌐 ${a.webProvider || "deepseek"}` : a.engine === "ollama" ? "🏠 本地" : "🔑 API"}</span>
              {a.skills.length > 0 && (
                <>
                  <span>·</span>
                  <span>{a.skills.length} 技能</span>
                </>
              )}
            </div>
            <div className="agent-card-ops" onClick={(e) => e.stopPropagation()}>
              <button className="btn primary sm" style={{ height: 26 }} onClick={() => run(a)}>
                <Play size={12} />
                开始
              </button>
              <button className="btn ghost sm" style={{ height: 26 }} onClick={() => setEditing({ ...a })}>
                <Pencil size={12} />
              </button>
              <button className="btn ghost sm" style={{ height: 26, color: "var(--danger)" }} onClick={() => del(a)}>
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* 智能体编辑弹窗 */}
      {editing && (
        <div className="modal-mask" onClick={() => setEditing(null)}>
          <div className="modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <Bot />
              {editing.id ? "编辑智能体" : "新建智能体"}
            </div>
            <div className="form-grid" style={{ gap: 10, display: "grid" }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input className="input" style={{ width: 70, textAlign: "center", fontSize: 20 }} value={editing.emoji} onChange={(e) => setEditing({ ...editing, emoji: e.target.value.slice(0, 2) })} />
                <input className="input" placeholder="名称（如：合同审查员）" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </div>
              <input className="input" placeholder="一句话描述它的职责" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              <input className="input" placeholder="技能（逗号分隔，如 office-word,contract-review）" value={editing.skills.join(",")} onChange={(e) => setEditing({ ...editing, skills: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
              <div style={{ display: "flex", gap: 8 }}>
                <select className="input" value={editing.workspace} onChange={(e) => setEditing({ ...editing, workspace: e.target.value })}>
                  <option value="chat">对话工作台</option>
                  <option value="office">办公工作台</option>
                  <option value="devenv">开发工作台</option>
                </select>
                <select className="input" value={editing.engine} onChange={(e) => setEditing({ ...editing, engine: e.target.value })}>
                  <option value="web">网页中继</option>
                  <option value="byok">专用 API</option>
                  <option value="ollama">本地 Ollama</option>
                </select>
                {editing.engine === "web" && (
                  <select className="input" value={editing.webProvider} onChange={(e) => setEditing({ ...editing, webProvider: e.target.value })}>
                    <option value="deepseek">DeepSeek</option>
                    <option value="yuanbao">腾讯元宝</option>
                    <option value="doubao">豆包</option>
                    <option value="qianwen">千问</option>
                  </select>
                )}
              </div>
              <textarea className="input" rows={3} placeholder="岗位指令（每次运行附加给它的系统提示）" value={editing.systemExtra} onChange={(e) => setEditing({ ...editing, systemExtra: e.target.value })} />
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setEditing(null)}>取消</button>
              <button className="btn primary sm" onClick={saveCard}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 定时任务编辑弹窗 */}
      {schedDraft && (
        <div className="modal-mask" onClick={() => setSchedDraft(null)}>
          <div className="modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <Clock />
              {schedDraft.id ? "编辑定时任务" : "新建定时任务"}
            </div>
            <div style={{ gap: 10, display: "grid" }}>
              <input className="input" placeholder="任务名（如：每日资讯汇总）" value={schedDraft.name} onChange={(e) => setSchedDraft({ ...schedDraft, name: e.target.value })} />
              <div style={{ display: "flex", gap: 8 }}>
                <select className="input" style={{ width: 130 }} value={schedDraft.kind} onChange={(e) => setSchedDraft({ ...schedDraft, kind: e.target.value })}>
                  <option value="daily">每天定时</option>
                  <option value="weekly">每周定时</option>
                  <option value="interval">固定间隔</option>
                </select>
                {schedDraft.kind === "daily" ? (
                  <input type="time" className="input" value={schedDraft.dailyTime} onChange={(e) => setSchedDraft({ ...schedDraft, dailyTime: e.target.value })} />
                ) : schedDraft.kind === "weekly" ? (
                  <>
                    <select className="input" style={{ width: 100 }} value={String(schedDraft.weeklyDay ?? 1)} onChange={(e) => setSchedDraft({ ...schedDraft, weeklyDay: Number(e.target.value) })}>
                      <option value="1">周一</option>
                      <option value="2">周二</option>
                      <option value="3">周三</option>
                      <option value="4">周四</option>
                      <option value="5">周五</option>
                      <option value="6">周六</option>
                      <option value="7">周日</option>
                    </select>
                    <input type="time" className="input" value={schedDraft.dailyTime} onChange={(e) => setSchedDraft({ ...schedDraft, dailyTime: e.target.value })} />
                  </>
                ) : (
                  <input type="number" min={5} className="input" value={schedDraft.intervalMins} onChange={(e) => setSchedDraft({ ...schedDraft, intervalMins: Number(e.target.value) || 60 })} />
                )}
                <select className="input" style={{ width: 150 }} value={schedDraft.workspace} onChange={(e) => setSchedDraft({ ...schedDraft, workspace: e.target.value })}>
                  <option value="chat">对话工作台</option>
                  <option value="office">办公工作台</option>
                  <option value="devenv">开发工作台</option>
                </select>
              </div>
              <textarea className="input" rows={3} placeholder="执行内容（到点自动发给智能体的指令）" value={schedDraft.prompt} onChange={(e) => setSchedDraft({ ...schedDraft, prompt: e.target.value })} />
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button
                  className="btn ghost sm"
                  disabled={optLoading}
                  style={{ height: 26, color: "var(--accent)" }}
                  title="走网页中继（元宝）：AI 把随手写的指令改写成结构化任务指令，明确产物落盘"
                  onClick={async () => {
                    if (!schedDraft.prompt.trim()) {
                      toast("error", "先写一句原始指令再优化");
                      return;
                    }
                    setOptLoading(true);
                    try {
                      const better = await api.promptOptimize(schedDraft.prompt, "schedule");
                      setOptResult(better);
                    } catch (e) {
                      toast("error", e instanceof Error ? e.message : String(e));
                    } finally {
                      setOptLoading(false);
                    }
                  }}
                >
                  {optLoading && <Loader2 size={12} className="spin" />}
                  {optLoading ? "元宝优化中…" : "✨ 优化提示词（元宝）"}
                </button>
                <div style={{ fontSize: 12, color: "var(--muted)", flex: 1 }}>
                  执行时使用：网页中继 · {schedDraft.webProvider}；按优化指令落盘产物
                </div>
              </div>
              {optResult && (
                <div style={{ border: "1px solid var(--accent)", borderRadius: 10, padding: 10, background: "var(--accent-soft)" }}>
                  <div style={{ fontSize: 12, fontWeight: 650, marginBottom: 6, color: "var(--accent)" }}>✨ 优化后的指令（对比后点「采用」）</div>
                  <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap", lineHeight: 1.6, maxHeight: 140, overflowY: "auto" }}>{optResult}</div>
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
                    <button className="btn ghost sm" style={{ height: 24 }} onClick={() => setOptResult("")}>
                      不用了
                    </button>
                    <button
                      className="btn primary sm"
                      style={{ height: 24 }}
                      onClick={() => {
                        setSchedDraft({ ...schedDraft, prompt: optResult });
                        setOptResult("");
                        toast("ok", "已采用优化指令");
                      }}
                    >
                      采用
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setSchedDraft(null)}>取消</button>
              <button className="btn primary sm" onClick={saveSched}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
