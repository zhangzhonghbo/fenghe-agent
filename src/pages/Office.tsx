import { useEffect, useRef, useState } from "react";
import { BookmarkPlus, 
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Presentation,
  ScrollText,
  Send,
  Sparkles,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast, Markdown, OutputChips } from "../components/UI";
import EngineBar, {engineRequestFields, currentWebProvider} from "../components/EngineBar";
import WorkspacePanel from "../components/WorkspacePanel";
import { useWorkspaceHistory } from "../lib/workspace-history";
import { History, MessageSquarePlus, Trash2 } from "lucide-react";
import type { ChatMessage, OfficeResult } from "../lib/types";

/** 办公工作台模式：对话式生成，或直接用表单驱动 */
type Mode = "chat" | "form";

const QUICK = [
  { icon: "📝", label: "Word 公文生成", hint: "输入要点，生成规范公文 docx" },
  { icon: "📊", label: "Excel 台账分析", hint: "粘贴 CSV/表格数据，生成 xlsx" },
  { icon: "📽️", label: "PPT 大纲生成", hint: "输入大纲，生成 16:9 演示文稿" },
  { icon: "📄", label: "PDF 解析", hint: "提取 PDF 文本层与条款" },
  { icon: "⚖️", label: "合同审查", hint: "逐条排查风险并给出修改建议" },
  { icon: "🧠", label: "思维导图", hint: "把方案拆成 Mermaid 结构图" },
  { icon: "🎯", label: "选题立项", hint: "商业诊断与选题矩阵" },
];

const FORM_ACTIONS = [
  { id: "read-word", label: "读取 Word", group: "读取", icon: <FileText /> },
  { id: "read-excel", label: "读取 Excel", group: "读取", icon: <FileSpreadsheet /> },
  { id: "read-ppt", label: "读取 PPT", group: "读取", icon: <Presentation /> },
  { id: "read-pdf", label: "读取 PDF", group: "读取", icon: <ScrollText /> },
  { id: "write-word", label: "生成 Word", group: "生成", icon: <FileText /> },
  { id: "write-excel", label: "生成 Excel", group: "生成", icon: <FileSpreadsheet /> },
  { id: "write-ppt", label: "生成 PPT", group: "生成", icon: <Presentation /> },
];

const MD_SAMPLE = `# 季度经营分析

## 核心结论
- 营收环比增长 18%，其中新客贡献 62%

## 关键动作
1. 加密华东区域渠道覆盖
2. 上线续费自动化流程`;
const CSV_SAMPLE = `月份,营收(万),同比增长,客户数
2025-07,128,12.4%,86
2025-08,141,15.1%,92`;

interface Turn {
  role: "user" | "assistant";
  content: string;
}

export default function Office() {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("chat");
  const [input, setInput] = useState("");
  const [attach, setAttach] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const hist = useWorkspaceHistory("office", "办公任务");
  const turns = hist.turns;
  const setTurns = (updater: (prev: Turn[]) => Turn[]) => {
    // 兼容旧调用点：仅用于读取历史构造 history（写入走 hist.appendTurn）
    void updater;
  };
  const [refreshKey, setRefreshKey] = useState(0);
  const runChatRef = useRef<(() => void) | null>(null);
  const agentLaunch = useRef<{ skills?: string[]; engine?: string; webProvider?: string; systemExtra?: string } | null>(null);
  runChatRef.current = runChat;

  // 表单模式
  const [action, setAction] = useState("read-word");
  const [filePath, setFilePath] = useState("");
  const [content, setContent] = useState("");
  const [output, setOutput] = useState("outputs/");
  const [result, setResult] = useState<OfficeResult | null>(null);

  useEffect(() => {
    if (action === "write-word" || action === "write-ppt") setContent(MD_SAMPLE);
    if (action === "write-excel") setContent(CSV_SAMPLE);
  }, [action]);

  // 智能体卡片带来的配置：挂技能+引擎+岗位指令
  useEffect(() => {
    const raw = sessionStorage.getItem("fh-agent-launch");
    if (!raw) return;
    sessionStorage.removeItem("fh-agent-launch");
    try {
      const cfg = JSON.parse(raw) as { skills?: string[]; engine?: string; webProvider?: string; systemExtra?: string };
      agentLaunch.current = cfg;
    } catch {
      /* 忽略 */
    }
  }, []);

  // 任务台带来的任务：自动填入并执行
  useEffect(() => {
    const raw = sessionStorage.getItem("fh-task-launch");
    if (!raw) return;
    sessionStorage.removeItem("fh-task-launch");
    try {
      const { prompt } = JSON.parse(raw) as { prompt: string };
      if (prompt) {
        setInput(prompt);
        window.setTimeout(() => runChatRef.current?.(), 300);
      }
    } catch {
      /* 忽略 */
    }
  }, []);

  /** 对话式：把需求 + 附带文件交给 Agent 执行（多轮，结果落在会话流里） */
  async function saveToMemo(content: string, question: string) {
    try {
      await api.memoSave({
        id: "",
        title: question.slice(0, 30) || "备忘",
        content,
        pinned: false,
        tags: [],
        source: "office：" + (question.slice(0, 18) || "手动摘录"),
        createdAt: "",
        updatedAt: "",
      });
      toast("ok", "已存入工作备忘");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function runChat() {
    const text = input.trim();
    if (!text) return;
    const engine = agentLaunch.current
      ? {
          llmMode: (agentLaunch.current.engine || "web") as any,
          webProviders: [agentLaunch.current.webProvider || currentWebProvider()],
        }
      : engineRequestFields();
    const launchSkills = agentLaunch.current?.skills;
    const userTurn: Turn = { role: "user", content: text };
    const history: ChatMessage[] = turns.map((t, i) => ({
      id: `t-${i}`,
      role: t.role,
      content: t.content,
      createdAt: new Date().toISOString(),
    }));
    hist.appendTurn(userTurn);
    setInput("");
    setBusy(true);
    try {
      const res = await api.runAgentTurn({
        prompt: attach.length ? `${text}\n\n（附带本地文件：${attach.join("、")}）` : text,
        sessionId: `office-${Date.now()}`,
        model: "",
        history,
        attachments: attach,
        skills: launchSkills && launchSkills.length ? launchSkills : ["office-word", "office-excel", "office-ppt", "office-pdf", "contract-review"],
        workspaceDir: "",
        llmMode: engine.llmMode,
        webProviders: engine.webProviders,
        agentExtra: agentLaunch.current?.systemExtra ?? "",
      });
      const reply = res.content || "（已完成工具调用，产物已写入工作区 outputs/）";
      hist.appendTurn({ role: "assistant", content: reply });
      setRefreshKey((k) => k + 1);
      toast("ok", "办公任务已完成");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      hist.appendTurn({ role: "assistant", content: `⚠️ ${msg}` });
      toast("error", msg);
    } finally {
      setBusy(false);
    }
  }

  async function runForm() {
    setBusy(true);
    setResult(null);
    try {
      if (action.startsWith("write")) {
        const ext = action === "write-word" ? ".docx" : action === "write-excel" ? ".xlsx" : ".pptx";
        const outName =
          output.endsWith(ext) ? output : `${output.replace(/\/?$/, "/")}fenghe-${Date.now()}${ext}`;
        const tmp = `outputs/.tmp-${Date.now()}.txt`;
        await api.saveWorkspaceFile(tmp, content);
        const r = await api.officeTool({ action, input: tmp, output: outName });
        setResult(r);
        await api.deleteWorkspaceFile(tmp).catch(() => {});
        if (r.ok) {
          toast("ok", "文档已生成");
          setRefreshKey((k) => k + 1);
        } else toast("error", String((r.data as { error?: string })?.error ?? "生成失败"));
      } else {
        const r = await api.officeTool({ action, input: filePath });
        setResult(r);
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const isWrite = action.startsWith("write");
  const components = (result?.data as { components?: Record<string, boolean> })?.components;
  const outPath = (result?.data as { output?: string })?.output;

  return (
    <div className="ws-page">
      <div className="ws-main">
        {/* 快捷技能栏 */}
        <div className="quick-bar">
          <span style={{ fontWeight: 650, color: "var(--text-dim)", marginRight: 2 }}>办公技能快捷栏：</span>
          {QUICK.map((q) => (
            <span
              key={q.label}
              className="quick-chip"
              title={q.hint}
              onClick={() => {
                setMode("chat");
                setInput(q.hint.includes("解析") ? `帮我解析 ${filePath || "outputs/ 下的 PDF 文件"}，提炼要点` : `${q.label}：`);
              }}
            >
              <span>{q.icon}</span>
              {q.label}
            </span>
          ))}
        </div>

        {/* 模式切换 + 历史会话 */}
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button className={`tab ${mode === "chat" ? "active" : ""}`} onClick={() => setMode("chat")}>
            对话式处理
          </button>
          <button className={`tab ${mode === "form" ? "active" : ""}`} onClick={() => setMode("form")}>
            精确读写工具
          </button>
          <div className="spacer" />
          <button
            className="btn ghost sm"
            style={{ height: 30 }}
            onClick={() => {
              hist.newSession();
              toast("ok", "已开新会话（旧会话保留在历史里）");
            }}
          >
            <MessageSquarePlus size={13} />
            新会话
          </button>
        </div>
        {mode === "chat" && hist.sessions.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginBottom: 10 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-dim)", fontWeight: 650 }}>
              <History size={13} />
              历史记录：
            </span>
            <input
              className="input"
              placeholder="搜索历史…"
              value={hist.query}
              onChange={(e) => hist.setQuery(e.target.value)}
              style={{ width: 130, height: 26, fontSize: 12, padding: "0 8px" }}
            />
            {hist.sessions.slice(0, 8).map((s) => (
              <span
                key={s.id}
                className={`quick-chip ${s.id === hist.sessionId ? "active" : ""}`}
                style={{ maxWidth: 220 }}
                onClick={() => hist.switchSession(s.id)}
                title={`${s.title}\n${(s.updatedAt || "").replace("T", " ").slice(0, 16)} · 点击恢复`}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.title}</span>
                <span style={{ fontSize: 10, opacity: 0.6, flexShrink: 0 }}>
                  {(s.updatedAt || "").slice(5, 10).replace("-", "/")}
                </span>
                <Trash2
                  size={12}
                  style={{ opacity: 0.55, flexShrink: 0 }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    hist.deleteSession(s.id);
                    toast("info", "已删除该历史会话");
                  }}
                />
              </span>
            ))}
          </div>
        )}

        {mode === "chat" ? (
          <>
            {turns.length === 0 ? (
              <div className="ws-hero">
                <div className="hero-emoji">📊</div>
                <div className="hero-title">风合办公智能体工作台</div>
                <div className="hero-desc">
                  内置 Word / Excel / PPT / PDF / 合同审查 / 思维导图等专家技能，
                  支持附带本地文档并在工作区直接生成和预览办公产物。
                </div>
                <div className="hero-cards">
                  {QUICK.slice(0, 4).map((q) => (
                    <span key={q.label} className="hero-card" onClick={() => setInput(`${q.label}：`)}>
                      <span>{q.icon}</span>
                      {q.label}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, marginBottom: 12 }}>
                {turns.map((t, i) =>
                  t.role === "user" ? (
                    <div key={i} style={{ alignSelf: "flex-end", maxWidth: "78%", background: "var(--accent-soft)", border: "1px solid var(--accent-line)", borderRadius: "14px 14px 4px 14px", padding: "9px 14px", fontSize: 13.2, whiteSpace: "pre-wrap", color: "var(--text)" }}>
                      {t.content}
                    </div>
                  ) : (
                    <div key={i} className="card" style={{ alignSelf: "flex-start", maxWidth: "92%", marginBottom: 0 }}>
                      <div className="card-title">
                        <Sparkles />
                        处理结果
                      </div>
                      <Markdown text={t.content} />
                              {t.role === "assistant" && (
                                <button
                                  className="btn ghost sm"
                                  style={{ height: 24, alignSelf: "flex-start" }}
                                  title="把这条回答存入工作备忘"
                                  onClick={() => {
                                    const q = [...turns].reverse().find((x) => x.role === "user");
                                    saveToMemo(t.content, q?.content ?? "");
                                  }}
                                >
                                  <BookmarkPlus size={12} />
                                  存入备忘
                                </button>
                              )}
                              {t.role === "assistant" && <OutputChips text={t.content} />}
                    </div>
                  )
                )}
                {busy && (
                  <div className="card" style={{ alignSelf: "flex-start", marginBottom: 0, display: "flex", alignItems: "center", gap: 8, color: "var(--muted)", fontSize: 12.8 }}>
                    <span className="spinner" /> 正在处理（工具调用与生成过程会自动落盘到工作区）…
                  </div>
                )}
              </div>
            )}

            <div className="ws-composer">
              {attach.length > 0 && (
                <div className="attach-row">
                  <span>附带文件：</span>
                  {attach.map((p) => (
                    <span className="attach-pill" key={p}>
                      {p.split("/").pop()}
                      <button onClick={() => setAttach((prev) => prev.filter((x) => x !== p))}>×</button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
                ① 输入本地文档/合同/表格路径加入上下文（也可在右侧文件列表点 📎 附带）
              </div>
              <EngineBar compact />
              <div className="ws-composer-box">
                <textarea
                  placeholder="输入办公需求（如：整理合同条款并生成 Word/Excel/PPT 到工作区…Enter 发送，Shift+Enter 换行）"
                  value={input}
                  rows={2}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      runChat();
                    }
                  }}
                />
                <div className="ws-composer-toolbar">
                  <span className="badge accent">自动匹配技能</span>
                  <div className="spacer" />
                  <button className="btn primary sm" onClick={runChat} disabled={busy || !input.trim()}>
                    {busy ? <span className="spinner" /> : <Send size={13} />}
                    执行
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="grid" style={{ gridTemplateColumns: "280px 1fr", flex: 1, minHeight: 0, alignItems: "start" }}>
              <div className="card">
                <div className="card-title">选择操作</div>
                <div className="list">
                  {FORM_ACTIONS.map((a) => (
                    <div
                      key={a.id}
                      className="list-row"
                      style={{
                        cursor: "pointer",
                        padding: "9px 12px",
                        borderColor: action === a.id ? "var(--accent-line)" : undefined,
                        background: action === a.id ? "var(--accent-soft)" : undefined,
                      }}
                      onClick={() => setAction(a.id)}
                    >
                      <div className="li-icon" style={{ width: 28, height: 28 }}>
                        {a.icon}
                      </div>
                      <div className="li-title" style={{ fontSize: 12.8 }}>
                        {a.label}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-title">参数与结果</div>
                {!isWrite && (
                  <div className="field">
                    <label>文件路径（工作区内相对路径）</label>
                    <input
                      className="input"
                      value={filePath}
                      onChange={(e) => setFilePath(e.target.value)}
                      placeholder="outputs/报告.docx"
                    />
                  </div>
                )}
                {isWrite && (
                  <>
                    <div className="field">
                      <label>内容（Markdown / CSV）</label>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 150 }}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                      />
                    </div>
                    <div className="grid c2">
                      <div className="field">
                        <label>输出路径</label>
                        <input className="input" value={output} onChange={(e) => setOutput(e.target.value)} />
                      </div>
                    </div>
                  </>
                )}
                <button className="btn primary" onClick={runForm} disabled={busy}>
                  {busy ? <span className="spinner" /> : <Sparkles size={14} />}
                  执行
                </button>

                {components && (
                  <div style={{ marginTop: 14 }}>
                    {Object.entries(components).map(([k, v]) => (
                      <div
                        className="row"
                        key={k}
                        style={{ justifyContent: "space-between", padding: "5px 0", borderBottom: "1px solid var(--line)" }}
                      >
                        <span style={{ fontSize: 12.5 }}>{k}</span>
                        {v ? (
                          <span className="badge ok">
                            <CheckCircle2 size={11} /> 已安装
                          </span>
                        ) : (
                          <span className="badge danger">
                            <XCircle size={11} /> 缺失
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {result && (
                  <div className="file-preview-body" style={{ maxHeight: 280, marginTop: 12, border: "1px solid var(--line)", borderRadius: 10 }}>
                    {JSON.stringify(result.data, null, 2)}
                  </div>
                )}
                {outPath && (
                  <div className="row" style={{ marginTop: 10 }}>
                    <button className="btn ghost sm" onClick={() => api.openWorkspacePath(outPath).catch(() => {})}>
                      在 Finder 中显示
                    </button>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      <WorkspacePanel
        refreshKey={refreshKey}
        onAttach={(p) => {
          setAttach((prev) => (prev.includes(p) ? prev : [...prev, p]));
          if (!filePath) setFilePath(p);
          toast("ok", `已附带 ${p.split("/").pop()}`);
        }}
      />
    </div>
  );
}
