import { useEffect, useMemo, useRef, useState } from "react";
import { BookmarkPlus,  CheckCircle2, ExternalLink, History, Loader2, Send, Sparkles, Square, WifiOff, XCircle } from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useApp } from "../lib/store";
import { useToast, Markdown } from "../components/UI";
import WorkspacePanel from "../components/WorkspacePanel";
import type { ExtensionStatus, ProviderMeta } from "../lib/types";

/** 单个模型的回答状态 */
interface AskState {
  provider: ProviderMeta;
  content: string;
  status: "idle" | "asking" | "done" | "fail" | "unsupported";
  startedAt?: number;
  elapsed?: number;
  error?: string;
}

/** 问AI 历史记录（localStorage 持久化） */
interface AskRecord {
  id: string;
  question: string;
  answers: { provider: string; name: string; content: string; error?: string }[];
  synth?: { content: string; provider: string } | null;
  at: number;
}
const ASK_HISTORY_KEY = "fh-ask-history";
function loadAskHistory(): AskRecord[] {
  try {
    return JSON.parse(localStorage.getItem(ASK_HISTORY_KEY) || "[]") as AskRecord[];
  } catch {
    return [];
  }
}
function saveAskHistory(list: AskRecord[]) {
  try {
    localStorage.setItem(ASK_HISTORY_KEY, JSON.stringify(list.slice(0, 30)));
  } catch {
    /* 忽略 */
  }
}

const PROVIDER_LABEL: Record<string, string> = {
  deepseek: "DeepSeek",
  doubao: "豆包",
  qianwen: "千问",
  yuanbao: "腾讯元宝",
};

/**
 * 风合问AI：一次提问，多家已登录 AI 网页同时回答。
 * 走「网页中继」通道；未连接扩展时给出准备步骤引导。
 */
export default function AskAI() {
  const { settings } = useApp();
  const toast = useToast();
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [input, setInput] = useState("");
  const [picked, setPicked] = useState<string[]>(["deepseek"]);
  const [asks, setAsks] = useState<AskState[]>([]);
  const [busy, setBusy] = useState(false);
  const [attach, setAttach] = useState<string[]>([]);
  // 综合分析：选一家平台对多家回答做汇总对比
  const [synthProvider, setSynthProvider] = useState("");
  const [synthBusy, setSynthBusy] = useState(false);
  const [synth, setSynth] = useState<{ content: string; error: string; provider: string } | null>(null);
  const lastQuestionRef = useRef("");
  // 历史记录面板
  const [history, setHistory] = useState<AskRecord[]>(loadAskHistory);
  const [showHistory, setShowHistory] = useState(false);
  const [expandedAskId, setExpandedAskId] = useState("");
  const pendingRidRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const relayReady = Boolean(status?.connected && status.tabs.some((t) => t.ready));

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const st = await api.extensionStatus();
        if (alive) setStatus(st);
      } catch {
        /* 忽略 */
      }
    };
    poll();
    const t = window.setInterval(poll, 4000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  // 计时器：提问中刷新耗时
  useEffect(() => {
    if (!busy) {
      if (timerRef.current) window.clearInterval(timerRef.current);
      return;
    }
    timerRef.current = window.setInterval(() => {
      setAsks((prev) => [...prev]);
    }, 1000);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [busy]);

  const providers = useMemo(() => status?.providers ?? [], [status]);
  const pickedReady = picked.filter((p) => {
    const tab = status?.tabs.find((t) => t.provider === p);
    return tab?.ready;
  });

  function togglePick(id: string) {
    setPicked((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : prev.length >= 3 ? prev : [...prev, id]));
  }

  async function openTab(provider: string) {
    try {
      await api.openAiTabs([provider]);
      toast("ok", "已请求打开平台页面，登录后即可提问");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function ask() {
    const text = input.trim();
    if (!text) return;
    if (!relayReady) {
      toast("error", "还没连接浏览器插件，暂时无法提问");
      return;
    }
    if (!picked.length) {
      toast("error", "请先选择要问的平台（最多 3 家）");
      return;
    }
    const prompt = attach.length ? `${text}\n\n（附带本地文件：${attach.join("、")}）` : text;
    lastQuestionRef.current = text;
    setSynth(null);
    setSynthBusy(false);
    setBusy(true);
    setAsks(
      picked.map((p) => {
        const meta =
          providers.find((x) => x.id === p) ??
          ({ id: p, name: PROVIDER_LABEL[p] ?? p, url: "", supportsStreaming: true, accentColor: "#1058f8" } as ProviderMeta);
        return { provider: meta, content: "", status: status?.tabs.find((t) => t.provider === p)?.ready ? ("asking" as const) : ("fail" as const), startedAt: Date.now(), error: "标签页未就绪" };
      })
    );
    try {
      const targets = picked.map((p) => {
        const tab = status?.tabs.find((t) => t.provider === p);
        return { provider: p, tabId: tab?.tabId };
      });
      // 先起订阅再分发，避免首包在订阅生效前到达而丢字
      watchResults(pendingRidRef, picked);
      const rid = await api.dispatchPrompt(prompt, targets, true);
      pendingRidRef.current = rid;
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy(false);
      setAsks((prev) => prev.map((a) => (a.status === "asking" ? { ...a, status: "fail", error: String(e) } : a)));
    }
  }

  function watchResults(ridRef: { current: string | null }, providersPicked: string[]) {
    const unlistens: (() => void)[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setAsks((prev) => {
        const closed = prev.map((a) =>
          a.status === "asking"
            ? { ...a, status: a.content ? ("done" as const) : ("fail" as const), elapsed: Date.now() - (a.startedAt ?? Date.now()), error: a.content ? undefined : "等待超时，平台未返回内容" }
            : a
        );
        // 落盘本轮问答历史（有内容才记）
        if (closed.some((a) => a.content.trim())) {
          const rec: AskRecord = {
            id: `ask-${Date.now()}`,
            question: lastQuestionRef.current,
            answers: closed.map((a) => ({
              provider: a.provider.id,
              name: a.provider.name,
              content: a.content,
              error: a.error,
            })),
            synth: null,
            at: Date.now(),
          };
          setHistory((h) => {
            const next = [rec, ...h].slice(0, 30);
            saveAskHistory(next);
            return next;
          });
        }
        return closed;
      });
      setBusy(false);
      unlistens.forEach((f) => f());
    };
    const finishTimer = window.setTimeout(finish, 180_000);

    // 正文增量：后端已把各家网页的 SSE/快照解析成纯文本
    onEvent<{ requestId: string; provider: string; delta: string; isSnapshot?: boolean }>("relay-delta", (p) => {
      if (!p || !ridRef.current || p.requestId !== ridRef.current) return;
      setAsks((prev) =>
        prev.map((a) => {
          if (a.provider.id !== p.provider) return a;
          const content = p.isSnapshot
            ? p.delta.includes(a.content)
              ? p.delta
              : a.content.includes(p.delta)
                ? a.content
                : a.content + p.delta
            : a.content + p.delta;
          return { ...a, content };
        })
      );
    });

    // 起止与错误标记
    onEvent<{ type?: string; requestId?: string; provider?: string; error?: string }>("relay-stream", (p) => {
      if (!p || !ridRef.current || p.requestId !== ridRef.current) return;
      if (p.type === "stream_done") {
        setAsks((prev) => {
          const next = prev.map((a) =>
            a.provider.id === p.provider && a.status === "asking"
              ? { ...a, status: "done" as const, elapsed: Date.now() - (a.startedAt ?? Date.now()) }
              : a
          );
          if (next.length && next.every((a) => a.status !== "asking")) window.setTimeout(finish, 400);
          return next;
        });
      } else if (p.type === "stream_error") {
        setAsks((prev) => {
          const next = prev.map((a) =>
            a.provider.id === p.provider && a.status === "asking"
              ? { ...a, status: "fail" as const, error: p.error || "平台返回错误" }
              : a
          );
          if (next.length && next.every((a) => a.status !== "asking")) window.setTimeout(finish, 400);
          return next;
        });
      }
    });
  }

  function stop() {
    setBusy(false);
    setSynthBusy(false);
    setAsks((prev) => prev.map((a) => (a.status === "asking" ? { ...a, status: "fail", error: "已手动停止" } : a)));
  }

  function copyAsk(a: AskState) {
    navigator.clipboard?.writeText(a.content);
    toast("ok", "回答已复制");
  }

  /** 综合分析：把多家回答发给所选平台做汇总对比 */
  async function saveToMemo(content: string, source: string) {
    try {
      await api.memoSave({
        id: "",
        title: (lastQuestionRef.current || "问AI摘录").slice(0, 30),
        content,
        pinned: false,
        tags: [],
        source: source || "问AI",
        createdAt: "",
        updatedAt: "",
      });
      toast("ok", "已存入工作备忘");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function runSynthesis() {
    if (synthBusy) return;
    const target = synthProvider || picked[0] || "deepseek";
    const done = asks.filter((a) => a.content.trim());
    if (!done.length) {
      toast("error", "还没有可用的回答，先等至少一家平台返回内容");
      return;
    }
    const parts = done.map((a, i) => `【回答 ${i + 1} · ${a.provider.name}】\n${a.content}`).join("\n\n");
    const prompt = [
      `原始问题：${lastQuestionRef.current || "（见下文）"}`,
      "",
      "以下是多家 AI 对同一问题的回答，请你综合对比分析：",
      "- 指出各家回答的共识、分歧与各自的明显优势；",
      "- 去重合并有价值的信息，纠正明显错误；",
      "- 最终输出一份更完整、更可执行的中文综合结论（Markdown）。",
      "",
      parts,
    ].join("\n");
    setSynthBusy(true);
    setSynth(null);
    try {
      const res = await api.askWebRelay(prompt, [target], true, 180);
      const a = res[0];
      setSynth({
        content: a?.content ?? "",
        error: a?.error ?? (a && !a.content ? "平台未返回内容" : ""),
        provider: target,
      });
      if (a?.content) {
        setHistory((h) => {
          const next = h.map((r, i) =>
            i === 0 && r.question === (lastQuestionRef.current || r.question)
              ? { ...r, synth: { content: a.content, provider: target } }
              : r
          );
          saveAskHistory(next);
          return next;
        });
        toast("ok", "综合分析完成");
      }
    } catch (e) {
      setSynth({ content: "", error: e instanceof Error ? e.message : String(e), provider: target });
    } finally {
      setSynthBusy(false);
    }
  }

  /** 把内容转入智能体对话继续处理 */
  function sendToChat(content: string) {
    sessionStorage.setItem("fh-chat-prefill", content);
    window.location.hash = "#/chat";
    toast("ok", "已转入智能体对话，可直接发送");
  }

  const cols = asks.length >= 3 ? "cols3" : asks.length === 2 ? "cols2" : "";

  return (
    <div className="ws-page">
      <div className="ws-main">
        {/* 推理引擎选择 */}
        <div className="engine-bar">
          <span style={{ fontWeight: 650, color: "var(--text-dim)" }}>推理引擎：</span>
          <div className="seg">
            <button className="active">网页免 Token 中转</button>
            <button onClick={() => toast("info", "在「设置 · 模型接入」里配置专用 API 或本地 Ollama")}>专用 API</button>
            <button onClick={() => toast("info", "在「设置 · 模型接入」里配置专用 API 或本地 Ollama")}>本地 Ollama</button>
          </div>
          <span>
            {pickedReady.length > 0
              ? `${pickedReady.map((p) => PROVIDER_LABEL[p] ?? p).join("、")}（就绪）`
              : providers.length
                ? `${providers[0].name}（未打开）· `
                : ""}
          </span>
          <button
            style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 12, fontFamily: "inherit", padding: 0, fontWeight: 600 }}
            onClick={() => api.openAiTabs(picked.length ? picked : ["deepseek"]).then(() => toast("ok", "已请求打开平台页面")).catch(() => {})}
          >
            连接插件
          </button>
          <span className="spacer" style={{ flex: 1 }} />
          <button
            className={`btn ghost sm ${showHistory ? "active" : ""}`}
            style={{ height: 28 }}
            onClick={() => setShowHistory((v) => !v)}
          >
            <History size={13} />
            历史记录{history.length ? `（${history.length}）` : ""}
          </button>
        </div>
        {showHistory && (
          <div className="card" style={{ padding: 12, marginBottom: 12, maxHeight: 420, overflowY: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 650 }}>问AI历史（最近 {history.length} 条）</span>
              <button
                className="btn ghost sm"
                style={{ height: 24 }}
                onClick={() => {
                  setHistory([]);
                  saveAskHistory([]);
                  toast("info", "已清空问AI历史");
                }}
              >
                清空
              </button>
            </div>
            {history.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 12, padding: "12px 0", textAlign: "center" }}>
                还没有历史记录——每次提问的回答完成后会自动保存到这里
              </div>
            ) : (
              history.map((r) => (
                <div key={r.id} style={{ borderBottom: "1px solid var(--line)", padding: "9px 2px" }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {r.question}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--muted)", flexShrink: 0 }}>
                      {new Date(r.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 5, flexWrap: "wrap", alignItems: "center" }}>
                    {r.answers.filter((a) => a.content).map((a) => (
                      <span key={a.provider} className="quick-chip" style={{ fontSize: 11, height: 22 }} title="点击展开/收起该回答">
                        <span
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setExpandedAskId((v) => (v === r.id + a.provider ? "" : r.id + a.provider));
                          }}
                        >
                          {a.name} · {a.content.length}字
                        </span>
                      </span>
                    ))}
                    {r.synth?.content && (
                      <span className="quick-chip active" style={{ fontSize: 11, height: 22 }}>
                        <span
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setExpandedAskId((v) => (v === r.id + "synth" ? "" : r.id + "synth"));
                          }}
                        >
                          ✨ 综合结论
                        </span>
                      </span>
                    )}
                    <button
                      className="btn ghost sm"
                      style={{ height: 22, marginLeft: "auto" }}
                      onClick={() => {
                        setInput(r.question);
                        toast("info", "问题已填入输入框");
                      }}
                    >
                      再问一次
                    </button>
                  </div>
                  {expandedAskId === r.id + "synth" && r.synth?.content && (
                    <div className="md-body" style={{ marginTop: 8, padding: "8px 10px", background: "var(--bg-soft)", borderRadius: 8, fontSize: 12, maxHeight: 260, overflowY: "auto" }}>
                      <Markdown text={r.synth.content} />
                    </div>
                  )}
                  {r.answers
                    .filter((a) => expandedAskId === r.id + a.provider)
                    .map((a) => (
                      <div key={a.provider} className="md-body" style={{ marginTop: 8, padding: "8px 10px", background: "var(--bg-soft)", borderRadius: 8, fontSize: 12, maxHeight: 260, overflowY: "auto" }}>
                        <Markdown text={a.content} />
                      </div>
                    ))}
                </div>
              ))
            )}
          </div>
        )}

        {/* 问哪几家 */}
        <div className="provider-row" style={{ marginBottom: 10 }}>
          <span style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text-dim)" }}>问哪几家（最多 3 家）：</span>
          {providers.map((p) => {
            const tab = status?.tabs.find((t) => t.provider === p.id);
            const on = picked.includes(p.id);
            return (
              <span key={p.id} className={`provider-chip ${on ? "on" : ""}`} onClick={() => togglePick(p.id)}>
                <span className="p-dot" style={{ background: on ? p.accentColor : "var(--faint)" }} />
                {p.name}
                {tab ? (
                  tab.ready ? "" : " · 未就绪"
                ) : (
                  <span
                    className="p-open"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openTab(p.id);
                    }}
                  >
                    打开网页
                  </span>
                )}
              </span>
            );
          })}
          <label style={{ fontSize: 12, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 5 }}>
            <input type="checkbox" defaultChecked /> 每次开新对话
          </label>
          <label style={{ fontSize: 12, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 5 }}>
            <input type="checkbox" defaultChecked /> 同时间并发
          </label>
        </div>

        {/* 连接提示 */}
        {!relayReady && (
          <div
            className="row"
            style={{
              padding: "10px 14px",
              border: "1px solid rgba(217,138,0,0.35)",
              background: "rgba(217,138,0,0.06)",
              borderRadius: 10,
              fontSize: 12.5,
              color: "var(--warn)",
              marginBottom: 12,
            }}
          >
            <WifiOff size={15} />
            还没连接浏览器插件，暂时无法提问。
            <button
              style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 12.5, fontWeight: 600, fontFamily: "inherit", padding: 0 }}
              onClick={() => api.launchChromeWithExtension().then((m) => toast("ok", m)).catch((e) => toast("error", String(e)))}
            >
              启动浏览器并加载插件
            </button>
            <div className="spacer" />
            <button
              style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 12.5, fontWeight: 600, fontFamily: "inherit", padding: 0 }}
              onClick={() => window.history.replaceState(null, "", "#/relay")}
            >
              查看准备步骤 →
            </button>
          </div>
        )}

        {/* 回答区 / 空态 */}
        {asks.length === 0 ? (
          <div className="ws-hero">
            <div className="hero-emoji">💬</div>
            <div className="hero-title">一次提问，多家 AI 同时回答</div>
            <div className="hero-desc">
              复用你已登录的 DeepSeek / 豆包 / 千问 / 腾讯元宝网页，零 API 费用。
              选择要问的平台，输入问题，回答会并排展示，随时复制对比。
            </div>
          </div>
        ) : (
          <div className={`ask-grid ${cols}`} style={{ flex: 1, minHeight: 0 }}>
            {asks.map((a) => (
              <div className="ask-col" key={a.provider.id}>
                <div className="ask-col-head">
                  <span className="p-dot" style={{ background: a.provider.accentColor || "#1058f8" }} />
                  {a.provider.name}
                  <span className={`ask-state ${a.status === "done" ? "done" : a.status === "asking" ? "busy" : a.status === "fail" ? "fail" : ""}`}>
                    {a.status === "asking" && (
                      <>
                        <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} />
                        正在提问{a.startedAt ? ` · ${Math.round((Date.now() - a.startedAt) / 1000)}s` : ""}
                      </>
                    )}
                    {a.status === "done" && (
                      <>
                        <CheckCircle2 size={12} /> 已回答{a.elapsed ? ` · ${Math.round(a.elapsed / 1000)}s` : ""}
                      </>
                    )}
                    {a.status === "fail" && (
                      <>
                        <XCircle size={12} /> {a.error || "失败"}
                      </>
                    )}
                  </span>
                </div>
                <div className="ask-col-body">
                  {a.content ? <Markdown text={a.content} /> : a.status === "asking" ? "正在把问题发给平台…" : "—"}
                </div>
                <div className="ask-col-foot">
                  <button className="btn ghost sm" onClick={() => copyAsk(a)} disabled={!a.content}>
                    复制回答
                  </button>
                  {a.provider.url && (
                    <button className="btn ghost sm" onClick={() => window.open(a.provider.url, "_blank")}>
                      <ExternalLink size={12} />
                      打开网页
                    </button>
                  )}
                  {a.content.trim() && (
                    <button className="btn ghost sm" onClick={() => sendToChat(a.content)}>
                      转入对话
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 综合分析 */}
        {asks.some((a) => a.content.trim()) && (
          <div className="card" style={{ marginBottom: 12, flexShrink: 0 }}>
            <div className="card-title">
              <Sparkles size={15} />
              综合分析
              <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--muted)" }}>选一家模型，对以上多家回答做汇总对比</span>
            </div>
            {asks.some((a) => a.status === "done") && (
              <div className="provider-row" style={{ marginBottom: 10 }}>
                <span style={{ fontSize: 12, fontWeight: 650, color: "var(--text-dim)" }}>选择综合模型：</span>
                {(providers.length ? providers : asks.map((a) => a.provider)).map((p) => (
                  <span key={p.id} className={`provider-chip ${(synthProvider || picked[0] || "deepseek") === p.id ? "on" : ""}`} onClick={() => setSynthProvider(p.id)}>
                    <span className="p-dot" style={{ background: (synthProvider || picked[0] || "deepseek") === p.id ? p.accentColor : "var(--faint)" }} />
                    {p.name}
                  </span>
                ))}
                <div className="spacer" />
                <button className="btn primary sm" onClick={runSynthesis} disabled={synthBusy}>
                  {synthBusy ? <span className="spinner" /> : <Sparkles size={12} />}
                  综合几家分析
                </button>
              </div>
            )}
            {(synthBusy || synth) && (
              <div className="ask-col-body" style={{ border: "1px solid var(--line)", borderRadius: 10, maxHeight: 260, minHeight: 60 }}>
                {synthBusy ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--muted)" }}>
                    <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} />
                    正在调用 {(synthProvider || picked[0] || "deepseek") === "deepseek" ? "DeepSeek" : "所选平台"} 综合分析…
                  </span>
                ) : synth?.content ? (
                  <Markdown text={synth.content} />
                ) : (
                  <span style={{ color: "var(--danger)", fontSize: 12.5 }}>{synth?.error || "—"}</span>
                )}
              </div>
            )}
            {synth?.content && (
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(synth.content); toast("ok", "综合结论已复制"); }}>
                  复制综合结论
                </button>
                <button className="btn ghost sm" onClick={() => sendToChat(`请基于以下综合分析继续处理：\n\n${synth.content}`)}>
                  <ExternalLink size={12} />
                  转入智能体对话
                </button>
                <button className="btn ghost sm" onClick={() => saveToMemo(synth.content, `问AI综合分析（${PROVIDER_LABEL[synth.provider] ?? synth.provider}）`)}>
                  <BookmarkPlus size={12} />
                  存入备忘
                </button>
              </div>
            )}
          </div>
        )}

        {/* 附件 + 输入 */}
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
          <div className="ws-composer-box">
            <textarea
              placeholder={
                relayReady
                  ? "想问什么？输入一次，多家 AI 同时回答（Enter 发送，Shift + Enter 换行）"
                  : "连接浏览器插件后即可在这里提问…"
              }
              value={input}
              rows={2}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  ask();
                }
              }}
            />
            <div className="ws-composer-toolbar">
              <span className="badge accent">网页免 Token 中转</span>
              <span className="badge">{picked.length ? `问 ${picked.length} 家` : "未选平台"}</span>
              <div className="spacer" />
              {busy ? (
                <button className="btn danger sm" onClick={stop}>
                  <Square size={12} />
                  停止
                </button>
              ) : (
                <button className="btn primary sm" onClick={ask} disabled={!input.trim()}>
                  <Send size={13} />
                  提问
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <WorkspacePanel
        onAttach={(p) => {
          setAttach((prev) => (prev.includes(p) ? prev : [...prev, p]));
          toast("ok", `已附带 ${p.split("/").pop()}`);
        }}
      />
    </div>
  );
}
