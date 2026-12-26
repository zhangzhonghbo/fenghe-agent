import { useEffect, useRef, useState } from "react";
import { BookmarkPlus, 
  CheckCircle2,
  Cpu,
  FolderGit2,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { Empty, Markdown, Modal, OutputChips, useToast } from "../components/UI";
import EngineBar, { engineRequestFields } from "../components/EngineBar";
import WorkspacePanel from "../components/WorkspacePanel";
import CodeEditor from "../components/CodeEditor";
import DevIDE from "../components/DevIDE";
import { useWorkspaceHistory } from "../lib/workspace-history";
import { History, MessageSquarePlus, Trash2 } from "lucide-react";
import type { ChatMessage, DevEnvInfo, DevProcessInfo, DevProject } from "../lib/types";

interface Turn {
  role: "user" | "assistant";
  content: string;
}

const TEMPLATES = [
  { id: "fastapi", name: "FastAPI 服务", desc: "Python 微服务骨架", icon: <Cpu /> },
  { id: "node", name: "Node.js 服务", desc: "零依赖 HTTP 服务", icon: <Terminal /> },
  { id: "web", name: "静态 Web 页面", desc: "原生 HTML/CSS/JS", icon: <FolderGit2 /> },
  { id: "rust", name: "Rust 工程", desc: "cargo 项目骨架", icon: <Wrench /> },
];

const QUICK = [
  { icon: "🔍", label: "巡检开发工具链", hint: "巡检本机开发工具链，列出缺失项与安装建议" },
  { icon: "🐍", label: "创建 Python 数据脚本", hint: "创建一个 Python 数据处理脚本并运行验证" },
  { icon: "🌐", label: "搭建 FastAPI 接口服务", hint: "用 FastAPI 搭建一个接口服务并运行测试" },
  { icon: "🖥️", label: "构建交互式 Web 原型", hint: "构建一个交互式 Web 原型页面" },
];

export default function DevEnv() {
  const toast = useToast();
  const [env, setEnv] = useState<DevEnvInfo | null>(null);
  const [projects, setProjects] = useState<DevProject[]>([]);
  const [processes, setProcesses] = useState<DevProcessInfo[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [tpl, setTpl] = useState("fastapi");
  const [busy, setBusy] = useState<string>("");
  const [input, setInput] = useState("");
  const hist = useWorkspaceHistory("devenv", "开发任务");
  const runChatRef = useRef<(() => void) | null>(null);
  const agentLaunch = useRef<{ skills?: string[]; engine?: string; webProvider?: string; systemExtra?: string } | null>(null);
  runChatRef.current = runChat;
  const turns = hist.turns;
  const [refreshKey, setRefreshKey] = useState(0);
  const [runTarget, setRunTarget] = useState<DevProject | null>(null);
  const [editTarget, setEditTarget] = useState<DevProject | null>(null);
  const [view, setView] = useState<"ide" | "ai">("ide");
  const [runCmd, setRunCmd] = useState("");
  const [runOut, setRunOut] = useState("");
  const [runBg, setRunBg] = useState(false);
  const [log, setLog] = useState("");
  const [attach, setAttach] = useState<string[]>([]);

  async function loadAll() {
    try {
      const [e, p, pr] = await Promise.allSettled([api.inspectEnv(), api.listProjects(), api.listProcesses()]);
      if (e.status === "fulfilled") setEnv(e.value);
      if (p.status === "fulfilled") setProjects(p.value);
      if (pr.status === "fulfilled") setProcesses(pr.value);
    } catch {
      /* 忽略 */
    }
  }

  useEffect(() => {
    loadAll();
    const t = window.setInterval(() => api.listProcesses().then(setProcesses).catch(() => {}), 5000);
    return () => window.clearInterval(t);
  }, [refreshKey]);

  // 智能体卡片带来的配置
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

  async function create() {
    if (!newName.trim()) {
      toast("error", "请填写项目名称");
      return;
    }
    setBusy("create");
    try {
      const p = await api.scaffoldProject(newName.trim(), tpl);
      toast("ok", `项目已创建：${p.name}`);
      setCreating(false);
      setNewName("");
      const setup = await api.setupProjectEnv(p.name);
      setLog(setup.log);
      toast(setup.success ? "ok" : "info", setup.success ? "依赖安装成功" : "依赖安装未完成，请查看日志");
      setRefreshKey((k) => k + 1);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function setupEnv(p: DevProject) {
    setBusy(p.name);
    try {
      const r = await api.setupProjectEnv(p.name);
      setLog(r.log);
      toast(r.success ? "ok" : "error", r.success ? `${p.name} 环境就绪` : `${p.name} 环境安装失败`);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function run() {
    if (!runTarget || !runCmd.trim()) return;
    setBusy("run");
    setRunOut("执行中…");
    try {
      const r = await api.runProject(runTarget.name, runCmd.trim(), 120, runBg);
      setRunOut(
        `退出码 ${r.exitCode}${r.timedOut ? "（超时）" : ""}\n\n--- stdout ---\n${r.stdout}\n\n--- stderr ---\n${r.stderr}`
      );
      toast(r.success ? "ok" : "error", r.success ? "命令执行完成" : "命令执行失败");
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setRunOut(String(e));
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  /** 对话式开发指令 */
  async function saveToMemo(content: string, question: string) {
    try {
      await api.memoSave({
        id: "",
        title: question.slice(0, 30) || "备忘",
        content,
        pinned: false,
        tags: [],
        source: "devenv：" + (question.slice(0, 18) || "手动摘录"),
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
          webProviders: [agentLaunch.current.webProvider || "deepseek"],
        }
      : engineRequestFields();
    const launchSkills = agentLaunch.current?.skills;
    const history: ChatMessage[] = turns.map((t, i) => ({
      id: `t-${i}`,
      role: t.role,
      content: t.content,
      createdAt: new Date().toISOString(),
    }));
    hist.appendTurn({ role: "user", content: text });
    setInput("");
    setBusy("chat");
    try {
      const res = await api.runAgentTurn({
        prompt: attach.length ? `${text}\n\n（附带本地文件：${attach.join("、")}）` : text,
        sessionId: `dev-${Date.now()}`,
        model: "",
        history,
        attachments: attach,
        skills: launchSkills && launchSkills.length ? launchSkills : ["dev-agent"],
        workspaceDir: "",
        llmMode: engine.llmMode,
        webProviders: engine.webProviders,
        agentExtra: agentLaunch.current?.systemExtra ?? "",
      });
      hist.appendTurn({ role: "assistant", content: res.content || "（已完成工具调用）" });
      setRefreshKey((k) => k + 1);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      hist.appendTurn({ role: "assistant", content: `⚠️ ${msg}` });
      toast("error", msg);
    } finally {
      setBusy("");
    }
  }

  const running = processes.filter((p) => p.status === "running").length;

  return (
    <div className="ws-page" style={{ display: "flex", flexDirection: "column" }}>
      {/* 视图切换 */}
      <div className="flex items-center gap-1 px-3 py-1.5 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <button onClick={() => setView("ide")}
          className="rounded-md"
          style={{
            padding: "4px 14px", fontSize: 12,
            background: view === "ide" ? "var(--accent)" : "transparent",
            color: view === "ide" ? "#fff" : "var(--muted)",
            fontWeight: view === "ide" ? 700 : 500,
          }}>代码工作台</button>
        <button onClick={() => setView("ai")}
          className="rounded-md"
          style={{
            padding: "4px 14px", fontSize: 12,
            background: view === "ai" ? "var(--accent)" : "transparent",
            color: view === "ai" ? "#fff" : "var(--muted)",
            fontWeight: view === "ai" ? 700 : 500,
          }}>AI 开发对话</button>
        <span className="ml-auto" style={{ fontSize: 10.5, color: "var(--faint)" }}>
          {view === "ide" ? "左边选项目 · 中间看代码 · 右边运行" : "用一句话让 AI 帮你写/改/排错"}
        </span>
      </div>

      {view === "ide" ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <DevIDE onOpenAI={() => setView("ai")} />
        </div>
      ) : (
      <>
      <div className="ws-main">
        {/* 环境监测条 */}
        <div className="env-strip">
          <span className="env-label">
            <Cpu size={14} />
            技术开发环境实时监测：
          </span>
          {(env?.tools ?? []).map((t) => (
            <span className="env-chip" key={t.name} title={`${t.displayName} · ${t.installed ? t.version || t.path : "未安装"}`}>
              {t.installed ? <CheckCircle2 size={12} className="ok-ic" /> : <XCircle size={12} className="bad-ic" />}
              {t.displayName}
              <span className="val">{t.installed ? t.version || "已安装" : "未安装"}</span>
            </span>
          ))}
          <div className="spacer" />
          <button className="btn ghost sm" onClick={loadAll} style={{ height: 26, fontSize: 11.5 }}>
            <RefreshCw size={12} />
            重新检测
          </button>
          <button
            className="btn ghost sm"
            style={{ height: 26, fontSize: 11.5 }}
            onClick={() =>
              api
                .runAgentTurn({
                  prompt: "帮我安装 uv 包管理器（官方安装脚本会被安全审计拦截，请给出手工安装步骤）",
                  sessionId: `dev-install-uv-${Date.now()}`,
                  model: "",
                  history: [],
                  attachments: [],
                  skills: ["dev-agent"],
                  workspaceDir: "",
                })
                .then((r) => {
                  hist.appendTurn({ role: "assistant", content: r.content });
                  toast("info", "uv 的安全安装步骤已生成在执行结果里");
                })
                .catch((e) => toast("error", String(e)))
            }
          >
            一键安装 uv
          </button>
          <button className="btn primary sm" style={{ height: 26, fontSize: 11.5 }} onClick={() => setCreating(true)}>
            <Plus size={12} />
            新建项目脚手架
          </button>
          <span className="badge" style={{ height: 26 }}>
            受控进程（{running}）
          </span>
        </div>

        {turns.length > 0 ? (
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, marginBottom: 12 }}>
            {turns.map((t, i) =>
              t.role === "user" ? (
                <div key={i} style={{ alignSelf: "flex-end", maxWidth: "78%", background: "var(--accent-soft)", border: "1px solid var(--accent-line)", borderRadius: "14px 14px 4px 14px", padding: "9px 14px", fontSize: 13.2, whiteSpace: "pre-wrap", color: "var(--text)" }}>
                  {t.content}
                </div>
              ) : (
                <div key={i} className="card" style={{ alignSelf: "flex-start", maxWidth: "92%", marginBottom: 0 }}>
                  <div className="card-title">
                    <Terminal />
                    执行结果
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
            {busy === "chat" && (
              <div className="card" style={{ alignSelf: "flex-start", marginBottom: 0, display: "flex", alignItems: "center", gap: 8, color: "var(--muted)", fontSize: 12.8 }}>
                <span className="spinner" /> 正在执行（读写文件 / 运行命令都会先审批或自动落盘）…
              </div>
            )}
          </div>
        ) : (
          <div className="ws-hero">
            <div className="hero-emoji">🛠️</div>
            <div className="hero-title">风合开发智能体工作台</div>
            <div className="hero-desc">
              支持技术栈探测、Python/Node/FastAPI/Web 脚手架、受控进程管理、读写代码与高危命令二次审批。
            </div>
            <div className="hero-cards">
              {QUICK.map((q) => (
                <span key={q.label} className="hero-card" onClick={() => setInput(q.hint)}>
                  <span>{q.icon}</span>
                  {q.label}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 项目 + 进程（有内容时显示） */}
        {(projects.length > 0 || processes.length > 0) && (
          <div style={{ display: "flex", gap: 14, marginBottom: 12, flexShrink: 0, alignItems: "flex-start" }}>
            <div className="card" style={{ minHeight: 180, flex: 1, minWidth: 0 }}>
              <div className="card-title">
                <FolderGit2 />
                开发项目（{projects.length}）
              </div>
              {projects.length === 0 && <Empty icon={<FolderGit2 />} title="暂无项目" desc="新建一个脚手架项目开始" />}
              <div className="list">
                <div style={{
                  padding: "9px 12px", marginBottom: 8, borderRadius: 8, fontSize: 11, lineHeight: 1.75,
                  background: "rgba(184,122,46,.07)", border: "1px solid rgba(184,122,46,.22)", color: "var(--text-dim)",
                }}>
                  📁 所有项目文件都在本机这个目录里：<b style={{ color: "var(--gold)" }}>~/FengheWorkspace/dev_projects/</b>
                  <br />
                  AI 生成的东西如果找不到，点项目上的「打开文件夹」就能看到全部文件。
                </div>
                {projects.map((p) => (
                  <div className="list-row" key={p.name}>
                    <div className="li-icon">{p.envReady ? <CheckCircle2 size={16} /> : <FolderGit2 size={16} />}</div>
                    <div className="li-main">
                      <div className="li-title">
                        {p.name}
                        <span className="badge">{p.kind}</span>
                        {p.envReady && <span className="badge ok">环境就绪</span>}
                      </div>
                      <div className="li-sub">{p.path}</div>
                    </div>
                    <div className="li-actions">
                      <button className="btn ghost sm" onClick={() => api.devOpenFolder(p.name).catch((e) => toast("error", String(e)))}>
                        打开文件夹
                      </button>
                      <button className="btn ghost sm" onClick={() => setEditTarget(editTarget?.name === p.name ? null : p)}>
                        {editTarget?.name === p.name ? "收起代码" : "编辑代码"}
                      </button>
                      <button className="btn ghost sm" onClick={() => setupEnv(p)} disabled={busy === p.name}>
                        {busy === p.name ? <span className="spinner" /> : "装依赖"}
                      </button>
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          setRunTarget(p);
                          setRunCmd(p.kind === "fastapi" ? "python3 main.py" : p.kind === "node" ? "npm start" : "");
                          setRunOut("");
                        }}
                      >
                        <Play size={13} />
                        运行
                      </button>
                    </div>
                    {editTarget?.name === p.name && (
                      <div style={{ padding: "0 0 10px" }}>
                        <CodeEditor project={p.name} />
                        <div style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 6, lineHeight: 1.7 }}>
                          改完点「保存」立即生效。要跑起来点上面的「运行」，例如：
                          {p.kind === "fastapi" ? " python3 main.py" : p.kind === "node" ? " npm start" : p.kind === "web" ? " 直接用浏览器打开 index.html" : " cargo run"}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="card" style={{
              minHeight: 180, width: 286, flexShrink: 0,
              position: "sticky", top: 0, maxHeight: "calc(100vh - 120px)", overflowY: "auto",
            }}>
              <div className="card-title">
                <Terminal />
                后台进程（{running}）
              </div>
              {processes.length === 0 && <div className="card-sub">暂无后台进程</div>}
              <div className="list">
                {processes.map((p) => (
                  <div className="list-row" key={p.pid}>
                    <div className="li-icon">
                      <Terminal size={15} />
                    </div>
                    <div className="li-main">
                      <div className="li-title">
                        {p.projectName || "工作区"}
                        <span className={`badge ${p.status === "running" ? "ok" : ""}`}>
                          {p.status === "running" ? "运行中" : "已停止"}
                        </span>
                      </div>
                      <div className="li-sub">
                        PID {p.pid} · {p.command}
                      </div>
                    </div>
                    <button
                      className="btn danger sm"
                      onClick={() => api.killProcess(p.pid).then(loadAll).catch((e) => toast("error", String(e)))}
                    >
                      <Square size={12} />
                      停止
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {log && (
          <div className="card" style={{ marginBottom: 12, flexShrink: 0 }}>
            <div className="card-title">
              <Terminal />
              环境安装日志
            </div>
            <div className="file-preview-body" style={{ maxHeight: 200, border: "1px solid var(--line)", borderRadius: 10 }}>
              {log}
            </div>
          </div>
        )}

        {/* 历史会话 */}
        {hist.sessions.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginBottom: 8, flexShrink: 0 }}>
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
            <button className="btn ghost sm" style={{ height: 26 }} onClick={hist.newSession}>
              <MessageSquarePlus size={12} />
              新会话
            </button>
          </div>
        )}

        {/* 输入区 */}
        <div className="ws-composer" style={{ marginTop: "auto" }}>
          <EngineBar compact />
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
          <div className="ws-composer-box">
            <textarea
              placeholder="输入开发/排错/脚手架指令（如：用 FastAPI 搭建服务并运行测试…Enter 发送，Shift+Enter 换行）"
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
              <span className="badge accent">dev-agent 技能已挂载</span>
              <span className="badge">高危命令需二次审批</span>
              <div className="spacer" />
              <button className="btn primary sm" onClick={runChat} disabled={busy === "chat" || !input.trim()}>
                {busy === "chat" ? <span className="spinner" /> : <Send size={13} />}
                执行
              </button>
            </div>
          </div>
        </div>
      </div>

      <WorkspacePanel
        refreshKey={refreshKey}
        onAttach={(p) => {
          setAttach((prev) => (prev.includes(p) ? prev : [...prev, p]));
          toast("ok", `已附带 ${p.split("/").pop()}`);
        }}
      />
      </>
      )}
    </div>
  );
}
