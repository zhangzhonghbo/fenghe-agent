import { useEffect, useState } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { api } from "../lib/api";

/**
 * 首次使用引导：四步走完就能用起来
 * 只在第一次打开（或手动重看）时出现
 */
export default function FirstRunGuide() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState({ key: 0, friends: 0, kb: 0, model: false });

  useEffect(() => {
    let done = false;
    try { done = localStorage.getItem("fh_guide_done") === "1"; } catch { /* ignore */ }
    if (done) return;
    // 情况：已经用过一段时间的老用户，不再打扰
    api.friendList().then((r) => {
      const n = (r.friends ?? []).length;
      setStep((s) => ({ ...s, friends: n }));
      if (n > 50) { try { localStorage.setItem("fh_guide_done", "1"); } catch { /* ignore */ } return; }
      setOpen(true);
    }).catch(() => setOpen(true));
  }, []);

  function close() {
    setOpen(false);
    try { localStorage.setItem("fh_guide_done", "1"); } catch { /* ignore */ }
  }

  if (!open) return null;

  const steps = [
    { t: "填一个模型 Key", d: "设置 → 模型，填你自己的 API Key。没有的话先去 apihub.agnes-ai.cn 申请", ok: step.model },
    { t: "提取通讯录", d: "通讯录 → 提取全部联系人。约 4-6 分钟，期间不要动微信", ok: step.friends > 50 },
    { t: "AI 分类", d: "通讯录 → AI 分类，自动打成客户 / 同行 / 朋友 / 家人", ok: step.friends > 50 },
    { t: "打开作战台", d: "作战台会告诉你今天该跟谁、该推谁。到这里就能用了", ok: false },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ background: "rgba(20,14,8,.55)" }}>
      <div className="w-full overflow-hidden rounded-2xl" style={{ maxWidth: 560, background: "var(--surface)" }}>
        <div className="relative px-6 py-5" style={{ background: "var(--warm, #FBF7F0)", borderBottom: "1px solid var(--line)" }}>
          <div style={{ fontSize: 11, color: "#B87A2E", fontWeight: 700, letterSpacing: 1.5 }}>FENGHE · 第一次使用</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "var(--text)", marginTop: 6 }}>
            四步，就能开始用
          </div>
          <button onClick={close} className="absolute" style={{ right: 16, top: 16, color: "var(--faint)" }}>
            <X size={16} />
          </button>
        </div>
        <div className="px-6 py-4">
          {steps.map((s, i) => (
            <div key={i} className="mb-3 flex items-start gap-3">
              <div className="flex items-center justify-center rounded-full shrink-0"
                style={{
                  width: 22, height: 22, marginTop: 1,
                  background: s.ok ? "var(--ok)" : "var(--surface-3)",
                  color: s.ok ? "#fff" : "var(--faint)",
                  fontSize: 11, fontWeight: 700,
                }}>
                {s.ok ? <Check size={12} /> : i + 1}
              </div>
              <div className="flex-1">
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{s.t}</div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.7, marginTop: 2 }}>{s.d}</div>
              </div>
            </div>
          ))}
          <div className="mt-4 rounded-lg px-3 py-2" style={{ background: "var(--surface-2)", fontSize: 11, color: "var(--faint)", lineHeight: 1.75 }}>
            不知道从哪开始？先点「通讯录」提取，其余都是自动的。
            右下角还有个 AI 助手，随时可以问。
          </div>
        </div>
        <div className="flex items-center gap-2 px-6 py-4" style={{ borderTop: "1px solid var(--line)" }}>
          <button onClick={close} style={{ fontSize: 11.5, color: "var(--faint)" }}>不再显示</button>
          <button onClick={close}
            className="ml-auto flex items-center gap-1 rounded-lg"
            style={{ padding: "7px 18px", fontSize: 12.5, fontWeight: 700, background: "var(--accent)", color: "#fff" }}>
            知道了 <ChevronRight size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
