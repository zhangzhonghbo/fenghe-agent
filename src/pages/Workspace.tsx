import { useCallback, useEffect, useState } from "react";
import {
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { Empty, useToast } from "../components/UI";
import type { AgentWorkspaceInfo, WorkspaceEntry } from "../lib/types";

export default function WorkspacePage() {
  const { settings } = useApp();
  const toast = useToast();
  const [info, setInfo] = useState<AgentWorkspaceInfo | null>(null);
  const [crumbs, setCrumbs] = useState<{ label: string; path: string }[]>([{ label: "工作区", path: "" }]);
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
  const [content, setContent] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ov, setOv] = useState<{ projects: { name: string; path: string; files: number; kind: string }[]; generated: { path: string; name: string; kind: string; sizeMb: number; rel: string }[] } | null>(null);

  const currentPath = crumbs[crumbs.length - 1]?.path ?? "";

  const load = useCallback(async (subpath: string) => {
    setBusy(true);
    try {
      const list = await api.listWorkspace(currentPath || undefined);
      setEntries(list);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [currentPath, toast]);

  useEffect(() => {
    api.workspaceInfo().then(setInfo).catch(() => {});
  }, []);

  useEffect(() => {
    load(currentPath);
  }, [currentPath]);

  async function openEntry(e: WorkspaceEntry) {
    if (e.isDir) {
      setCrumbs((c) => [...c, { label: e.name, path: `${currentPath ? currentPath + "/" : ""}${e.name}` }]);
      setSelected(null);
      setContent("");
      setEditing(false);
      return;
    }
    setSelected(e);
    setEditing(false);
    try {
      const text = await api.readWorkspaceFile(e.path);
      setContent(text);
    } catch (err) {
      setContent(`无法预览：${err instanceof Error ? err.message : String(err)}`);
      setEditing(false);
    }
  }

  async function save() {
    if (!selected) return;
    try {
      await api.saveWorkspaceFile(selected.path, content);
      toast("ok", "已保存");
      setEditing(false);
      load(currentPath);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function remove(e: WorkspaceEntry) {
    if (!window.confirm(`确认删除 ${e.isDir ? "目录" : "文件"}「${e.name}」？此操作不可撤销。`)) return;
    try {
      await api.deleteWorkspaceFile(e.path);
      toast("ok", "已删除");
      if (selected?.path === e.path) {
        setSelected(null);
        setContent("");
      }
      load(currentPath);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : String(err));
    }
  }

  function human(bytes: number) {
    if (!bytes) return "";
    const u = ["B", "KB", "MB", "GB"];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < u.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
  }

  useEffect(() => {
    api.workspaceOverview().then((r) => setOv({ projects: r.projects ?? [], generated: r.generated ?? [] })).catch(() => {});
  }, []);

  return (
    <div className="page" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div className="page-head" style={{ flexShrink: 0 }}>
        <div>
          <div className="page-title">工作区</div>
          <div className="page-desc">{info?.root ?? settings?.workspaceDir ?? "正在读取工作区…"}</div>
        </div>
        <div className="spacer" />
        <button className="btn ghost sm" onClick={() => api.openWorkspacePath(currentPath || undefined).catch(() => {})}>
          <FolderOpen />
          在 Finder 中打开
        </button>
        <button className="btn ghost sm" onClick={() => load(currentPath)} disabled={busy}>
          <RefreshCw />
          刷新
        </button>
      </div>

      {/* 概览卡片区 */}
      {ov && (currentPath === "" || currentPath === undefined) && (
        <div style={{ flexShrink: 0, marginBottom: 12 }}>
          {ov.projects.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-dim)", marginBottom: 6 }}>
                开发项目（{ov.projects.length}）
              </div>
              <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(190px,1fr))", gap: 8, marginBottom: 12 }}>
                {ov.projects.map((p) => (
                  <div key={p.name} className="rounded-lg px-3 py-2.5"
                    style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>{p.name}</div>
                    <div style={{ fontSize: 10, color: "var(--faint)", marginTop: 2 }}>
                      {p.kind} · {p.files} 个文件
                    </div>
                    <div className="mt-1.5 flex gap-1">
                      <button onClick={() => load(p.path)}
                        className="rounded"
                        style={{ padding: "1px 8px", fontSize: 10, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                        打开
                      </button>
                      <button onClick={() => api.openWorkspacePath(p.path).catch(() => {})}
                        className="rounded"
                        style={{ padding: "1px 8px", fontSize: 10, color: "var(--muted)", border: "1px solid var(--line)" }}>
                        访达
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {ov.generated.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-dim)", marginBottom: 6 }}>
                最近生成的东西（{ov.generated.length}）
              </div>
              <div className="flex flex-col gap-1" style={{ maxHeight: 168, overflowY: "auto" }}>
                {ov.generated.map((g) => (
                  <div key={g.path} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
                    style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <span style={{ fontSize: 12 }}>
                      {g.kind === "视频" ? "🎬" : g.kind === "网页" ? "🌐" : g.kind === "图片" ? "🖼" : g.kind === "PPT" ? "📊" : "📄"}
                    </span>
                    <span className="truncate" style={{ fontSize: 11.5, color: "var(--text)", flex: 1 }}>{g.name}</span>
                    <span style={{ fontSize: 9.5, color: "var(--faint)" }}>{g.kind} · {g.sizeMb}MB</span>
                    <button onClick={() => api.revealFile(g.path).catch(() => {})}
                      style={{ fontSize: 10, color: "var(--accent)" }}>定位</button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className="row" style={{ marginBottom: 12, flexShrink: 0 }}>
        <div className="crumb">
          {crumbs.map((c, i) => (
            <span key={c.path || "root"} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {i > 0 && <ChevronRight size={12} color="var(--faint)" />}
              <button
                onClick={() => {
                  setCrumbs((prev) => prev.slice(0, i + 1));
                  setSelected(null);
                  setContent("");
                }}
                style={{ color: i === crumbs.length - 1 ? "var(--text)" : "var(--accent-2)" }}
              >
                {c.label}
              </button>
            </span>
          ))}
        </div>
        <div className="spacer" />
        {info && (
          <div className="row" style={{ gap: 6 }}>
            <span className="badge">
              <HardDrive size={11} /> {entries.length} 项
            </span>
            <span className="badge accent">{info.skillCount} 技能</span>
          </div>
        )}
      </div>

      <div className="file-layout" style={{ flex: 1, minHeight: 0 }}>
        <div className="file-pane">
          {entries.length === 0 && !busy && <Empty icon={<Folder />} title="空目录" desc="让智能体为你生成文件，或从其他目录复制进来" />}
          {entries.map((e) => (
            <div
              key={e.path}
              className="list-row"
              style={{
                cursor: "pointer",
                marginBottom: 6,
                borderColor: selected?.path === e.path ? "var(--accent-line)" : undefined,
                background: selected?.path === e.path ? "var(--surface-2)" : undefined,
              }}
              onClick={() => openEntry(e)}
            >
              <div className="li-icon">{e.isDir ? <Folder size={16} /> : <File size={16} />}</div>
              <div className="li-main">
                <div className="li-title" style={{ fontSize: 12.6 }}>
                  {e.name}
                </div>
                <div className="li-sub">
                  {e.isDir ? "目录" : human(e.sizeBytes)} · {e.modifiedAt}
                </div>
              </div>
              <button
                className="btn ghost icon sm"
                onClick={(ev) => {
                  ev.stopPropagation();
                  remove(e);
                }}
                title="删除"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>

        <div className="file-preview">
          <div className="file-preview-head">
            <File size={14} color="var(--accent-2)" />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {selected ? selected.name : "选择左侧文件预览"}
            </span>
            <div className="spacer" />
            {selected && (
              <>
                {editing ? (
                  <>
                    <button className="btn primary sm" onClick={save}>
                      <Save size={13} />
                      保存
                    </button>
                    <button className="btn ghost sm" onClick={() => setEditing(false)}>
                      取消
                    </button>
                  </>
                ) : (
                  <button className="btn ghost sm" onClick={() => setEditing(true)}>
                    编辑
                  </button>
                )}
              </>
            )}
          </div>
          {editing ? (
            <textarea
              className="textarea"
              style={{ flex: 1, borderRadius: 0, border: "none", fontFamily: "var(--mono)", fontSize: 12.4, minHeight: 0 }}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          ) : (
            <div className="file-preview-body">{content || (selected ? "（空文件）" : "")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
