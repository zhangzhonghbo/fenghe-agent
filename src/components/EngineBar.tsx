import { useEffect, useState } from "react";

export type EngineMode = "web" | "byok" | "ollama";

const LS_KEY = "fh-engine";
const EVT = "fh-engine-changed";

export function getEngine(): EngineMode {
  const v = localStorage.getItem(LS_KEY);
  return v === "byok" || v === "ollama" ? v : "web";
}

export function setEngine(mode: EngineMode) {
  localStorage.setItem(LS_KEY, mode);
  window.dispatchEvent(new CustomEvent(EVT, { detail: mode }));
}

export function currentWebProvider(): string {
  // 一次性迁移：v1.0.1 起默认平台改为元宝
  if (!localStorage.getItem("fh-provider-migrated")) {
    localStorage.setItem("fh-provider-migrated", "1");
    const cur = localStorage.getItem("fh-web-provider");
    if (!cur || cur === "deepseek") {
      localStorage.setItem("fh-web-provider", "yuanbao");
      return "yuanbao";
    }
  }
  return localStorage.getItem("fh-web-provider") || "yuanbao";
}

export function setWebProvider(p: string) {
  localStorage.setItem("fh-web-provider", p);
}

const OPTIONS: { id: EngineMode; label: string }[] = [
  { id: "web", label: "网页免 Token 中转" },
  { id: "byok", label: "专用 API" },
  { id: "ollama", label: "本地 Ollama" },
];

const PROVIDERS = [
  { id: "deepseek", label: "DeepSeek" },
  { id: "doubao", label: "豆包" },
  { id: "qianwen", label: "千问" },
  { id: "yuanbao", label: "腾讯元宝" },
];

/** 推理引擎分段选择器：网页中转 / 专用 API / 本地 Ollama */
import { EngineConnDot } from "./Connection";

export function EngineBar({ compact }: { compact?: boolean }) {
  const [mode, setModeState] = useState<EngineMode>(getEngine);
  const [prov, setProv] = useState(currentWebProvider);

  useEffect(() => {
    const on = (e: Event) => setModeState((e as CustomEvent).detail as EngineMode);
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);

  return (
    <div className="engine-bar" style={compact ? { padding: "7px 10px", marginBottom: 8 } : undefined}>
      <span style={{ fontWeight: 650, color: "var(--text-dim)", fontSize: 12 }}>推理引擎：</span>
      <div className="seg">
        {OPTIONS.map((o) => (
          <button key={o.id} className={mode === o.id ? "active" : ""} onClick={() => setEngine(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
      {mode === "web" && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--muted)" }}>
          平台
          <select
            className="input"
            style={{ height: 26, padding: "0 6px", fontSize: 12, width: "auto" }}
            value={prov}
            onChange={(e) => {
              setProv(e.target.value);
              setWebProvider(e.target.value);
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </span>
      )}
      {mode === "web" && <EngineConnDot provider={prov} />}
      {mode === "web" && (
        <span style={{ fontSize: 12, color: "var(--accent)", fontWeight: 600 }}>复用已登录网页 · 零 API 费用</span>
      )}
    </div>
  );
}

/** 把当前引擎转成 runAgentTurn 的请求字段 */
export function engineRequestFields(): { llmMode: "web" | "byok" | "ollama"; webProviders: string[] } {
  const mode = getEngine();
  return { llmMode: mode, webProviders: mode === "web" ? [currentWebProvider()] : [] };
}

export default EngineBar;
