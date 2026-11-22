import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  Clock,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Terminal,
  XCircle, Search  } from "lucide-react";
import type { RouteKey } from "../App";
import { api } from "../lib/api";
import { ConnectionPanel, StateDot, useConnection } from "../components/Connection";
import { useToast, OutputChips } from "../components/UI";
import type { TaskItem } from "../lib/types";

const KIND_META: Record<string, { label: string; icon: React.ReactNode }> = {
  office: { label: "办公", icon: <FileText size={13} /> },
  devenv: { label: "开发", icon: <Terminal size={13} /> },
  ask: { label: "问AI", icon: <MessageSquare size={13} /> },
  chat: { label: "对话", icon: <Sparkles size={13} /> },
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  running: { label: "进行中", cls: "running" },
  done: { label: "已完成", cls: "done" },
  failed: { label: "失败", cls: "failed" },
  cancelled: { label: "已取消", cls: "cancelled" },
};

/** 智能路由：按关键词推断该去哪个工作台 */
export function routePrompt(text: string): "office" | "devenv" | "ask" {
  const t = text.toLowerCase();
  const dev = ["代码", "脚本", "爬虫", "开发", "python", "程序", "函数", "报错", "运行", "项目", "api", "接口", "编译", "部署", "git", "命令行", "终端", "bug", "调试", "自动化"];
  const office = ["文档", "word", "excel", "表格", "ppt", "幻灯片", "合同", "审阅", "排版", "报告", "总结", "pdf", "纪要", "公文", "周报", "简历", "方案", "函"];
  const devScore = dev.filter((k) => t.includes(k)).length;
  const officeScore = office.filter((k) => t.includes(k)).length;
  if (devScore > officeScore) return "devenv";
  if (officeScore > devScore) return "office";
  return "ask";
}

const ROUTE_LABEL: Record<string, string> = {
  office: "办公工作台 · 文档与表单处理",
  devenv: "开发工作台 · 代码与脚本执行",
  ask: "问AI · 多平台并排回答",
};

/**
 * 任务台：新首页。一句话发起任务（智能路由到对应工作台），追踪进行中/已完成任务与产物。
 */
function RelayMiniBar() {
  const [panelOpen, setPanelOpen] = useState(false);
  const { cc } = useConnection();
  // 授权横幅（试用临近到期 / 已到期）—— hooks 必须在 early return 之前
  const [lic, setLic] = useState<{ activated: boolean; trialLeft: number; turnsLeftToday: number; dailyLimit: number } | null>(null);
  useEffect(() => {
    api.licenseStatus().then(setLic).catch(() => {});
  }, []);
  if (!cc) return null;
  const overall = !cc.extensionAlive ? "fail" : cc.providers.every((p) => p.state === "ok") ? "ok" : "warn";
  const licBanner = lic && !lic.activated && (lic.trialLeft <= 3 || lic.turnsLeftToday <= 3);

  return (
    <>
      {licBanner && (
        <div
          style={{
            display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", marginBottom: 10,
            background: "var(--warning-soft, #fff7e6)", border: "1px solid #f0d9a8", borderRadius: 10, fontSize: 12.5,
          }}
        >
          <Sparkles size={14} color="#b8860b" />
          <span>
            {lic!.trialLeft > 0 ? `试用版还剩 ${lic!.trialLeft} 天` : `今日对话额度剩 ${lic!.turnsLeftToday}/${lic!.dailyLimit} 次`}
            ——设置 → 账号与授权 → 输入激活码解除
          </span>
        </div>
      )}
      <button
        onClick={() => setPanelOpen(true)}
        style={{
          display: "flex", alignItems: "center", gap: 12, fontSize: 11.5, color: "var(--muted)",
          marginBottom: 10, flexWrap: "wrap", background: "var(--surface)", border: "1px solid var(--line)",
          borderRadius: 10, padding: "7px 12px", cursor: "pointer", width: "100%", textAlign: "left",
        }}
        title="点击查看连接详情与自愈"
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 650 }}>
          <StateDot state={overall} pulse={overall !== "ok"} />
          网页中继
        </span>
        <span>{cc.extensionAlive ? "扩展已连接" : "扩展未连接"}</span>
        {cc.providers.map((p) => (
          <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <StateDot state={p.state as never} />
            {p.name}
          </span>
        ))}
        <span style={{ marginLeft: "auto", color: "var(--accent)", fontSize: 11 }}>详情 ›</span>
      </button>
      {panelOpen && <ConnectionPanel onClose={() => setPanelOpen(false)} />}
    </>
  );
}

function GlobalSearchBar() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<import("../lib/types").GlobalHit[] | null>(null);
  const navigate = (r: string) => {
    window.location.hash = `#/${r}`;
    setHits(null);
    setQ("");
  };
  const KIND: Record<string, string> = { task: "📋 任务", memo: "📌 备忘", kb: "📚 知识", session: "💬 会话" };
  return (
    <div style={{ position: "relative", marginBottom: 14 }}>
      <div className="kb-search-bar" style={{ marginBottom: 0 }}>
        <Search size={14} />
        <input
          className="input"
          placeholder="全局搜索：任务 / 备忘 / 知识库 / 历史会话…（回车）"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === "Enter" && q.trim()) {
              try {
                setHits(await api.globalSearch(q.trim()));
              } catch {
                toast("error", "搜索失败");
              }
            }
          }}
        />
        {q && (
          <button className="btn ghost sm" onClick={() => { setQ(""); setHits(null); }}>
            清除
          </button>
        )}
      </div>
      {hits && (
        <div className="kb-hits" style={{ position: "absolute", zIndex: 20, left: 0, right: 0, background: "var(--surface)", boxShadow: "var(--shadow)", borderRadius: 12, padding: 8, border: "1px solid var(--line)", maxHeight: 360, overflowY: "auto" }}>
          {hits.length === 0 ? (
            <div className="page-sub" style={{ padding: 8 }}>无结果</div>
          ) : (
            hits.map((h) => (
              <div key={`${h.kind}:${h.id}`} className="kb-item" onClick={() => navigate(h.route)}>
                <span className="kb-rank" style={{ fontSize: 10 }}>{KIND[h.kind] || h.kind}</span>
                <div className="kb-item-main">
                  <div className="kb-item-title">{h.title}</div>
                  <div className="kb-item-meta">{h.snippet}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function Dashboard({ onNavigate }: { onNavigate: (r: RouteKey) => void }) {
  const toast = useToast();
  const [input, setInput] = useState("");
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [overrideRoute, setOverrideRoute] = useState<"office" | "devenv" | "ask" | "">("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const load = () => api.taskList().then(setTasks).catch(() => {});
  useEffect(() => {
    load();
    const iv = window.setInterval(load, 4000);
    return () => window.clearInterval(iv);
  }, []);

  const detected = overrideRoute || (input.trim() ? routePrompt(input) : "");
  const running = tasks.filter((t) => t.status === "running");
  const finished = tasks.filter((t) => t.status !== "running").slice(0, 10);

  function go() {
    const text = input.trim();
    if (!text) return;
    const target = overrideRoute || routePrompt(text);
    // 把任务带到目标工作台，自动发起
    sessionStorage.setItem("fh-task-launch", JSON.stringify({ prompt: text, at: Date.now() }));
    onNavigate(target as RouteKey);
  }

  async function delTask(t: TaskItem) {
    await api.taskDelete(t.id).catch(() => {});
    load();
    toast("info", `已删除任务「${(t.title || "未命名").slice(0, 16)}」`);
  }

  function timeLabel(iso: string) {
    if (!iso) return "";
    const d = new Date(iso);
    const diff = Date.now() - d.getTime();
    if (diff < 60_000) return "刚刚";
    if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
    return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  }

  return (
    <div className="dash-page">      <RelayMiniBar />
      <GlobalSearchBar />

      <div className="dash-hero">
        <h1 className="dash-title">今天要办什么？</h1>
        <div className="dash-input-wrap">
          <textarea
            ref={inputRef}
            className="dash-input"
            placeholder="一句话说清任务，例如：「帮我把这份会议纪要排成正式公文格式」「写一个批量重命名照片的脚本」…"
            value={input}
            rows={2}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                go();
              }
            }}
          />
          <button className="dash-send" onClick={go} disabled={!input.trim()}>
            <Send size={15} />
          </button>
        </div>
        <div className="dash-route-hint">
          {input.trim() ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>将使用：</span>
              <b>{KIND_META[detected]?.label}</b>
              <span style={{ opacity: 0.7 }}>{ROUTE_LABEL[detected]}</span>
              {overrideRoute && (
                <button className="btn ghost sm" style={{ height: 22 }} onClick={() => setOverrideRoute("")}>
                  恢复自动
                </button>
              )}
              <span style={{ flex: 1 }} />
              {detected !== "office" && (
                <button className="btn ghost sm" style={{ height: 22 }} onClick={() => setOverrideRoute("office")}>办公</button>
              )}
              {detected !== "devenv" && (
                <button className="btn ghost sm" style={{ height: 22 }} onClick={() => setOverrideRoute("devenv")}>开发</button>
              )}
              {detected !== "ask" && (
                <button className="btn ghost sm" style={{ height: 22 }} onClick={() => setOverrideRoute("ask")}>问AI</button>
              )}
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="dash-quick-label">快速开始：</span>
              <div className="dash-quick">
                <button onClick={() => { setOverrideRoute("office"); inputRef.current?.focus(); }}>
                  <FileText size={13} /> 写文档 / 审合同
                </button>
                <button onClick={() => { setOverrideRoute("devenv"); inputRef.current?.focus(); }}>
                  <Terminal size={13} /> 写脚本 / 建项目
                </button>
                <button onClick={() => { setOverrideRoute("ask"); inputRef.current?.focus(); }}>
                  <MessageSquare size={13} /> 多平台对比提问
                </button>
                <button onClick={() => onNavigate("workspace")}>
                  <FolderOpen size={13} /> 打开工作区
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {running.length > 0 && (
        <div className="dash-section">
          <div className="dash-section-head">
            <CircleDashed size={14} className="spin" />
            <b>进行中</b>
            <span className="dash-count">{running.length}</span>
          </div>
          {running.map((t) => (
            <div key={t.id} className="task-card running" onClick={() => onNavigate((t.kind === "devenv" ? "devenv" : t.kind === "office" ? "office" : t.kind === "schedule" ? "agents" : "ask") as RouteKey)}>
              <div className="task-card-icon running">
                <Loader2 size={16} className="spin" />
              </div>
              <div className="task-card-main">
                <div className="task-card-title">{t.title || "（未命名任务）"}</div>
                <div className="task-card-sub">
                  {KIND_META[t.kind]?.icon} {KIND_META[t.kind]?.label} · {t.engine}
                  {t.steps.length > 0 && ` · 第 ${t.steps.length} 步`}
                </div>
              </div>
              <span className={`task-status ${STATUS_META[t.status]?.cls}`}>{STATUS_META[t.status]?.label}</span>
              <button
                className="task-del"
                title="删除任务记录"
                onClick={(e) => {
                  e.stopPropagation();
                  delTask(t);
                }}
              >
                <XCircle size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="dash-section">
        <div className="dash-section-head">
          <Clock size={14} />
          <b>最近任务</b>
          <span className="dash-count">{finished.length}</span>
        </div>
        {finished.length === 0 ? (
          <div className="empty" style={{ padding: "26px 16px" }}>
            <div className="empty-title">还没有任务记录</div>
            <div className="empty-desc">在上方输入你的第一个任务；办公/开发工作台执行的任务也会自动出现在这里</div>
          </div>
        ) : (
          finished.map((t) => (
            <div key={t.id} className="task-card" onClick={() => onNavigate((t.kind === "devenv" ? "devenv" : t.kind === "office" ? "office" : t.kind === "schedule" ? "agents" : "ask") as RouteKey)}>
              <div className={`task-card-icon ${t.status}`}>
                {t.status === "done" ? <CheckCircle2 size={15} /> : t.status === "running" ? <Loader2 size={15} className="spin" /> : <XCircle size={15} />}
              </div>
              <div className="task-card-main">
                <div className="task-card-title">{t.title || "（未命名任务）"}</div>
                <div className="task-card-sub">
                  {KIND_META[t.kind]?.icon} {KIND_META[t.kind]?.label} · {timeLabel(t.updatedAt)}
                  {t.artifacts.length > 0 && (
                    <span
                      className="task-artifact-count"
                      style={{ cursor: "pointer" }}
                      title="点击预览第一个产物"
                      onClick={(e) => {
                        e.stopPropagation();
                        const first = t.artifacts.find((a) => /\.(html?|md|markdown|png|jpe?g|svg|gif|webp|pdf|mp4|webm|mov|mp3|wav|m4a|aiff)$/i.test(a)) || t.artifacts[0];
                        sessionStorage.setItem("fh-preview-target", first);
                        window.location.hash = "#/preview";
                      }}
                    >
                      {" "}· 📄 {t.artifacts.length} 个产物
                    </span>
                  )}
                </div>
                {t.summary && <div className="task-summary">{t.summary.slice(0, 90)}</div>}
                {t.artifacts.length > 0 && <OutputChips text={t.artifacts.join(" ")} />}
              </div>
              <span className={`task-status ${STATUS_META[t.status]?.cls}`}>{STATUS_META[t.status]?.label}</span>
              {(t.status === "failed" || t.status === "cancelled") && (
                <button
                  className="btn ghost sm"
                  style={{ height: 24, flexShrink: 0 }}
                  title="重新发起该任务"
                  onClick={(e) => {
                    e.stopPropagation();
                    sessionStorage.setItem("fh-task-launch", JSON.stringify({ prompt: t.prompt, at: Date.now() }));
                    onNavigate((t.kind === "devenv" ? "devenv" : "office") as RouteKey);
                  }}
                >
                  继续
                </button>
              )}
              <button
                className="task-del"
                title="删除任务记录"
                onClick={(e) => {
                  e.stopPropagation();
                  delTask(t);
                }}
              >
                <XCircle size={13} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
