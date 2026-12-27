import { useEffect, useState } from "react";
import {
  BookOpen, Calendar, MessageSquare, Settings as SettingsIcon, Sparkles, Info, ChevronRight, Users, ClipboardCheck, Megaphone, Bot, Notebook,
} from "lucide-react";
import { api } from "./lib/api";
import { AppProvider, useApp } from "./lib/store";
import { ToastProvider } from "./components/UI";
import WeChatReplyPage from "./pages/WeChatReply";
import GreetPage from "./pages/Greet";
import ContactsPage from "./pages/Contacts";
import WarRoomPage from "./pages/WarRoom";
import GroupOpsPage from "./pages/GroupOps";
import AgentListPage from "./pages/AgentList";
import AgentWorkPage from "./pages/AgentWork";
import MemoPadPage from "./pages/MemoPad";
import WxAssistPage from "./pages/WxAssist";
import HelpPage from "./pages/Help";
import AssistantFab from "./components/AssistantFab";
import FirstRunGuide from "./components/FirstRunGuide";
import KnowledgePage from "./pages/Knowledge";
import TalkSettingsPage from "./pages/TalkSettings";
import SettingsPage from "./pages/Settings";
import AboutPage from "./pages/About";

/**
 * 风合微信经营智能体（精简版入口）
 *
 * 只保留 4 个模块：
 *   微信回复 → 核心
 *   知识库   → 回复质量
 *   话术设置 → 岗位 + 异议库
 *   设置     → 模型 + 授权
 */

type Route = "chat" | "warroom" | "greet" | "contacts" | "groupops" | "wxassist" | "agents" | "agentwork" | "memo" | "kb" | "help" | "talk" | "settings" | "about";

const NAV: { key: Route; label: string; icon: React.ReactNode; desc: string }[] = [
  { key: "warroom", label: "作战台", icon: <ClipboardCheck size={16} />, desc: "今天该做什么，勾选后批量处理" },
  { key: "chat", label: "微信回复", icon: <MessageSquare size={16} />, desc: "读对话、AI 起草、点发送" },
  { key: "contacts", label: "通讯录", icon: <Users size={16} />, desc: "从微信提取联系人，AI 自动分类打标签" },
  { key: "wxassist", label: "微信私助", icon: <Bot size={16} />, desc: "盯着客户来问，AI 用你的口吻回，顺势约电话" },
  { key: "groupops", label: "群运营", icon: <Megaphone size={16} />, desc: "群里找机会、AI 拟发言、朋友圈排期" },
  { key: "agents", label: "智能体", icon: <Bot size={16} />, desc: "三线六岗 + 回复岗位，可自己改指令" },
  { key: "memo", label: "备忘本", icon: <Notebook size={16} />, desc: "随手记，置顶排在前面" },
  { key: "help", label: "使用说明", icon: <BookOpen size={16} />, desc: "为什么这样设计 + 各模块怎么用" },
  { key: "kb", label: "数字分身", icon: <BookOpen size={16} />, desc: "把你的产品资料、价格口径、说话方式喂给 AI" },
  { key: "talk", label: "话术设置", icon: <Sparkles size={16} />, desc: "岗位策略 + 客户异议库" },
  { key: "settings", label: "设置", icon: <SettingsIcon size={16} />, desc: "模型、授权" },
];

function Shell() {
  const [route, setRoute] = useState<Route>("chat");
  const [agentId, setAgentId] = useState("chat");
  const { settings } = useApp();
  const [version, setVersion] = useState("");

  useEffect(() => {
    api.about().then((a) => setVersion(a.version ?? "")).catch(() => {});
  }, []);

  const modelLabel =
    settings?.llm?.mode === "ollama"
      ? `本地 · ${settings.llm.ollamaModel}`
      : settings?.llm?.byokModel || "未配置模型";

  return (
      <div className="h-screen w-screen overflow-hidden" style={{ background: "var(--bg)" }}>
        <div className="flex h-full">
          {/* 侧栏 */}
          <aside
            className="flex w-56 shrink-0 flex-col"
            style={{ background: "var(--bg-soft)", borderRight: "1px solid var(--line)" }}
          >
            {/* 品牌 */}
            <div className="flex items-center gap-2 px-4 py-4">
              <div
                className="flex items-center justify-center rounded-lg"
                style={{ width: 30, height: 30, background: "var(--accent)" }}
              >
                <MessageSquare size={16} color="#fff" />
              </div>
              <div className="min-w-0">
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>风合微信经营智能体</div>
                <div style={{ fontSize: 10.5, color: "var(--faint)" }}>v{version || "1.0"}</div>
              </div>
            </div>

            {/* 导航 */}
            <nav className="flex-1 px-2">
              {NAV.map((n) => {
                const on = route === n.key;
                return (
                  <button
                    key={n.key}
                    onClick={() => setRoute(n.key)}
                    className="mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition"
                    style={{
                      background: on ? "var(--accent)" : "transparent",
                      color: on ? "#fff" : "var(--text-dim)",
                    }}
                  >
                    <span style={{ color: on ? "#fff" : "var(--muted)" }}>{n.icon}</span>
                    <span className="flex-1" style={{ fontSize: 13, fontWeight: on ? 700 : 500 }}>
                      {n.label}
                    </span>
                    {on && <ChevronRight size={13} />}
                  </button>
                );
              })}
            </nav>

            {/* 底部：模型状态 */}
            <div className="px-3 py-3" style={{ borderTop: "1px solid var(--line)" }}>
              <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--surface)" }}>
                <div style={{ fontSize: 10, color: "var(--faint)", marginBottom: 2 }}>当前模型</div>
                <div className="truncate" style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text)" }}>
                  {modelLabel}
                </div>
              </div>
              <button
                onClick={() => setRoute("about")}
                className="mt-2 flex w-full items-center gap-1.5 px-2 py-1"
                style={{ fontSize: 11, color: "var(--faint)" }}
              >
                <Info size={11} /> 关于
              </button>
            </div>
          </aside>

          {/* 主内容 */}
          <main className="flex-1 min-w-0 overflow-hidden">
            {route === "warroom" && <WarRoomPage />}
            {route === "chat" && <WeChatReplyPage />}
            {route === "greet" && <GreetPage />}
            {route === "contacts" && <ContactsPage />}
            {route === "wxassist" && <WxAssistPage />}
            {route === "groupops" && <GroupOpsPage />}
            {route === "agents" && (
              <AgentListPage onOpen={(id) => { setAgentId(id); setRoute("agentwork"); }} />
            )}
            {route === "memo" && <MemoPadPage />}
            {route === "agentwork" && (
              <AgentWorkPage agentId={agentId} onBack={() => setRoute("agents")} />
            )}
            {route === "help" && <HelpPage />}
            {route === "kb" && <KnowledgePage />}
            {route === "talk" && <TalkSettingsPage />}
            {route === "settings" && <SettingsPage liteMode />}
            {route === "about" && <AboutPage />}
          </main>
        </div>
        <AssistantFab />
        <FirstRunGuide />
      </div>
  );
}

export default function AppLite() {
  return (
    <ToastProvider>
      <AppProvider>
        <Shell />
      </AppProvider>
    </ToastProvider>
  );
}
