import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Eye, FileText, Folder, FolderOpen, RefreshCw, Search } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

interface TreeNode {
  name: string;
  relPath: string;
  isDir: boolean;
  size: number;
  modified: string;
}

const RENDERABLE = [".html", ".htm", ".md", ".markdown", ".png", ".jpg", ".jpeg", ".svg", ".gif", ".webp", ".pdf"];
const VIDEO_EXT = [".mp4", ".webm", ".mov"];
const AUDIO_EXT = [".mp3", ".wav", ".m4a", ".aac", ".aiff", ".aif"];
const TEXT_SRC = [".py", ".js", ".ts", ".json", ".txt", ".sh", ".css", ".toml", ".yaml", ".yml", ".csv", ".rs", ".go", ".sql", ".ini", ".cfg", ".log", ".xml"];

function fmtSize(n: number) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 预览中心（完整版）：工作区全部文件的树形浏览 + 渲染/源码双模式。
 */
export default function PreviewCenter() {
  const toast = useToast();
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [base, setBase] = useState("http://127.0.0.1:19837");
  const [current, setCurrent] = useState<{ path: string; kind: "render" | "src" | "binary" | "video" | "audio" | "svf" } | null>(null);
  const [srcText, setSrcText] = useState("");

  const load = async () => {
    try {
      const [t, b] = await Promise.all([api.previewTree(), api.previewBaseUrl()]);
      setTree(t);
      setBase(b);
    } catch {
      /* 忽略 */
    }
  };
  useEffect(() => {
    load();
  }, []);

  // 自动刷新：智能体跑批时新文件会出现（30s 轻轮询 + 页面聚焦即刷）
  useEffect(() => {
    const t = setInterval(() => { load(); }, 30000);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  // SVF 项目检测：项目根 index.html（同树存在 compositions/frames/）→ hyperframes Studio 预览
  const isSvfProjectIndex = (relPath: string, tree: { relPath: string; isDir: boolean }[]) => {
    if (!relPath.toLowerCase().endsWith("index.html")) return false;
    const dir = relPath.slice(0, relPath.lastIndexOf("/"));
    return tree.some((n) => n.relPath === `${dir}/compositions/frames` && n.isDir);
  };

  async function openFile(relPath: string) {
    const lower = relPath.toLowerCase();
    if (isSvfProjectIndex(relPath, tree)) {
      setCurrent({ path: relPath, kind: "svf" });
      setSrcText("");
      return;
    }
    if (VIDEO_EXT.some((e) => lower.endsWith(e))) {
      const enc = relPath.split("/").map(encodeURIComponent).join("/");
      const url = `${base}/${enc}`;
      try {
        const head = await fetch(url, { method: "HEAD" });
        if (head.status === 404) {
          toast("error", `文件不存在：${relPath}（base=${base}）`);
        }
      } catch { /* 服务不可达由 iframe 兜底显示 */ }
      setCurrent({ path: url, kind: "video" });
      setSrcText("");
    } else if (AUDIO_EXT.some((e) => lower.endsWith(e))) {
      const enc = relPath.split("/").map(encodeURIComponent).join("/");
      setCurrent({ path: `${base}/${enc}`, kind: "audio" });
      setSrcText("");
    } else if (RENDERABLE.some((e) => lower.endsWith(e))) {
      const enc = relPath.split("/").map(encodeURIComponent).join("/");
      setCurrent({ path: `${base}/${enc}`, kind: "render" });
      setSrcText("");
    } else if (TEXT_SRC.some((e) => lower.endsWith(e))) {
      try {
        setSrcText(await api.previewReadRaw(relPath));
        setCurrent({ path: relPath, kind: "src" });
      } catch (e) {
        toast("error", e instanceof Error ? e.message : String(e));
      }
    } else {
      setCurrent({ path: relPath, kind: "binary" });
      setSrcText("");
    }
  }

  // chip 跳转定位（树加载后）
  useEffect(() => {
    let raw = sessionStorage.getItem("fh-preview-target");
    if (!raw || tree.length === 0) return;
    sessionStorage.removeItem("fh-preview-target");
    // 防御：历史数据可能把多个产物 join 成一个字符串（空格分隔）——只取第一个可打开的
    if (raw.includes(" outputs/") || raw.includes("\n")) {
      const parts = raw.split(/\s+/).filter((x) => x.startsWith("outputs/"));
      raw = parts[0] || raw;
    }
    openFile(raw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.length]);

  const filtered = useMemo(() => {
    if (!filter) return null;
    const q = filter.toLowerCase();
    return tree.filter((n) => !n.isDir && n.name.toLowerCase().includes(q));
  }, [tree, filter]);

  function renderRows() {
    const rows: React.ReactNode[] = [];
    if (filtered) {
      filtered.forEach((n, i) =>
        rows.push(
          <div key={`f${i}`} className="pv-row" style={{ paddingLeft: 12 }} onClick={() => openFile(n.relPath)}>
            <FileText size={13} />
            <span className="pv-name">{n.relPath}</span>
          </div>
        )
      );
      return rows;
    }
    for (const n of tree) {
      const parts = n.relPath.split("/");
      const depth = parts.length - 1;
      // 祖先目录任一折叠则跳过
      let hidden = false;
      for (let i = 1; i < parts.length; i++) {
        if (collapsed.has(parts.slice(0, i).join("/"))) {
          hidden = true;
          break;
        }
      }
      if (hidden) continue;
      const isCollapsedDir = n.isDir && collapsed.has(n.relPath);
      const selected = !n.isDir && current?.path.endsWith(n.name);
      rows.push(
        <div
          key={n.relPath}
          className="pv-row"
          style={{ paddingLeft: 10 + depth * 14, background: selected ? "var(--accent-soft)" : undefined, color: selected ? "var(--accent)" : undefined }}
          onClick={() => {
            if (n.isDir) {
              setCollapsed((s) => {
                const next = new Set(s);
                if (next.has(n.relPath)) next.delete(n.relPath);
                else next.add(n.relPath);
                return next;
              });
            } else {
              openFile(n.relPath);
            }
          }}
        >
          {n.isDir ? (
            <>
              {isCollapsedDir ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              {isCollapsedDir ? <Folder size={13} /> : <FolderOpen size={13} />}
            </>
          ) : (
            <FileText size={13} style={{ marginLeft: 28 }} />
          )}
          <span className="pv-name">{n.name}</span>
          <span className="pv-meta">{n.isDir ? "" : fmtSize(n.size)}</span>
        </div>
      );
    }
    return rows;
  }

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", padding: "14px 18px 16px", minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
        <div>
          <h2 className="page-title" style={{ margin: 0 }}>预览</h2>
          <div className="page-sub">工作区全部文件 · 网页/图片渲染 · md 排版 · 源码查看</div>
        </div>
        <div style={{ flex: 1 }} />
        <div className="kb-search-bar" style={{ marginBottom: 0, width: 220 }}>
          <Search size={13} />
          <input className="input" style={{ height: 28 }} placeholder="搜全部文件名…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button className="btn ghost sm" style={{ height: 28 }} onClick={load}>
          <RefreshCw size={12} />
        </button>
        {current && (
          <button
            className="btn ghost sm"
            style={{ height: 28 }}
            onClick={async () => {
              try {
                const rel = current.path.startsWith("http") ? decodeURIComponent(current.path.replace(base + "/", "")) : current.path;
                await api.revealWorkspaceFile(rel);
              } catch {
                toast("error", "定位失败");
              }
            }}
          >
            Finder 定位
          </button>
        )}
      </div>

      <div style={{ flex: 1, display: "grid", gridTemplateColumns: "280px 1fr", gap: 12, minHeight: 0 }}>
        {/* 文件树 */}
        <div style={{ overflow: "auto", border: "1px solid var(--line)", borderRadius: 12, padding: 6, background: "var(--surface)" }}>
          {tree.length === 0 ? <div className="page-sub" style={{ padding: 12 }}>加载中…</div> : renderRows()}
        </div>

        {/* 渲染区 */}
        <div style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden", background: "#fff", display: "flex", flexDirection: "column", minHeight: 0 }}>
          {!current ? (
            <div className="empty" style={{ margin: "auto" }}>
              <Eye size={30} />
              <div className="empty-title">选择左侧文件</div>
              <div className="empty-desc">html/图片/pdf 渲染，md 排版阅读，代码/文本看源码</div>
            </div>
          ) : current.kind === "render" ? (
            <>
              <div className="pv-head">
                <Eye size={13} />
                <span className="pv-path">{current.path}</span>
                <button className="btn ghost sm" style={{ height: 22, fontSize: 11 }} onClick={() => window.open(current.path, "_blank")}>
                  <ExternalLink size={11} />
                  浏览器
                </button>
              </div>
              <iframe src={current.path} style={{ flex: 1, border: "none", width: "100%" }} title="preview" />
            </>
          ) : current.kind === "video" ? (
            <>
              <div className="pv-head">
                <Eye size={13} />
                <span className="pv-path">{current.path}</span>
                <button className="btn ghost sm" style={{ height: 22, fontSize: 11 }} onClick={() => window.open(current.path, "_blank")}>
                  <ExternalLink size={11} />
                  浏览器
                </button>
              </div>
              <video src={current.path} controls autoPlay style={{ flex: 1, width: "100%", background: "#000", minHeight: 0 }} />
            </>
          ) : current.kind === "svf" ? (
            <>
              <div className="pv-head">
                <Eye size={13} />
                <span className="pv-path">SVF 视频项目 · {current.path}</span>
              </div>
              <div className="empty" style={{ margin: "auto", maxWidth: 420 }}>
                <div className="empty-title">🎬 视频项目（SVF）</div>
                <div className="empty-desc" style={{ marginBottom: 12 }}>
                  这是出片工程文件（帧模板+时间轴），不能当普通网页打开。两种看法：
                </div>
                <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                  <button
                    className="btn primary sm"
                    onClick={() => {
                      const dir = current.path.slice(0, current.path.lastIndexOf("/"));
                      const projectName = dir.split("/").pop() || "";
                      window.open(`http://127.0.0.1:19891/#project/${encodeURIComponent(projectName)}`, "_blank");
                    }}
                  >
                    在 Studio 中实时预览
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => {
                      const dir = current.path.slice(0, current.path.lastIndexOf("/"));
                      const mp4 = `${dir}/renders/video-vertical.mp4`;
                      sessionStorage.setItem("fh-preview-target", mp4);
                      openFile(mp4);
                    }}
                  >
                    看成片（如已出片）
                  </button>
                </div>
                <div className="empty-desc" style={{ marginTop: 10, fontSize: 11 }}>
                  Studio 地址端口 19891（由出片管线启动）；成片在 renders/video-vertical.mp4
                </div>
              </div>
            </>
          ) : current.kind === "audio" ? (
            <>
              <div className="pv-head">
                <FileText size={13} />
                <span className="pv-path">音频 · {current.path}</span>
              </div>
              <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <audio src={current.path} controls style={{ width: "80%" }} />
              </div>
            </>
          ) : current.kind === "src" ? (
            <>
              <div className="pv-head">
                <FileText size={13} />
                <span className="pv-path">源码 · {current.path}</span>
              </div>
              <pre className="pv-src">{srcText}</pre>
            </>
          ) : (
            <div className="empty" style={{ margin: "auto" }}>
              <FileText size={30} />
              <div className="empty-title">该文件类型暂不支持内置预览</div>
              <div
                className="empty-desc"
                style={{ color: "var(--accent)", cursor: "pointer" }}
                onClick={async () => {
                  try {
                    await api.revealWorkspaceFile(current.path);
                  } catch {
                    /* 忽略 */
                  }
                }}
              >
                点此在 Finder 中打开（docx/xlsx 等）↗
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
