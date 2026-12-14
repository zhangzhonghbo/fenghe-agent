import { useState } from "react";
import { AlertTriangle, ArrowRight, Check, Loader2, Sparkles, X } from "lucide-react";

/**
 * 优化对比弹窗：并排展示原版 vs 优化版，用户自己选
 * 复用于「选题优化」和「文案优化」
 */

export type Direction = "sharper" | "concrete" | "contrarian" | "shorter" | "casual";

const DIR_LABEL: Record<Direction, string> = {
  sharper: "更痛点",
  concrete: "更具体",
  contrarian: "更反常识",
  shorter: "再短一点",
  casual: "更口语",
};

type TopicCandidate = { title: string; reason: string; warning?: string | null };

type Props =
  | {
      kind: "topic";
      original: string;
      candidates: TopicCandidate[];
      onPick: (title: string) => void;
      onRetry: (dir: Direction) => void;
      onClose: () => void;
      busy: boolean;
      direction: Direction;
    }
  | {
      kind: "script";
      original: string[];
      optimized: string[];
      note: string;
      warning?: string | null;
      onPick: () => void;
      onRetry: (dir: Direction) => void;
      onClose: () => void;
      busy: boolean;
      direction: Direction;
    };

export default function OptimizeModal(props: Props) {
  const [pickedCandidate, setPickedCandidate] = useState(0);
  const dirs: Direction[] = ["sharper", "concrete", "contrarian", "shorter", "casual"];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ background: "rgba(10,12,20,.45)" }}
      onClick={props.onClose}
    >
      <div
        className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl"
        style={{ background: "var(--surface)", boxShadow: "var(--shadow-2)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center gap-2 px-5 py-3 shrink-0"
          style={{ borderBottom: "1px solid var(--line)" }}>
          <Sparkles size={15} style={{ color: "var(--accent)" }} />
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
            {props.kind === "topic" ? "优化选题" : "优化文案"}
          </span>
          <span className="rounded px-2 py-0.5"
            style={{ fontSize: 10.5, background: "var(--accent-soft)", color: "var(--accent)" }}>
            {DIR_LABEL[props.direction]}
          </span>
          <button onClick={props.onClose} className="ml-auto" style={{ color: "var(--faint)" }}>
            <X size={15} />
          </button>
        </div>

        {/* 方向切换 */}
        <div className="flex flex-wrap items-center gap-1.5 px-5 py-2 shrink-0"
          style={{ borderBottom: "1px solid var(--line)", background: "var(--surface-2)" }}>
          <span style={{ fontSize: 11, color: "var(--faint)" }}>换个方向：</span>
          {dirs.map((d) => (
            <button
              key={d}
              onClick={() => props.onRetry(d)}
              disabled={props.busy}
              className="rounded-full"
              style={{
                padding: "2px 10px", fontSize: 11,
                background: d === props.direction ? "var(--accent)" : "var(--surface)",
                color: d === props.direction ? "#fff" : "var(--text-dim)",
                border: `1px solid ${d === props.direction ? "var(--accent)" : "var(--line)"}`,
                opacity: props.busy ? 0.5 : 1,
              }}
            >
              {DIR_LABEL[d]}
            </button>
          ))}
          {props.busy && <Loader2 size={12} className="animate-spin" style={{ color: "var(--accent)", marginLeft: 4 }} />}
        </div>

        {/* 内容 */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {props.kind === "topic" ? (
            <div className="space-y-3">
              {/* 原版 */}
              <div className="rounded-xl p-3" style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                <div style={{ fontSize: 10.5, color: "var(--faint)", marginBottom: 4 }}>原版</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-dim)" }}>{props.original}</div>
              </div>

              <div className="flex items-center gap-2 px-2">
                <div style={{ flex: 1, height: 1, background: "var(--line)" }} />
                <span style={{ fontSize: 10.5, color: "var(--faint)" }}>优化后 · 选一个</span>
                <div style={{ flex: 1, height: 1, background: "var(--line)" }} />
              </div>

              {/* 候选 */}
              {props.candidates.map((c, i) => (
                <button
                  key={i}
                  onClick={() => setPickedCandidate(i)}
                  className="w-full text-left rounded-xl p-3 transition"
                  style={{
                    background: pickedCandidate === i ? "var(--accent-soft)" : "var(--surface)",
                    border: `1.5px solid ${pickedCandidate === i ? "var(--accent)" : "var(--line)"}`,
                  }}
                >
                  <div className="flex items-start gap-2">
                    <span
                      className="shrink-0 rounded-full"
                      style={{
                        width: 18, height: 18, fontSize: 10.5, lineHeight: "18px", textAlign: "center",
                        background: pickedCandidate === i ? "var(--accent)" : "var(--surface-3)",
                        color: pickedCandidate === i ? "#fff" : "var(--muted)",
                        fontWeight: 700,
                      }}
                    >
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div style={{ fontSize: 14.5, fontWeight: 700, color: "var(--text)" }}>{c.title}</div>
                      {c.reason && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 3 }}>
                          💡 {c.reason}
                        </div>
                      )}
                      {c.warning && (
                        <div className="flex items-center gap-1 mt-1" style={{ fontSize: 11, color: "var(--danger)" }}>
                          <AlertTriangle size={10} /> {c.warning}
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {/* 原文 */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--faint)", marginBottom: 6 }}>原版</div>
                <div className="rounded-xl p-3 space-y-2"
                  style={{ background: "var(--surface-2)", border: "1px solid var(--line)" }}>
                  {props.original.map((l, i) => (
                    <p key={i} style={{ fontSize: 12.5, lineHeight: 1.75, color: "var(--text-dim)" }}>
                      <span style={{ color: "var(--faint)", marginRight: 4 }}>{i + 1}.</span>{l}
                    </p>
                  ))}
                </div>
              </div>
              {/* 优化版 */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--accent)", marginBottom: 6 }}>优化后</div>
                <div className="rounded-xl p-3 space-y-2"
                  style={{ background: "var(--accent-soft)", border: "1.5px solid var(--accent)" }}>
                  {props.optimized.map((l, i) => (
                    <p key={i} style={{ fontSize: 12.5, lineHeight: 1.75, color: "var(--text)" }}>
                      <span style={{ color: "var(--accent)", marginRight: 4 }}>{i + 1}.</span>{l}
                    </p>
                  ))}
                </div>
                {props.note && (
                  <div className="mt-2 rounded-lg px-2.5 py-2"
                    style={{ background: "var(--surface-2)", fontSize: 11, color: "var(--muted)", lineHeight: 1.6 }}>
                    💡 {props.note}
                  </div>
                )}
                {props.warning && (
                  <div className="mt-2 flex items-center gap-1 rounded-lg px-2.5 py-2"
                    style={{ background: "rgba(229,72,77,.08)", fontSize: 11, color: "var(--danger)" }}>
                    <AlertTriangle size={11} /> {props.warning}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 底部操作 */}
        <div className="flex items-center gap-2 px-5 py-3 shrink-0"
          style={{ borderTop: "1px solid var(--line)", background: "var(--surface-2)" }}>
          <span style={{ fontSize: 11, color: "var(--faint)" }}>
            不满意可以换方向重试，或保留原版
          </span>
          <div className="ml-auto flex gap-2">
            <button onClick={props.onClose}
              className="rounded-lg"
              style={{ padding: "7px 16px", fontSize: 12.5, border: "1px solid var(--line-strong)", color: "var(--text-dim)" }}>
              保留原版
            </button>
            <button
              onClick={() => {
                if (props.kind === "topic") {
                  props.onPick(props.candidates[pickedCandidate]?.title ?? "");
                } else {
                  props.onPick();
                }
              }}
              disabled={props.busy || (props.kind === "topic" && props.candidates.length === 0)}
              className="flex items-center gap-1.5 rounded-lg"
              style={{
                padding: "7px 18px", fontSize: 12.5, fontWeight: 700,
                background: "var(--accent)", color: "#fff",
                opacity: props.busy ? 0.5 : 1,
              }}
            >
              <Check size={13} />
              {props.kind === "topic" ? "用这个" : "采用优化版"}
              <ArrowRight size={12} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export { DIR_LABEL };
