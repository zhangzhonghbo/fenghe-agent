import { useCallback, useEffect, useState } from "react";
import { ChevronUp, File, Folder, Paperclip, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import type { AgentWorkspaceInfo, WorkspaceEntry } from "../lib/types";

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

/**
 * 右侧固定工作区文件浏览器（参考新版三工作台布局）。
 *
 * - 展示根目录 / outputs / dev_projects / skills 快捷入口
 * - 点击文件后可通过 onAttach 把路径加入对话上下文
 */
export default function WorkspacePanel({
  onAttach,
  refreshKey,
}: {
  onAttach?: (path: string) => void;
  refreshKey?: number;
}) {
  const { settings } = useApp();
  const [info, setInfo] = useState<AgentWorkspaceInfo | null>(null);
  const [sub, setSub] = useState("");
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.workspaceInfo().then(setInfo).catch(() => {});
  }, [refreshKey]);

  const load = useCallback(async (path: string) => {
    setBusy(true);
    try {
      setEntries(await api.listWorkspace(path || undefined));
    } catch {
      setEntries([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load(sub);
  }, [sub, load, refreshKey]);

  function open(e: WorkspaceEntry) {
    if (e.isDir) {
      setSub(e.path === "" ? "" : e.name.includes("/") ? e.path.split("FengheWorkspace/").pop() ?? e.name : `${sub ? sub + "/" : ""}${e.name}`);
    }
    // 文件点击交给 onAttach / 系统预览由上层处理
  }

  return (
    <div className="ws-aside">
      <div className="fp-head">
        <Folder size={15} />
        工作区文件
        <div className="spacer" />
        {info && <span style={{ fontSize: 10.5, color: "var(--faint)", fontWeight: 500 }}>{info.skillCount} 技能</span>}
      </div>
      <div className="fp-path">
        <span className="fp-path-val" title={info?.root ?? settings?.workspaceDir}>
          {info?.root ?? "读取中…"}
        </span>
        <button onClick={() => api.openWorkspacePath(sub || undefined).catch(() => {})}>打开</button>
      </div>
      <div className="fp-crumbs">
        <button className={sub === "" ? "cur" : ""} onClick={() => setSub("")}>
          根目录
        </button>
        {["outputs", "dev_projects", "skills"].map((d) => (
          <button
            key={d}
            className={sub === d ? "cur" : ""}
            onClick={() => setSub(d)}
            style={{ marginLeft: 4 }}
          >
            {d}
          </button>
        ))}
        {sub && !["outputs", "dev_projects", "skills"].includes(sub) && (
          <span className="cur" style={{ marginLeft: 4, color: "var(--text)", fontWeight: 650 }}>
            /{sub.split("/").pop()}
          </span>
        )}
      </div>
      <div className="fp-list">
        {busy && entries.length === 0 && <div className="fp-empty">加载中…</div>}
        {!busy && entries.length === 0 && <div className="fp-empty">当前目录暂无文件</div>}
        {entries.map((e) => (
          <div
            key={e.path}
            className="fp-row"
            onClick={() => (e.isDir ? open(e) : onAttach?.(e.path))}
            title={e.isDir ? "打开目录" : "点击加入对话上下文"}
          >
            {e.isDir ? <Folder size={15} /> : <File size={15} />}
            <span className="fp-name">{e.name}</span>
            {!e.isDir && <span className="fp-size">{human(e.sizeBytes)}</span>}
            {onAttach && !e.isDir && (
              <button
                className="fp-act"
                title="附带此文件"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onAttach(e.path);
                }}
              >
                <Paperclip size={13} />
              </button>
            )}
            {!e.isDir && (
              <button
                className="fp-act"
                title="删除"
                onClick={async (ev) => {
                  ev.stopPropagation();
                  if (!window.confirm(`确认删除「${e.name}」？`)) return;
                  try {
                    await api.deleteWorkspaceFile(e.path);
                    load(sub);
                  } catch {
                    /* 忽略 */
                  }
                }}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
      {sub && (
        <div className="fp-foot" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit", padding: 0 }}
            onClick={() => setSub(sub.includes("/") ? sub.split("/").slice(0, -1).join("/") : "")}
          >
            <ChevronUp size={13} />
            上级目录
          </button>
          <span style={{ flex: 1, textAlign: "right", overflow: "hidden", textOverflow: "ellipsis" }}>/{sub}</span>
        </div>
      )}
      <div className="fp-foot">点击文件可加入对话上下文，或在系统应用中打开预览</div>
    </div>
  );
}
