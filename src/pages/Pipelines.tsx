import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, FlaskConical, Loader2, Play, Trash2, XCircle, Plus, Pencil } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import type { PipelineRun, PipelineTemplate } from "../lib/types";

/**
 * 流水线页：多平台多步编排（出稿→审校→终稿），每步可不同引擎，产物自动落盘。
 */
export default function Pipelines() {
  const toast = useToast();
  const [templates, setTemplates] = useState<PipelineTemplate[]>([]);
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState<string>("");
  const [tplDraft, setTplDraft] = useState<PipelineTemplate | null>(null);
  const pollRef = useRef<number | null>(null);

  const emptyStep = () => ({ name: "", role: "", instruction: "", provider: "deepseek", outputFile: "" });
  async function saveTpl() {
    if (!tplDraft) return;
    if (!tplDraft.name.trim() || tplDraft.steps.some((x) => !x.name.trim() || !x.instruction.trim())) {
      toast("error", "请填写流水线名和每个步骤的名称/指令");
      return;
    }
    try {
      await api.pipelineCustomSave(tplDraft);
      setTplDraft(null);
      const t = await api.pipelineTemplates();
      setTemplates(t);
      toast("ok", "自定义流水线已保存");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const load = () => {
    api.pipelineTemplates().then((t) => {
      setTemplates(t);
      setSelected((s) => s || t[0]?.id || "");
    });
    api.pipelineRuns().then(setRuns);
  };
  useEffect(() => {
    load();
  }, []);

  // 运行中轮询
  useEffect(() => {
    if (running) {
      pollRef.current = window.setInterval(() => api.pipelineRuns().then(setRuns), 3000);
    } else if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [running]);

  // 有 running 记录时保持轮询
  useEffect(() => {
    if (runs.some((r) => r.status === "running") && !running) setRunning(true);
    if (!runs.some((r) => r.status === "running") && running) setRunning(false);
  }, [runs, running]);

  async function launch() {
    if (!input.trim()) {
      toast("error", "请先填写主题/素材");
      return;
    }
    if (!selected) return;
    try {
      await api.pipelineRun(selected, input.trim());
      setInput("");
      toast("ok", "流水线已启动，逐步执行中");
      const rs = await api.pipelineRuns();
      setRuns(rs);
      setRunning(true);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const tpl = templates.find((t) => t.id === selected);

  return (
    <div className="kb-page">
      <div className="agents-head">
        <div>
          <h2 className="page-title">流水线</h2>
          <div className="page-sub">多平台协作编排：每个环节用最擅长的引擎，产物自动存 outputs/</div>
        </div>
      </div>

      {/* 模板选择 */}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
        <button
          className="btn primary sm"
          onClick={() =>
            setTplDraft({
              id: "",
              name: "",
              emoji: "⚙️",
              description: "",
              steps: [emptyStep(), emptyStep()],
            })
          }
        >
          <Plus size={13} />
          新建流水线
        </button>
      </div>
      <div className="agents-grid" style={{ gridTemplateColumns: "repeat(3, 1fr)", marginBottom: 14 }}>
        {templates.map((t) => (
          <div
            key={t.id}
            className="agent-card"
            style={selected === t.id ? { borderColor: "var(--accent)", boxShadow: "var(--shadow-glow)" } : undefined}
            onClick={() => setSelected(t.id)}
          >
            <div className="agent-card-emoji">{t.emoji}</div>
            <div className="agent-card-name">
              {t.name}
              {!t.builtin && t.id.startsWith("plc-") && <span className="agent-badge">自定义</span>}
            </div>
            <div className="agent-card-desc">{t.description || "（无描述）"}</div>
            <div className="agent-card-meta">
              {t.steps.map((s, i) => (
                <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {i > 0 && <ChevronRight size={10} />}
                  {s.name}
                </span>
              ))}
            </div>
            {t.id.startsWith("plc-") && (
              <div className="agent-card-ops" onClick={(e) => e.stopPropagation()}>
                <button className="btn ghost sm" style={{ height: 24 }} onClick={() => setTplDraft(JSON.parse(JSON.stringify(t)))}>
                  <Pencil size={12} />
                </button>
                <button
                  className="btn ghost sm"
                  style={{ height: 24, color: "var(--danger)" }}
                  onClick={async () => {
                    await api.pipelineCustomDelete(t.id).catch(() => {});
                    const ts = await api.pipelineTemplates();
                    setTemplates(ts);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* 输入 + 启动 */}
      <div className="kb-search-bar" style={{ alignItems: "flex-start" }}>
        <textarea
          className="input"
          rows={2}
          style={{ flex: 1, resize: "vertical" }}
          placeholder="输入主题或素材（如：老板必读的10本书）…支持粘贴长素材"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="btn primary sm" disabled={running} onClick={launch} style={{ height: 44 }}>
          {running ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
          {running ? "执行中…" : "启动流水线"}
        </button>
      </div>

      {/* 运行记录 */}
      {runs.length > 0 && (
        <div className="kb-list">
          {runs.map((r) => {
            const meta = r.status === "running" ? { icon: <Loader2 size={15} className="spin" />, cls: "running", label: "执行中" } : r.status === "done" ? { icon: <CheckCircle2 size={15} />, cls: "done", label: "已完成" } : { icon: <XCircle size={15} />, cls: "failed", label: "失败" };
            const open = expanded === r.id;
            return (
              <div key={r.id} className="task-card" style={{ cursor: "pointer", alignItems: "flex-start" }} onClick={() => setExpanded(open ? "" : r.id)}>
                <div className={`task-card-icon ${meta.cls}`}>{meta.icon}</div>
                <div className="task-card-main">
                  <div className="task-card-title">
                    {r.templateName}
                    <span className={`task-status ${meta.cls}`} style={{ marginLeft: 8 }}>
                      {meta.label}
                    </span>
                    <span style={{ marginLeft: 8, fontSize: 11, color: "var(--faint)" }}>
                      {r.steps.filter((s) => s.status === "done").length}/{r.steps.length} 步
                    </span>
                  </div>
                  <div className="task-card-sub">{r.input.slice(0, 60)}</div>
                  {/* 步骤链 */}
                  <div className="pl-steps">
                    {r.steps.map((s, i) => (
                      <span key={i} className={`pl-step ${s.status}`}>
                        {s.status === "done" ? <CheckCircle2 size={11} /> : s.status === "failed" ? <XCircle size={11} /> : <Loader2 size={11} className="spin" />}
                        {s.name}·{s.provider}
                      </span>
                    ))}
                  </div>
                  {open && (
                    <div className="pl-detail" onClick={(e) => e.stopPropagation()}>
                      {r.steps.map((s, i) => (
                        <details key={i} className="pl-step-detail">
                          <summary>
                            {i + 1}. {s.name}（{s.provider}）
                          </summary>
                          <pre>{s.output || s.detail}</pre>
                        </details>
                      ))}
                      {r.artifacts.length > 0 && (
                        <div className="task-summary">
                          📦 产物：{r.artifacts.join("、")}（在工作区 outputs/ 目录）
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <button
                  className="btn ghost sm"
                  style={{ height: 24, color: "var(--danger)" }}
                  onClick={async (e) => {
                    e.stopPropagation();
                    await api.pipelineRunDelete(r.id).catch(() => {});
                    load();
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {templates.length === 0 && (
        <div className="empty">
          <FlaskConical size={30} />
          <div className="empty-title">加载模板中…</div>
        </div>
      )}

      {/* 流水线编辑器 */}
      {tplDraft && (
        <div className="modal-mask" onClick={() => setTplDraft(null)}>
          <div className="modal" style={{ width: 640, maxHeight: "84vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <FlaskConical />
              {tplDraft.id ? "编辑流水线" : "新建流水线"}
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input className="input" style={{ width: 70, textAlign: "center", fontSize: 20 }} value={tplDraft.emoji} onChange={(e) => setTplDraft({ ...tplDraft, emoji: e.target.value.slice(0, 2) })} />
                <input className="input" placeholder="流水线名（如：小红书种草流水线）" value={tplDraft.name} onChange={(e) => setTplDraft({ ...tplDraft, name: e.target.value })} />
              </div>
              <input className="input" placeholder="一句话描述" value={tplDraft.description} onChange={(e) => setTplDraft({ ...tplDraft, description: e.target.value })} />
              {tplDraft.steps.map((st, i) => (
                <div key={i} className="kb-hit" style={{ display: "grid", gap: 8 }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <b style={{ fontSize: 12.5 }}>步骤 {i + 1}</b>
                    <input className="input" style={{ flex: 1 }} placeholder="步骤名（如：初稿/审校/终稿）" value={st.name} onChange={(e) => { const st2 = [...tplDraft.steps]; st2[i] = { ...st, name: e.target.value }; setTplDraft({ ...tplDraft, steps: st2 }); }} />
                    <select className="input" style={{ width: 110 }} value={st.provider} onChange={(e) => { const st2 = [...tplDraft.steps]; st2[i] = { ...st, provider: e.target.value }; setTplDraft({ ...tplDraft, steps: st2 }); }}>
                      <option value="deepseek">DeepSeek</option>
                      <option value="yuanbao">元宝</option>
                      <option value="doubao">豆包</option>
                      <option value="qianwen">千问</option>
                    </select>
                  </div>
                  <textarea className="input" rows={2} placeholder="岗位角色（如：你是小红书爆款作者…）" value={st.role} onChange={(e) => { const st2 = [...tplDraft.steps]; st2[i] = { ...st, role: e.target.value }; setTplDraft({ ...tplDraft, steps: st2 }); }} />
                  <textarea className="input" rows={3} placeholder="任务指令（用 {input} 引用上一步产物，用 {review} 引用审校意见）" value={st.instruction} onChange={(e) => { const st2 = [...tplDraft.steps]; st2[i] = { ...st, instruction: e.target.value }; setTplDraft({ ...tplDraft, steps: st2 }); }} />
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input className="input" style={{ flex: 1 }} placeholder="产物文件名（可空；如 outputs/终稿_{ts}.md）" value={st.outputFile} onChange={(e) => { const st2 = [...tplDraft.steps]; st2[i] = { ...st, outputFile: e.target.value }; setTplDraft({ ...tplDraft, steps: st2 }); }} />
                    <button className="btn ghost sm" style={{ height: 26 }} disabled={i === 0} onClick={() => { const st2 = [...tplDraft.steps]; [st2[i - 1], st2[i]] = [st2[i], st2[i - 1]]; setTplDraft({ ...tplDraft, steps: st2 }); }}>↑</button>
                    <button className="btn ghost sm" style={{ height: 26 }} disabled={i === tplDraft.steps.length - 1} onClick={() => { const st2 = [...tplDraft.steps]; [st2[i + 1], st2[i]] = [st2[i], st2[i + 1]]; setTplDraft({ ...tplDraft, steps: st2 }); }}>↓</button>
                    <button className="btn ghost sm" style={{ height: 26, color: "var(--danger)" }} onClick={() => setTplDraft({ ...tplDraft, steps: tplDraft.steps.filter((_, j) => j !== i) })}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
              <button className="btn ghost sm" style={{ width: 130 }} onClick={() => setTplDraft({ ...tplDraft, steps: [...tplDraft.steps, emptyStep()] })}>
                <Plus size={12} />
                添加步骤
              </button>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setTplDraft(null)}>取消</button>
              <button className="btn primary sm" onClick={saveTpl}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
