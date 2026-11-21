import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";

export type ConnState = "ok" | "warn" | "fail";

export interface CcData {
  extensionConnected: boolean;
  extensionAlive: boolean;
  extensionVersion: string;
  pingAgeSecs: number | null;
  providers: { id: string; name: string; url: string; tabCount: number; ready: boolean; loggedIn: boolean | null; state: string }[];
}

/** 拉取连接中心状态 */
export function useConnection() {
  const [cc, setCc] = useState<CcData | null>(null);
  const load = () => api.connectionCenter().then(setCc).catch(() => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    let off: (() => void) | undefined;
    onEvent("relay-status", () => setTimeout(load, 1500)).then((u) => (off = u));
    return () => {
      clearInterval(t);
      off?.();
    };
  }, []);
  return { cc, refresh: load };
}

/** 状态红点（ok绿 / warn橙 / fail红） */
export function StateDot({ state, pulse }: { state: ConnState; pulse?: boolean }) {
  const color = state === "ok" ? "var(--ok, #22a06b)" : state === "warn" ? "#e6a23c" : "var(--danger, #e5484d)";
  return (
    <span
      className={pulse ? "conn-dot pulse" : "conn-dot"}
      style={{ background: color, display: "inline-block", width: 8, height: 8, borderRadius: 999 }}
    />
  );
}

/** 连接中心浮层：状态总览 + 一键自愈（EngineBar / 任务台共享） */
export function ConnectionPanel({ onClose }: { onClose: () => void }) {
  const { cc, refresh } = useConnection();
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function openPlatform(id: string) {
    try {
      await api.openAiTabs([id]);
      setTimeout(refresh, 4000);
    } catch {
      /* 扩展未连 */
    }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="card-title" style={{ marginBottom: 10 }}>
          🚦 连接状态
        </div>
        {!cc ? (
          <div className="page-sub">读取中…</div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
              <span>
                <StateDot state="ok" /> 本地中继 运行中
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <StateDot state={cc.extensionAlive ? "ok" : "fail"} pulse={!cc.extensionAlive} />
                浏览器扩展 {cc.extensionAlive ? `已连接${cc.extensionVersion ? ` · v${cc.extensionVersion}` : ""}` : "未连接"}
              </span>
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {cc.providers.map((p) => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", border: "1px solid var(--line)", borderRadius: 10, fontSize: 12.5 }}>
                  <StateDot state={p.state as ConnState} pulse={p.state === "fail"} />
                  <b style={{ minWidth: 70 }}>{p.name}</b>
                  <span style={{ color: "var(--muted)", flex: 1 }}>
                    {p.state === "ok" ? "就绪 · 已登录" : p.state === "warn" ? "有网页 · 登录态存疑" : "无网页"}
                  </span>
                  {p.state !== "ok" && (
                    <button className="btn primary sm" style={{ height: 24, fontSize: 11 }} onClick={() => openPlatform(p.id)}>
                      打开网页
                    </button>
                  )}
                </div>
              ))}
            </div>
            {!cc.extensionAlive && (
              <div className="page-sub">
                扩展未连接的自愈步骤：① 打开浏览器 ② 地址栏拼图图标确认「风合智能体」扩展已启用 ③ 若刚更新应用，在扩展管理页点「刷新」
              </div>
            )}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
          <button className="btn ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/** 引擎栏连接红点：当前选中平台的状态；点击弹连接浮层 */
export function EngineConnDot({ provider }: { provider: string }) {
  const [open, setOpen] = useState(false);
  const { cc } = useConnection();
  const p = cc?.providers.find((x) => x.id === provider);
  const state: ConnState = !cc || !cc.extensionAlive ? "fail" : (p?.state as ConnState) || "fail";
  return (
    <>
      <button
        className="engine-conn-dot"
        title="连接状态（点击查看详情与自愈）"
        onClick={() => setOpen(true)}
        style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "transparent", border: "none", cursor: "pointer", padding: "0 2px" }}
      >
        <StateDot state={state} pulse={state !== "ok"} />
      </button>
      {open && <ConnectionPanel onClose={() => setOpen(false)} />}
    </>
  );
}
