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
          <button onClick={() => { setTree({}); list(); }} title="刷新" style={{ color: "var(--faint)", display: "flex" }}>
            <RefreshCw size={10} />
          </button>
        </div>
        <div className="py-1">{renderDir("", 0)}</div>
      </div>

      {/* 编辑区 */}
      <div className="flex flex-1 flex-col min-w-0" style={{ background: "var(--surface)" }}>
        {cur ? (
          <>
            <div className="flex items-center gap-2 px-3 py-1.5" style={{ borderBottom: "1px solid var(--line)" }}>
              <span className="truncate" style={{ fontSize: 11, color: "var(--text-dim)", flex: 1 }}>
                {cur.path}{dirty && <span style={{ color: "var(--warn)" }}> ●</span>}
              </span>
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
