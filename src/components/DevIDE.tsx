import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown, Loader2, Play, Plus, RefreshCw, Square, Terminal, FolderGit2, FolderOpen,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "./UI";
import CodeEditor from "./CodeEditor";
import type { DevProject, DevProcessInfo } from "../lib/types";

/** 开发 · IDE 视图：左项目 / 中代码 / 右运行 */
export default function DevIDE({ onOpenAI }: { onOpenAI: () => void }) {
  const toast = useToast();
  const [projects, setProjects] = useState<DevProject[]>([]);
  const [cur, setCur] = useState<DevProject | null>(null);
  const [processes, setProcesses] = useState<DevProcessInfo[]>([]);
  const [cmd, setCmd] = useState("");
  const [out, setOut] = useState("");
  const [busy, setBusy] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [pane, setPane] = useState<"code" | "preview">("code");
  const [url, setUrl] = useState("");
  const [previewKey, setPreviewKey] = useState(0);
  const [htmlFiles, setHtmlFiles] = useState<string[]>([]);
  const [entry, setEntry] = useState("index.html");

  const running = processes.filter((p) => p.status === "running").length;

  const load = useCallback(async () => {
    try {
      const [p, pr] = await Promise.all([api.listProjects(), api.listProcesses()]);
      setProjects(p ?? []);
      setProcesses(pr ?? []);
      setCur((c) => c ?? (p?.[0] ?? null));
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }, [toast]);

  // 换项目时探测可预览的 html
  useEffect(() => {
    setUrl("");
    setHtmlFiles([]);
    if (!cur) return;
    api.devListFiles(cur.name).then((fs) => {
      const html = fs.filter((f) => !f.isDir && /\.html?$/i.test(f.name)).map((f) => f.path);
      setHtmlFiles(html);
      setEntry(html.includes("index.html") ? "index.html" : (html[0] ?? "index.html"));
      setPane(html.length > 0 ? "preview" : "code");
    }).catch(() => setPane("code"));
  }, [cur]);

  async function openPreview() {
    if (!cur) return;
    try {
      const r = await api.devPreviewStart(cur.name, entry);
      setUrl(r.url);
      setPreviewKey((k) => k + 1);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  // 切到预览且还没起服务 → 自动起
  useEffect(() => {
    if (pane === "preview" && cur && !url) openPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, cur]);

  useEffect(() => {
    load();
    const t = window.setInterval(() => api.listProcesses().then(setProcesses).catch(() => {}), 5000);
    return () => window.clearInterval(t);
  }, [load]);

  // 按项目类型自动填启动命令
  useEffect(() => {
    if (!cur) return;
    const k = (cur.kind || "").toLowerCase();
    setCmd(
      k.includes("fastapi") || k.includes("python") ? "python3 main.py"
        : k.includes("node") ? "npm start"
          : k.includes("rust") ? "cargo run"
            : k.includes("web") ? "" : "",
    );
  }, [cur]);

  async function start() {
    if (!cur) return;
    if (!cmd.trim()) { toast("error", "这个项目不需要命令，直接打开文件看就行"); return; }
    setBusy("run");
    setOut("");
    try {
      const r = await api.runProject(cur.name, cmd.trim(), 300, false) as unknown as { stdout?: string; stderr?: string; output?: string };
      const text = r?.output || [r?.stdout, r?.stderr].filter(Boolean).join("\n") || "（无输出）";
      setOut(text);
      toast("ok", "执行完成");
      load();
    } catch (e) {
      setOut(String(e instanceof Error ? e.message : e));
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function stop(pid: number) {
    try { await api.killProcess(pid); toast("ok", "已停止"); load(); }
    catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  async function create() {
    if (!newName.trim()) return;
    try {
      const p = await api.scaffoldProject(newName.trim(), "web");
      setCreating(false); setNewName("");
      await load();
      setCur(p);
      toast("ok", `已创建 ${p.name}`);
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  return (
    <div style={{ display: "flex", height: "100%", minHeight: 0, background: "var(--bg)" }}>
      {/* 左栏：项目 */}
      <div style={{ width: 210, flexShrink: 0, borderRight: "1px solid var(--line)", background: "var(--surface)", display: "flex", flexDirection: "column" }}>
        <div className="flex items-center gap-1.5 px-2.5 py-2" style={{ borderBottom: "1px solid var(--line)" }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-dim)", flex: 1 }}>项目（{projects.length}）</span>
          <button onClick={() => setCreating((v) => !v)} title="新建项目" style={{ color: "var(--accent)", display: "flex" }}>
            <Plus size={12} />
          </button>
          <button onClick={load} title="刷新" style={{ color: "var(--faint)", display: "flex" }}>
            <RefreshCw size={10} />
          </button>
        </div>
        {creating && (
          <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--line)" }}>
            <input value={newName} onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") create(); }}
              placeholder="项目名…" autoFocus
              style={{ width: "100%", padding: "3px 7px", fontSize: 11, borderRadius: 5, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
          </div>
        )}
        <div className="flex-1 overflow-y-auto py-1">
          {projects.length === 0 && (
            <p style={{ fontSize: 10.5, color: "var(--faint)", padding: "14px 10px", lineHeight: 1.7 }}>
              还没有项目
              <br />点右上 ＋ 新建一个
            </p>
          )}
          {projects.map((p) => (
            <button key={p.name} onClick={() => setCur(p)}
              className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left"
              style={{
                background: cur?.name === p.name ? "var(--accent-soft)" : "transparent",
                color: cur?.name === p.name ? "var(--accent)" : "var(--text-dim)",
              }}>
              <FolderGit2 size={11} style={{ flexShrink: 0 }} />
              <span className="truncate" style={{ fontSize: 11.5, flex: 1 }}>{p.name}</span>
              {p.envReady && <span style={{ fontSize: 8, color: "var(--ok)" }}>✓</span>}
            </button>
          ))}
        </div>
        {cur && (
          <button onClick={() => api.devOpenFolder(cur.name).catch(() => {})}
            className="flex items-center gap-1.5 px-2.5 py-2"
            style={{ fontSize: 10.5, color: "var(--faint)", borderTop: "1px solid var(--line)" }}>
            <FolderOpen size={11} /> 打开文件夹
          </button>
        )}
      </div>

      {/* 主区：代码 */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {cur ? (
          <>
            <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{cur.name}</span>
              <span className="rounded" style={{ padding: "0 6px", fontSize: 9.5, background: "var(--surface-3)", color: "var(--muted)" }}>{cur.kind || "项目"}</span>
              {htmlFiles.length > 0 && (
                <div className="flex items-center gap-0.5 rounded-lg p-0.5" style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                  <button onClick={() => setPane("code")} className="rounded"
                    style={{ padding: "2px 11px", fontSize: 10.5, background: pane === "code" ? "var(--surface)" : "transparent", color: pane === "code" ? "var(--accent)" : "var(--muted)", fontWeight: pane === "code" ? 700 : 500 }}>
                    代码
                  </button>
                  <button onClick={() => { setPane("preview"); if (!url) openPreview(); }} className="rounded"
                    style={{ padding: "2px 11px", fontSize: 10.5, background: pane === "preview" ? "var(--surface)" : "transparent", color: pane === "preview" ? "var(--ok)" : "var(--muted)", fontWeight: pane === "preview" ? 700 : 500 }}>
                    预览效果
                  </button>
                </div>
              )}
              {pane === "preview" && htmlFiles.length > 1 && (
                <select value={entry} onChange={(e) => { setEntry(e.target.value); setUrl(""); }}
                  style={{ padding: "2px 6px", fontSize: 10.5, borderRadius: 5, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text-dim)" }}>
                  {htmlFiles.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              )}
              {pane === "preview" && url && (
                <button onClick={() => { setUrl((u) => u.split("?")[0] + "?t=" + Date.now()); }}
                  title="刷新预览" className="rounded"
                  style={{ padding: "2px 9px", fontSize: 10.5, border: "1px solid var(--line)", color: "var(--muted)", display: "flex", alignItems: "center", gap: 3 }}>
                  <RefreshCw size={10} /> 刷新
                </button>
              )}
              <button onClick={onOpenAI} className="ml-auto rounded"
                style={{ padding: "2px 10px", fontSize: 10.5, color: "var(--violet)", border: "1px solid var(--violet)55", background: "var(--violet)10" }}>
                ✨ 用 AI 改这个项目
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, padding: pane === "preview" ? 0 : 10 }}>
              {pane === "code" ? (
                <CodeEditor project={cur.name} />
              ) : url ? (
                <iframe
                  key={previewKey}
                  src={url}
                  title="项目预览"
                  style={{ width: "100%", height: "100%", border: "none", background: "#fff" }}
                  sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-popups"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2" style={{ color: "var(--faint)" }}>
                  <Loader2 size={20} className="animate-spin" />
                  <span style={{ fontSize: 11.5 }}>正在打开预览…</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2" style={{ color: "var(--faint)" }}>
            <FolderGit2 size={26} />
            <span style={{ fontSize: 12 }}>左边选一个项目，或新建一个</span>
          </div>
        )}
      </div>

      {/* 右栏：运行 */}
      <div style={{ width: 292, flexShrink: 0, borderLeft: "1px solid var(--line)", background: "var(--surface)", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)" }}>
          <div className="flex items-center gap-1.5 mb-1.5">
            <Terminal size={11} style={{ color: "var(--text-dim)" }} />
            <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-dim)" }}>运行</span>
            <span className="ml-auto" style={{ fontSize: 9.5, color: running > 0 ? "var(--ok)" : "var(--faint)" }}>
              ● {running} 个在跑
            </span>
          </div>
          <input value={cmd} onChange={(e) => setCmd(e.target.value)}
            placeholder="启动命令，如 npm run dev"
            style={{ width: "100%", padding: "4px 8px", fontSize: 11, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none", fontFamily: "ui-monospace, Menlo, monospace" }} />
          <button onClick={start} disabled={!cur || busy === "run"}
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg"
            style={{ padding: "6px 0", fontSize: 11.5, fontWeight: 700, background: "var(--ok)", color: "#fff", opacity: !cur || busy === "run" ? 0.5 : 1 }}>
            {busy === "run" ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
            {busy === "run" ? "执行中…" : "启动 / 执行"}
          </button>
        </div>

        <div style={{ maxHeight: 160, overflowY: "auto", borderBottom: "1px solid var(--line)" }}>
          {processes.length === 0 ? (
            <p style={{ fontSize: 10, color: "var(--faint)", padding: "10px 10px" }}>没有后台进程</p>
          ) : processes.map((p) => (
            <div key={p.pid} className="flex items-center gap-1.5 px-2.5 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 9, color: p.status === "running" ? "var(--ok)" : "var(--faint)" }}>●</span>
              <span className="truncate" style={{ fontSize: 10.5, color: "var(--text-dim)", flex: 1 }}>{p.projectName || p.command}</span>
              <span style={{ fontSize: 9, color: "var(--faint)" }}>{p.pid}</span>
              <button onClick={() => stop(p.pid)} title="停止" style={{ color: "var(--danger)", display: "flex" }}>
                <Square size={9} />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: "var(--text-dim)", flex: 1 }}>输出</span>
          {out && <button onClick={() => setOut("")} style={{ fontSize: 9, color: "var(--faint)" }}>清空</button>}
        </div>
        <pre style={{
          flex: 1, minHeight: 0, margin: 0, padding: "6px 9px", overflow: "auto",
          fontSize: 9.5, lineHeight: 1.6, fontFamily: "ui-monospace, Menlo, monospace",
          color: "var(--text-dim)", background: "var(--bg)", whiteSpace: "pre-wrap", wordBreak: "break-all",
        }}>{out || "（运行后这里显示输出）"}</pre>
      </div>
    </div>
  );
}
