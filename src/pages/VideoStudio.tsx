import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, CircleAlert, Clapperboard, Loader2, Play, Sparkles, Square, Wand2, X,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 视频创作向导：客户填文案 → 自动生成画面卡片 → 一键出片。
 * 全程不碰命令行、不碰 JSON。
 */

type Card = [string, string];

type Frame = {
  head: string;
  sub: string;
  cards: Card[];
  note: string;
};

type Progress = {
  jobId: string;
  step: number;
  total: number;
  level: "info" | "done" | "error";
  message: string;
  videoPath?: string;
};

const STEP_LABELS = ["写文案", "检查画面", "封面", "出片"];

/** 从一段文案里粗略推导出画面卡片，客户可再改 */
function deriveFrames(lines: string[]): Frame[] {
  const subs = ["破认知", "讲清楚", "给方法", "立坐标"];
  return lines.map((text, i) => {
    const clauses = text
      .split(/[。！？；，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const head = (clauses[0] ?? `第 ${i + 1} 段`).slice(0, 14);
    const rest = clauses.slice(1);
    const cards: Card[] = rest.slice(0, 4).map((c) => {
      const cut = Math.min(6, Math.max(2, Math.floor(c.length / 2)));
      return [c.slice(0, cut), c.slice(cut)];
    });
    while (cards.length < 4) cards.push(["", ""]);
    return {
      head,
      sub: subs[i] ?? `第 ${i + 1} 段`,
      cards,
      note: clauses[clauses.length - 1] ?? "",
    };
  });
}

function slugify(title: string) {
  const ascii = title.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  return ascii || `video-${Date.now()}`;
}

export default function VideoStudio() {
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [title, setTitle] = useState("");
  const [lines, setLines] = useState<string[]>(["", "", "", ""]);
  const [frames, setFrames] = useState<Frame[]>(deriveFrames(["", "", "", ""]));
  const [cover, setCover] = useState({ main: "", sub: "", extra: "" });
  const [endSub, setEndSub] = useState("");
  const [env, setEnv] = useState<{ ok: boolean; diskGb: number; checks: { id: string; name: string; ok: boolean; hint: string }[] } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<{ videoPath?: string } | null>(null);
  const unlistenRef = useRef<null | (() => void)>(null);

  // 环境自检
  useEffect(() => {
    api.videoWizardCheckEnv().then(setEnv).catch(() => setEnv(null));
    return () => {
      unlistenRef.current?.();
    };
  }, []);

  // 进度订阅
  useEffect(() => {
    let disposed = false;
    (async () => {
      const un = await onEvent<Progress>("video-progress", (p) => {
        if (!p) return;
        setProgress(p);
        if (p.level === "done") {
          setRunning(false);
          setDone({ videoPath: p.videoPath });
          setStep(3);
        } else if (p.level === "error") {
          setRunning(false);
          toast("error", p.message);
        }
      });
      if (disposed) un();
      else unlistenRef.current = un;
    })();
    return () => {
      disposed = true;
    };
  }, [toast]);

  const linesFilled = lines.filter((l) => l.trim().length >= 6).length;

  // 文案变化时重新推导画面
  useEffect(() => {
    setFrames(deriveFrames(lines));
  }, [lines]);

  // 自动填封面
  useEffect(() => {
    if (!cover.main && lines[0]) {
      const first = lines[0].split(/[。！？，]/)[0] ?? "";
      setCover((c) => ({ ...c, main: first.slice(0, 8) }));
    }
    if (!cover.sub && lines[0]) {
      const parts = lines[0].split(/[。！？，]/).filter(Boolean);
      setCover((c) => ({ ...c, sub: (parts[1] ?? "").slice(0, 10) }));
    }
  }, [lines, cover.main, cover.sub]);

  const canNext = step === 0 ? linesFilled === 4 : true;

  async function startJob() {
    if (!env?.ok) {
      toast("error", "环境未就绪，请先解决上面的问题");
      return;
    }
    setRunning(true);
    setDone(null);
    setProgress(null);
    try {
      const cfg = {
        slug: slugify(title || cover.main || "video"),
        title: title || cover.main || "未命名视频",
        lines,
        cover: [
          cover.main || "标题",
          cover.sub || "副标题",
          cover.extra || "补充说明",
          "时位势人",
          "先观天",
          "看清局势再动手",
        ],
        end_sub: endSub || cover.extra || "每周三条，帮你看清局面",
        frames,
      };
      await api.videoWizardStart(cfg);
      setStep(3);
    } catch (e) {
      setRunning(false);
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function cancelJob() {
    try {
      await api.videoWizardCancel();
      setRunning(false);
      toast("ok", "已取消");
    } catch {
      /* 忽略 */
    }
  }

  const envBad = env ? env.checks.filter((c) => !c.ok) : [];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-8">
        {/* 头部 */}
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#3fb950]/15">
            <Clapperboard className="h-5 w-5 text-[#3fb950]" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#e6edf3]">做一条视频</h1>
            <p className="text-xs text-[#8b949e]">填好文案，用你的声音生成数字人口播成片</p>
          </div>
        </div>

        {/* 步骤条 */}
        <div className="mb-6 flex items-center gap-2">
          {STEP_LABELS.map((label, i) => (
            <div key={label} className="flex flex-1 items-center gap-2">
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  i < step
                    ? "bg-[#3fb950] text-[#0a0c10]"
                    : i === step
                      ? "bg-[#3fb950]/20 text-[#3fb950] ring-2 ring-[#3fb950]"
                      : "bg-[#161b22] text-[#6e7681]"
                }`}
              >
                {i < step ? <Check className="h-4 w-4" /> : i + 1}
              </div>
              <span className={`text-xs ${i === step ? "text-[#e6edf3]" : "text-[#6e7681]"}`}>{label}</span>
              {i < STEP_LABELS.length - 1 && <div className="h-px flex-1 bg-[#21262d]" />}
            </div>
          ))}
        </div>

        {/* 环境提示 */}
        {envBad.length > 0 && (
          <div className="mb-5 rounded-xl border border-[#d29922]/40 bg-[#d29922]/10 p-4">
            <div className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d29922]">
              <CircleAlert className="h-4 w-4" /> 出片前需要先解决这些问题
            </div>
            <ul className="space-y-1">
              {envBad.map((c) => (
                <li key={c.id} className="text-xs text-[#e6edf3]/80">
                  · <span className="font-bold">{c.name}</span>：{c.hint}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 步骤 0：写文案 */}
        {step === 0 && (
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-bold text-[#8b949e]">视频标题（自己看得懂就行）</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：账上没钱，先别借钱"
                className="w-full rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2 text-sm text-[#e6edf3] outline-none focus:border-[#3fb950]"
              />
            </div>

            <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
              <div className="mb-3 text-xs font-bold text-[#8b949e]">
                口播文案（4 段，每段 40-60 字，一段讲一个意思）
              </div>
              <div className="space-y-3">
                {lines.map((line, i) => (
                  <div key={i}>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-xs text-[#6e7681]">第 {i + 1} 段</span>
                      <span className={`text-xs ${line.trim().length >= 20 ? "text-[#3fb950]" : "text-[#6e7681]"}`}>
                        {line.trim().length} 字
                      </span>
                    </div>
                    <textarea
                      value={line}
                      onChange={(e) => {
                        const next = [...lines];
                        next[i] = e.target.value;
                        setLines(next);
                      }}
                      rows={3}
                      placeholder={
                        i === 0
                          ? "例：账上没钱，先别借钱。你的钱不是没有，是卡住了。"
                          : i === 1
                            ? "例：缺现金流的老板，第一反应都是找钱。但钱只是结果，不是根源。"
                            : i === 2
                              ? "例：深挖一层，通常卡在三处：扩张太快、应收太长、资源太散。"
                              : "例：资金是果，格局是因。今晚就能做的一件事，把 90 天以上的应收列出来。"
                      }
                      className="w-full resize-none rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm leading-relaxed text-[#e6edf3] outline-none focus:border-[#3fb950]"
                    />
                  </div>
                ))}
              </div>
              <div className="mt-3 text-xs text-[#6e7681]">
                已填 {linesFilled}/4 段 · 建议总字数 180-200 字（约 60 秒成片）
              </div>
            </div>
          </div>
        )}

        {/* 步骤 1：检查画面 */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="rounded-lg border border-[#3fb950]/30 bg-[#3fb950]/8 p-3 text-xs text-[#e6edf3]/80">
              <Wand2 className="mr-1 inline h-3.5 w-3.5 text-[#3fb950]" />
              下面是根据你的文案自动生成的画面内容，每段一张卡。可以直接改字，改完就是最终画面。
            </div>
            {frames.map((f, fi) => (
              <div key={fi} className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
                <div className="mb-3 flex items-center gap-2">
                  <span className="rounded bg-[#161b22] px-2 py-0.5 text-xs font-bold text-[#3fb950]">
                    第 {fi + 1} 段
                  </span>
                </div>
                <div className="space-y-2">
                  <input
                    value={f.head}
                    onChange={(e) => {
                      const next = [...frames];
                      next[fi] = { ...f, head: e.target.value };
                      setFrames(next);
                    }}
                    placeholder="大标题"
                    className="w-full rounded border border-[#30363d] bg-[#010409] px-2 py-1.5 text-sm font-bold text-[#e6edf3] outline-none focus:border-[#3fb950]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    {f.cards.map((c, ci) => (
                      <div key={ci} className="rounded border border-[#21262d] bg-[#010409] p-2">
                        <input
                          value={c[0]}
                          onChange={(e) => {
                            const next = [...frames];
                            const cards = [...f.cards] as Card[];
                            cards[ci] = [e.target.value, c[1]];
                            next[fi] = { ...f, cards };
                            setFrames(next);
                          }}
                          placeholder="卡片名"
                          className="mb-1 w-full bg-transparent text-xs font-bold text-[#e6edf3] outline-none"
                        />
                        <input
                          value={c[1]}
                          onChange={(e) => {
                            const next = [...frames];
                            const cards = [...f.cards] as Card[];
                            cards[ci] = [c[0], e.target.value];
                            next[fi] = { ...f, cards };
                            setFrames(next);
                          }}
                          placeholder="说明"
                          className="w-full bg-transparent text-xs text-[#8b949e] outline-none"
                        />
                      </div>
                    ))}
                  </div>
                  <input
                    value={f.note}
                    onChange={(e) => {
                      const next = [...frames];
                      next[fi] = { ...f, note: e.target.value };
                      setFrames(next);
                    }}
                    placeholder="一句收尾"
                    className="w-full rounded border border-[#30363d] bg-[#010409] px-2 py-1.5 text-xs text-[#8b949e] outline-none focus:border-[#3fb950]"
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 步骤 2：封面 */}
        {step === 2 && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
              <div className="mb-3 text-xs font-bold text-[#8b949e]">封面文字</div>
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs text-[#6e7681]">主标题（大字）</label>
                  <input
                    value={cover.main}
                    onChange={(e) => setCover({ ...cover, main: e.target.value })}
                    placeholder="账上没钱"
                    className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm font-bold text-[#e6edf3] outline-none focus:border-[#3fb950]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#6e7681]">副标题</label>
                  <input
                    value={cover.sub}
                    onChange={(e) => setCover({ ...cover, sub: e.target.value })}
                    placeholder="先别借钱"
                    className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm text-[#e6edf3] outline-none focus:border-[#3fb950]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#6e7681]">补充说明（也用作片尾语）</label>
                  <input
                    value={cover.extra}
                    onChange={(e) => setCover({ ...cover, extra: e.target.value })}
                    placeholder="现金流篇 · 钱卡在哪"
                    className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm text-[#8b949e] outline-none focus:border-[#3fb950]"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-4">
              <div className="mb-3 text-xs font-bold text-[#8b949e]">片尾品牌卡</div>
              <input
                value={endSub}
                onChange={(e) => setEndSub(e.target.value)}
                placeholder="一句金句，例如：资金是果，格局是因"
                className="w-full rounded-lg border border-[#30363d] bg-[#010409] px-3 py-2 text-sm text-[#e6edf3] outline-none focus:border-[#3fb950]"
              />
            </div>

            <div className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3">
              <div className="mb-2 text-xs text-[#6e7681]">成片会包含</div>
              <ul className="space-y-1 text-xs text-[#8b949e]">
                <li>· 3 秒封面 + 4 段正文（每段 4 张卡片）+ 4.5 秒品牌片尾</li>
                <li>· 用你自己克隆的声音配音，逐句字幕</li>
                <li>· 分层背景音乐（人声为主，不盖人声）</li>
                <li>· 预计 55-70 秒，1080×1920 竖版</li>
              </ul>
            </div>
          </div>
        )}

        {/* 步骤 3：进度 */}
        {step === 3 && (
          <div className="space-y-4">
            {running && (
              <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-6">
                <div className="mb-4 flex items-center gap-3">
                  <Loader2 className="h-5 w-5 animate-spin text-[#3fb950]" />
                  <span className="text-sm font-bold text-[#e6edf3]">正在生成你的视频</span>
                  <span className="ml-auto text-xs text-[#8b949e]">
                    {progress ? `${progress.step}/${progress.total}` : "准备中"}
                  </span>
                </div>
                <div className="mb-3 h-2 w-full overflow-hidden rounded-full bg-[#161b22]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#3fb950] to-[#58a6ff] transition-all"
                    style={{ width: `${progress ? (progress.step / Math.max(progress.total, 1)) * 100 : 3}%` }}
                  />
                </div>
                <p className="mb-4 text-xs text-[#8b949e]">{progress?.message ?? "正在启动…"}</p>
                <p className="mb-4 text-xs text-[#6e7681]">
                  出片通常需要 10-20 分钟（配音 4 段 + 渲染）。可以离开这个页面，完成后会通知你。
                </p>
                <button
                  onClick={cancelJob}
                  className="flex items-center gap-1.5 rounded-lg border border-[#f85149]/40 px-3 py-1.5 text-xs text-[#f85149] hover:bg-[#f85149]/10"
                >
                  <Square className="h-3 w-3" /> 取消
                </button>
              </div>
            )}

            {done && (
              <div className="rounded-xl border border-[#3fb950]/40 bg-[#3fb950]/8 p-6 text-center">
                <div className="mb-3 flex justify-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#3fb950]">
                    <Check className="h-6 w-6 text-[#0a0c10]" />
                  </div>
                </div>
                <h3 className="mb-1 text-base font-bold text-[#e6edf3]">视频做好了</h3>
                <p className="mb-4 text-xs text-[#8b949e]">
                  {done.videoPath ? done.videoPath.split("/").slice(-3).join("/") : "已保存到输出目录"}
                </p>
                <div className="flex justify-center gap-2">
                  <button
                    onClick={() => {
                      setStep(0);
                      setDone(null);
                      setProgress(null);
                    }}
                    className="rounded-lg border border-[#30363d] px-4 py-2 text-xs text-[#e6edf3] hover:bg-[#161b22]"
                  >
                    再做一条
                  </button>
                </div>
              </div>
            )}

            {!running && !done && (
              <div className="rounded-xl border border-[#30363d] bg-[#0d1117] p-6 text-center text-sm text-[#8b949e]">
                准备就绪，点下方「开始出片」
              </div>
            )}
          </div>
        )}

        {/* 底部操作 */}
        <div className="mt-6 flex items-center justify-between">
          <button
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0 || running}
            className="flex items-center gap-1.5 rounded-lg border border-[#30363d] px-4 py-2 text-sm text-[#8b949e] disabled:opacity-40 hover:bg-[#161b22]"
          >
            <ArrowLeft className="h-4 w-4" /> 上一步
          </button>

          {step < 2 ? (
            <button
              onClick={() => setStep((s) => s + 1)}
              disabled={!canNext}
              className="flex items-center gap-1.5 rounded-lg bg-[#3fb950] px-5 py-2 text-sm font-bold text-[#0a0c10] disabled:opacity-40"
            >
              下一步 <ArrowRight className="h-4 w-4" />
            </button>
          ) : step === 2 ? (
            <button
              onClick={startJob}
              disabled={running || !env?.ok}
              className="flex items-center gap-1.5 rounded-lg bg-[#3fb950] px-5 py-2 text-sm font-bold text-[#0a0c10] disabled:opacity-40"
            >
              <Play className="h-4 w-4" /> 开始出片
            </button>
          ) : (
            <span />
          )}
        </div>
      </div>
    </div>
  );
}
