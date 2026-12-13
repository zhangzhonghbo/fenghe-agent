import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, Check, CircleAlert, Loader2, Play, Plus, Settings2, ShieldAlert, Square, Trash2, Zap,
} from "lucide-react";
import { api } from "../lib/api";
import PhoneMock from "../components/PhoneMock";
import { useToast } from "../components/UI";

/**
 * 全自动回复助手（白名单制）
 *
 * 只有白名单里的联系人才会被自动回复；其他所有人一律不动。
 * 默认「演练模式」——只生成不发送，确认无误再关掉。
 */

type Cfg = {
  whitelist: string[];
  intervalSecs: number;
  dailyLimit: number;
  delayMinSecs: number;
  delayMaxSecs: number;
  dryRun: boolean;
};

type LogItem = { at: string; chat: string; action: string; detail: string };

const ACTION_STYLE: Record<string, { color: string; label: string }> = {
  start: { color: "#3fb950", label: "启动" },
  stop: { color: "#8b949e", label: "停止" },
  pause: { color: "#d29922", label: "暂停" },
  detect: { color: "#58a6ff", label: "发现" },
  sent: { color: "#3fb950", label: "已发" },
  dry: { color: "#d29922", label: "演练" },
  skip: { color: "#8b949e", label: "跳过" },
  error: { color: "#f85149", label: "错误" },
};

export default function AutoReply() {
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const [cfg, setCfg] = useState<Cfg>({
    whitelist: [],
    intervalSecs: 90,
    dailyLimit: 30,
    delayMinSecs: 5,
    delayMaxSecs: 15,
    dryRun: true,
  });
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [chats, setChats] = useState<{ name: string; unread: string; preview: string }[]>([]);
  const [newName, setNewName] = useState("");
  const [phoneChats, setPhoneChats] = useState<{ name: string; preview: string; unread: string; time?: string; pinned?: boolean }[]>([]);
  const [phoneMsgs, setPhoneMsgs] = useState<{ kind: string; text: string }[]>([]);
  const [phoneActive, setPhoneActive] = useState("");
  const [phoneView, setPhoneView] = useState<"list" | "chat">("list");
  const [busy, setBusy] = useState(false);
  const [showChats, setShowChats] = useState(false);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const st = await api.wxAutoStatus();
      setRunning(st.running);
      setCfg(st.config);
      setLogs(st.logs ?? []);
    } catch {
      /* 忽略 */
    }
  }, []);

  const loadPhone = useCallback(async () => {
    try {
      if (phoneView === "list") {
        const l = await api.wxChats();
        setPhoneChats(l.chats ?? []);
      } else {
        const c = await api.wxCurrent();
        setPhoneActive(c.chatTitle ?? "");
        setPhoneMsgs(c.messages ?? []);
      }
    } catch { /* 微信没开时忽略 */ }
  }, [phoneView]);

  useEffect(() => {
    loadPhone();
    const t = window.setInterval(loadPhone, 4000);
    return () => window.clearInterval(t);
  }, [loadPhone]);

  useEffect(() => {
    load();
    timer.current = window.setInterval(load, 3000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [load]);

  async function save(next: Partial<Cfg>) {
    const merged = { ...cfg, ...next };
    setCfg(merged);
    try {
      await api.wxAutoConfig(merged);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function start() {
    setBusy(true);
    try {
      await save(cfg);
      await api.wxAutoStart();
      setRunning(true);
      toast("ok", cfg.dryRun ? "已启动（演练模式，不会真发）" : "已启动自动回复");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    try {
      await api.wxAutoStop();
      setRunning(false);
      toast("ok", "已停止");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  function addName(name: string) {
    const n = name.trim();
    if (!n) return;
    if (cfg.whitelist.includes(n)) {
      toast("error", "这个联系人已经在白名单里了");
      return;
    }
    save({ whitelist: [...cfg.whitelist, n] });
    setNewName("");
  }

  function removeName(name: string) {
    save({ whitelist: cfg.whitelist.filter((w) => w !== name) });
  }

  async function loadChats() {
    try {
      const r = await api.wxChats();
      setChats(r.chats ?? []);
      setShowChats(true);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 py-7">
        {/* 头部 */}
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#3fb950]/15">
            <Zap className="h-5 w-5 text-[#3fb950]" />
          </div>
          <div className="flex-1">
            <h1 className="text-lg font-bold text-[#e6edf3]">全自动回复</h1>
            <p className="text-xs text-[#8b949e]">白名单里的联系人，收到消息后自动回复</p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs ${
              running ? "bg-[#3fb950]/15 text-[#3fb950]" : "bg-[#161b22] text-[#8b949e]"
            }`}
          >
            {running ? "● 运行中" : "○ 已停止"}
          </span>
        </div>

        {/* 两栏：手机预览 + 控制面板 */}
        <div className="flex flex-wrap items-start gap-6">
        <div className="shrink-0">
          <PhoneMock
            chats={phoneChats}
            activeChat={phoneActive}
            messages={phoneMsgs}
            mode={phoneView}
            onSelectChat={(n) => { setPhoneActive(n); setPhoneView("chat"); }}
            onBack={() => setPhoneView("list")}
            badge={running ? (cfg.dryRun ? "演练" : "自动") : undefined}
          />
          <div className="mt-2 flex justify-center gap-2">
            <button onClick={() => setPhoneView("list")}
              className={`rounded-lg px-3 py-1 text-xs ${phoneView === "list" ? "bg-[#3fb950]/20 text-[#3fb950]" : "text-[#6e7681]"}`}>
              会话列表
            </button>
            <button onClick={() => setPhoneView("chat")}
              className={`rounded-lg px-3 py-1 text-xs ${phoneView === "chat" ? "bg-[#3fb950]/20 text-[#3fb950]" : "text-[#6e7681]"}`}>
              当前聊天
            </button>
          </div>
          <p className="mt-1 text-center text-[10px] text-[#6e7681]">这是你电脑上微信的实时镜像</p>
        </div>

        <div className="min-w-[340px] flex-1 space-y-4">
        {/* 风险提示 */}
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#f85149]/30 bg-[#f85149]/8 px-4 py-3">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#f85149]" />
          <div className="text-xs leading-relaxed text-[#e6edf3]/80">
            <p className="mb-1 font-bold text-[#f85149]">全自动有风险，请务必先看这三条</p>
            <p>1. 自动回复会切换你微信的当前会话，可能打断你正在做的事</p>
            <p>2. 微信可能判定为异常操作，<b>有封号风险</b>，请从小范围白名单开始</p>
            <p>3. 建议先用<b>演练模式</b>跑一天，确认回复质量再开启真实发送</p>
          </div>
        </div>

        {/* 开关 */}
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
          {running ? (
            <button
              onClick={stop}
              className="flex items-center gap-2 rounded-lg border border-[#f85149]/50 px-4 py-2 text-sm font-bold text-[#f85149] hover:bg-[#f85149]/10"
            >
              <Square className="h-4 w-4" /> 停止自动回复
            </button>
          ) : (
            <button
              onClick={start}
              disabled={busy || cfg.whitelist.length === 0}
              className="flex items-center gap-2 rounded-lg bg-[#3fb950] px-4 py-2 text-sm font-bold text-[#0a0c10] disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              启动自动回复
            </button>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#e6edf3]">
            <input
              type="checkbox"
              checked={cfg.dryRun}
              onChange={(e) => save({ dryRun: e.target.checked })}
              className="accent-[#3fb950]"
            />
            <span className={cfg.dryRun ? "text-[#d29922]" : "text-[#f85149]"}>
              {cfg.dryRun ? "演练模式（只生成不发送）" : "⚠️ 真实发送模式"}
            </span>
          </label>

          {cfg.whitelist.length === 0 && (
            <span className="text-xs text-[#d29922]">← 先在下面添加白名单联系人</span>
          )}
        </div>

        {/* 白名单 */}
        <div className="mb-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="text-xs font-bold text-[#8b949e]">白名单（只回复这些人）</span>
            <span className="text-xs text-[#6e7681]">{cfg.whitelist.length} 个</span>
            <button
              onClick={loadChats}
              className="ml-auto rounded-lg border border-[#30363d] px-2.5 py-1 text-xs text-[#8b949e] hover:border-[#3fb950] hover:text-[#3fb950]"
            >
              从会话列表里选
            </button>
          </div>

          <div className="mb-2 flex gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addName(newName)}
              placeholder="输入微信联系人昵称，回车添加"
              className="flex-1 rounded-lg border border-[#30363d] bg-[#010409] px-3 py-1.5 text-sm text-[#e6edf3] outline-none focus:border-[#3fb950]"
            />
            <button
              onClick={() => addName(newName)}
              className="flex items-center gap-1 rounded-lg border border-[#30363d] px-3 py-1.5 text-xs text-[#8b949e] hover:border-[#3fb950]"
            >
              <Plus className="h-3.5 w-3.5" /> 添加
            </button>
          </div>

          {showChats && chats.length > 0 && (
            <div className="mb-2 max-h-40 overflow-y-auto rounded-lg border border-[#21262d] bg-[#010409] p-2">
              {chats.map((c) => (
                <button
                  key={c.name}
                  onClick={() => addName(c.name)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs text-[#8b949e] hover:bg-[#161b22]"
                >
                  <span className="flex-1 truncate">{c.name}</span>
                  {c.unread && <span className="text-[#f85149]">{c.unread}</span>}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {cfg.whitelist.length === 0 && (
              <span className="text-xs text-[#6e7681]">还没有联系人，自动回复不会做任何事</span>
            )}
            {cfg.whitelist.map((w) => (
              <span
                key={w}
                className="inline-flex items-center gap-1 rounded-full bg-[#161b22] px-2.5 py-1 text-xs text-[#e6edf3]"
              >
                {w}
                <button onClick={() => removeName(w)} className="text-[#6e7681] hover:text-[#f85149]">
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        </div>

        {/* 参数 */}
        <div className="mb-4 rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
          <div className="mb-3 flex items-center gap-2 text-xs font-bold text-[#8b949e]">
            <Settings2 className="h-3.5 w-3.5" /> 运行参数
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Num label="检查间隔(秒)" value={cfg.intervalSecs} min={30} max={600}
              onChange={(v) => save({ intervalSecs: v })} hint="最小 30" />
            <Num label="每日上限(条)" value={cfg.dailyLimit} min={1} max={100}
              onChange={(v) => save({ dailyLimit: v })} hint="防封建议 ≤30" />
            <Num label="延迟下限(秒)" value={cfg.delayMinSecs} min={1} max={120}
              onChange={(v) => save({ delayMinSecs: v })} hint="模拟真人" />
            <Num label="延迟上限(秒)" value={cfg.delayMaxSecs} min={1} max={180}
              onChange={(v) => save({ delayMaxSecs: v })} hint="随机区间" />
          </div>
        </div>

        {/* 日志 */}
        <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="text-xs font-bold text-[#8b949e]">运行日志</span>
            <span className="text-xs text-[#6e7681]">{logs.length} 条</span>
          </div>
          {logs.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#6e7681]">还没有日志，启动后这里会显示每一次动作</p>
          ) : (
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {logs.map((l, i) => {
                const st = ACTION_STYLE[l.action] ?? { color: "#8b949e", label: l.action };
                return (
                  <div key={i} className="flex items-start gap-2 rounded px-1 py-0.5 text-xs hover:bg-[#161b22]">
                    <span className="shrink-0 text-[#6e7681]">{l.at}</span>
                    <span className="shrink-0 rounded px-1.5" style={{ background: `${st.color}22`, color: st.color }}>
                      {st.label}
                    </span>
                    <span className="shrink-0 text-[#e6edf3]">{l.chat}</span>
                    <span className="text-[#8b949e]">{l.detail}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 说明 */}
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2.5">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6e7681]" />
          <p className="text-xs leading-relaxed text-[#6e7681]">
            工作方式：每 {cfg.intervalSecs} 秒检查一次会话列表 → 发现白名单联系人有未读 → 等 {cfg.delayMinSecs}-{cfg.delayMaxSecs} 秒 →
            打开会话 → 校验内容匹配 → 生成回复 → 发送。回复质量取决于「知识库」，去「知识库」页补充你的资料。
          </p>
        </div>
      </div>
        </div>
      </div>
    </div>
  );
}

function Num({
  label, value, min, max, hint, onChange,
}: { label: string; value: number; min: number; max: number; hint: string; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-[#6e7681]">{label}</label>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
        className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-2 py-1.5 text-sm text-[#e6edf3] outline-none focus:border-[#3fb950]"
      />
      <span className="text-xs text-[#6e7681]">{hint}</span>
    </div>
  );
}
