import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, ChevronLeft, Check, Clapperboard, Image as ImageIcon, Loader2,
  Mic, PenTool, Play, RefreshCw, Sparkles,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 手绘视频流程：分镜 → 素材 → 审图 → 配音 → 渲染
 */

export type Scene = {
  id: string;
  text: string;
  narration: string;
  visual: string;
  shot: string;
  duration_sec: number;
  person?: boolean | string;
  assets?: { text_image?: string | null; color?: string | null };
};

export type HdProject = {
  id: string; slug: string; title: string; lines: string[];
  form?: string; hdStoryboard?: { scenes?: Scene[] }; hdAssetDir?: string;
  videoPath?: string; status?: string;
};

type Progress = { projectId: string; level: string; message: string; videoPath?: string };

type Props = {
  project: HdProject;
  onDone: () => void;
  onBack: () => void;
};

export default function HanddrawnFlow({ project, onDone, onBack }: Props) {
  const toast = useToast();
  const [scenes, setScenes] = useState<Scene[]>(project.hdStoryboard?.scenes ?? []);
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [imgs, setImgs] = useState<Record<string, { text?: string; color?: string }>>({});
  const [ratio, setRatio] = useState<"3:4" | "9:16">("3:4");
  const [transition, setTransition] = useState<"cut" | "page-flip">("page-flip");
  const [withIntro, setWithIntro] = useState(true);
  const [withBgm, setWithBgm] = useState(true);
  const unlisten = useRef<null | (() => void)>(null);

  // 进度订阅
  useEffect(() => {
    (async () => {
      const un = await onEvent<Progress>("hd-progress", (p) => {
        if (!p || p.projectId !== project.id) return;
        setProgress(p);
        if (p.level === "done") {
          toast("ok", "手绘成片完成");
          setBusy("");
          onDone();
        } else if (p.level === "error") {
          toast("error", p.message);
          setBusy("");
        } else if (p.level === "assets-done" || p.level === "voice-done") {
          toast("ok", p.message);
          setBusy("");
        }
      });
      unlisten.current = un;
    })();
    return () => unlisten.current?.();
  }, [project.id, toast, onDone]);

  // 载入图片
  const loadImg = useCallback(async (sceneId: string) => {
    const r: { text?: string; color?: string } = {};
    try { r.text = await api.hdReadImage(project.id, sceneId, "text"); } catch { /* 可能还没生成 */ }
    try { r.color = await api.hdReadImage(project.id, sceneId, "color"); } catch { /* 同上 */ }
    setImgs((m) => ({ ...m, [sceneId]: r }));
  }, [project.id]);

  useEffect(() => {
    if (scenes.length > 0) loadImg(scenes[0].id);
  }, [scenes, loadImg]);

  async function genStoryboard() {
    setBusy("story");
    try {
      const r = await api.hdGenerateStoryboard(project.id);
      setScenes((r.scenes ?? []) as Scene[]);
      toast("ok", `已生成 ${r.sceneCount} 个场景，共约 ${r.totalDuration} 秒`);
      onDone();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function genAssets() {
    setBusy("assets");
    setProgress({ projectId: project.id, level: "info", message: "正在生成插画…" });
    try {
      await api.hdGenerateAssets(project.id);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  async function regen(sceneId: string) {
    setBusy(`regen-${sceneId}`);
    try {
      await api.hdRegenScene(project.id, sceneId);
      await loadImg(sceneId);
      toast("ok", `场景 ${sceneId} 已重新生成`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function genVoice() {
    setBusy("voice");
    try {
      await api.hdGenerateVoice(project.id);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  async function render() {
    setBusy("render");
    try {
      await api.hdRender(project.id, { ratio, transition, withIntro, withBgm });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  const total = scenes.reduce((n, s) => n + (s.duration_sec || 0), 0);
  const cur = scenes[reviewIdx];
  const curImg = cur ? imgs[cur.id] : undefined;

  // 步骤状态
  const hasStoryboard = scenes.length > 0;
  const hasAssets = scenes.length > 0 && scenes.every((s) => s.assets?.color);

  return (
    <div className="flex flex-col h-full">
      {/* 顶部 */}
      <div className="flex items-center gap-3 px-4 py-2.5 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <button onClick={onBack} className="flex items-center gap-1"
          style={{ fontSize: 12, color: "var(--muted)" }}>
          <ChevronLeft size={13} /> 返回
        </button>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{project.title}</span>
        <span className="rounded px-2 py-0.5" style={{ fontSize: 10.5, background: "var(--accent-soft)", color: "var(--accent)" }}>
          手绘 · {scenes.length} 场景 · {total.toFixed(0)}秒
        </span>
        <div className="ml-auto flex items-center gap-2">
          <select value={ratio} onChange={(e) => setRatio(e.target.value as "3:4" | "9:16")}
            style={{ fontSize: 11.5, padding: "3px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }}>
            <option value="3:4">3:4 画册感</option>
            <option value="9:16">9:16 满屏</option>
          </select>
          <select value={transition} onChange={(e) => setTransition(e.target.value as "cut" | "page-flip")}
            style={{ fontSize: 11.5, padding: "3px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)" }}>
            <option value="page-flip">翻页转场</option>
            <option value="cut">硬切</option>
          </select>
          <label className="flex items-center gap-1 cursor-pointer" style={{ fontSize: 11, color: "var(--text-dim)" }}>
            <input type="checkbox" checked={withIntro} onChange={(e) => setWithIntro(e.target.checked)} style={{ accentColor: "var(--accent)" }} />
            片头片尾
          </label>
          <label className="flex items-center gap-1 cursor-pointer" style={{ fontSize: 11, color: "var(--text-dim)" }}>
            <input type="checkbox" checked={withBgm} onChange={(e) => setWithBgm(e.target.checked)} style={{ accentColor: "var(--accent)" }} />
            BGM
          </label>
        </div>
      </div>

      {/* 进度 */}
      {progress && busy && (
        <div className="px-4 py-2 shrink-0" style={{ background: "var(--accent-soft)", borderBottom: "1px solid var(--accent-line)" }}>
          <div className="flex items-center gap-2">
            <Loader2 size={12} className="animate-spin" style={{ color: "var(--accent)" }} />
            <span style={{ fontSize: 11.5, color: "var(--accent)" }}>{progress.message}</span>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {/* 步骤 1：分镜 */}
        {!hasStoryboard && (
          <div className="py-10 text-center">
            <PenTool size={28} style={{ color: "var(--faint)", margin: "0 auto 10px" }} />
            <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 6 }}>
              还没有分镜
            </p>
            <p style={{ fontSize: 11.5, color: "var(--faint)", marginBottom: 14, lineHeight: 1.8 }}>
              AI 会把你现有的 4 段口播稿拆成 8-14 个短场景，<br />
              每个场景配一句手写字 + 一幅水墨插画
            </p>
            <button onClick={genStoryboard} disabled={busy === "story"}
              className="flex items-center gap-2 rounded-lg mx-auto"
              style={{ padding: "8px 18px", fontSize: 13, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
              {busy === "story" ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {busy === "story" ? "拆场景中…" : "生成分镜"}
            </button>
          </div>
        )}

        {/* 分镜列表 */}
        {hasStoryboard && (
          <>
            <div className="flex items-center gap-2 mb-2">
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-dim)" }}>分镜</span>
              <button onClick={genStoryboard} disabled={!!busy}
                style={{ fontSize: 11, color: "var(--accent)" }}>重新拆</button>
              <div className="ml-auto flex items-center gap-2">
                {!hasAssets && (
                  <button onClick={genAssets} disabled={!!busy}
                    className="flex items-center gap-1.5 rounded-lg"
                    style={{ padding: "5px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                    {busy === "assets" ? <Loader2 size={12} className="animate-spin" /> : <ImageIcon size={12} />}
                    {busy === "assets" ? "生成中…" : "生成全部素材"}
                  </button>
                )}
                {hasAssets && (
                  <>
                    <button onClick={genVoice} disabled={!!busy}
                      className="flex items-center gap-1.5 rounded-lg"
                      style={{ padding: "5px 12px", fontSize: 12, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                      {busy === "voice" ? <Loader2 size={12} className="animate-spin" /> : <Mic size={12} />}
                      配音
                    </button>
                    <button onClick={render} disabled={!!busy}
                      className="flex items-center gap-1.5 rounded-lg"
                      style={{ padding: "5px 14px", fontSize: 12, fontWeight: 600, background: "var(--ok)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                      {busy === "render" ? <Loader2 size={12} className="animate-spin" /> : <Clapperboard size={12} />}
                      {busy === "render" ? "渲染中…" : "渲染成片"}
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* 场景网格 */}
            <div className="grid gap-1.5 mb-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(56px, 1fr))" }}>
              {scenes.map((s, i) => {
                const ready = !!s.assets?.color;
                const on = reviewIdx === i;
                return (
                  <button key={s.id} onClick={() => { setReviewIdx(i); loadImg(s.id); }}
                    className="rounded text-center"
                    style={{
                      padding: "5px 2px", fontSize: 11,
                      background: on ? "var(--accent)" : ready ? "var(--surface-2)" : "var(--surface)",
                      color: on ? "#fff" : ready ? "var(--text-dim)" : "var(--faint)",
                      border: `1px solid ${on ? "var(--accent)" : "var(--line)"}`,
                      fontWeight: on ? 700 : 500,
                    }}>
                    {s.id}
                    {ready && !on && <Check size={9} style={{ marginLeft: 2 }} />}
                  </button>
                );
              })}
            </div>

            {/* 审图区 */}
            {cur && (
              <div className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <div className="flex items-center gap-2 mb-2">
                  <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>场景 {cur.id}</span>
                  <span style={{ fontSize: 11, color: "var(--faint)" }}>{cur.duration_sec?.toFixed(1)}秒</span>
                  <div className="ml-auto flex gap-1.5">
                    <button onClick={() => regen(cur.id)} disabled={!!busy}
                      className="flex items-center gap-1 rounded"
                      style={{ padding: "3px 9px", fontSize: 11, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                      {busy === `regen-${cur.id}` ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
                      重生成
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 mb-2">
                  {/* 手写字 */}
                  <div>
                    <div style={{ fontSize: 10.5, color: "var(--faint)", marginBottom: 3 }}>手写字</div>
                    <div className="rounded flex items-center justify-center"
                      style={{ background: "#fff", border: "1px solid var(--line)", minHeight: 64, padding: 4 }}>
                      {curImg?.text
                        ? <img src={curImg.text} alt="" style={{ maxWidth: "100%", maxHeight: 70 }} />
                        : <span style={{ fontSize: 10.5, color: "#bbb" }}>未生成</span>}
                    </div>
                  </div>
                  {/* 插画 */}
                  <div>
                    <div style={{ fontSize: 10.5, color: "var(--faint)", marginBottom: 3 }}>插画</div>
                    <div className="rounded flex items-center justify-center"
                      style={{ background: "#fff", border: "1px solid var(--line)", minHeight: 64, padding: 4 }}>
                      {curImg?.color
                        ? <img src={curImg.color} alt="" style={{ maxWidth: "100%", maxHeight: 70 }} />
                        : <span style={{ fontSize: 10.5, color: "#bbb" }}>未生成</span>}
                    </div>
                  </div>
                </div>

                <div style={{ fontSize: 11.5, color: "var(--text)", lineHeight: 1.7, marginBottom: 4 }}>
                  <b>文字：</b>{cur.text?.replace(/\n/g, " / ")}
                </div>
                <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.6 }}>
                  <b>画面：</b>{cur.visual}
                </div>
              </div>
            )}

            {/* 提示 */}
            {!hasAssets && (
              <div className="mt-3 flex items-start gap-2 rounded-lg px-3 py-2"
                style={{ background: "rgba(217,138,0,.06)", border: "1px solid rgba(217,138,0,.2)" }}>
                <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
                <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
                  点「生成全部素材」后，每个场景会出 2 张图（手写字 + 插画）。
                  生成完请逐张审图——中文字可能有错，点「重生成」返工。
                </span>
              </div>
            )}
            {hasAssets && (
              <div className="mt-3 rounded-lg px-3 py-2"
                style={{ background: "rgba(24,160,88,.06)", border: "1px solid rgba(24,160,88,.2)" }}>
                <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
                  素材齐了。建议先「配音」再「渲染成片」，这样成片直接带声音。
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
