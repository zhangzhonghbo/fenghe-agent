import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Cable,
  CheckCircle2,
  Chrome,
  ExternalLink,
  Info,
  RefreshCw,
  Send,
  Sliders,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api } from "../lib/api";
import { Field, useToast } from "../components/UI";
import type { ChromeEnv, ExtensionStatus, RelayRateLimit } from "../lib/types";
// 防封档位预设
const RATE_PRESETS: { key: string; label: string; cfg: RelayRateLimit }[] = [
  { key: "safe", label: "🛡️ 稳健防封（默认）", cfg: { minIntervalMs: 8000, maxRpm: 6, jitterMinMs: 800, jitterMaxMs: 2500 } },
  { key: "balance", label: "⚖️ 均衡模式", cfg: { minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 } },
  { key: "turbo", label: "⚡ 火力全开", cfg: { minIntervalMs: 1500, maxRpm: 25, jitterMinMs: 100, jitterMaxMs: 300 } },
];
function ratePresetKey(r: RelayRateLimit, key: string): boolean {
  const hit = RATE_PRESETS.find((p) => p.cfg.minIntervalMs === r.minIntervalMs && p.cfg.maxRpm === r.maxRpm && p.cfg.jitterMinMs === r.jitterMinMs && p.cfg.jitterMaxMs === r.jitterMaxMs);
  return key ? hit?.key === key : !hit;
}


export default function Relay() {
  const toast = useToast();
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [chrome, setChrome] = useState<ChromeEnv | null>(null);
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState("");
  const [newChat, setNewChat] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rate, setRate] = useState({ minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 });

  async function refresh() {
    try {
      const st = await api.extensionStatus();
      setStatus(st);
      setRate(st.rateLimit);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    refresh();
    api.checkChromeEnvironment().then(setChrome).catch(() => {});
    const t = window.setInterval(refresh, 4000);
    return () => window.clearInterval(t);
  }, []);

  async function dispatch() {
    if (!prompt.trim()) {
      toast("error", "请填写要发送的内容");
      return;
    }
    if (!target) {
      toast("error", "请选择目标平台");
      return;
    }
    setBusy(true);
    try {
      const rid = await api.dispatchPrompt(prompt.trim(), [{ provider: target }], newChat);
      toast("ok", `已派发到 ${target}（请求 ${rid.slice(0, 10)}…）`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveRate() {
    try {
      const saved = await api.setRateLimit(rate);
      setRate(saved);
      toast("ok", "限流配置已更新");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">网页中继</div>
          <div className="page-desc">复用你已登录的 AI 网页（DeepSeek / 豆包 / 千问 / 元宝），零 API 费用实时对话</div>
        </div>
        <div className="spacer" />
        <button className="btn ghost sm" onClick={refresh}>
          <RefreshCw />
          刷新状态
        </button>
      </div>

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-title">
            {status?.connected ? <Wifi /> : <WifiOff />}
            连接状态
          </div>
          <div className="row" style={{ marginBottom: 12 }}>
            <span className={`badge ${status?.connected ? "ok" : "danger"}`}>
              <span className={`dot ${status?.connected ? "on" : "off"}`} />
              {status?.connected ? "浏览器扩展已连接" : "浏览器扩展未连接"}
            </span>
            <span className="badge">端口 19836</span>
            {status?.extensionVersion && <span className="badge">扩展 v{status.extensionVersion}</span>}
          </div>
          <table className="table">
            <tbody>
              <tr>
                <td>中继地址</td>
                <td className="mono">{status?.wsUrl ?? "ws://127.0.0.1:19836"}</td>
              </tr>
              <tr>
                <td>已识别标签页</td>
                <td className="mono">{status?.tabs.length ?? 0}</td>
              </tr>
              <tr>
                <td>就绪标签页</td>
                <td className="mono">{status?.tabs.filter((t) => t.ready).length ?? 0}</td>
              </tr>
              <tr>
                <td>最近握手</td>
                <td className="mono">{status?.lastHelloAt ?? "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-title">
            <Chrome />
            浏览器环境
          </div>
          {!chrome && <div className="card-sub">检测中…</div>}
          {chrome && (
            <>
              <table className="table">
                <tbody>
                  <tr>
                    <td>Chrome 系浏览器</td>
                    <td>
                      {chrome.chromeInstalled ? <span className="badge ok">已安装</span> : <span className="badge danger">未安装</span>}
                    </td>
                  </tr>
                  <tr>
                    <td>扩展目录</td>
                    <td className="mono" style={{ maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {chrome.extensionBundlePath}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div style={{ fontSize: 12, color: "var(--muted)", margin: "12px 0", lineHeight: 1.7 }}>{chrome.hint}</div>
              <div className="row wrap">
                <button className="btn ghost sm" onClick={() => api.revealExtensionFolder().then(() => toast("ok", "已在 Finder 中打开扩展目录")).catch((e) => toast("error", String(e)))}>
                  打开扩展目录
                </button>
                {chrome.chromeInstalled && (
                  <button className="btn primary sm" onClick={() => api.launchChromeWithExtension().then((m) => toast("ok", m)).catch((e) => toast("error", String(e)))}>
                    <ExternalLink size={13} />
                    启动浏览器并加载扩展
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-title">
            <Send />
            通过网页中继提问
          </div>
          <Field label="目标平台">
            <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">选择平台</option>
              {(status?.providers ?? []).map((p) => {
                const tab = status?.tabs.find((t) => t.provider === p.id);
                return (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {tab ? (tab.ready ? "（标签页就绪）" : "（标签页未就绪）") : "（未打开）"}
                  </option>
                );
              })}
            </select>
          </Field>
          <Field label="内容">
            <textarea className="textarea" placeholder="要发送到网页对话框的内容…" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </Field>
          <div className="row">
            <label className="row" style={{ gap: 6, fontSize: 12, color: "var(--muted)" }}>
              <input type="checkbox" checked={newChat} onChange={(e) => setNewChat(e.target.checked)} />
              发送前新建对话
            </label>
            <div className="spacer" />
            <button className="btn ghost sm" onClick={() => api.openAiTabs((status?.providers ?? []).map((p) => p.id)).then(() => toast("ok", "已请求扩展打开平台标签页")).catch((e) => toast("error", String(e)))}>
              打开平台标签页
            </button>
            <button className="btn primary sm" onClick={dispatch} disabled={busy}>
              {busy ? <span className="spinner" /> : <Send size={13} />}
              派发
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <Sliders />
            🛡️ 网页中继防封号频率限制
          </div>
          <div className="card-sub" style={{ marginBottom: 12 }}>
            对同一 AI 网页平台（DeepSeek / 豆包 / 千问 / 元宝）实行独立排队冷却与拟人随机延迟，保存时同步到中继服务端与 Chrome 扩展
          </div>
          <div className="row wrap" style={{ gap: 6, marginBottom: 12 }}>
            {RATE_PRESETS.map((ps) => (
              <button
                key={ps.key}
                className={`btn ${ratePresetKey(rate, ps.key) ? "primary" : "ghost"} sm`}
                style={{ height: 28 }}
                onClick={() => {
                  setRate({ ...ps.cfg });
                  api.setRateLimit(ps.cfg).then(() => toast("ok", `已切换：${ps.label}`)).catch((e) => toast("error", String(e)));
                }}
              >
                {ps.label}
              </button>
            ))}
            <span className="badge">{ratePresetKey(rate, "") ? "🔧 自定义" : ""}</span>
          </div>
          <div className="grid c2">
            <Field label="最小间隔（毫秒）">
              <input className="input" type="number" value={rate.minIntervalMs} onChange={(e) => setRate({ ...rate, minIntervalMs: Number(e.target.value) })} />
            </Field>
            <Field label="每分钟上限">
              <input className="input" type="number" value={rate.maxRpm} onChange={(e) => setRate({ ...rate, maxRpm: Number(e.target.value) })} />
            </Field>
            <Field label="抖动下限（毫秒）">
              <input className="input" type="number" value={rate.jitterMinMs} onChange={(e) => setRate({ ...rate, jitterMinMs: Number(e.target.value) })} />
            </Field>
            <Field label="抖动上限（毫秒）">
              <input className="input" type="number" value={rate.jitterMaxMs} onChange={(e) => setRate({ ...rate, jitterMaxMs: Number(e.target.value) })} />
            </Field>
          </div>
          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            <button className="btn ghost sm" onClick={saveRate}>
              保存限流配置
            </button>
            <button
              className="btn ghost sm"
              onClick={() => {
                const def = RATE_PRESETS[0].cfg;
                setRate({ ...def });
                api.setRateLimit(def).then(() => toast("ok", "已恢复默认（稳健防封）")).catch((e) => toast("error", String(e)));
              }}
            >
              恢复默认
            </button>
          </div>

          <div className="row wrap" style={{ marginTop: 14, gap: 6 }}>
            {(status?.rateStatuses ?? []).length === 0 && <span className="card-sub">暂无平台限流状态</span>}
            {(status?.rateStatuses ?? []).map((r) => (
              <span className="badge" key={r.provider}>
                {r.provider}: {r.recentCount}/{r.maxRpm}
                {r.queueLength > 0 && ` · 排队${r.queueLength}`}
                {r.cooldownMs > 0 && ` · 冷却${(r.cooldownMs / 1000).toFixed(1)}s`}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <Cable />
          已识别标签页（{status?.tabs.length ?? 0}）
        </div>
        {(status?.tabs ?? []).length === 0 && (
          <div className="card-sub">
            尚未识别到平台标签页。请在 Chrome 中打开 https://chat.deepseek.com 等站点，并确认已登录。
          </div>
        )}
        <div className="list">
          {(status?.tabs ?? []).map((t) => (
            <div className="list-row" key={t.tabId}>
              <div className="li-icon">{t.ready ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}</div>
              <div className="li-main">
                <div className="li-title">
                  {t.title || t.provider}
                  <span className="badge accent">{t.provider}</span>
                  <span className={`badge ${t.ready ? "ok" : "warn"}`}>{t.ready ? "就绪" : "加载中/待登录"}</span>
                  {t.active && <span className="badge">当前标签</span>}
                </div>
                <div className="li-sub">{t.url}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <Info />
          使用说明
        </div>
        <div style={{ fontSize: 12.6, color: "var(--text-dim)", lineHeight: 1.85 }}>
          1. 点击「启动浏览器并加载扩展」，或在 Chrome 打开 <code className="mono">chrome://extensions</code>，开启开发者模式后「加载已解压的扩展程序」选择扩展目录。
          <br />
          2. 在浏览器中登录 DeepSeek / 豆包 / 千问 / 元宝任一平台，保持标签页打开。
          <br />
          3. 回到本页面，状态变为「已连接」后即可派发提问。
          <br />
          4. 中继完全在本机进行：网页 Cookie 与登录态不会离开浏览器，本应用只接收回复文本。
        </div>
      </div>
    </div>
  );
}
