import { useCallback, useEffect, useState } from "react";
import { ChevronRight, File, Folder, FolderOpen, Loader2, RefreshCw, Save, X } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "./UI";

type Entry = { name: string; path: string; isDir: boolean; size: number };

const TEXT_EXT = [".py",".js",".ts",".tsx",".jsx",".html",".css",".json",".md",".txt",".toml",".yml",".yaml",".sh",".rs",".go",".sql",".env",".gitignore"];

function fmtSize(n: number) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

/** 项目代码编辑器：左侧文件树，右侧编辑区 */
export default function CodeEditor({ project }: { project: string }) {
  const toast = useToast();
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
  const [cur, setCur] = useState<{ path: string; text: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ path: string; line: number; text: string; inName: boolean }[] | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAsk, setAiAsk] = useState("");
  const [aiOut, setAiOut] = useState("");
  const dirty = cur !== null && draft !== cur.text;

  const list = useCallback(async (sub?: string) => {
    const key = sub ?? "";
    try {
      const r = await api.devListFiles(project, sub);
      setTree((t) => ({ ...t, [key]: r }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [project, toast]);

  useEffect(() => { list(); setCur(null); setTree({}); setOpenDirs({}); }, [project]);

  async function doSearch() {
    if (!q.trim()) { setHits(null); return; }
    try { setHits(await api.devSearch(project, q)); }
    catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }

  async function runAiEdit() {
    if (!cur || !aiAsk.trim()) return;
    setBusy(true);
    try {
      const r = await api.devAiEdit(cur.path, aiAsk, cur.text);
      setAiOut(r.content);
      if (!r.changed) toast("error", "AI 没改动内容，换个说法试试");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function openFile(path: string) {
    setBusy(true);
    try {
      const t = await api.devReadFile(project, path);
      setCur({ path, text: t });
      setDraft(t);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function save() {
    if (!cur) return;
    setBusy(true);
    try {
      await api.devWriteFile(project, cur.path, draft);
      setCur({ ...cur, text: draft });
      toast("ok", `已保存 ${cur.path}`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  function toggleDir(path: string) {
    const next = !openDirs[path];
    setOpenDirs((m) => ({ ...m, [path]: next }));
    if (next && !tree[path]) list(path);
  }

  function renderDir(sub: string, depth: number): React.ReactNode {
    const items = tree[sub] ?? [];
    return items.map((e) => (
      <div key={e.path}>
        <button
          onClick={() => e.isDir ? toggleDir(e.path) : (TEXT_EXT.some((x) => e.name.toLowerCase().endsWith(x)) || !e.name.includes(".") ? openFile(e.path) : toast("error", "这个类型暂不支持在线编辑"))}
          className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left"
          style={{
            paddingLeft: 6 + depth * 12,
            background: cur?.path === e.path ? "var(--accent-soft)" : "transparent",
            color: cur?.path === e.path ? "var(--accent)" : "var(--text-dim)",
            fontSize: 11.5,
          }}
        >
          {e.isDir
            ? (openDirs[e.path] ? <FolderOpen size={11} /> : <Folder size={11} />)
            : <File size={11} />}
          <span className="truncate" style={{ flex: 1 }}>{e.name}</span>
          {!e.isDir && <span style={{ fontSize: 9, color: "var(--faint)" }}>{fmtSize(e.size)}</span>}
          {e.isDir && <ChevronRight size={9} style={{ transform: openDirs[e.path] ? "rotate(90deg)" : "none", transition: ".12s" }} />}
        </button>
        {e.isDir && openDirs[e.path] && renderDir(e.path, depth + 1)}
      </div>
    ));
  }

  return (
    <div className="flex overflow-hidden rounded-lg" style={{ height: 380, border: "1px solid var(--line)" }}>
      {/* 文件树 */}
      <div className="overflow-y-auto shrink-0" style={{ width: 210, background: "var(--surface-2)", borderRight: "1px solid var(--line)" }}>
        <div className="flex items-center gap-1.5 px-2 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-dim)", flex: 1 }}>项目文件</span>
          <button onClick={() => { setTree({}); list(); setHits(null); setQ(""); }} title="刷新" style={{ color: "var(--faint)", display: "flex" }}>
            <RefreshCw size={10} />
          </button>
        </div>
        <div className="px-1.5 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
          <input
            value={q}
            onChange={(e) => { setQ(e.target.value); if (!e.target.value.trim()) setHits(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") doSearch(); }}
            placeholder="搜文件或内容…"
            style={{ width: "100%", padding: "3px 7px", fontSize: 10.5, borderRadius: 5, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }}
          />
        </div>
        <div className="py-1">
          {hits ? (
            hits.length === 0 ? (
              <div style={{ fontSize: 10.5, color: "var(--faint)", padding: "8px 8px" }}>没找到</div>
            ) : (
              hits.map((h, i) => (
                <button key={i} onClick={() => { openFile(h.path); setHits(null); setQ(""); }}
                  className="w-full rounded px-1.5 py-1 text-left"
                  style={{ color: "var(--text-dim)" }}>
                  <div style={{ fontSize: 10, color: "var(--accent)", fontWeight: 600 }}>
                    {h.path}{h.line > 0 && `:${h.line}`}
                  </div>
                  <div className="truncate" style={{ fontSize: 9.5, color: "var(--faint)" }}>{h.text}</div>
                </button>
              ))
            )
          ) : renderDir("", 0)}
        </div>
      </div>

      {/* 编辑区 */}
      <div className="flex flex-1 flex-col min-w-0" style={{ background: "var(--surface)" }}>
        {cur ? (
          <>
            <div className="flex items-center gap-2 px-3 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
              <span className="truncate" style={{ fontSize: 11, color: "var(--text-dim)", flex: 1 }}>
                {cur.path}{dirty && <span style={{ color: "var(--warn)" }}> ●</span>}
              </span>
              <button onClick={() => { setAiOpen((v) => !v); setAiOut(""); }}
                className="flex items-center gap-1 rounded"
                style={{ padding: "2px 9px", fontSize: 10.5, fontWeight: 600, color: "var(--violet)", border: "1px solid var(--violet)55", background: "var(--violet)10" }}>
                ✨ AI 改
              </button>
              <button onClick={save} disabled={busy || !dirty}
                className="flex items-center gap-1 rounded"
                style={{
                  padding: "2px 10px", fontSize: 11, fontWeight: 600,
                  background: dirty ? "var(--accent)" : "var(--surface-3)",
                  color: dirty ? "#fff" : "var(--faint)",
                }}>
                {busy ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />} 保存
              </button>
              <button onClick={() => setCur(null)} style={{ color: "var(--faint)", display: "flex" }}><X size={11} /></button>
            </div>
            {aiOpen && (
              <div style={{ padding: "8px 10px", background: "var(--violet)08", borderBottom: "1px solid var(--line)" }}>
                <div className="flex items-center gap-1.5">
                  <input value={aiAsk} onChange={(e) => setAiAsk(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") runAiEdit(); }}
                    placeholder="要改什么？例如：加一个提交按钮、把标题改大、加错误提示"
                    style={{ flex: 1, padding: "4px 9px", fontSize: 11, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }} />
                  <button onClick={runAiEdit} disabled={busy || !aiAsk.trim()}
                    className="rounded"
                    style={{ padding: "3px 11px", fontSize: 10.5, fontWeight: 700, background: "var(--violet)", color: "#fff", opacity: busy || !aiAsk.trim() ? 0.5 : 1 }}>
                    {busy ? "改…" : "生成"}
                  </button>
                  <button onClick={() => { setAiOpen(false); setAiOut(""); }}
                    style={{ color: "var(--faint)", display: "flex" }}><X size={11} /></button>
                </div>
                {aiOut && (
                  <div className="mt-1.5">
                    <div style={{ fontSize: 10, color: "var(--faint)", marginBottom: 3 }}>
                      改好了（{aiOut.length} 字符），点应用才生效：
                    </div>
                    <pre style={{
                      maxHeight: 110, overflow: "auto", margin: 0, padding: "6px 8px", borderRadius: 6,
                      background: "var(--surface-2)", fontSize: 9.5, lineHeight: 1.55,
                      fontFamily: "ui-monospace, Menlo, monospace", color: "var(--text-dim)",
                    }}>{aiOut.slice(0, 1200)}</pre>
                    <div className="mt-1 flex items-center gap-1.5">
                      <button onClick={() => { setDraft(aiOut); setAiOut(""); toast("ok", "已应用到编辑区，记得点保存"); }}
                        className="rounded"
                        style={{ padding: "3px 12px", fontSize: 10.5, fontWeight: 700, background: "var(--ok)", color: "#fff" }}>
                        应用
                      </button>
                      <button onClick={() => setAiOut("")}
                        className="rounded"
                        style={{ padding: "3px 10px", fontSize: 10.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
                        放弃
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              style={{
                flex: 1, width: "100%", padding: "8px 10px", fontSize: 11.5, lineHeight: 1.65,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                background: "var(--surface)", color: "var(--text)",
                border: "none", outline: "none", resize: "none",
              }}
            />
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5" style={{ color: "var(--faint)" }}>
            <File size={22} />
            <span style={{ fontSize: 11.5 }}>点左边文件开始编辑</span>
            <span style={{ fontSize: 10 }}>{busy ? "读取中…" : "保存后立即生效，可以直接运行"}</span>
          </div>
        )}
      </div>
    </div>
  );
}
