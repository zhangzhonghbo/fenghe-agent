import { useEffect, useRef, useState } from "react";
import {
  Check, ChevronRight, Download, Loader2, PenTool, Play, RefreshCw, Settings2, Sparkles,
} from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "./UI";
import { onEvent } from "../lib/events";

/**
 * 手绘 · 客户模式
 * 用户只做三件事：写故事 / 选画风 / 点生成。其余技术流程自动跑完。
 */

type Style = {
  id: string; name: string; group: string; summary: string;
  bestFor: string[]; img: string; example: string;
};

/** 首页展示的推荐风格（有示例图的） */
const FEATURED = ["colored-pencil-diary"];

type Step = { key: string; label: string; state: "wait" | "run" | "done" };

const INIT_STEPS: Step[] = [
  { key: "script", label: "写好剧本", state: "wait" },
  { key: "paint", label: "画画面", state: "wait" },
  { key: "voice", label: "配音", state: "wait" },
  { key: "render", label: "合成视频", state: "wait" },
];

export default function HanddrawnSimple({ onPro, onPickExisting }: {
  onPro: (projectId: string) => void;
  onPickExisting: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState("colored-pencil-diary");
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<Step[]>(INIT_STEPS);
  const [log, setLog] = useState("");
  const [percent, setPercent] = useState(0);
  const [result, setResult] = useState<{ video: string; slug: string; projectId: string } | null>(null);
  const [env, setEnv] = useState<{ ok: boolean; missing: string[] } | null>(null);
  const [styles, setStyles] = useState<Style[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [group, setGroup] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [withBgm, setWithBgm] = useState(true);
  const unlisten = useRef<null | (() => void)>(null);

  useEffect(() => {
    api.hdCheckEnv().then((e) => setEnv({ ok: e.ok, missing: e.missing ?? [] })).catch(() => setEnv({ ok: false, missing: [] }));
    api.hdListStyles().then((r) => {
      const items = (r.items ?? []).map((x) => ({
        id: x.id,
        name: (x.name_zh || x.id).replace(/（默认）$/, ""),
        group: x.group || "其他",
        summary: x.summary || "",
        bestFor: x.best_for ?? [],
        img: "",
        example: x.example_image || "",
      }));
      setStyles(items);
      const gs: string[] = [];
      items.forEach((x) => { if (!gs.includes(x.group)) gs.push(x.group); });
      setGroups(gs);
      // 加载前 12 张示例图
      items.slice(0, 12).forEach((it) => {
        if (!it.example) return;
        api.hdStyleImage(it.example).then((r2) => {
          if (r2.ok && r2.dataUrl) setStyles((all) => all.map((y) => y.id === it.id ? { ...y, img: r2.dataUrl } : y));
        }).catch(() => {});
      });
    }).catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      unlisten.current = await onEvent<{ level: string; message: string }>("hd-progress", (p) => {
        if (!p) return;
        setLog(p.message);
        // 根据后端阶段推进步骤
        if (p.message.includes("插画") || p.message.includes("画面")) {
          setSteps((s) => s.map((x) => x.key === "paint" ? { ...x, state: "run" } : x.key === "script" ? { ...x, state: "done" } : x));
          setPercent((v) => Math.max(v, 30));
        } else if (p.message.includes("文字")) {
          setPercent((v) => Math.max(v, 55));
        } else if (p.message.includes("配音")) {
          setSteps((s) => s.map((x) => x.key === "voice" ? { ...x, state: "run" } : x.key === "paint" ? { ...x, state: "done" } : x));
          setPercent((v) => Math.max(v, 70));
        } else if (p.message.includes("渲染") || p.message.includes("合成")) {
          setSteps((s) => s.map((x) => x.key === "render" ? { ...x, state: "run" } : x.key === "voice" ? { ...x, state: "done" } : x));
          setPercent((v) => Math.max(v, 82));
        }
      });
    })();
    return () => unlisten.current?.();
  }, []);

  function splitLines(t: string): string[] {
    return t.split(/[。！？\n]/).map((s) => s.trim()).filter((s) => s.length >= 4);
  }

  async function generate() {
    const lines = splitLines(text);
    if (lines.length < 3) {
      toast("error", "故事太短了，至少写 3 句话（每句 4 字以上）");
      return;
    }
    if (env && !env.ok) {
      toast("error", `环境没准备好${env.missing.length ? "：" + env.missing.join("、") : ""}`);
      return;
    }
    setBusy(true);
    setResult(null);
    setPercent(2);
    setSteps(INIT_STEPS.map((s) => s.key === "script" ? { ...s, state: "run" } : s));
    try {
      // ① 建项目
      const proj = await api.contentProjectSave({
        title: title.trim() || lines[0].slice(0, 18),
        lines,
        form: "handdrawn",
        status: "new",
      }) as unknown as { id: string; slug: string }[];
      const list = Array.isArray(proj) ? proj : [];
      const created = list[list.length - 1] as unknown as { id: string; slug: string };
      if (!created?.id) throw new Error("建项目失败");
      setSteps((s) => s.map((x) => x.key === "script" ? { ...x, state: "done" } : x));
      setPercent(12);

      // ② 分镜
      await api.hdGenerateStoryboard(created.id);
      setSteps((s) => s.map((x) => x.key === "paint" ? { ...x, state: "run" } : x));
      setPercent(20);

      // ③ 画面
      await api.hdGenerateAssets(created.id);
      setSteps((s) => s.map((x) => x.key === "paint" ? { ...x, state: "done" } : x.key === "voice" ? { ...x, state: "run" } : x));
      setPercent(68);

      // ④ 配音（失败不阻断，但要告诉用户）
      let voiceOk = true;
      try { await api.hdGenerateVoice(created.id); }
      catch (e) { voiceOk = false; toast("error", `配音没生成：${e instanceof Error ? e.message : e}`); }
      setSteps((s) => s.map((x) => x.key === "voice" ? { ...x, state: "done" } : x.key === "render" ? { ...x, state: "run" } : x));
      setPercent(78);

      // ⑤ 渲染
      await api.hdRender(created.id, { ratio: "3:4", transition: "cut", withBgm: withBgm });
      setSteps((s) => s.map((x) => ({ ...x, state: "done" })));
      setPercent(100);

      // ⑥ 读回成片路径
      const all = await api.contentProjects() as unknown as { id: string; slug: string; videoPath: string }[];
      const me = all.find((p) => p.id === created.id);
      setResult({ video: me?.videoPath ?? "", slug: created.slug, projectId: created.id });
      toast("ok", "手绘视频做好了");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setSteps((s) => s.map((x) => x.state === "run" ? { ...x, state: "wait" } : x));
    } finally {
      setBusy(false);
    }
  }

  /* ---------- 出片结果 ---------- */
  if (result) {
    return (
      <div className="mx-auto" style={{ maxWidth: 640 }}>
        <div className="rounded-2xl p-6 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
          <div style={{ fontSize: 30, marginBottom: 8 }}>🎬</div>
          <div style={{ fontSize: 17, fontWeight: 800, color: "var(--text)" }}>手绘视频做好了</div>
          <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 6 }}>{result.slug}</div>
          <div className="mt-4 flex items-center justify-center gap-2">
            {result.video && (
              <button onClick={() => api.revealFile(result.video).catch(() => {})}
                className="flex items-center gap-1.5 rounded-lg"
                style={{ padding: "9px 20px", fontSize: 13, fontWeight: 700, background: "var(--ok)", color: "#fff" }}>
                <Download size={13} /> 打开文件
              </button>
            )}
            <button onClick={() => { setResult(null); setText(""); setTitle(""); setSteps(INIT_STEPS); setPercent(0); }}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "9px 18px", fontSize: 13, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
              <RefreshCw size={13} /> 再做一条
            </button>
          </div>
          <button onClick={() => onPro(result.projectId)}
            className="mt-4 inline-flex items-center gap-1"
            style={{ fontSize: 11.5, color: "var(--faint)" }}>
            <Settings2 size={11} /> 想改某张画面？进专业模式
          </button>
        </div>
      </div>
    );
  }

  /* ---------- 生成中 ---------- */
  if (busy) {
    return (
      <div className="mx-auto" style={{ maxWidth: 560 }}>
        <div className="rounded-2xl px-7 py-8" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
          <div className="text-center mb-6">
            <Loader2 size={26} className="animate-spin" style={{ color: "var(--violet)", margin: "0 auto 10px" }} />
            <div style={{ fontSize: 16, fontWeight: 800, color: "var(--text)" }}>正在画…</div>
            <div style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 4 }}>
              大约还要 {percent < 40 ? "4-6" : percent < 75 ? "2-4" : "1"} 分钟，可以先去干别的
            </div>
          </div>
          <div className="flex flex-col gap-2.5 mb-6">
            {steps.map((s) => (
              <div key={s.key} className="flex items-center gap-2.5">
                <span className="flex items-center justify-center rounded-full shrink-0"
                  style={{
                    width: 18, height: 18,
                    background: s.state === "done" ? "var(--ok)" : s.state === "run" ? "var(--violet)" : "var(--surface-3)",
                    color: s.state === "wait" ? "var(--faint)" : "#fff",
                  }}>
                  {s.state === "done" ? <Check size={10} /> : s.state === "run" ? <Loader2 size={10} className="animate-spin" /> : null}
                </span>
                <span style={{
                  fontSize: 12.5,
                  fontWeight: s.state === "run" ? 700 : 500,
                  color: s.state === "wait" ? "var(--faint)" : "var(--text)",
                }}>{s.label}</span>
                {s.state === "run" && s.key === "paint" && (
                  <span style={{ fontSize: 10.5, color: "var(--faint)" }}>这一步最慢</span>
                )}
              </div>
            ))}
          </div>
          <div style={{ height: 6, borderRadius: 3, background: "var(--surface-3)", overflow: "hidden" }}>
            <div style={{ width: `${percent}%`, height: "100%", background: "var(--violet)", transition: "width .4s" }} />
          </div>
          {log && (
            <p className="mt-2 truncate" style={{ fontSize: 10, color: "var(--faint)" }}>{log}</p>
          )}
        </div>
      </div>
    );
  }

  /* ---------- 输入界面 ---------- */
  return (
    <div className="mx-auto" style={{ maxWidth: 680 }}>
      {/* 环境提示 */}
      {env && !env.ok && (
        <div className="mb-3 rounded-lg px-3 py-2" style={{ background: "rgba(229,72,77,.06)", border: "1px solid rgba(229,72,77,.22)" }}>
          <span style={{ fontSize: 11.5, color: "var(--danger)" }}>
            环境没准备好{env.missing.length > 0 && `：缺 ${env.missing.join("、")}`}
          </span>
        </div>
      )}

      {/* ① 故事 */}
      <div className="mb-2 flex items-center gap-2">
        <span className="flex items-center justify-center rounded-full"
          style={{ width: 18, height: 18, background: "var(--violet)", color: "#fff", fontSize: 10, fontWeight: 800 }}>1</span>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>讲一个故事</span>
        <button onClick={onPickExisting} className="ml-auto flex items-center gap-1"
          style={{ fontSize: 11, color: "var(--accent)" }}>
          从我的口播稿里选 <ChevronRight size={11} />
        </button>
      </div>
      <input value={title} onChange={(e) => setTitle(e.target.value)}
        placeholder="标题（可留空，自动取第一句）"
        style={{ width: "100%", padding: "8px 12px", marginBottom: 6, fontSize: 12.5, borderRadius: 9, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none" }} />
      <textarea value={text} onChange={(e) => setText(e.target.value)}
        rows={7}
        placeholder={"把你想说的写在这里，用句号断句。比如：\n\n有个做建材的老板，三家店两家亏。他第一反应是关店止损。聊完发现不是选址问题，是人效。砍掉两个冗余岗位，第二个月就回正。"}
        style={{ width: "100%", padding: "10px 12px", fontSize: 12.5, lineHeight: 1.85, borderRadius: 9, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", outline: "none", resize: "vertical", fontFamily: "inherit" }} />
      <div className="mt-1 text-right" style={{ fontSize: 10.5, color: "var(--faint)" }}>
        {splitLines(text).length} 句 · 建议 8-20 句（约 1-2 分钟片子）
      </div>

      {/* ② 画风 */}
      <div className="mb-2 mt-4 flex items-center gap-2">
        <span className="flex items-center justify-center rounded-full"
          style={{ width: 18, height: 18, background: "var(--violet)", color: "#fff", fontSize: 10, fontWeight: 800 }}>2</span>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>选个画风</span>
      </div>
      {/* 分组筛选 */}
      {groups.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-1">
          <button onClick={() => setGroup("")} className="rounded-full"
            style={{ padding: "2px 10px", fontSize: 10.5, background: group === "" ? "var(--violet)" : "var(--surface-2)", color: group === "" ? "#fff" : "var(--text-dim)", border: "1px solid var(--line)" }}>
            全部 {styles.length}
          </button>
          {groups.slice(0, showAll ? groups.length : 8).map((g) => (
            <button key={g} onClick={() => setGroup(g)} className="rounded-full"
              style={{ padding: "2px 10px", fontSize: 10.5, background: group === g ? "var(--violet)" : "var(--surface-2)", color: group === g ? "#fff" : "var(--text-dim)", border: "1px solid var(--line)" }}>
              {g.length > 10 ? g.slice(0, 10) + "…" : g}
            </button>
          ))}
          {groups.length > 8 && (
            <button onClick={() => setShowAll((v) => !v)} className="rounded-full"
              style={{ padding: "2px 10px", fontSize: 10.5, color: "var(--accent)", border: "1px dashed var(--line)" }}>
              {showAll ? "收起" : `+${groups.length - 8} 组`}
            </button>
          )}
        </div>
      )}

      {/* 风格网格（带示例图） */}
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(122px,1fr))", maxHeight: 340, overflowY: "auto" }}>
        {(group ? styles.filter((x) => x.group === group) : styles).map((s) => (
          <button key={s.id} onClick={() => setStyle(s.id)}
            className="rounded-xl overflow-hidden text-left"
            style={{
              border: `2px solid ${style === s.id ? "var(--violet)" : "var(--line)"}`,
              background: "var(--surface)",
            }}>
            <div style={{ height: 68, background: "var(--surface-3)", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
              {s.img
                ? <img src={s.img} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                : <span style={{ fontSize: 9, color: "var(--faint)" }}>{s.group.slice(0, 6)}</span>}
            </div>
            <div style={{ padding: "6px 8px" }}>
              <div className="truncate" style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)" }}>{s.name}</div>
              <div className="truncate" style={{ fontSize: 9.5, color: "var(--faint)", marginTop: 1 }}>
                {s.bestFor[0] || s.group}
              </div>
            </div>
          </button>
        ))}
      </div>
      <div className="mt-1 text-right" style={{ fontSize: 10, color: "var(--faint)" }}>
        共 {styles.length} 种画风 · 已选：{styles.find((x) => x.id === style)?.name ?? "彩铅日记"}
      </div>

      {/* ③ 生成 */}
      <div className="mt-5 flex items-center gap-2">
        <button onClick={generate} disabled={splitLines(text).length < 3}
          className="flex items-center gap-1.5 rounded-xl"
          style={{
            padding: "11px 28px", fontSize: 14, fontWeight: 800,
            background: "var(--violet)", color: "#fff",
            opacity: splitLines(text).length < 3 ? 0.45 : 1,
          }}>
          <Sparkles size={14} /> 生成视频
        </button>
        <label className="flex items-center gap-1" style={{ fontSize: 11, color: "var(--text-dim)", cursor: "pointer" }}>
          <input type="checkbox" checked={withBgm} onChange={(e) => setWithBgm(e.target.checked)}
            style={{ accentColor: "var(--violet)", width: 13, height: 13 }} />
          加背景音乐
        </label>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>约 3-6 分钟，全在本机跑</span>
      </div>

      <p className="mt-4" style={{ fontSize: 10.5, color: "var(--faint)", lineHeight: 1.9 }}>
        <PenTool size={10} style={{ display: "inline", marginRight: 4 }} />
        生成的画面是 AI 画的，风格统一；不满意可以进专业模式单独重画某一张。
      </p>
    </div>
  );
}
