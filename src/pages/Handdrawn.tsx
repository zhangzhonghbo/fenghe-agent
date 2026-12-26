import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Film, PenTool, RefreshCw, Sparkles } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import HanddrawnFlow, { type HdProject } from "../components/HanddrawnFlow";
import HanddrawnSimple from "../components/HanddrawnSimple";

type Project = {
  id: string; topicId: string; slug: string; title: string; lines: string[];
  frames: unknown; videoPath: string; duration: number; status: string;
  platforms: string[]; createdAt: string;
  form?: string; hdStoryboard?: { scenes?: unknown[] }; hdAssetDir?: string;
};

/** 风合手绘：从已有的口播稿生成手绘视频 */
export default function Handdrawn() {
  const toast = useToast();
  const [list, setList] = useState<Project[]>([]);
  const [cur, setCur] = useState<HdProject | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"simple" | "pro" | "pick">("simple");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const all = (await api.contentProjects()) as unknown as Project[];
      // 手绘相关：已做过手绘的排前面，其次是有台词的所有项目
      const sorted = [...all].sort((a, b) => {
        const ah = a.form === "handdrawn" || a.hdStoryboard ? 1 : 0;
        const bh = b.form === "handdrawn" || b.hdStoryboard ? 1 : 0;
        return bh - ah;
      });
      setList(sorted);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  if (cur) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 px-5 py-2.5 shrink-0"
          style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
          <button onClick={() => { setCur(null); load(); }} className="flex items-center gap-1"
            style={{ fontSize: 12, color: "var(--muted)" }}>
            ← 风合手绘
          </button>
          <span style={{ width: 1, height: 14, background: "var(--line)" }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{cur.title}</span>
          <span style={{ fontSize: 11, color: "var(--faint)" }}>{cur.lines.length} 句台词</span>
        </div>
        <div className="flex-1 min-h-0">
          <HanddrawnFlow project={cur} onBack={() => { setCur(null); load(); }} onDone={load} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <PenTool size={15} style={{ color: "var(--violet)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>风合手绘</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          把口播稿变成手绘动画故事片 · 297 种画风 · 30 套配色
        </span>
        <div className="ml-auto flex items-center gap-1 rounded-lg p-0.5"
          style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
          <button onClick={() => setMode("simple")}
            className="rounded-md"
            style={{
              padding: "4px 12px", fontSize: 11.5,
              background: mode === "simple" ? "var(--surface)" : "transparent",
              color: mode === "simple" ? "var(--violet)" : "var(--muted)",
              fontWeight: mode === "simple" ? 700 : 500,
            }}>简单版</button>
          <button onClick={() => setMode("pick")}
            className="rounded-md"
            style={{
              padding: "4px 12px", fontSize: 11.5,
              background: mode === "pick" ? "var(--surface)" : "transparent",
              color: mode === "pick" ? "var(--violet)" : "var(--muted)",
              fontWeight: mode === "pick" ? 700 : 500,
            }}>专业版</button>
        </div>
        <button onClick={load} className="flex items-center gap-1 rounded-lg"
          style={{ padding: "4px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
          <RefreshCw size={11} /> 刷新
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        {mode === "simple" ? (
          <HanddrawnSimple
            onPro={(pid) => {
              const p = list.find((x) => x.id === pid);
              if (p) setCur(p as unknown as HdProject);
            }}
            onPickExisting={() => setMode("pick")}
          />
        ) : (
        <div className="mx-auto" style={{ maxWidth: 820 }}>
          {loading && (
            <p style={{ fontSize: 12.5, color: "var(--faint)", textAlign: "center", padding: "40px 0" }}>读取中…</p>
          )}

          {!loading && list.length === 0 && (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Film size={26} style={{ color: "var(--faint)", margin: "0 auto 10px" }} />
              <p style={{ fontSize: 13, color: "var(--text-dim)" }}>还没有可做成手绘的稿子</p>
              <p style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6, lineHeight: 1.9 }}>
                先去「内容工厂」用客户真实提问生成一条口播稿<br />
                回来这里就能把它做成手绘视频
              </p>
            </div>
          )}

          {!loading && list.length > 0 && (
            <>
              <div className="mb-3 flex items-center gap-2">
                <span style={{ width: 3, height: 13, background: "var(--violet)", borderRadius: 2 }} />
                <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>选一条稿子做手绘</span>
                <span style={{ fontSize: 11, color: "var(--faint)" }}>共 {list.length} 条</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {list.map((p) => {
                  const done = !!p.videoPath;
                  const started = !!p.hdStoryboard;
                  return (
                    <button key={p.id}
                      onClick={() => setCur(p as unknown as HdProject)}
                      className="flex items-center gap-3 rounded-xl px-4 py-3 text-left"
                      style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                      <span className="flex items-center justify-center rounded-lg shrink-0"
                        style={{ width: 34, height: 34, background: "var(--violet)14", color: "var(--violet)" }}>
                        <PenTool size={15} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{p.title}</span>
                          {done && <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--ok)14", color: "var(--ok)", fontWeight: 700 }}>已成片</span>}
                          {!done && started && <span className="rounded" style={{ padding: "0 5px", fontSize: 9.5, background: "var(--warn)14", color: "var(--warn)", fontWeight: 700 }}>制作中</span>}
                        </div>
                        <div className="truncate" style={{ fontSize: 11, color: "var(--faint)", marginTop: 2 }}>
                          {p.lines[0] || "（无台词）"}
                        </div>
                      </div>
                      <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{p.lines.length} 句</span>
                      <ChevronRight size={14} style={{ color: "var(--faint)" }} />
                    </button>
                  );
                })}
              </div>
              <p className="mt-4 text-center" style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.9 }}>
                <Sparkles size={10} style={{ display: "inline", marginRight: 4 }} />
                手绘流程：分镜 → 生成画面 → 配音 → 渲染成片，全流程在本机完成
              </p>
            </>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
