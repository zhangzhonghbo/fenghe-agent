import { useEffect, useMemo, useState } from "react";
import {
  Blocks,
  StickyNote,
  Bot,
  Cable,
  FileText,
  FolderOpen,
  Info,
  LayoutDashboard,
  Settings as SettingsIcon,
  Terminal, BookOpen, FlaskConical, Radar, Globe, Github, Flame, UserRoundSearch, RefreshCw, Plus, Trash2, Eye, MessageSquareReply, MessageSquare, Clapperboard,
  ClipboardCheck, Megaphone, Target,
  PenTool, Scissors } from "lucide-react";
import { AppProvider, useApp } from "./lib/store";
import { onEvent } from "./lib/events";
import { api } from "./lib/api";
import { ToastProvider } from "./components/UI";
import { BrandMark } from "./components/Brand";
import Login from "./pages/Login";
import AskAI from "./pages/AskAI";
import Office from "./pages/Office";
import DevEnv from "./pages/DevEnv";
import WorkspacePage from "./pages/Workspace";
import MemoPage from "./pages/Memo";
import AgentsPage from "./pages/Agents";
import KnowledgePage from "./pages/Knowledge";
import WarRoomPage from "./pages/WarRoom";
import WxAssistPage from "./pages/WxAssist";
import HelpPage from "./pages/Help";
import HanddrawnPage from "./pages/Handdrawn";
import ClipPage from "./pages/Clip";
import GroupOpsPage from "./pages/GroupOps";
import AgentListPage from "./pages/AgentList";
import AgentWorkPage from "./pages/AgentWork";
import AssistantFab from "./components/AssistantFab";
import FirstRunGuide from "./components/FirstRunGuide";
import PipelinesPage from "./pages/Pipelines";
import ContentFactoryPage from "./pages/ContentFactory";
import WeChatReplyPage from "./pages/WeChatReply";
import IntelPage from "./pages/Intel";
import PreviewCenterPage from "./pages/PreviewCenter";
import Skills from "./pages/Skills";
import Relay from "./pages/Relay";
import Settings from "./pages/Settings";
import About from "./pages/About";
import Dashboard from "./pages/Dashboard";
import Chat from "./pages/Chat";

export type RouteKey =
  | "dashboard"
  | "ask"
  | "chat"
  | "office"
  | "devenv"
  | "handdrawn"
  | "clip"
  | "workspace"
  | "agents"
  | "knowledge"
  | "content"
  | "pipelines"
  | "reply"
  | "wechat"
  | "intel"
  | "preview"
  | "memo"
  | "warroom"
  | "wxassist"
  | "groupops"
  | "bizagent"
  | "bizwork"
  | "skills"
  | "relay"
  | "settings"
  | "help"
  | "about";

/** 顶栏一级标签（参考新版：问AI / 办公 / 开发） */
const TOP_TABS: { key: RouteKey; label: string; icon: React.ReactNode; desc?: string }[] = [
  { key: "ask", desc: "有事直接问，带着你的资料回答", label: "问AI", icon: <Bot /> },
  { key: "office", desc: "写文档、做表格、做 PPT", label: "办公", icon: <FileText /> },
  { key: "devenv", label: "开发", icon: <Terminal /> },
  { key: "handdrawn", label: "风合手绘", icon: <PenTool /> },
  { key: "clip", label: "风合剪辑", icon: <Scissors /> },
];

/** 顶栏右侧 / 侧边栏的次级入口 */
const SUB_NAV: { group: string; items: { key: RouteKey; label: string; icon: React.ReactNode; desc?: string }[] }[] = [
  {
    group: "工作台",
    items: [
      { key: "dashboard", label: "任务台", icon: <LayoutDashboard /> },
      { key: "chat", label: "自由对话", icon: <Bot /> },
      { key: "workspace", label: "工作区", icon: <FolderOpen /> },
      { key: "agents", label: "智能体", icon: <Bot /> },
      { key: "warroom", desc: "今天该跟谁、该推谁，一屏看完", label: "作战台", icon: <ClipboardCheck /> },
      { key: "wxassist", desc: "盯着客户来问，AI 用你的口吻回，顺势约电话", label: "微信私助", icon: <Bot /> },
      { key: "groupops", desc: "群里找机会、朋友圈排期与自动发布", label: "群运营", icon: <Megaphone /> },
      { key: "bizagent", desc: "六个岗位，各管一摊，点进去就是它的作战台", label: "经营智能体", icon: <Target /> },
      { key: "knowledge", desc: "把产品、价格、说话方式喂给 AI，让它像你", label: "数字分身", icon: <BookOpen /> },
      { key: "content", label: "内容工厂", icon: <Clapperboard /> },
      { key: "wechat", desc: "读客户对话，AI 起草三条，你点一下发出", label: "微信回复", icon: <MessageSquare /> },
      { key: "preview", label: "预览", icon: <Eye /> },
      { key: "memo", desc: "随手记，置顶的排最前", label: "工作备忘", icon: <StickyNote /> },
    ],
  },
  {
    group: "能力",
    items: [
      { key: "skills", label: "技能库", icon: <Blocks /> },
      { key: "relay", label: "网页中继", icon: <Cable /> },
    ],
  },
  {
    group: "系统",
    items: [
      { key: "settings", label: "设置", icon: <SettingsIcon /> },
      { key: "help", label: "使用说明", icon: <BookOpen /> },
      { key: "about", label: "关于", icon: <Info /> },
    ],
  },
];

/** 简洁模式（默认）：只给老板看的经营模块 */
const SIMPLE_OK: RouteKey[] = [
  "ask", "office", "warroom", "wxassist", "help", "wechat", "groupops",
  "bizagent", "bizwork", "knowledge", "memo", "handdrawn", "clip",
  "settings", "about",
];

const ROUTE_KEYS: RouteKey[] = [
  "dashboard",
  "ask",
  "chat",
  "office",
  "devenv",
  "workspace",
  "agents",
  "knowledge",
  "pipelines",
  "intel",
  "preview",
  "memo",
  "skills",
  "relay",
  "settings",
  "about",
];

function readHashRoute(): RouteKey {
  if (typeof window === "undefined") return "dashboard";
  const h = window.location.hash.replace(/^#\/?/, "");
  return (ROUTE_KEYS as string[]).includes(h) ? (h as RouteKey) : "dashboard";
}

function TitleBar({
  route,
  onNavigate,
  relayConnected,
  modelLabel,
  simpleMode,
}: {
  route: RouteKey;
  onNavigate: (r: RouteKey) => void;
  relayConnected: boolean;
  modelLabel: string;
  simpleMode: boolean;
}) {
  return (
    <div className="titlebar">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: 76 }}>
        <BrandMark size={24} />
        <span className="tb-title" style={{ color: "var(--text)", fontWeight: 700, fontSize: 12.5 }}>
          风合智能体平台
        </span>
        <span className="tb-chip" style={{ height: 20, fontSize: 10.5, padding: "0 7px" }}>
          v2.1.0
        </span>
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          margin: "0 auto",
          background: "var(--bg-soft)",
          border: "1px solid var(--line)",
          borderRadius: 10,
          padding: 3,
          WebkitAppRegion: "no-drag",
        } as React.CSSProperties}
      >
        {TOP_TABS.filter((t) => !simpleMode || SIMPLE_OK.includes(t.key)).map((t) => (
          <button
            key={t.key}
            onClick={() => onNavigate(t.key)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: 28,
              padding: "0 16px",
              border: "none",
              borderRadius: 7,
              background: route === t.key ? "var(--surface)" : "transparent",
              color: route === t.key ? "var(--accent)" : "var(--muted)",
              fontWeight: route === t.key ? 700 : 600,
              fontSize: 12.5,
              fontFamily: "inherit",
              cursor: "pointer",
              boxShadow: route === t.key ? "var(--shadow-1)" : "none",
            }}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <div className="tb-right">
        <span className="tb-chip">{modelLabel}</span>
        <span className={`tb-chip ${relayConnected ? "ok" : "warn"}`}>
          <span className={`dot ${relayConnected ? "on" : "off"}`} />
          {relayConnected ? "中继已连接" : "中继未连接"}
        </span>
      </div>
    </div>
  );
}

function Shell() {
  const { settings } = useApp();
  const [route, setRoute] = useState<RouteKey>(() => {
    const saved = readHashRoute();
    // 简洁模式下默认进作战台（老板打开就想知道今天干什么）
    try {
      const simple = localStorage.getItem("fh_simple_mode") !== "0";
      if (simple && saved === "dashboard") return "warroom";
    } catch { /* ignore */ }
    return saved;
  });
  const [workAgent, setWorkAgent] = useState("chat");
  const [simpleMode, setSimpleMode] = useState<boolean>(() => {
    try { return localStorage.getItem("fh_simple_mode") !== "0"; } catch { return true; }
  });
  const toggleSimple = () => {
    setSimpleMode((v) => {
      const next = !v;
      try { localStorage.setItem("fh_simple_mode", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [relayConnected, setRelayConnected] = useState(false);

  // 轻量 hash 路由：刷新保持位置，也便于截图与回归
  useEffect(() => {
    const onHash = () => setRoute(readHashRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (r: RouteKey) => {
    setRoute(r);
    if (window.location.hash !== `#/${r}`) window.history.replaceState(null, "", `#/${r}`);
  };

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const st = await api.extensionStatus();
        if (alive) setRelayConnected(st.connected);
      } catch {
        if (alive) setRelayConnected(false);
      }
    };
    poll();
    const timer = window.setInterval(poll, 4000);
    let un: (() => void) | null = null;
    onEvent<{ connected?: boolean }>("relay-status", (p) => {
      if (typeof p?.connected === "boolean") setRelayConnected(p.connected);
    }).then((f) => {
      un = f;
    });
    return () => {
      alive = false;
      window.clearInterval(timer);
      un?.();
    };
  }, []);

  const modelLabel = useMemo(() => {
    if (!settings) return "模型未配置";
    const l = settings.llm;
    if (l.mode === "ollama") return `Ollama · ${l.ollamaModel}`;
    return l.byokModel || "模型未配置";
  }, [settings]);

  return (
    <div className="app">
      <TitleBar route={route} onNavigate={navigate} relayConnected={relayConnected} modelLabel={modelLabel} simpleMode={simpleMode} />

      <aside className="sidebar">
        {SUB_NAV.map((g) => (
          <div key={g.group}>
            <div className="nav-group-label">{g.group}</div>
            {g.items.filter((it) => !simpleMode || SIMPLE_OK.includes(it.key)).map((it) => (
              <div
                key={it.key}
                className={`nav-item ${route === it.key ? "active" : ""}`}
                onClick={() => navigate(it.key)}
                title={it.desc ?? ""}
              >
                {it.icon}
                <span>{it.label}</span>
              </div>
            ))}
          </div>
        ))}
        <div className="sidebar-foot">
          <button
            onClick={toggleSimple}
            style={{
              width: "100%", marginBottom: 8, padding: "6px 10px",
              fontSize: 11, borderRadius: 7, cursor: "pointer",
              border: "1px dashed var(--line)",
              background: "transparent", color: "var(--faint)",
            }}
            title={simpleMode ? "显示全部模块（含开发工具）" : "只显示经营相关模块"}
          >
            {simpleMode ? "⋯ 显示全部模块" : "← 回到简洁模式"}
          </button>
          <div className="account-card" onClick={() => navigate("settings")}>
            <div className="avatar">风</div>
            <div className="account-meta">
              <div className="account-name">本地工作台</div>
              <div className="account-plan">{modelLabel}</div>
            </div>
          </div>
        </div>
      </aside>

      <main className="main">
        {route === "dashboard" && <Dashboard onNavigate={navigate} />}
        {route === "ask" && <AskAI />}
        {route === "chat" && <Chat />}
        {route === "office" && <Office />}
        {route === "devenv" && <DevEnv />}
        {route === "handdrawn" && <HanddrawnPage />}
        {route === "clip" && <ClipPage />}
        {route === "workspace" && <WorkspacePage />}
        {route === "memo" && <MemoPage />}
        {route === "agents" && <AgentsPage onNavigate={navigate} />}
        {route === "warroom" && <WarRoomPage />}
        {route === "wxassist" && <WxAssistPage />}
        {route === "groupops" && <GroupOpsPage />}
        {route === "bizagent" && <AgentListPage onOpen={(id) => { setWorkAgent(id); navigate("bizwork"); }} />}
        {route === "bizwork" && <AgentWorkPage agentId={workAgent} onBack={() => navigate("bizagent")} />}
        {route === "knowledge" && <KnowledgePage />}
        {route === "wechat" && <WeChatReplyPage />}
        {route === "content" && <ContentFactoryPage />}
        {route === "intel" && <IntelPage />}
        {route === "preview" && <PreviewCenterPage />}
        {route === "skills" && <Skills />}
        {route === "relay" && <Relay />}
        {route === "settings" && <Settings />}
        {route === "help" && <HelpPage />}
        {route === "about" && <About />}
      </main>
      <AssistantFab />
      {simpleMode && <FirstRunGuide />}
    </div>
  );
}

function Gate() {
  const { ready, session } = useApp();
  if (!ready) {
    return (
      <div style={{ height: "100vh", display: "grid", placeItems: "center", background: "var(--bg)" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
          <span className="spinner" style={{ width: 26, height: 26, borderWidth: 3 }} />
          <div style={{ color: "var(--muted)", fontSize: 13 }}>正在启动风合智能体平台…</div>
        </div>
      </div>
    );
  }
  if (!session) return <Login />;
  return <Shell />;
}

export default function App() {
  return (
    <ToastProvider>
      <AppProvider>
        <Gate />
      </AppProvider>
    </ToastProvider>
  );
}
