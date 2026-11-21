import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Eraser,
  FileDown,
  Loader2,
  Send,
  Square,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import EngineBar, { engineRequestFields } from "../components/EngineBar";
import { onEvent } from "../lib/events";
import { useApp } from "../lib/store";
import { useToast, Markdown, Empty } from "../components/UI";
import type { AgentEvent, ChatMessage, ChatSession, Skill, ToolCallRecord } from "../lib/types";

function uid() {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const SUGGESTIONS = [
  { t: "整理一份季度经营分析", d: "读取表格数据，输出结论与图表建议" },
  { t: "审查这份合同的条款风险", d: "列出高/中/低风险与修订对照" },
  { t: "把我的方案做成 PPT", d: "提炼结构，生成 16:9 演示文稿" },
  { t: "搭一个 FastAPI 服务", d: "脚手架 + 环境 + 运行验证" },
];

export default function Chat() {
  const { settings, paths } = useApp();
  const toast = useToast();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeId, setActiveId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const agentLaunch = useRef<{ skills?: string[]; engine?: string; webProvider?: string; systemExtra?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [progress, setProgress] = useState("");
  const [pendingTools, setPendingTools] = useState<ToolCallRecord[]>([]);
  const [approval, setApproval] = useState<AgentEvent | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [skillOpen, setSkillOpen] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef(false);

  const activeSession = sessions.find((s) => s.id === activeId);

  // 初始化：加载历史会话 + 技能
  // 智能体卡片带来的配置
  useEffect(() => {
    const raw = sessionStorage.getItem("fh-agent-launch");
    if (!raw) return;
    sessionStorage.removeItem("fh-agent-launch");
    try {
      const cfg = JSON.parse(raw) as { skills?: string[]; engine?: string; webProvider?: string; systemExtra?: string };
      agentLaunch.current = cfg;
      if (cfg.skills?.length) setActiveSkills(cfg.skills);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await api.loadAppState();
        setSessions(data.sessions ?? []);
        setActiveId(data.activeSessionId || data.sessions?.[0]?.id || "");
        const cur = (data.sessions ?? []).find((s) => s.id === (data.activeSessionId || data.sessions?.[0]?.id));
        setMessages(cur?.messages ?? []);
      } catch {
        /* 首次启动无历史 */
      }
      try {
        setSkills(await api.listSkills());
      } catch {
        /* 忽略 */
      }
      // 从问AI/办公/开发工作台「转入对话」带入的内容
      try {
        const prefill = sessionStorage.getItem("fh-chat-prefill");
        if (prefill) {
          sessionStorage.removeItem("fh-chat-prefill");
          setInput(prefill);
          textareaRef.current?.focus();
        }
      } catch {
        /* 忽略 */
      }
    })();
  }, []);

  useEffect(() => {
    const s = sessions.find((x) => x.id === activeId);
    if (s) setMessages(s.messages);
  }, [activeId]);

  // 持久化
  useEffect(() => {
    if (!sessions.length) return;
    const payload = { sessions, activeSessionId: activeId, model: settings?.llm.byokModel ?? "" };
    const timer = window.setTimeout(() => {
      api.saveAppState(payload).catch(() => {});
    }, 500);
    return () => window.clearTimeout(timer);
  }, [sessions, activeId]);

  // 事件监听
  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    const setup = async () => {
      unlisteners.push(
        await onEvent<AgentEvent>("agent-event", (p) => {
          if (!p) return;
          switch (p.type) {
            case "start":
              setBusy(true);
              setStreamText("");
              setReasoning("");
              setPendingTools([]);
              setApproval(null);
              setProgress("正在思考…");
              break;
            case "progress":
              setProgress(p.stage === "thinking" ? `第 ${p.step ?? 1} 步 · 正在思考…` : p.stage);
              break;
            case "reasoning":
              setReasoning((r) => r + p.delta);
              break;
            case "tool_call":
              setProgress(`调用工具：${p.name}`);
              setPendingTools((prev) => [
                ...prev,
                {
                  id: p.id,
                  name: p.name,
                  arguments: p.arguments,
                  status: "pending",
                  resultSummary: "",
                  durationMs: 0,
                },
              ]);
              break;
            case "tool_result":
              setPendingTools((prev) =>
                prev.map((t) =>
                  t.id === p.id ? { ...t, status: p.status, resultSummary: p.summary, durationMs: p.durationMs ?? 0 } : t
                )
              );
              break;
            case "approval":
              setApproval(p);
              break;
            case "approval-timeout":
              toast("info", p.message);
              setApproval(null);
              break;
            case "final":
              setStreamText(p.content);
              setProgress("");
              break;
            case "error":
              toast("error", p.error);
              setProgress("");
              break;
            case "done":
              setBusy(false);
              setProgress("");
              finalize();
              break;
            case "cancelled":
              setBusy(false);
              setProgress("");
              toast("info", "已取消本次对话");
              break;
            default:
              break;
          }
        })
      );
    };
    setup();
    return () => unlisteners.forEach((f) => f());
  }, [streamText, reasoning, pendingTools]);

  // 完成一轮：落库
  function finalize() {
    const content = streamText || "";
    setStreamText("");
    setReasoning("");
    const tools = pendingTools;
    setPendingTools([]);
    setApproval(null);
    if (!content && !tools.length) return;
    const assistantMsg: ChatMessage = {
      id: uid(),
      role: "assistant",
      content: content || "（已执行工具调用）",
      reasoning,
      toolCalls: tools,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => {
      const next = [...prev, assistantMsg];
      setSessions((ss) => {
        const exists = ss.find((s) => s.id === activeId);
        if (exists) {
          return ss.map((s) => (s.id === activeId ? { ...s, messages: next, updatedAt: new Date().toISOString() } : s));
        }
        const created: ChatSession = {
          id: activeId || uid(),
          title: next[0]?.content.slice(0, 24) || "新对话",
          model: settings?.llm.byokModel ?? "",
          messages: next,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        return [created, ...ss];
      });
      return next;
    });
  }

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, streamText, pendingTools, reasoning]);

  function ensureSession(firstUserText: string) {
    const id = activeId || uid();
    if (!activeId) {
      setActiveId(id);
      const created: ChatSession = {
        id,
        title: firstUserText.slice(0, 30) || "新对话",
        model: settings?.llm.byokModel ?? "",
        messages: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setSessions((ss) => [created, ...ss]);
    }
    return id;
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const sessionId = ensureSession(text);
    const userMsg: ChatMessage = { id: uid(), role: "user", content: text, createdAt: new Date().toISOString() };
    const history = messages;
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setBusy(true);
    abortRef.current = false;
    try {
      const engine = engineRequestFields();
      const res = await api.runAgentTurn({
        prompt: text,
        sessionId,
        model: settings?.llm.byokModel ?? "",
        history,
        attachments: [],
        skills: activeSkills,
        workspaceDir: settings?.workspaceDir ?? "",
        llmMode: (agentLaunch.current?.engine as any) || engine.llmMode,
        webProviders: agentLaunch.current?.engine === "web" ? [agentLaunch.current?.webProvider || engine.webProviders[0]] : engine.webProviders,
        agentExtra: agentLaunch.current?.systemExtra ?? "",
      });
      // 兜底：若事件流没有触发 finalize，这里补一次
      if (res && (res.content || res.toolCalls?.length)) {
        // finalize 已由事件处理；避免重复追加
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy(false);
      setProgress("");
    }
  }

  async function stop() {
    abortRef.current = true;
    try {
      await api.cancelAgentTurn(activeId);
    } catch {
      /* 忽略 */
    }
    setBusy(false);
    setProgress("");
  }

  async function decide(approved: boolean) {
    if (!approval || approval.type !== "approval") return;
    try {
      await api.respondApproval(approval.approvalId, approved);
      setApproval(null);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function exportChat() {
    if (!activeSession) {
      toast("error", "当前没有可导出的对话");
      return;
    }
    const md = activeSession.messages
      .map((m) => `## ${m.role === "user" ? "我" : "风合智能体"}\n\n${m.content}`)
      .join("\n\n---\n\n");
    try {
      const p = await api.exportReportFile(md, `${activeSession.title || "对话"}.md`);
      toast("ok", `已导出到 ${p}`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  function newChat() {
    if (busy) return;
    setActiveId("");
    setMessages([]);
    setStreamText("");
    setPendingTools([]);
    setApproval(null);
  }

  const showEmpty = messages.length === 0 && !streamText && !busy;

  return (
    <div className="chat">
      <div className="chat-head">
        <div>
          <div className="chat-title">{activeSession?.title || "新对话"}</div>
          <div className="chat-sub">
            {settings?.llm.mode === "ollama" ? `本地 Ollama · ${settings.llm.ollamaModel}` : settings?.llm.byokModel || "未配置模型"}
            {activeSkills.length > 0 && ` · ${activeSkills.length} 个技能`}
          </div>
        </div>
        <div className="spacer" />
        <div style={{ position: "relative" }}>
          <button className="btn ghost sm" onClick={() => setSkillOpen((v) => !v)}>
            <Sparkles />
            技能 {activeSkills.length > 0 && `(${activeSkills.length})`}
            <ChevronDown />
          </button>
          {skillOpen && (
            <div
              className="card"
              style={{ position: "absolute", right: 0, top: 36, width: 300, zIndex: 30, maxHeight: 340, overflowY: "auto" }}
            >
              <div className="card-title">选择本轮激活的技能</div>
              {skills.length === 0 && <div className="card-sub">尚未加载到技能</div>}
              {skills.map((s) => {
                const on = activeSkills.includes(s.name);
                return (
                  <div
                    key={s.name}
                    className="list-row"
                    style={{ cursor: "pointer", marginBottom: 6 }}
                    onClick={() =>
                      setActiveSkills((prev) => (on ? prev.filter((n) => n !== s.name) : [...prev, s.name]))
                    }
                  >
                    <div className="li-main">
                      <div className="li-title">
                        {on ? <CheckCircle2 size={13} color="var(--accent)" /> : <CircleSlash size={13} color="var(--faint)" />}
                        {s.displayName}
                      </div>
                      <div className="li-sub">{s.description.slice(0, 40)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <button className="btn ghost sm" onClick={exportChat}>
          <FileDown />
          导出
        </button>
        <button className="btn ghost sm" onClick={newChat} disabled={busy}>
          <Eraser />
          新对话
        </button>
      </div>

      <div className="chat-body" ref={bodyRef}>
        {showEmpty && (
          <div className="chat-empty">
            <div className="hello">你好，我是风合智能体</div>
            <div className="hello-sub">
              我可以读写工作区文件、生成办公文档、搭建并运行项目，也能通过网页中继复用你已登录的 AI 网页。
            </div>
            <div className="suggest-grid">
              {SUGGESTIONS.map((s) => (
                <div className="suggest" key={s.t} onClick={() => setInput(s.t)}>
                  <div className="s-title">{s.t}</div>
                  <div className="s-desc">{s.d}</div>
                </div>
              ))}
            </div>
            {paths && (
              <div style={{ marginTop: 18, fontSize: 11.5, color: "var(--faint)" }}>
                工作区：{paths.workspaceRoot}
              </div>
            )}
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role === "user" ? "user" : "assistant"}`}>
            <div className="msg-avatar">{m.role === "user" ? "我" : "风"}</div>
            <div className="msg-main">
              {m.reasoning && <div className="reasoning-box">{m.reasoning}</div>}
              <div className="msg-bubble">
                {m.role === "assistant" ? <Markdown text={m.content} /> : <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div>}
              </div>
              {(m.toolCalls ?? []).map((t) => (
                <ToolCard key={t.id} call={t} />
              ))}
              <div className="msg-meta">
                {new Date(m.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
              </div>
            </div>
          </div>
        ))}

        {busy && (
          <div className="msg assistant">
            <div className="msg-avatar">风</div>
            <div className="msg-main">
              {reasoning && <div className="reasoning-box">{reasoning}</div>}
              {streamText ? (
                <div className="msg-bubble">
                  <Markdown text={streamText} />
                </div>
              ) : (
                <div className="progress-line">
                  <Loader2 size={14} className="spinner" style={{ border: "none", animation: "spin 1s linear infinite" }} />
                  {progress || "正在思考…"}
                </div>
              )}
              {pendingTools.map((t) => (
                <ToolCard key={t.id} call={t} live />
              ))}
              {approval && approval.type === "approval" && (
                <div className={`approval ${approval.riskLevel === "high" || approval.riskLevel === "blocked" ? "high" : ""}`}>
                  <div className="approval-title">
                    <AlertTriangle />
                    需要你确认：{approval.toolName}
                  </div>
                  <div className="approval-desc">{approval.description}</div>
                  <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
                  <div className="approval-actions">
                    <button className="btn primary sm" onClick={() => decide(true)}>
                      <CheckCircle2 />
                      允许执行
                    </button>
                    <button className="btn danger sm" onClick={() => decide(false)}>
                      <XCircle />
                      拒绝
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="composer">
        <EngineBar compact />
        <div className="composer-box">
          <textarea
            ref={textareaRef}
            placeholder="提问，或让我处理文件、生成文档、搭项目…（Enter 发送，Shift+Enter 换行）"
            value={input}
            rows={2}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-toolbar">
            <span className="badge accent">
              <Sparkles size={11} />
              {activeSkills.length > 0 ? `${activeSkills.length} 技能激活` : "通用助手"}
            </span>
            <span className="badge">
              {engineRequestFields().llmMode === "web" ? "网页中继" : engineRequestFields().llmMode === "ollama" ? "本地模型" : "BYOK"}
            </span>
            <div className="spacer" />
            <span className="kbd">Enter 发送</span>
            {busy ? (
              <button className="btn danger sm" onClick={stop}>
                <Square />
                停止
              </button>
            ) : (
              <button className="btn primary sm" onClick={send} disabled={!input.trim()}>
                <Send />
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolCard({ call, live }: { call: ToolCallRecord; live?: boolean }) {
  const [open, setOpen] = useState(live ?? false);
  const statusBadge = () => {
    switch (call.status) {
      case "done":
        return <span className="badge ok">已完成</span>;
      case "error":
        return <span className="badge danger">失败</span>;
      case "rejected":
        return <span className="badge warn">已拒绝</span>;
      default:
        return <span className="badge accent">执行中</span>;
    }
  };
  return (
    <div className="tool-card">
      <div className="tool-card-head" style={{ cursor: "pointer" }} onClick={() => setOpen((v) => !v)}>
        <Wrench />
        <span>{call.name}</span>
        <span className="tool-status">{statusBadge()}</span>
      </div>
      {open && (
        <div className="tool-card-body">
          {`参数: ${JSON.stringify(call.arguments, null, 2)}\n`}
          {call.resultSummary ? `\n结果:\n${call.resultSummary}` : "\n等待执行结果…"}
          {call.durationMs > 0 && `\n\n耗时 ${call.durationMs}ms`}
        </div>
      )}
    </div>
  );
}
