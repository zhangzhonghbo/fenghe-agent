import { useCallback, useEffect, useState } from "react";
import { Film, Loader2, Play, RefreshCw, Scissors, Sparkles, Wand2 } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";

type Video = { path: string; name: string; sizeMb: number; mtime: number };
type Op = { op: string; start?: number; end?: number; aspect?: string; rate?: number; desc?: string };

const OP_LABEL: Record<string, string> = {
  trim: "截取片段", scale: "改画幅", mute: "去声音", speed: "变速",
  extractAudio: "提取音频", compress: "压缩", thumbnail: "导出封面", fade: "淡入淡出",
};

/** 六个常用场景：点一下就出结果，不用说话 */
const SCENES: { key: string; icon: string; title: string; sub: string; ops: (d: number) => Op[] }[] = [
  { key: "vertical", icon: "📱", title: "转成竖版", sub: "发抖音、视频号",
    ops: () => [{ op: "scale", aspect: "9:16", desc: "转竖版 9:16" }] },
  { key: "trimhead", icon: "✂", title: "剪掉开头", sub: "去掉废话和铺垫",
    ops: (d) => [{ op: "trim", start: Math.min(10, d * 0.15), end: 0, desc: "剪掉开头" }] },
  { key: "compress", icon: "🗜", title: "压缩变小", sub: "发微信不卡",
    ops: () => [{ op: "compress", desc: "压缩体积" }] },
  { key: "mute", icon: "🔇", title: "去掉声音", sub: "配自己的音乐",
    ops: () => [{ op: "mute", desc: "静音" }] },
  { key: "cover", icon: "🖼", title: "导出封面", sub: "做封面图",
    ops: () => [{ op: "thumbnail", desc: "第 1 秒截图" }] },
  { key: "audio", icon: "🎵", title: "提取音频", sub: "只要声音",
    ops: () => [{ op: "extractAudio", desc: "提取音轨" }] },
  { key: "subs", icon: "💬", title: "加字幕", sub: "把文字烧进画面",
    ops: () => [] },
];

const QUICK = [
  "去掉前 10 秒",
  "改成竖版（9:16）",
  "只保留 15 到 45 秒",
  "压缩一下，文件太大了",
  "去掉声音，只留画面",
  "导出一张封面图",
];

/** 风合剪辑：一句话指挥 ffmpeg */
export default function Clip() {
  const toast = useToast();
  const [videos, setVideos] = useState<Video[]>([]);
  const [cur, setCur] = useState<Video | null>(null);
  const [duration, setDuration] = useState(0);
  const [ask, setAsk] = useState("");
  const [ops, setOps] = useState<Op[] | null>(null);
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState("");
  const [mode, setMode] = useState<"scene" | "talk">("scene");
  const [subsOpen, setSubsOpen] = useState(false);
  const [subsText, setSubsText] = useState("");
  const [subsStyle, setSubsStyle] = useState("normal");
  const [composeMode, setComposeMode] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [introText, setIntroText] = useState("");
  const [outroText, setOutroText] = useState("");
  const [running, setRunning] = useState("");
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [showAllVideos, setShowAllVideos] = useState(false);
  const [mine, setMine] = useState<Video[]>(() => {
    try { return JSON.parse(localStorage.getItem("fh_clip_mine") || "[]"); } catch { return []; }
  });

  const load = useCallback(async () => {
    try {
      const r = await api.clipVideos();
      const ws = (r.videos ?? []) as Video[];
      // 工作区里的 + 用户自己加的（去重）
      const saved: Video[] = (() => { try { return JSON.parse(localStorage.getItem("fh_clip_mine") || "[]"); } catch { return []; } })();
      const seen = new Set(ws.map((x) => x.path));
      setVideos([...saved.filter((x) => !seen.has(x.path)), ...ws]);
    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
  }, [toast]);

  async function addOwn() {
    try {
      const r = await api.clipPickFiles();
      if (!r.ok || r.paths.length === 0) return;
      const added = r.paths as Video[];
      const next = [...added, ...mine.filter((m) => !added.some((a) => a.path === m.path))];
      setMine(next);
      try { localStorage.setItem("fh_clip_mine", JSON.stringify(next)); } catch { /* ignore */ }
      setVideos((v) => [...added.filter((a) => !v.some((x) => x.path === a.path)), ...v]);
      toast("ok", `加了 ${added.length} 个视频`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => { load(); }, [load]);

  // 视频缩略图（懒加载前 12 个）
  useEffect(() => {
    videos.slice(0, 12).forEach((v) => {
      if (thumbs[v.path]) return;
      api.clipThumb(v.path).then((r) => {
        if (r.ok && r.dataUrl) setThumbs((m) => ({ ...m, [v.path]: r.dataUrl }));
      }).catch(() => {});
    });
  }, [videos]);

  async function pick(v: Video) {
    setCur(v);
    setOps(null);
    setResult("");
    try {
      const p = await api.clipProbe(v.path);
      setDuration(p.duration ?? 0);
    } catch { setDuration(0); }
  }

  async function plan() {
    if (!ask.trim()) return;
    setBusy("plan");
    setOps(null);
    try {
      const r = await api.clipPlan(ask, duration || undefined);
      setOps((r.steps ?? []) as Op[]);
      setSummary(r.summary ?? "");
      if ((r.steps ?? []).length === 0) toast("error", r.summary || "没听懂，换个说法");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function runScene(sc: typeof SCENES[number]) {
    if (!cur) return;
    if (sc.key === "subs") { setSubsOpen(true); return; }
    setRunning(sc.key);
    setResult("");
    try {
      const r = await api.clipRun(cur.path, sc.ops(duration || 60));
      setResult(r.output);
      toast("ok", `${sc.title} 完成`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setRunning(""); }
  }

  async function doCompose() {
    if (picked.length === 0) { toast("error", "先勾选要拼接的视频（至少 1 个）"); return; }
    setBusy("compose");
    try {
      const r = await api.clipCompose(picked, introText || undefined, outroText || undefined, 2.5);
      setResult(r.output);
      toast("ok", `拼好了：${r.segments} 段`);
      setComposeMode(false);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  function togglePick(p: string) {
    setPicked((v) => v.includes(p) ? v.filter((x) => x !== p) : [...v, p]);
  }

  async function burnSubs() {
    if (!cur || subsText.trim().length < 4) {
      toast("error", "先写点字幕文字（用句号断句）");
      return;
    }
    setRunning("subs");
    setResult("");
    try {
      const r = await api.clipSubtitles(cur.path, subsText, subsStyle);
      setResult(r.output);
      toast("ok", `字幕烧好了（${r.lines} 句），SRT 也存了一份`);
      setSubsOpen(false);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setRunning(""); }
  }

  async function run() {
    if (!cur || !ops || ops.length === 0) return;
    setBusy("run");
    try {
      const r = await api.clipRun(cur.path, ops);
      setResult(r.output);
      toast("ok", `剪好了（${r.steps} 步）`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Scissors size={15} style={{ color: "var(--brick, #A84B35)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>风合剪辑</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>用一句话指挥剪辑，不用学软件</span>
        <button onClick={load} className="ml-auto flex items-center gap-1 rounded-lg"
          style={{ padding: "4px 10px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
          <RefreshCw size={11} /> 刷新
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 820 }}>
          {/* 选视频 */}
          <div className="mb-2 flex items-center gap-2">
            <span style={{ width: 3, height: 13, background: "var(--accent)", borderRadius: 2 }} />
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>选一个视频</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>共 {videos.length} 个</span>
            <button onClick={() => { setComposeMode((v) => !v); setResult(""); }}
              className="ml-auto flex items-center gap-1 rounded-lg"
              style={{
                padding: "4px 12px", fontSize: 11.5, fontWeight: 600,
                background: composeMode ? "var(--violet)" : "var(--surface-2)",
                color: composeMode ? "#fff" : "var(--text-dim)",
                border: "1px solid var(--line)",
              }}>
              🧩 拼接 / 片头片尾
            </button>
            <button onClick={addOwn} className="flex items-center gap-1 rounded-lg"
              style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
              + 添加素材
            </button>
          </div>
          {videos.length === 0 ? (
            <div className="rounded-xl py-12 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Film size={24} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
              <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>工作区里没有视频</p>
              <p style={{ fontSize: 11, color: "var(--faint)", marginTop: 4, marginBottom: 12 }}>手绘出片后会自动出现在这里</p>
              <button onClick={addOwn} className="rounded-lg"
                style={{ padding: "6px 16px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
                + 从电脑里选视频
              </button>
            </div>
          ) : (
            <>
              <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))" }}>
                {(showAllVideos ? videos : videos.slice(0, 8)).map((v) => (
                  <button key={v.path} onClick={() => composeMode ? togglePick(v.path) : pick(v)}
                    className="rounded-xl overflow-hidden text-left"
                    style={{
                      border: `2px solid ${cur?.path === v.path ? "var(--accent)" : "var(--line)"}`,
                      background: "var(--surface)",
                    }}>
                    <div style={{ height: 84, background: "#1a1a1a", position: "relative", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
                      {thumbs[v.path]
                        ? <img src={thumbs[v.path]} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        : <Film size={18} style={{ color: "#555" }} />}
                      <span style={{ position: "absolute", right: 4, bottom: 4, fontSize: 9, background: "rgba(0,0,0,.6)", color: "#fff", padding: "0 4px", borderRadius: 3 }}>
                        {v.sizeMb}MB
                      </span>
                      {composeMode && (
                        <span style={{
                          position: "absolute", left: 4, top: 4, width: 16, height: 16, borderRadius: 8,
                          background: picked.includes(v.path) ? "var(--violet)" : "rgba(0,0,0,.5)",
                          color: "#fff", fontSize: 10, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center",
                        }}>{picked.includes(v.path) ? picked.indexOf(v.path) + 1 : ""}</span>
                      )}
                    </div>
                    <div style={{ padding: "6px 8px" }}>
                      <div className="truncate" style={{ fontSize: 11, fontWeight: 600, color: "var(--text)" }}>{v.name}</div>
                    </div>
                  </button>
                ))}
              </div>
              {videos.length > 8 && (
                <button onClick={() => setShowAllVideos((x) => !x)}
                  className="mt-2 w-full rounded-lg py-1.5"
                  style={{ fontSize: 10.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                  {showAllVideos ? "收起" : `还有 ${videos.length - 8} 个，全部展开`}
                </button>
              )}
            </>
          )}

          {composeMode && (
            <div className="mt-3 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--violet)44" }}>
              <div className="flex items-center gap-2 mb-2">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>🧩 拼接顺序</span>
                <span style={{ fontSize: 10.5, color: "var(--faint)" }}>点上面的视频按顺序勾选，数字就是播放顺序</span>
                {picked.length > 0 && (
                  <button onClick={() => setPicked([])} className="ml-auto" style={{ fontSize: 10.5, color: "var(--faint)" }}>清空</button>
                )}
              </div>
              {picked.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {picked.map((p, i) => (
                    <span key={p} className="flex items-center gap-1 rounded-full"
                      style={{ padding: "1px 8px", fontSize: 10, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                      {i + 1}. {p.split("/").pop()?.slice(0, 12)}
                      <button onClick={() => togglePick(p)} style={{ color: "var(--danger)" }}>×</button>
                    </span>
                  ))}
                </div>
              )}
              <div className="grid gap-2 mb-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
                <div>
                  <label style={{ fontSize: 10.5, color: "var(--muted)", display: "block", marginBottom: 3 }}>片头文字（留空不加）</label>
                  <input value={introText} onChange={(e) => setIntroText(e.target.value)}
                    placeholder="例如：风合 · 老板夜读"
                    style={{ width: "100%", padding: "4px 9px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
                </div>
                <div>
                  <label style={{ fontSize: 10.5, color: "var(--muted)", display: "block", marginBottom: 3 }}>片尾文字</label>
                  <input value={outroText} onChange={(e) => setOutroText(e.target.value)}
                    placeholder="例如：关注我 少踩坑"
                    style={{ width: "100%", padding: "4px 9px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
                </div>
              </div>
              <button onClick={doCompose} disabled={busy === "compose" || picked.length === 0}
                className="rounded-lg"
                style={{
                  padding: "7px 20px", fontSize: 12.5, fontWeight: 700,
                  background: "var(--violet)", color: "#fff",
                  opacity: busy === "compose" || picked.length === 0 ? 0.5 : 1,
                }}>
                {busy === "compose" ? "拼接中…" : `开始拼接（${picked.length} 段${introText ? " + 片头" : ""}${outroText ? " + 片尾" : ""}）`}
              </button>
            </div>
          )}

          {/* 场景卡 / 对话 切换 */}
          {cur && (
            <div className="mt-4 mb-2 flex items-center gap-2">
              <span style={{ width: 3, height: 13, background: "var(--violet)", borderRadius: 2 }} />
              <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>你想做什么</span>
              <div className="ml-auto flex items-center gap-1 rounded-lg p-0.5"
                style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                <button onClick={() => setMode("scene")} className="rounded-md"
                  style={{ padding: "3px 11px", fontSize: 11, background: mode === "scene" ? "var(--surface)" : "transparent", color: mode === "scene" ? "var(--violet)" : "var(--muted)", fontWeight: mode === "scene" ? 700 : 500 }}>常用场景</button>
                <button onClick={() => setMode("talk")} className="rounded-md"
                  style={{ padding: "3px 11px", fontSize: 11, background: mode === "talk" ? "var(--surface)" : "transparent", color: mode === "talk" ? "var(--violet)" : "var(--muted)", fontWeight: mode === "talk" ? 700 : 500 }}>我自己说</button>
              </div>
            </div>
          )}

          {cur && subsOpen && (
            <div className="mt-2 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--violet)44" }}>
              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>💬 字幕样式</span>
                {[
                  { k: "normal", label: "标准白字" },
                  { k: "large", label: "大字" },
                  { k: "yellow", label: "黄色" },
                  { k: "bar", label: "黑底条" },
                  { k: "top", label: "顶部" },
                  { k: "center", label: "居中" },
                ].map((o) => (
                  <button key={o.k} onClick={() => setSubsStyle(o.k)}
                    className="rounded-full"
                    style={{
                      padding: "2px 10px", fontSize: 10.5,
                      background: subsStyle === o.k ? "var(--violet)" : "var(--surface-2)",
                      color: subsStyle === o.k ? "#fff" : "var(--text-dim)",
                      border: "1px solid var(--line)",
                      fontWeight: subsStyle === o.k ? 700 : 500,
                    }}>{o.label}</button>
                ))}
              </div>
              <div className="flex items-center gap-2 mb-1.5">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>字幕文字</span>
                <span style={{ fontSize: 10.5, color: "var(--faint)" }}>用句号断句，会自动按字数分配时间</span>
                <button onClick={() => setSubsOpen(false)} className="ml-auto" style={{ fontSize: 10.5, color: "var(--faint)" }}>关闭</button>
              </div>
              <textarea value={subsText} onChange={(e) => setSubsText(e.target.value)}
                rows={5}
                placeholder={"把要说的话写在这里，一句一行或用句号断开。\n比如：咨询量翻倍，为什么不赚钱。因为来的都是只问不买的客户。"}
                style={{ width: "100%", padding: "8px 10px", fontSize: 12, lineHeight: 1.8, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none", resize: "vertical", fontFamily: "inherit" }} />
              <div className="mt-1.5 flex items-center gap-2">
                <span style={{ fontSize: 10, color: "var(--faint)" }}>
                  {subsText.split(/[。！？\n]/).filter((x) => x.trim().length >= 2).length} 句
                </span>
                <button onClick={burnSubs} disabled={running === "subs"}
                  className="ml-auto rounded-lg"
                  style={{ padding: "6px 18px", fontSize: 12, fontWeight: 700, background: "var(--violet)", color: "#fff", opacity: running === "subs" ? 0.6 : 1 }}>
                  {running === "subs" ? "烧字幕中…" : "开始烧字幕"}
                </button>
              </div>
            </div>
          )}

          {cur && mode === "scene" && (
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))" }}>
              {SCENES.map((sc) => (
                <button key={sc.key} onClick={() => runScene(sc)} disabled={!!running}
                  className="rounded-xl px-3.5 py-3 text-left"
                  style={{ background: "var(--surface)", border: "1px solid var(--line)", opacity: running && running !== sc.key ? 0.5 : 1 }}>
                  <div style={{ fontSize: 19 }}>{sc.icon}</div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)", marginTop: 4 }}>{sc.title}</div>
                  <div style={{ fontSize: 10, color: "var(--faint)", marginTop: 1 }}>
                    {running === sc.key ? "处理中…" : sc.sub}
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* 一句话指令 */}
          {cur && mode === "talk" && (
            <>
              <div className="mt-1 mb-2 flex items-center gap-2">
                <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>说一句要剪什么</span>
                {duration > 0 && <span style={{ fontSize: 11, color: "var(--faint)" }}>时长 {duration.toFixed(0)} 秒</span>}
              </div>
              <div className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <div className="flex items-center gap-1.5">
                  <input value={ask} onChange={(e) => setAsk(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") plan(); }}
                    placeholder="例如：去掉前 10 秒，改成竖版"
                    style={{ flex: 1, padding: "7px 10px", fontSize: 12.5, borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none" }} />
                  <button onClick={plan} disabled={busy === "plan" || !ask.trim()}
                    className="flex items-center gap-1 rounded-lg"
                    style={{ padding: "7px 14px", fontSize: 12, fontWeight: 700, background: "var(--violet)", color: "#fff", opacity: busy === "plan" || !ask.trim() ? 0.5 : 1 }}>
                    {busy === "plan" ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />} 解析
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {QUICK.map((q) => (
                    <button key={q} onClick={() => setAsk(q)}
                      className="rounded-full"
                      style={{ padding: "2px 9px", fontSize: 10.5, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* 操作预览 */}
          {ops && ops.length > 0 && (
            <div className="mt-3 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--violet)44" }}>
              <div className="flex items-center gap-2 mb-2">
                <Sparkles size={12} style={{ color: "var(--violet)" }} />
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>要这样剪</span>
                <span style={{ fontSize: 11, color: "var(--faint)" }}>{summary}</span>
              </div>
              <div className="flex flex-col gap-1">
                {ops.map((o, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
                    style={{ background: "var(--surface-2)" }}>
                    <span style={{ fontSize: 10, fontWeight: 800, color: "var(--violet)" }}>{i + 1}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>{OP_LABEL[o.op] ?? o.op}</span>
                    <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                      {o.op === "trim" && `${o.start ?? 0}s → ${o.end ? o.end + "s" : "结尾"}`}
                      {o.op === "scale" && (o.aspect || "")}
                      {o.op === "speed" && `${o.rate ?? 1}x`}
                      {o.desc && o.op !== "trim" && o.op !== "scale" ? o.desc : ""}
                    </span>
                  </div>
                ))}
              </div>
              <button onClick={run} disabled={busy === "run"}
                className="mt-2.5 flex items-center gap-1.5 rounded-lg"
                style={{ padding: "7px 18px", fontSize: 12.5, fontWeight: 700, background: "var(--ok)", color: "#fff", opacity: busy === "run" ? 0.6 : 1 }}>
                {busy === "run" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                {busy === "run" ? "剪…" : "开始剪"}
              </button>
            </div>
          )}

          {/* 结果 */}
          {result && (
            <div className="mt-3 rounded-xl p-3" style={{ background: "rgba(53,181,134,.07)", border: "1px solid rgba(53,181,134,.25)" }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--ok)", marginBottom: 4 }}>✅ 剪好了</div>
              <div className="truncate" style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 8 }}>{result}</div>
              <div className="flex gap-1.5">
                <button onClick={() => api.revealFile(result).catch(() => {})}
                  className="rounded"
                  style={{ padding: "3px 12px", fontSize: 11, fontWeight: 600, background: "var(--ok)", color: "#fff" }}>
                  在访达中显示
                </button>
                <button onClick={() => { navigator.clipboard.writeText(result); toast("ok", "路径已复制"); }}
                  className="rounded"
                  style={{ padding: "3px 12px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)" }}>
                  复制路径
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
