import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  RefreshCw,
  Upload,
  KeyRound,
  Link2,
  Loader2,
  Save,
  Server,
  Shield,
  Trash2,
  Wifi,
  UserRound,
  KeySquare,
  BadgeCheck,
  Sparkles,
} from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Field, useToast } from "../components/UI";
import type { ConnectionTest, RemoteLinkStatus, Settings as SettingsType } from "../lib/types";

type Tab = "model" | "server" | "agent" | "data" | "account";

function rateLabel(r?: { minIntervalMs: number; maxRpm: number; jitterMinMs: number; jitterMaxMs: number }): string {
  if (!r) return "均衡模式";
  if (r.minIntervalMs >= 8000 && r.maxRpm <= 6) return "🛡️ 稳健防封";
  if (r.minIntervalMs <= 1500) return "⚡ 火力全开";
  if (r.minIntervalMs === 4000 && r.maxRpm === 12) return "⚖️ 均衡模式";
  return "🔧 自定义";
}

export default function Settings({ liteMode = false }: { liteMode?: boolean } = {}) {
  const { settings, saveSettings, paths, refreshPaths } = useApp();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("model");
  useEffect(() => {
    if (liteMode && tab !== "model" && tab !== "account") setTab("model");
  }, [liteMode, tab]);
  const [form, setForm] = useState<SettingsType | null>(settings);
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [remote, setRemote] = useState<RemoteLinkStatus | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  // 本地模型检测
  const [localModel, setLocalModel] = useState<{
    mlxLmInstalled: boolean; models: string[]; serverRunning: boolean; serverModels: string[];
    ollamaInstalled: boolean; diskFreeGb: number; diskEnough: boolean; ready: boolean;
    nextSteps: string[]; recommended: { model: string; sizeGb: number; ramGb: number; note: string };
    modelsDir: string; mlxEnvPath: string;
  } | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{ ok: boolean; models: string[]; error?: string; url: string } | null>(null);

  const loadLocalModel = () => {
    api.localModelStatus().then(setLocalModel).catch(() => setLocalModel(null));
  };

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    if (tab === "model") loadLocalModel();
  }, [tab]);

  useEffect(() => {
    api.remoteStatus().then(setRemote).catch(() => {});
  }, []);

  if (!form) return <div className="page"><span className="spinner" /></div>;

  const llm = form.llm;

  const set = (patch: Partial<SettingsType>) => setForm({ ...form, ...patch });
  const setLlm = (patch: Partial<SettingsType["llm"]>) => setForm({ ...form, llm: { ...llm, ...patch } });

  async function save() {
    if (!form) return;
    try {
      await saveSettings(form);
      toast("ok", "设置已保存");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function doTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testLlm());
    } catch (e) {
      setTest({ ok: false, latencyMs: 0, message: e instanceof Error ? e.message : String(e), model: "" });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">设置</div>
          <div className="page-desc">模型接入、服务端、智能体行为与本地数据</div>
        </div>
        <div className="spacer" />
        <button className="btn primary sm" onClick={save}>
          <Save size={14} />
          保存设置
        </button>
      </div>

      {/* 一键体检：客户遇到问题先看这里 */}
      <HealthCheck onGo={(tab) => setTab(tab as Tab)} />

      <div className="settings-grid">
        <div className="settings-nav">
          {(liteMode
            ? [
                { k: "model" as Tab, label: "模型", icon: <KeyRound /> },
                { k: "account" as Tab, label: "账号与授权", icon: <UserRound /> },
              ]
            : [
                { k: "account" as Tab, label: "账号与授权", icon: <UserRound /> },
                { k: "server" as Tab, label: "服务端", icon: <Server /> },
                { k: "agent" as Tab, label: "智能体行为", icon: <Shield /> },
                { k: "data" as Tab, label: "数据与工作区", icon: <Trash2 /> },
              ]
          ).map((it) => (
            <button key={it.k} className={tab === it.k ? "active" : ""} onClick={() => setTab(it.k)}>
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>

        <div>
          {tab === "account" && <AccountTab />}

          {tab === "model" && (
            <>
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-title">
                  <KeyRound />
                  接入方式
                </div>
                <div className="tabs" style={{ marginBottom: 16 }}>
                  <button className={`tab ${llm.mode === "byok" ? "active" : ""}`} onClick={() => setLlm({ mode: "byok" })}>
                    BYOK（自带密钥）
                  </button>
                  <button className={`tab ${llm.mode === "ollama" ? "active" : ""}`} onClick={() => setLlm({ mode: "ollama" })}>
                    本地 Ollama
                  </button>
                </div>
                <Field label="网页中继默认平台" hint="工作台推理引擎选「网页免 Token 中转」时，用这家已登录平台回答">
                  <select className="input" value={llm.webProvider || "yuanbao"} onChange={(e) => setLlm({ webProvider: e.target.value })}>
                    <option value="deepseek">DeepSeek</option>
                    <option value="doubao">豆包</option>
                    <option value="qianwen">千问</option>
                    <option value="yuanbao">腾讯元宝</option>
                  </select>
                </Field>
                <div
                  className="card"
                  style={{ padding: "10px 12px", cursor: "pointer", borderColor: "var(--accent)" }}
                  title="点击前往网页中继页调整"
                  onClick={() => {
                    window.location.hash = "#/relay";
                    window.dispatchEvent(new CustomEvent("fh-relay-scroll-rate"));
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 650, marginBottom: 3 }}>
                    🛡️ 网页中继防封号频率限制 —— {rateLabel(settings?.relay)}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    同平台最小间隔 {(settings?.relay?.minIntervalMs ?? 4000)}ms · 每分钟上限 {settings?.relay?.maxRpm ?? 12} 次 · 抖动 {settings?.relay?.jitterMinMs ?? 300}~{settings?.relay?.jitterMaxMs ?? 800}ms。点击去调整 →
                  </div>
                </div>

                {llm.mode === "byok" ? (
                  <>
                    <div className="grid c2">
                      <Field label="接口地址（OpenAI 兼容）" hint="例如 https://api.deepseek.com/v1">
                        <input className="input" value={llm.byokEndpoint} onChange={(e) => setLlm({ byokEndpoint: e.target.value })} />
                      </Field>
                      <Field label="模型名称">
                        <input className="input" value={llm.byokModel} onChange={(e) => setLlm({ byokModel: e.target.value })} placeholder="deepseek-chat" />
                      </Field>
                    </div>
                    <Field label="API Key" hint="仅保存在本机 ~/Library/Application Support/com.fenghe.desktop/settings.json，不会上传">
                      <input
                        className="input"
                        type="password"
                        value={llm.byokApiKey}
                        onChange={(e) => setLlm({ byokApiKey: e.target.value })}
                        placeholder="sk-…"
                      />
                    </Field>
                    <div className="grid c3">
                      <Field label="DeepSeek Key（可选）">
                        <input className="input" type="password" value={llm.deepseekApiKey} onChange={(e) => setLlm({ deepseekApiKey: e.target.value })} />
                      </Field>
                      <Field label="小米 MiMo Key（可选）">
                        <input className="input" type="password" value={llm.mimoApiKey} onChange={(e) => setLlm({ mimoApiKey: e.target.value })} />
                      </Field>
                      <Field label="豆包 Key（可选）">
                        <input className="input" type="password" value={llm.doubaoApiKey} onChange={(e) => setLlm({ doubaoApiKey: e.target.value })} />
                      </Field>
                    </div>
                  </>
                ) : (
                  <div className="grid c2">
                    <Field label="Ollama 地址">
                      <input className="input" value={llm.ollamaEndpoint} onChange={(e) => setLlm({ ollamaEndpoint: e.target.value })} />
                    </Field>
                    <Field label="本地模型">
                      <input className="input" value={llm.ollamaModel} onChange={(e) => setLlm({ ollamaModel: e.target.value })} placeholder="qwen2.5:14b" />
                    </Field>
                  </div>
                )}

                {/* ===== 本地模型（可选备用）===== */}
                <div className="card" style={{ marginTop: 14, background: "var(--panel-2, #0d1117)" }}>
                  <div className="card-title" style={{ marginBottom: 8 }}>
                    🖥️ 本地模型（可选·离线备用）
                    {localModel && (
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 11.5,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: localModel.ready ? "rgba(63,185,80,.15)" : "rgba(139,148,158,.15)",
                          color: localModel.ready ? "#3fb950" : "#8b949e",
                        }}
                      >
                        {localModel.ready ? "已就绪" : "未安装"}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10, lineHeight: 1.7 }}>
                    用你自己电脑上的模型回答，数据不出本机、不花调用费。适合隐私敏感或断网场景；
                    但小模型（3B）质量不如云端，建议只用于简单问答。
                  </div>

                  {localModel && (
                    <>
                      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12, marginBottom: 10 }}>
                        <span>磁盘余量：<b style={{ color: localModel.diskEnough ? "#3fb950" : "#f85149" }}>{localModel.diskFreeGb} GB</b></span>
                        <span>推理框架：<b style={{ color: localModel.mlxLmInstalled ? "#3fb950" : "#f85149" }}>{localModel.mlxLmInstalled ? "已装" : "未装"}</b></span>
                        <span>本地模型：<b style={{ color: localModel.models.length ? "#3fb950" : "#f85149" }}>{localModel.models.length ? `${localModel.models.length} 个` : "无"}</b></span>
                        <span>本地服务：<b style={{ color: localModel.serverRunning ? "#3fb950" : "#8b949e" }}>{localModel.serverRunning ? "运行中" : "未启动"}</b></span>
                      </div>

                      {localModel.models.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 8 }}>
                          已下载：{localModel.models.join("、")}
                        </div>
                      )}

                      {localModel.nextSteps.length > 0 && (
                        <div style={{ fontSize: 11.5, lineHeight: 1.9, color: "var(--muted)", marginBottom: 10, whiteSpace: "pre-wrap" }}>
                          {localModel.nextSteps.join("\n")}
                        </div>
                      )}

                      {!localModel.diskEnough && (
                        <div style={{ fontSize: 11.5, color: "#d29922", marginBottom: 8 }}>
                          ⚠️ 磁盘不足：本地模型需至少 4GB 余量。当前仅 {localModel.diskFreeGb} GB，请先清理。
                          推荐模型 {localModel.recommended.model}（{localModel.recommended.sizeGb}GB，需 {localModel.recommended.ramGb}GB 内存）。
                        </div>
                      )}

                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="btn" onClick={loadLocalModel}>重新检测</button>
                        <button
                          className="btn"
                          disabled={probing}
                          onClick={async () => {
                            setProbing(true);
                            try {
                              const r = await api.localModelProbe(llm.byokEndpoint || "http://127.0.0.1:8080");
                              setProbeResult(r);
                            } catch (e) {
                              setProbeResult({ ok: false, models: [], url: "", error: String(e) });
                            } finally {
                              setProbing(false);
                            }
                          }}
                        >
                          {probing ? "测试中…" : "测试当前接口地址"}
                        </button>
                        {localModel.recommended && (
                          <button
                            className="btn"
                            onClick={() => {
                              navigator.clipboard.writeText(
                                `${localModel.mlxEnvPath} -m pip install mlx-lm\nmlx_lm.server --model ${localModel.recommended.model} --port 8080`,
                              );
                              toast("ok", "安装命令已复制，粘贴到终端执行");
                            }}
                          >
                            复制安装命令
                          </button>
                        )}
                      </div>

                      {probeResult && (
                        <div style={{ marginTop: 8, fontSize: 11.5, color: probeResult.ok ? "#3fb950" : "#f85149" }}>
                          {probeResult.ok
                            ? `✅ 连通 ${probeResult.url}，可用模型：${probeResult.models.join("、") || "(未返回模型名)"}`
                            : `❌ ${probeResult.error ?? "连接失败"}`}
                        </div>
                      )}

                      <div style={{ marginTop: 10, fontSize: 11.5, color: "var(--muted)", lineHeight: 1.8 }}>
                        用法：本地服务起来后，在上面「接入方式」选 <b>BYOK</b>，接口地址填
                        <code style={{ background: "#161b22", padding: "1px 6px", borderRadius: 4, margin: "0 4px" }}>http://127.0.0.1:8080/v1</code>
                        模型名填本地模型名即可。想切回云端，把地址改回去就行。
                      </div>
                    </>
                  )}
                </div>

                <Field label={`温度 · ${llm.temperature.toFixed(2)}`} hint="越低越严谨，越高越发散">
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={llm.temperature}
                    onChange={(e) => setLlm({ temperature: Number(e.target.value) })}
                    style={{ width: "100%" }}
                  />
                </Field>

                <div className="row">
                  <button className="btn ghost" onClick={doTest} disabled={testing}>
                    {testing ? <span className="spinner" /> : <Wifi size={14} />}
                    测试连接
                  </button>
                  {test && (
                    <span className={`badge ${test.ok ? "ok" : "danger"}`}>
                      {test.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                      {test.ok ? `${test.latencyMs}ms · ${test.message}` : test.message}
                    </span>
                  )}
                </div>
              </div>
              <div className="card">
                <div className="card-title">
                  <AlertTriangle />
                  安全提示
                </div>
                <div style={{ fontSize: 12.5, color: "var(--text-dim)", lineHeight: 1.8 }}>
                  密钥保存在本机设置文件中，任何云端请求都只从本机直连模型服务商。请勿在共享电脑上保存长期密钥，
                  建议使用有额度限制的子密钥。
                </div>
              </div>
            </>
          )}

          {tab === "server" && (
            <>
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-title">
                  <Server />
                  服务端地址
                </div>
                <Field
                  label="自建服务端 Base URL"
                  hint="用于账号登录、订阅下单与远程接入。留空则只能使用本地模式。"
                >
                  <input
                    className="input"
                    value={form.serverBaseUrl}
                    onChange={(e) => set({ serverBaseUrl: e.target.value })}
                    placeholder="https://api.example.com"
                  />
                </Field>
                <div className="row">
                  <button className="btn ghost sm" onClick={() => set({ serverBaseUrl: "https://api.fenghe.ai" })}>
                    恢复默认
                  </button>
                  <button className="btn ghost sm" onClick={() => set({ serverBaseUrl: "" })}>
                    清空（仅本地模式）
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <Link2 />
                  远程接入
                </div>
                <div className="row" style={{ marginBottom: 12 }}>
                  <span className={`badge ${remote?.connected ? "ok" : remote?.bound ? "warn" : ""}`}>
                    {remote?.connected ? "已连接" : remote?.bound ? "已绑定未连接" : "未绑定"}
                  </span>
                  {remote?.boundAt && <span className="badge">绑定于 {remote.boundAt}</span>}
                </div>
                {remote?.lastError && <div className="card-sub" style={{ color: "var(--warn)", marginBottom: 10 }}>{remote.lastError}</div>}
                <div style={{ fontSize: 12.4, color: "var(--muted)", lineHeight: 1.7 }}>
                  远程接入允许你从手机或网页端向本机智能体下发指令。该能力需要你自己的服务端配合实现，
                  本应用只负责与本机工作区交互，指令执行仍在本地完成。
                </div>
                <div className="row" style={{ marginTop: 12 }}>
                  <button
                    className="btn ghost sm"
                    onClick={() =>
                      api.remoteConnect().then((s) => {
                        setRemote(s);
                        toast(s.lastError ? "info" : "ok", s.lastError || "已发起连接");
                      }).catch((e) => toast("error", String(e)))
                    }
                  >
                    尝试连接
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => api.remoteUnbind().then((s) => { setRemote(s); toast("ok", "已解除绑定"); }).catch((e) => toast("error", String(e)))}
                  >
                    解除绑定
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === "agent" && (
            <div className="card">
              <div className="card-title">
                <Shield />
                审批与安全
              </div>
              <div className="list-row" style={{ marginBottom: 10 }}>
                <div className="li-main">
                  <div className="li-title">自动批准低风险工具</div>
                  <div className="li-sub">读文件、列目录、生成文档等操作无需每次确认</div>
                </div>
                <input
                  type="checkbox"
                  checked={form.autoApproveLowRisk}
                  onChange={(e) => set({ autoApproveLowRisk: e.target.checked })}
                  style={{ width: 18, height: 18 }}
                />
              </div>
              <div style={{ fontSize: 12.4, color: "var(--muted)", lineHeight: 1.8 }}>
                无论是否开启，以下操作始终需要你手动确认或直接拒绝：删除文件、执行 shell 命令、修改远程仓库状态、
                提权、终止进程、格式化磁盘、命令注入模式。审批超时（5 分钟）会自动取消。
              </div>
              <div className="grid c2" style={{ marginTop: 16 }}>
                <Field label="界面语言">
                  <select className="select" value={form.language} onChange={(e) => set({ language: e.target.value })}>
                    <option value="zh-CN">简体中文</option>
                    <option value="en-US">English</option>
                  </select>
                </Field>
                <Field label="主题">
                  <select className="select" value={form.theme} onChange={(e) => set({ theme: e.target.value })}>
                    <option value="light">云白（默认）</option>
                  </select>
                </Field>
              </div>
            </div>
          )}

          {tab === "data" && (
            <>
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-title">
                  <Database />
                  备份与版本
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    className="btn primary sm"
                    disabled={backupBusy}
                    onClick={async () => {
                      setBackupBusy(true);
                      try {
                        const p = await api.backupExport();
                        toast("ok", `备份已导出：${p}`);
                      } catch (e) {
                        toast("error", e instanceof Error ? e.message : String(e));
                      } finally {
                        setBackupBusy(false);
                      }
                    }}
                  >
                    <Save />
                    一键备份全部数据
                  </button>
                  <button
                    className="btn ghost sm"
                    disabled={backupBusy}
                    onClick={async () => {
                      const el = document.createElement("input");
                      el.type = "file";
                      el.accept = ".json";
                      el.onchange = async () => {
                        const f = el.files?.[0];
                        if (!f) return;
                        const path = (f as File & { path?: string }).path;
                        if (!path) {
                          toast("error", "请选择文件后重试");
                          return;
                        }
                        setBackupBusy(true);
                        try {
                          const msg = await api.backupImport(path);
                          toast("ok", msg);
                        } catch (e) {
                          toast("error", e instanceof Error ? e.message : String(e));
                        } finally {
                          setBackupBusy(false);
                        }
                      };
                      el.click();
                    }}
                  >
                    <Upload />
                    从备份恢复
                  </button>
                  <button
                    className="btn ghost sm"
                    disabled={backupBusy}
                    onClick={async () => {
                      try {
                        const r = await api.updateCheck();
                        if (r.hasUpdate) {
                          toast("info", `发现新版本 v${r.latest}（当前 v${r.current}）${r.downloadUrl ? ` · ${r.downloadUrl}` : ""}`);
                        } else {
                          toast("ok", r.note || `已是最新版本 v${r.current}`);
                        }
                      } catch (e) {
                        toast("error", e instanceof Error ? e.message : String(e));
                      }
                    }}
                  >
                    <RefreshCw />
                    检查更新
                  </button>
                  <span className="page-sub">备份含：设置/任务/备忘/知识库/智能体/定时任务/流水线/对标账号/订阅</span>
                </div>
              </div>
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-title">
                  <Trash2 />
                  工作区
                </div>
                <Field label="工作区目录" hint="智能体读写文件、生成文档、创建项目都在此目录内">
                  <input className="input" value={form.workspaceDir} onChange={(e) => set({ workspaceDir: e.target.value })} />
                </Field>
                <div className="row wrap">
                  <button className="btn ghost sm" onClick={() => api.openWorkspacePath().catch(() => {})}>
                    在 Finder 中打开
                  </button>
                  <button className="btn ghost sm" onClick={() => { refreshPaths(); toast("ok", "路径信息已刷新"); }}>
                    刷新路径信息
                  </button>
                </div>
                {paths && (
                  <table className="table" style={{ marginTop: 14 }}>
                    <tbody>
                      <tr><td>应用数据目录</td><td className="mono">{paths.appDataDir}</td></tr>
                      <tr><td>工作区根目录</td><td className="mono">{paths.workspaceRoot}</td></tr>
                      <tr><td>输出目录</td><td className="mono">{paths.outputsDir}</td></tr>
                      <tr><td>项目目录</td><td className="mono">{paths.devProjectsDir}</td></tr>
                      <tr><td>技能目录</td><td className="mono">{paths.skillsDir}</td></tr>
                      <tr><td>日志目录</td><td className="mono">{paths.logsDir}</td></tr>
                    </tbody>
                  </table>
                )}
              </div>

              <div className="card">
                <div className="card-title">
                  <AlertTriangle />
                  数据说明
                </div>
                <div style={{ fontSize: 12.5, color: "var(--text-dim)", lineHeight: 1.85 }}>
                  对话历史保存在应用数据目录的 app_state.json；模型密钥保存在 settings.json；
                  工作区文件完全由你掌控。卸载应用不会删除工作区目录，可放心保留。
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {testing && (
        <div className="progress-line" style={{ marginTop: 16 }}>
          <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />
          正在测试模型连接…
        </div>
      )}
    </div>
  );
}

/** 账号与授权 tab：注册/登录/退出 + 试用/激活状态 + 隐藏发码入口（连点 5 次 logo） */
function AccountTab() {
  const toast = useToast();
  const [cur, setCur] = useState<{ phone: string } | null>(null);
  const [lic, setLic] = useState<{ activated: boolean; planId: string; expiry: string; trialDays: number; trialLeft: number; dailyLimit: number; turnsToday: number; turnsLeftToday: number } | null>(null);
  const [mode, setMode] = useState<"login" | "register">("register");
  const [phone, setPhone] = useState("");
  const [pwd, setPwd] = useState("");
  const [pwd2, setPwd2] = useState("");
  const [licKey, setLicKey] = useState("");
  const [taps, setTaps] = useState(0);
  const [keygenOpen, setKeygenOpen] = useState(false);
  const [adminSecret, setAdminSecret] = useState("");
  const [genKey, setGenKey] = useState("");
  const [rememberKey, setRememberKey] = useState(false);

  const load = () => {
    api.authCurrent().then(setCur).catch(() => {});
    api.licenseStatus().then(setLic).catch(() => {});
  };
  useEffect(load, []);
  // 恢复记住的管理密钥
  useEffect(() => {
    const saved = localStorage.getItem("fh-admin-key");
    if (saved) {
      setRememberKey(true);
      setAdminSecret(saved);
    }
  }, []);

  async function submit() {
    try {
      if (mode === "register") {
        if (pwd !== pwd2) {
          toast("error", "两次密码不一致");
          return;
        }
        await api.authRegister(phone, pwd);
        toast("ok", "注册成功，已自动登录");
      } else {
        await api.authLogin(phone, pwd);
        toast("ok", "登录成功");
      }
      setPwd("");
      setPwd2("");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const planNames: Record<string, string> = { trial: "体验版", month: "月度版", quarter: "季度版", year: "年度版" };

  return (
    <>
      {/* 账号卡 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-title">
          <UserRound />
          账号
        </div>
        {cur?.phone ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <BadgeCheck size={16} color="var(--ok)" />
            <span>
              已登录：<b>{cur.phone}</b>
            </span>
            <div style={{ flex: 1 }} />
            <button
              className="btn ghost sm"
              onClick={async () => {
                await api.authLogout().catch(() => {});
                setCur(null);
                toast("ok", "已退出登录");
              }}
            >
              退出登录
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10, maxWidth: 360 }}>
            <div className="seg">
              <button className={mode === "register" ? "active" : ""} onClick={() => setMode("register")}>
                注册
              </button>
              <button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>
                登录
              </button>
            </div>
            <input className="input" placeholder="手机号（11 位）" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))} />
            <input className="input" type="password" placeholder="密码（至少 6 位）" value={pwd} onChange={(e) => setPwd(e.target.value)} />
            {mode === "register" && <input className="input" type="password" placeholder="确认密码" value={pwd2} onChange={(e) => setPwd2(e.target.value)} />}
            <button className="btn primary sm" style={{ width: 120 }} onClick={submit}>
              {mode === "register" ? "注册并登录" : "登录"}
            </button>
            <div className="page-sub">本地账号：密码加密存储于本机，仅用于标识用户；将来接入服务端后可跨设备同步。</div>
          </div>
        )}
      </div>

      {/* 授权卡 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div
          className="card-title"
          style={{ cursor: "pointer", userSelect: "none" }}
          onClick={() => {
            const t = taps + 1;
            setTaps(t);
            if (t >= 3) {
              setKeygenOpen(true);
              toast("ok", "发码模式已开启");
            } else {
              toast("info", `再点 ${3 - t} 次开启发码模式`);
            }
          }}
          title="风合智能体平台"
        >
          <Sparkles />
          授权状态
          <div style={{ flex: 1 }} />
          {lic && (
            <span className={`badge ${lic.activated ? "ok" : "warn"}`}>
              {lic.activated ? `${planNames[lic.planId] || lic.planId} · 至 ${lic.expiry}` : `试用版 · 剩 ${lic.trialLeft} 天`}
            </span>
          )}
        </div>
        {lic && !lic.activated && (
          <div className="page-sub" style={{ marginBottom: 10 }}>
            {lic.trialLeft > 0 ? (
              <>
                试用期（{lic.trialDays} 天）内全功能不限量。到期后每日对话限 {lic.dailyLimit} 次。
              </>
            ) : (
              <>
                试用已结束：今日对话 {lic.turnsToday}/{lic.dailyLimit}，剩余 {lic.turnsLeftToday} 次。激活后解除限制。
              </>
            )}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, maxWidth: 460 }}>
          <input className="input" placeholder="输入激活码 FH-XXXXX-XXXXX-XXXXX-XXXXX-X" value={licKey} onChange={(e) => setLicKey(e.target.value.toUpperCase())} />
          <button
            className="btn primary sm"
            style={{ width: 90 }}
            onClick={async () => {
              try {
                const r = await api.licenseActivate(licKey);
                toast("ok", `激活成功！${planNames[r.planId] || r.planId} 有效期至 ${r.expiry}`);
                setLicKey("");
                load();
              } catch (e) {
                toast("error", e instanceof Error ? e.message : String(e));
              }
            }}
          >
            激活
          </button>
        </div>
      </div>

      {/* 隐藏发码入口（连点 5 次出现） */}
      {keygenOpen && (
        <div className="card" style={{ borderColor: "var(--accent)" }}>
          <div className="card-title">
            <KeySquare />
            发码工具（内部）
            <div style={{ flex: 1 }} />
            <button
              className="btn ghost sm"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => {
                setKeygenOpen(false);
                setTaps(0);
              }}
            >
              收起
            </button>
          </div>
          <div style={{ display: "grid", gap: 8, maxWidth: 420 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input" type="password" placeholder="管理密钥" value={adminSecret} onChange={(e) => setAdminSecret(e.target.value)} style={{ flex: 1 }} />
              {rememberKey && !adminSecret && (
                <button
                  className="btn ghost sm"
                  style={{ height: 28 }}
                  onClick={() => setAdminSecret(localStorage.getItem("fh-admin-key") || "")}
                >
                  填入已存密钥
                </button>
              )}
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--muted)", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={rememberKey}
                onChange={(e) => {
                  const on = e.target.checked;
                  setRememberKey(on);
                  if (on && adminSecret) {
                    localStorage.setItem("fh-admin-key", adminSecret);
                    toast("ok", "管理密钥已记住本机");
                  } else if (!on) {
                    localStorage.removeItem("fh-admin-key");
                  }
                }}
              />
              记住管理密钥（仅存本机浏览器存储）
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <select className="input" style={{ width: 120 }} defaultValue="1" id="kg-plan">
                <option value="0">体验版</option>
                <option value="1">月度版</option>
                <option value="2">季度版</option>
                <option value="3">年度版</option>
              </select>
              <input className="input" type="date" defaultValue="2027-12-31" id="kg-expiry" />
              <button
                className="btn primary sm"
                onClick={async () => {
                  const plan = Number((document.getElementById("kg-plan") as HTMLSelectElement)?.value || 1);
                  const expiry = (document.getElementById("kg-expiry") as HTMLInputElement)?.value || "";
                  try {
                    const k = await api.licenseKeygen(adminSecret, plan, expiry);
                    setGenKey(k);
                    navigator.clipboard?.writeText(k).catch(() => {});
                    toast("ok", "已生成并复制到剪贴板");
                  } catch (e) {
                    toast("error", e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                生成激活码
              </button>
            </div>
            {genKey && <div style={{ fontFamily: "monospace", fontSize: 14, fontWeight: 700, color: "var(--accent)", letterSpacing: 1 }}>{genKey}</div>}
          </div>
        </div>
      )}
    </>
  );
}


/** 一键体检：模型 Key / 微信连接 / 通讯录 / 数字分身 */
function HealthCheck({ onGo }: { onGo: (tab: string) => void }) {
  const [st, setSt] = useState<{
    key: boolean; wechat: boolean; friends: number; kbPercent: number;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const out = { key: false, wechat: false, friends: 0, kbPercent: 0 };
      try {
        const s = await api.loadSettings();
        out.key = !!(s as { llm?: { byokApiKey?: string } }).llm?.byokApiKey?.trim();
      } catch { /* ignore */ }
      try {
        const f = await api.friendList();
        out.friends = (f.friends ?? []).length;
      } catch { /* ignore */ }
      try {
        const k = await api.kbProfileStatus();
        out.kbPercent = k.percent ?? 0;
      } catch { /* ignore */ }
      try {
        const w = await api.wxStatus();
        out.wechat = !!(w as { ok?: boolean })?.ok;
      } catch { /* ignore */ }
      if (alive) setSt(out);
    })();
    return () => { alive = false; };
  }, []);

  if (!st) return null;

  const items = [
    { ok: st.key, label: "模型 Key", detail: st.key ? "已配置" : "还没填，填完才能用 AI", go: "model" },
    { ok: st.wechat, label: "微信连接", detail: st.wechat ? "已连上" : "没连上（只影响发消息和读对话）", go: "model" },
    { ok: st.friends > 50, label: "通讯录", detail: st.friends > 0 ? `已导入 ${st.friends} 位` : "还没导入，去通讯录提取", go: "model" },
    { ok: st.kbPercent >= 70, label: "数字分身", detail: `完成度 ${st.kbPercent}%`, go: "model" },
  ];
  const allOk = items.every((i) => i.ok);

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="card-title" style={{ marginBottom: 10 }}>
        {allOk ? "✅ 一切正常，可以正常使用" : "体检：有几项还没准备好"}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 8 }}>
        {items.map((it) => (
          <div key={it.label} style={{
            padding: "9px 11px", borderRadius: 8,
            background: it.ok ? "rgba(53,181,134,.07)" : "rgba(217,138,0,.07)",
            border: `1px solid ${it.ok ? "rgba(53,181,134,.25)" : "rgba(217,138,0,.25)"}`,
          }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: it.ok ? "var(--ok)" : "var(--warn)" }}>
              {it.ok ? "✓ " : "! "}{it.label}
            </div>
            <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 3, lineHeight: 1.6 }}>{it.detail}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
