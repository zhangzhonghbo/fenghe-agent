import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, BarChart3, Check, ChevronRight, Clapperboard, Download, ExternalLink,
  FileText, Lightbulb, Loader2, MessageSquare, Plus, RefreshCw, Send, Sparkles,
  Trash2, TrendingUp, Upload, Wand2, X, PenTool,
} from "lucide-react";
import { api } from "../lib/api";
import HanddrawnFlow, { type HdProject } from "../components/HanddrawnFlow";
import OptimizeModal, { type Direction } from "../components/OptimizeModal";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

type Tab = "topics" | "produce" | "publish" | "stats";

type Topic = {
  id: string; title: string; source: string; frequency: number; detail: string;
  status: string; slug: string; videoPath: string; platforms: string[]; createdAt: string;
};
type Project = {
  id: string; topicId: string; slug: string; title: string; lines: string[];
  frames: { head: string; sub: string; cards: [string, string][]; note: string }[];
  videoPath: string; duration: number; status: string; platforms: string[]; createdAt: string;
  form?: string;
  hdStoryboard?: { scenes?: unknown[] };
  hdAssetDir?: string;
};
type Progress = { projectId: string; level: string; message: string; videoPath?: string };

const SOURCE_META: Record<string, { icon: React.ReactNode; label: string; color: string }> = {
  customer: { icon: <MessageSquare size={12} />, label: "客户提问", color: "var(--accent)" },
  hot: { icon: <TrendingUp size={12} />, label: "热榜", color: "var(--warn)" },
  manual: { icon: <Lightbulb size={12} />, label: "手动", color: "var(--muted)" },
};

const STATUS_META: Record<string, { label: string; color: string }> = {
  new: { label: "待创作", color: "var(--muted)" },
  scripted: { label: "已成稿", color: "var(--accent)" },
  producing: { label: "出片中", color: "var(--warn)" },
  ready: { label: "已成片", color: "var(--ok)" },
  failed: { label: "失败", color: "var(--danger)" },
};

export default function ContentFactory() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("topics");
  const [topics, setTopics] = useState<Topic[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [editing, setEditing] = useState<Project | null>(null);
  const [hdProject, setHdProject] = useState<HdProject | null>(null);
  const [pickedProject, setPickedProject] = useState<string>("");
  // CreatorHub
  const [chOk, setChOk] = useState<boolean | null>(null);
  const [chMsg, setChMsg] = useState("");
  const [accounts, setAccounts] = useState<{ id: number; platform: string; nickname: string; loggedIn: boolean }[]>([]);
  const [pickedAccount, setPickedAccount] = useState<number>(0);
  const [pubDesc, setPubDesc] = useState("");
  const [pubProject, setPubProject] = useState<string>("");
  const [pubBusy, setPubBusy] = useState(false);
  const [needLogin, setNeedLogin] = useState(false);
  const [chEmail, setChEmail] = useState("");
  const [chPwd, setChPwd] = useState("");
  const [pack, setPack] = useState<{
    projectId: string;
    videoPath: string; videoExists: boolean; coverPath: string | null;
    duration: number; sizeMb: number; titles: Record<string, string>;
    desc: string; topics: string; clipboardText: string;
  } | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  // 优化弹窗
  const [opt, setOpt] = useState<
    | { kind: "topic"; topicId: string; original: string; candidates: { title: string; reason: string; warning?: string | null }[]; direction: Direction }
    | { kind: "script"; projectId: string; original: string[]; optimized: string[]; note: string; warning?: string | null; direction: Direction }
    | null
  >(null);
  const [optBusy, setOptBusy] = useState(false);
  const unlisten = useRef<null | (() => void)>(null);

  const load = useCallback(async () => {
    try {
      const [t, p] = await Promise.all([api.contentTopics(), api.contentProjects()]);
      setTopics(t);
      setProjects(p as unknown as Project[]);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  const checkCh = useCallback(async () => {
    try {
      const h = await api.chHealth();
      setChOk(h.running);
      setChMsg(h.error ?? "");
      if (h.running) {
        try {
          const accs = await api.chAccounts();
          setAccounts(accs);
          setNeedLogin(false);
          if (accs.length > 0 && !pickedAccount) setPickedAccount(accs[0].id);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("需要登录")) setNeedLogin(true);
          setChMsg(msg);
        }
      }
    } catch (e) {
      setChOk(false);
      setChMsg(e instanceof Error ? e.message : String(e));
    }
  }, [pickedAccount]);

  useEffect(() => {
    load();
    checkCh();
    (async () => {
      const un = await onEvent<Progress>("content-progress", (p) => {
        if (!p) return;
        setProgress(p);
        if (p.level === "done") {
          toast("ok", "出片完成");
          setBusy("");
          load();
        } else if (p.level === "error") {
          toast("error", p.message);
          setBusy("");
          load();
        }
      });
      unlisten.current = un;
    })();
    return () => unlisten.current?.();
  }, [load, toast]);

  async function extractTopics() {
    setBusy("extract");
    try {
      const r = await api.contentExtractTopics();
      if (r.created > 0) {
        toast("ok", `从「${r.chatTitle}」提取到 ${r.created} 个选题`);
      } else {
        toast("error", "没提取到新选题（可能都已存在）");
      }
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function optimizeTopic(topicId: string, direction: Direction) {
    setOptBusy(true);
    try {
      const r = await api.contentOptimizeTopic(topicId, direction);
      setOpt({
        kind: "topic", topicId,
        original: r.original.title,
        candidates: r.candidates,
        direction,
      });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setOptBusy(false); }
  }

  async function optimizeScript(projectId: string, direction: Direction) {
    setOptBusy(true);
    try {
      const r = await api.contentOptimizeScript(projectId, direction);
      setOpt({
        kind: "script", projectId,
        original: r.original,
        optimized: r.optimized,
        note: r.note,
        warning: r.warning,
        direction,
      });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setOptBusy(false); }
  }

  async function makeScript(topicId: string) {
    setBusy(`script-${topicId}`);
    try {
      const p = await api.contentGenerateScript(topicId);
      toast("ok", "口播稿已生成，去「生产」页查看");
      setEditing(p as unknown as Project);
      setTab("produce");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function produce(projectId: string) {
    setBusy(`produce-${projectId}`);
    setProgress({ projectId, level: "info", message: "正在启动出片…" });
    try {
      await api.contentProduce(projectId);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  const stats = {
    topics: topics.length,
    scripted: projects.length,
    ready: projects.filter((p) => p.status === "ready").length,
    published: projects.filter((p) => p.platforms.length > 0).length,
  };

  return (
    <>
    {opt && opt.kind === "topic" && (
      <OptimizeModal
        kind="topic"
        direction={opt.direction}
        busy={optBusy}
        original={opt.original}
        candidates={opt.candidates}
        onPick={async (title: string) => {
          try {
            await api.contentApplyTopic(opt.topicId, title);
            toast("ok", "选题已更新");
            setOpt(null);
            load();
          } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
        }}
        onRetry={(d: Direction) => optimizeTopic(opt.topicId, d)}
        onClose={() => setOpt(null)}
      />
    )}
    {opt && opt.kind === "script" && (
      <OptimizeModal
        kind="script"
        direction={opt.direction}
        busy={optBusy}
        original={opt.original}
        optimized={opt.optimized}
        note={opt.note}
        warning={opt.warning}
        onPick={async () => {
          try {
            await api.contentApplyScript(opt.projectId, opt.optimized);
            toast("ok", "文案已更新");
            const newLines = opt.optimized;
            setOpt(null);
            load();
            setEditing((p) => (p ? { ...p, lines: newLines } : p));
          } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
        }}
        onRetry={(d: Direction) => optimizeScript(opt.projectId, d)}
        onClose={() => setOpt(null)}
      />
    )}
    <div className="h-full flex overflow-hidden" style={{ background: "var(--bg-page)" }}>
      {/* 左侧流水线导航 */}
      <div
        className="flex flex-col shrink-0"
        style={{ width: 190, background: "var(--surface)", borderRight: "1px solid var(--line)" }}
      >
        <div className="px-4 py-3.5" style={{ borderBottom: "1px solid var(--line)" }}>
          <div className="flex items-center gap-2">
            <Clapperboard size={15} style={{ color: "var(--accent)" }} />
            <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>内容工厂</span>
          </div>
        </div>

        {([
          ["topics", "选题池", stats.topics, <Lightbulb key="a" size={14} />],
          ["produce", "生产台", stats.scripted, <Wand2 key="b" size={14} />],
          ["publish", "分发台", stats.ready, <Send key="c" size={14} />],
          ["stats", "数据台", 0, <BarChart3 key="d" size={14} />],
        ] as [Tab, string, number, React.ReactNode][]).map(([k, label, n, icon]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className="flex items-center gap-2 px-4 py-2.5 text-left transition"
            style={{
              fontSize: 13,
              background: tab === k ? "var(--accent-soft)" : "transparent",
              borderLeft: tab === k ? "3px solid var(--accent)" : "3px solid transparent",
              color: tab === k ? "var(--accent)" : "var(--text-dim)",
              fontWeight: tab === k ? 700 : 500,
            }}
          >
            {icon}
            <span className="flex-1">{label}</span>
            {n > 0 && (
              <span style={{ fontSize: 11, color: "var(--faint)" }}>{n}</span>
            )}
          </button>
        ))}

        <div className="mt-auto px-4 py-3" style={{ borderTop: "1px solid var(--line)" }}>
          <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.9 }}>
            <div>选题 {stats.topics} 个</div>
            <div>成稿 {stats.scripted} 条</div>
            <div>成片 {stats.ready} 条</div>
            <div>已发 {stats.published} 条</div>
          </div>
        </div>
      </div>

      {/* 右侧内容 */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* ① 选题池 */}
        {tab === "topics" && (
          <>
            <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>选题池</span>
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
                从客户嘴里问出来的，才是好选题
              </span>
              <div className="ml-auto flex items-center gap-2">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === "Enter" && newTitle.trim()) {
                      await api.contentTopicSave({ id: "", title: newTitle.trim(), source: "manual", frequency: 0, detail: "", status: "new", slug: "", videoPath: "", platforms: [], createdAt: "" }).catch(() => {});
                      setNewTitle("");
                      load();
                    }
                  }}
                  placeholder="手动加个选题…"
                  style={{ width: 200, padding: "5px 10px", fontSize: 12, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }}
                />
                <button
                  onClick={extractTopics}
                  disabled={busy === "extract"}
                  className="flex items-center gap-1.5 rounded-lg"
                  style={{ padding: "6px 12px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                >
                  {busy === "extract" ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  {busy === "extract" ? "提取中…" : "从微信提取"}
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {topics.length === 0 && (
                <div className="py-16 text-center">
                  <Lightbulb size={32} style={{ color: "var(--faint)", margin: "0 auto 10px" }} />
                  <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 4 }}>还没有选题</p>
                  <p style={{ fontSize: 12, color: "var(--faint)" }}>
                    在微信里点开一个客户对话，然后点右上角「从微信提取」
                  </p>
                </div>
              )}
              <div className="flex flex-col gap-2">
                {topics.map((t) => {
                  const src = SOURCE_META[t.source] ?? SOURCE_META.manual;
                  const st = STATUS_META[t.status] ?? STATUS_META.new;
                  const done = t.status !== "new";
                  return (
                    <div
                      key={t.id}
                      className="flex items-center gap-3 rounded-xl px-4 py-3"
                      style={{
                        background: "var(--surface)",
                        border: `1px solid ${done ? "var(--line)" : "var(--accent-line)"}`,
                        opacity: done ? 0.72 : 1,
                      }}
                    >
                      <span
                        className="flex items-center gap-1 rounded shrink-0"
                        style={{ padding: "2px 7px", fontSize: 10.5, fontWeight: 600, background: `${src.color}14`, color: src.color }}
                      >
                        {src.icon} {src.label}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{t.title}</div>
                        {t.detail && (
                          <div className="truncate" style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 1 }}>
                            「{t.detail}」
                          </div>
                        )}
                      </div>
                      {t.frequency > 0 && (
                        <span style={{ fontSize: 11, color: "var(--muted)", flexShrink: 0 }}>
                          强度 {t.frequency}
                        </span>
                      )}
                      <span className="rounded shrink-0" style={{ padding: "2px 7px", fontSize: 10.5, background: `${st.color}14`, color: st.color }}>
                        {st.label}
                      </span>
                      <button
                        onClick={() => optimizeTopic(t.id, "sharper")}
                        disabled={!!busy || optBusy}
                        className="flex items-center gap-1 rounded-lg shrink-0"
                        style={{ padding: "5px 10px", fontSize: 11.5, background: "var(--violet)14", color: "var(--violet)", border: "1px solid var(--violet)44" }}
                        title="用智能体优化这个选题"
                      >
                        <Sparkles size={11} /> 优化
                      </button>
                      {!done ? (
                        <button
                          onClick={() => makeScript(t.id)}
                          disabled={busy === `script-${t.id}`}
                          className="flex items-center gap-1 rounded-lg shrink-0"
                          style={{ padding: "5px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                        >
                          {busy === `script-${t.id}` ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />}
                          生成口播稿
                        </button>
                      ) : (
                        <button
                          onClick={() => { setTab("produce"); setPickedProject(t.slug); }}
                          className="flex items-center gap-1 rounded-lg shrink-0"
                          style={{ padding: "5px 12px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}
                        >
                          查看 <ChevronRight size={11} />
                        </button>
                      )}
                      <button
                        onClick={async () => { await api.contentTopicDelete(t.id); load(); }}
                        style={{ color: "var(--faint)", flexShrink: 0 }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* ② 生产台 */}
        {tab === "produce" && (
          <>
            <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>生产台</span>
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>改文案 → 出片</span>
              <button onClick={load} className="ml-auto flex items-center gap-1 rounded-lg" style={{ padding: "5px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
                <RefreshCw size={12} /> 刷新
              </button>
            </div>

            <div className="flex flex-1 min-h-0">
              {/* 项目列表 */}
              <div className="shrink-0 overflow-y-auto" style={{ width: 220, borderRight: "1px solid var(--line)", background: "var(--surface)" }}>
                {projects.length === 0 && (
                  <p className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--faint)" }}>
                    还没有成稿<br />先去选题池生成
                  </p>
                )}
                {projects.map((p) => {
                  const st = STATUS_META[p.status] ?? STATUS_META.ready;
                  const on = (editing?.id ?? pickedProject) === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => {
                        if (p.form === "handdrawn") { setHdProject(p as unknown as HdProject); setEditing(null); }
                        else { setEditing(p); setHdProject(null); }
                        setPickedProject(p.id);
                      }}
                      className="w-full text-left px-3 py-2.5 transition"
                      style={{
                        background: on ? "var(--accent-soft)" : "transparent",
                        borderLeft: on ? "3px solid var(--accent)" : "3px solid transparent",
                        borderBottom: "1px solid var(--line)",
                      }}
                    >
                      <div className="truncate" style={{ fontSize: 12.5, fontWeight: on ? 700 : 500, color: "var(--text)" }}>
                        {p.title}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span style={{ fontSize: 10.5, color: st.color }}>{st.label}</span>
                        {p.form === "handdrawn" && (
                          <span style={{ fontSize: 9.5, color: "var(--violet)", fontWeight: 600 }}>手绘</span>
                        )}
                        <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{p.slug}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* 编辑区 */}
              {hdProject ? (
                <div className="flex-1 min-h-0">
                  <HanddrawnFlow
                    project={hdProject}
                    onBack={() => { setHdProject(null); load(); }}
                    onDone={load}
                  />
                </div>
              ) : (
              <div className="flex-1 overflow-y-auto px-5 py-4">
                {!editing ? (
                  <p className="py-16 text-center" style={{ fontSize: 12.5, color: "var(--faint)" }}>
                    左侧选一个项目
                  </p>
                ) : (
                  <>
                    <div className="flex items-center gap-2 mb-3">
                      <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>{editing.title}</span>
                      <span style={{ fontSize: 11, color: "var(--faint)" }}>{editing.slug}</span>
                      <button
                        onClick={() => optimizeScript(editing.id, "casual")}
                        disabled={optBusy}
                        className="flex items-center gap-1 rounded-lg"
                        style={{ padding: "4px 10px", fontSize: 11.5, background: "var(--accent-soft)", color: "var(--accent)", border: "1px solid var(--accent-line)" }}
                        title="用智能体润色文案"
                      >
                        <Sparkles size={11} /> 优化文案
                      </button>
                      <button
                        onClick={() => setHdProject({ ...editing, form: "handdrawn" } as unknown as HdProject)}
                        className="flex items-center gap-1 rounded-lg"
                        style={{ padding: "4px 10px", fontSize: 11.5, background: "var(--violet)18", color: "var(--violet)", border: "1px solid var(--violet)44" }}
                        title="把这条做成手绘视频"
                      >
                        <PenTool size={11} /> 手绘版
                      </button>
                      <button
                        onClick={async () => {
                          const path = await api.contentExportJson(editing.id).catch(() => "");
                          if (path) toast("ok", `已导出：${path}`);
                        }}
                        className="ml-auto flex items-center gap-1 rounded-lg"
                        style={{ padding: "4px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}
                        title="导出 .json 配置（高级用法）"
                      >
                        <Download size={11} /> 导出 JSON
                      </button>
                    </div>

                    {/* 4 段文案 */}
                    <div className="mb-4">
                      <div className="mb-1.5" style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>
                        口播稿（4 段）
                      </div>
                      {editing.lines.map((l, i) => (
                        <textarea
                          key={i}
                          value={l}
                          onChange={(e) => {
                            const next = { ...editing, lines: editing.lines.map((x, j) => (j === i ? e.target.value : x)) };
                            setEditing(next);
                          }}
                          onBlur={async () => { await api.contentProjectSave(editing as unknown as Record<string, unknown>).catch(() => {}); }}
                          rows={2}
                          placeholder={`第 ${i + 1} 段`}
                          style={{ width: "100%", marginBottom: 6, padding: "7px 10px", fontSize: 12.5, lineHeight: 1.6, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none", resize: "vertical" }}
                        />
                      ))}
                      <div style={{ fontSize: 11, color: "var(--faint)" }}>
                        总字数 {editing.lines.join("").length} · 建议 180-200 字（约 60 秒）
                      </div>
                    </div>

                    {/* 卡片预览 */}
                    {Array.isArray(editing.frames) && editing.frames.length > 0 && (
                      <div className="mb-4">
                        <div className="mb-1.5" style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>
                          画面卡片（16 张）
                        </div>
                        {editing.frames.map((f, fi) => (
                          <div key={fi} className="mb-2 rounded-lg p-2.5" style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                            <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text)", marginBottom: 4 }}>
                              第 {fi + 1} 段 · {f.head?.replace(/<[^>]+>/g, "")}
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                              {(f.cards ?? []).map((c, ci) => (
                                <div key={ci} className="rounded p-1.5" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                                  <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--text)" }}>{c[0]}</div>
                                  <div style={{ fontSize: 10, color: "var(--faint)" }}>{c[1]}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* 出片按钮 */}
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => produce(editing.id)}
                        disabled={!!busy || editing.status === "producing"}
                        className="flex items-center gap-2 rounded-lg"
                        style={{ padding: "8px 18px", fontSize: 13, fontWeight: 700, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}
                      >
                        {busy ? <Loader2 size={14} className="animate-spin" /> : <Clapperboard size={14} />}
                        {editing.status === "producing" ? "出片中…" : "开始出片"}
                      </button>
                      {editing.videoPath && (
                        <span className="flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--ok)" }}>
                          <Check size={12} /> 已出片
                        </span>
                      )}
                    </div>

                    {/* 进度 */}
                    {progress && progress.projectId === editing.id && (
                      <div className="mt-3 rounded-lg p-3" style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                        <div className="flex items-center gap-2">
                          {progress.level !== "done" && progress.level !== "error" && (
                            <Loader2 size={13} className="animate-spin" style={{ color: "var(--accent)" }} />
                          )}
                          <span style={{ fontSize: 12, color: "var(--text)" }}>{progress.message}</span>
                        </div>
                        <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 4 }}>
                          出片需要 10-20 分钟（配音 4 段 + 渲染），可以去做别的事
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
              )}
            </div>
          </>
        )}

        {/* ③ 发布包（推荐路径） */}
        {tab === "publish" && (
          <>
            <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>发布包</span>
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
                视频 + 文案打包好，传到手机直接发（手机端流量更好，零风险）
              </span>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {/* 选成片 */}
              {!pack ? (
                <>
                  <div className="mb-2 flex items-center gap-2">
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>
                      选一条成片（{projects.filter((p) => p.status === "ready").length} 条可用）
                    </span>
                    <button
                      onClick={async () => {
                        try {
                          const r = await api.contentScanExisting();
                          if (r.imported > 0) toast("ok", `导入 ${r.imported} 条已有成片`);
                          else if (r.fixedStuck > 0) toast("ok", `修复 ${r.fixedStuck} 条状态异常的项目`);
                          else toast("ok", "没有新成片可导入");
                          load();
                        } catch (e) {
                          toast("error", e instanceof Error ? e.message : String(e));
                        }
                      }}
                      className="flex items-center gap-1 rounded-lg"
                      style={{ padding: "3px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}
                    >
                      <RefreshCw size={11} /> 扫描已有成片
                    </button>
                  </div>
                  {projects.filter((p) => p.status === "ready").length === 0 ? (
                    <p className="py-12 text-center" style={{ fontSize: 12.5, color: "var(--faint)" }}>
                      还没有成片，先去生产台出片
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {projects.filter((p) => p.status === "ready").map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center gap-3 rounded-xl px-4 py-3"
                          style={{ background: "var(--surface)", border: "1px solid var(--line)" }}
                        >
                          <Clapperboard size={16} style={{ color: "var(--accent)" }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="truncate" style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
                              {p.title}
                            </div>
                            <div style={{ fontSize: 11, color: "var(--faint)" }}>
                              {p.slug}{p.duration > 0 ? ` · ${p.duration.toFixed(1)}秒` : ""}
                              {!p.videoPath ? " · ⚠ 无视频文件" : ""}
                            </div>
                          </div>
                          <button
                            onClick={() => api.contentOpenVideo(p.videoPath).catch((e) => toast("error", e instanceof Error ? e.message : String(e)))}
                            disabled={!p.videoPath}
                            className="flex items-center gap-1 rounded-lg"
                            style={{ padding: "4px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: p.videoPath ? "var(--text-dim)" : "var(--faint)" }}
                          >
                            <ExternalLink size={11} /> 播放
                          </button>
                          <button
                            onClick={async () => {
                              setPackBusy(true);
                              try {
                                const r = await api.contentPublishPack(p.id);
                                setPack({ ...r, projectId: p.id });
                              } catch (e) {
                                toast("error", e instanceof Error ? e.message : String(e));
                              } finally { setPackBusy(false); }
                            }}
                            disabled={packBusy}
                            className="flex items-center gap-1 rounded-lg"
                            style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                          >
                            生成发布包 <ChevronRight size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 mb-3">
                    <button onClick={() => setPack(null)} className="flex items-center gap-1" style={{ fontSize: 12, color: "var(--muted)" }}>
                      ← 换一条
                    </button>
                    <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>{pack.titles.douyin}</span>
                    <span style={{ fontSize: 11, color: "var(--faint)" }}>
                      {pack.duration ? `${pack.duration.toFixed(1)}秒 · ` : ""}{pack.sizeMb}MB
                    </span>
                  </div>

                  {/* 视频与封面 */}
                  <div className="rounded-xl p-3.5 mb-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div className="flex items-center gap-2 mb-2">
                      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>① 视频文件</span>
                      {pack.videoExists
                        ? <span style={{ fontSize: 11, color: "var(--ok)" }}>✓ 已就绪</span>
                        : <span style={{ fontSize: 11, color: "var(--danger)" }}>⚠ 文件缺失</span>}
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={async () => {
                          setPackBusy(true);
                          try {
                            const dir = await api.contentExportPack(pack.projectId);
                            toast("ok", "发布包已生成，正在打开文件夹");
                            await api.contentRevealPath(dir);
                          } catch (e) {
                            toast("error", e instanceof Error ? e.message : String(e));
                          } finally { setPackBusy(false); }
                        }}
                        disabled={packBusy}
                        className="flex items-center gap-1.5 rounded-lg"
                        style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}
                      >
                        <Download size={12} /> 打包（视频+封面+文案）
                      </button>
                      <button
                        onClick={() => api.contentOpenVideo(pack.videoPath).catch((e) => toast("error", e instanceof Error ? e.message : String(e)))}
                        disabled={!pack.videoExists}
                        className="flex items-center gap-1.5 rounded-lg"
                        style={{ padding: "6px 12px", fontSize: 12, border: "1px solid var(--line)", color: "var(--text-dim)" }}
                      >
                        <ExternalLink size={12} /> 播放视频
                      </button>
                      <button
                        onClick={() => api.contentRevealPath(pack.videoPath).catch(() => {})}
                        className="flex items-center gap-1.5 rounded-lg"
                        style={{ padding: "6px 12px", fontSize: 12, border: "1px solid var(--line)", color: "var(--muted)" }}
                      >
                        <FileText size={12} /> 访达
                      </button>
                    </div>
                  </div>

                  {/* 平台标题 */}
                  <div className="rounded-xl p-3.5 mb-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)", marginBottom: 8 }}>
                      ② 标题（已按平台长度切好）
                    </div>
                    {[["douyin", "抖音"], ["xhs", "小红书"], ["shipinhao", "视频号"]].map(([k, label]) => (
                      <div key={k} className="flex items-center gap-2 mb-1.5">
                        <span style={{ width: 52, fontSize: 11.5, color: "var(--muted)" }}>{label}</span>
                        <span style={{ flex: 1, fontSize: 12.5, color: "var(--text)" }}>{pack.titles[k]}</span>
                        <button
                          onClick={() => { navigator.clipboard.writeText(pack.titles[k]); toast("ok", "已复制"); }}
                          style={{ fontSize: 11, color: "var(--accent)" }}
                        >
                          复制
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* 文案 */}
                  <div className="rounded-xl p-3.5 mb-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div className="flex items-center gap-2 mb-2">
                      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>③ 描述文案</span>
                      <button
                        onClick={() => { navigator.clipboard.writeText(pack.desc); toast("ok", "文案已复制"); }}
                        className="ml-auto flex items-center gap-1"
                        style={{ fontSize: 11, color: "var(--accent)" }}
                      >
                        <FileText size={11} /> 复制全文
                      </button>
                    </div>
                    <div style={{ fontSize: 12, lineHeight: 1.75, color: "var(--text)", whiteSpace: "pre-wrap", maxHeight: 150, overflowY: "auto" }}>
                      {pack.desc}
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <span style={{ fontSize: 11.5, color: "var(--muted)" }}>话题</span>
                      <span style={{ fontSize: 11.5, color: "var(--accent)" }}>{pack.topics}</span>
                    </div>
                  </div>

                  {/* 一键复制全部 */}
                  <button
                    onClick={() => { navigator.clipboard.writeText(pack.clipboardText); toast("ok", "标题+文案+话题已全部复制"); }}
                    className="flex w-full items-center justify-center gap-2 rounded-lg mb-4"
                    style={{ padding: "9px 0", fontSize: 13, fontWeight: 700, background: "var(--ok)", color: "#fff" }}
                  >
                    <FileText size={14} /> 一键复制全部（标题+文案+话题）
                  </button>

                  {/* 步骤提示 */}
                  <div className="rounded-lg px-3 py-2.5" style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                    <div style={{ fontSize: 11.5, lineHeight: 1.9, color: "var(--text-dim)" }}>
                      <b>发布步骤</b><br />
                      1. 点上面「打包」，生成含视频+封面+文案的文件夹<br />
                      2. AirDrop 或微信「文件传输助手」把视频传到手机<br />
                      3. 打开抖音 App → 发布 → 选视频 → 粘贴文案<br />
                      <span style={{ color: "var(--ok)" }}>手机端发布的初始推荐权重比网页端高</span>
                    </div>
                  </div>

                  {/* 高级：CreatorHub 自动发布 */}
                  <div className="mt-4">
                    <button
                      onClick={() => setShowAdvanced((v) => !v)}
                      className="flex items-center gap-1"
                      style={{ fontSize: 11.5, color: "var(--faint)" }}
                    >
                      <ChevronRight size={11} style={{ transform: showAdvanced ? "rotate(90deg)" : "none", transition: ".15s" }} />
                      高级：自动发布（需 CreatorHub，有账号风险）
                    </button>
                    {showAdvanced && (
                      <div className="mt-2 rounded-lg px-3 py-3" style={{ background: "rgba(229,72,77,.05)", border: "1px solid rgba(229,72,77,.2)" }}>
                        <div style={{ fontSize: 11.5, lineHeight: 1.9, color: "var(--text-dim)", marginBottom: 8 }}>
                          自动发布通过浏览器自动化实现，<b style={{ color: "var(--danger)" }}>不属于推荐方式</b>。
                          需要另装 CreatorHub 并扫码登录各平台账号，且账号存在被判定异常的风险。
                        </div>
                        <div className="flex items-center gap-2 mb-2">
                          <span style={{ fontSize: 11.5, color: chOk ? "var(--ok)" : "var(--danger)" }}>
                            {chOk === null ? "检测中…" : chOk ? `CreatorHub 已连接（${accounts.length} 账号）` : "CreatorHub 未运行"}
                          </span>
                          <button onClick={checkCh} style={{ fontSize: 11, color: "var(--accent)" }}>重连</button>
                        </div>
                        {!chOk && (
                          <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.8 }}>
                            终端运行 <code style={{ background: "var(--surface-3)", padding: "1px 5px", borderRadius: 3 }}>~/creatorhub/start-mac.sh</code> 启动
                          </div>
                        )}
                        {needLogin && (
                          <div className="flex gap-2 mt-2">
                            <input value={chEmail} onChange={(e) => setChEmail(e.target.value)} placeholder="邮箱"
                              style={{ flex: 1, padding: "5px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }} />
                            <input value={chPwd} onChange={(e) => setChPwd(e.target.value)} type="password" placeholder="密码"
                              style={{ flex: 1, padding: "5px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }} />
                            <button
                              onClick={async () => {
                                try { toast("ok", (await api.chLogin(chEmail, chPwd)).message); setTimeout(checkCh, 500); }
                                catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                              }}
                              style={{ padding: "5px 12px", fontSize: 11.5, background: "var(--accent)", color: "#fff", borderRadius: 6 }}
                            >
                              登录
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {/* ④ 数据台 */}
        {tab === "stats" && (
          <>
            <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>数据台</span>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-4 gap-3 mb-5">
                {[
                  ["选题", stats.topics, "var(--accent)"],
                  ["成稿", stats.scripted, "var(--accent-2)"],
                  ["成片", stats.ready, "var(--ok)"],
                  ["已发", stats.published, "var(--warn)"],
                ].map(([label, n, c]) => (
                  <div key={label as string} className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div style={{ fontSize: 11.5, color: "var(--faint)" }}>{label}</div>
                    <div style={{ fontSize: 24, fontWeight: 700, color: c as string, marginTop: 2 }}>{n}</div>
                  </div>
                ))}
              </div>
              <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <p style={{ fontSize: 12, color: "var(--faint)", lineHeight: 1.9 }}>
                  播放量/评论数据回收需要在「分发台」接入 CreatorHub 后才能统计（P2 阶段）。<br />
                  届时可以看到：哪条内容带来的咨询最多 → 反过来指导选题。
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
    </>
  );
}
