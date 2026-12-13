import { ArrowLeft, Check, Loader2, MoreHorizontal, Plus, Search, Send } from "lucide-react";

/**
 * 手机模拟器：在桌面里还原一个微信聊天界面
 * 纯展示 + 交互，数据来自真实微信（通过桥接读取）
 */

export type PhoneChat = { name: string; preview: string; unread: string; time?: string; pinned?: boolean };
export type PhoneMsg = { kind: string; text: string };

type Props = {
  chats: PhoneChat[];
  activeChat: string;
  messages: PhoneMsg[];
  mode: "list" | "chat";
  onSelectChat?: (name: string) => void;
  onBack?: () => void;
  onSend?: (text: string) => void;
  sending?: boolean;
  draft?: string;
  onDraftChange?: (v: string) => void;
  badge?: string;
};

export default function PhoneMock({
  chats,
  activeChat,
  messages,
  mode,
  onSelectChat,
  onBack,
  onSend,
  sending,
  draft = "",
  onDraftChange,
  badge,
}: Props) {
  return (
    <div className="relative mx-auto" style={{ width: 320 }}>
      {/* 手机外框 */}
      <div
        className="relative overflow-hidden rounded-[2.5rem] bg-[#1c1c1e] p-[3px] shadow-2xl"
        style={{ height: 660 }}
      >
        <div className="relative h-full overflow-hidden rounded-[2.3rem] bg-[#ededed]">
          {/* 灵动岛 */}
          <div className="absolute left-1/2 top-2 z-20 h-[22px] w-[90px] -translate-x-1/2 rounded-full bg-black" />

          {/* 状态栏 */}
          <div className="flex items-center justify-between px-6 pb-1 pt-2.5 text-[11px] font-semibold text-black">
            <span>9:41</span>
            <span className="flex items-center gap-1">
              <span>●●●</span>
              <span>WiFi</span>
              <span>100%</span>
            </span>
          </div>

          {/* 导航栏 */}
          <div className="flex h-11 items-center gap-2 border-b border-black/10 bg-[#ededed] px-3">
            {mode === "chat" && (
              <button onClick={onBack} className="text-black/70">
                <ArrowLeft className="h-5 w-5" />
              </button>
            )}
            <div className="flex-1 truncate text-center text-[15px] font-medium text-black">
              {mode === "chat" ? activeChat || "聊天" : "微信"}
            </div>
            <MoreHorizontal className="h-5 w-5 text-black/60" />
          </div>

          {/* 内容 */}
          {mode === "list" ? (
            <ChatList chats={chats} onSelect={onSelectChat} />
          ) : (
            <ChatView messages={messages} />
          )}

          {/* 输入栏（仅聊天模式） */}
          {mode === "chat" && (
            <div className="absolute bottom-0 left-0 right-0 flex items-center gap-2 border-t border-black/10 bg-[#f7f7f7] px-2.5 py-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black/50">
                <Plus className="h-4 w-4" />
              </div>
              <input
                value={draft}
                onChange={(e) => onDraftChange?.(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && draft.trim() && onSend) onSend(draft.trim());
                }}
                placeholder="输入消息…"
                className="h-8 flex-1 rounded-md border border-black/10 bg-white px-2.5 text-[13px] text-black outline-none"
              />
              <button
                onClick={() => draft.trim() && onSend?.(draft.trim())}
                disabled={!draft.trim() || sending}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#07c160] text-white disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              </button>
            </div>
          )}

          {/* Home 指示条 */}
          <div className="absolute bottom-1 left-1/2 h-1 w-24 -translate-x-1/2 rounded-full bg-black/25" />
        </div>
      </div>

      {/* 右上角徽标 */}
      {badge && (
        <div className="absolute -right-2 -top-2 rounded-full bg-[#3fb950] px-2 py-0.5 text-[10px] font-bold text-[#0a0c10] shadow">
          {badge}
        </div>
      )}
    </div>
  );
}

function ChatList({ chats, onSelect }: { chats: PhoneChat[]; onSelect?: (n: string) => void }) {
  return (
    <div className="absolute bottom-0 left-0 right-0 top-[74px] overflow-y-auto bg-white">
      {/* 搜索框 */}
      <div className="px-3 py-2">
        <div className="flex h-7 items-center gap-1.5 rounded-md bg-[#ededed] px-2 text-[12px] text-black/40">
          <Search className="h-3.5 w-3.5" /> 搜索
        </div>
      </div>
      {chats.length === 0 && (
        <p className="px-4 py-8 text-center text-[12px] text-black/40">没有会话</p>
      )}
      {chats.map((c) => (
        <button
          key={c.name}
          onClick={() => onSelect?.(c.name)}
          className="flex w-full items-center gap-2.5 border-b border-black/5 px-3 py-2.5 text-left active:bg-black/5"
        >
          {/* 头像 */}
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[15px] font-medium text-white"
            style={{ background: avatarColor(c.name) }}
          >
            {c.name.slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1">
              <span className="truncate text-[14px] text-black">{c.name}</span>
              {c.pinned && <span className="shrink-0 text-[9px] text-black/30">置顶</span>}
            </div>
            <div className="truncate text-[12px] text-black/40">{c.preview}</div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className="text-[10px] text-black/30">{c.time ?? ""}</span>
            {c.unread && (
              <span className="rounded-full bg-[#fa5151] px-1.5 py-0.5 text-[9px] font-bold text-white">
                {c.unread.replace(/[\[\]条]/g, "")}
              </span>
            )}
          </div>
        </button>
      ))}
    </div>
  );
}

function ChatView({ messages }: { messages: PhoneMsg[] }) {
  // 简化：把所有消息当作"对方"说（真实收发方需要头像信息，当前可视化统一左对齐）
  return (
    <div className="absolute bottom-12 left-0 right-0 top-[74px] overflow-y-auto bg-[#ededed] px-3 py-3">
      {messages.length === 0 && (
        <p className="py-10 text-center text-[12px] text-black/30">还没有消息</p>
      )}
      <div className="flex flex-col gap-2.5">
        {messages.map((m, i) => {
          if (m.kind === "time") {
            return (
              <div key={i} className="py-1 text-center text-[10px] text-black/35">
                {m.text}
              </div>
            );
          }
          if (m.kind === "media") {
            return (
              <div key={i} className="text-center text-[11px] italic text-black/35">
                [ {m.text} ]
              </div>
            );
          }
          return (
            <div key={i} className="flex items-start gap-1.5">
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[11px] font-medium text-white"
                style={{ background: avatarColor(m.text.slice(0, 2) || "对方") }}
              >
                {m.text.slice(0, 1)}
              </div>
              <div className="max-w-[74%] rounded-lg bg-white px-2.5 py-1.5 text-[13px] leading-relaxed text-black shadow-sm">
                {m.text}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function avatarColor(s: string) {
  const palette = ["#5b8ff9", "#61ddaa", "#f6a623", "#f56a79", "#9270ca", "#2fb1be", "#e86452"];
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return palette[h % palette.length];
}

/** 聊天气泡：AI 生成的候选回复（右对齐，绿色） */
export function BubbleCandidate({
  tone, text, onSend, sending, disabled,
}: { tone: string; text: string; onSend: () => void; sending: boolean; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-end gap-2">
      <div className="max-w-[82%]">
        <div className="mb-1 flex items-center justify-end gap-1.5">
          <span className="text-[10px] text-[#8b949e]">{tone}</span>
        </div>
        <div className="rounded-lg rounded-tr-sm bg-[#95ec69] px-3 py-2 text-[13px] leading-relaxed text-[#0a0c10]">
          {text}
        </div>
      </div>
      <button
        onClick={onSend}
        disabled={disabled || sending}
        className="mt-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#07c160] text-white disabled:opacity-40"
        title="发送到微信"
      >
        {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

export function ToneBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
        ok ? "bg-[#3fb950]/15 text-[#3fb950]" : "bg-[#f85149]/15 text-[#f85149]"
      }`}
    >
      {ok ? <Check className="h-3 w-3" /> : null}
      {label}
    </span>
  );
}
