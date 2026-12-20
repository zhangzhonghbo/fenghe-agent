import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, Check, ChevronDown, Download, Loader2, RefreshCw, Sparkles,
  Tag, Users, Wand2,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 通讯录：从微信提取联系人 → AI 自动分类打标签 → 进朋友库
 */

type Contact = { name: string };
type Classified = {
  name: string; category: string; industry: string;
  honorific: string; relation: string; note: string;
};

const CATEGORIES = ["客户", "同行", "朋友", "家人", "服务商", "其他"];
const CAT_COLOR: Record<string, string> = {
  客户: "var(--accent)", 同行: "var(--violet)", 朋友: "var(--ok)",
  家人: "var(--danger)", 服务商: "var(--warn)", 其他: "var(--muted)",
};

export default function Contacts() {
  const toast = useToast();
  const [step, setStep] = useState<"idle" | "extract" | "classify" | "review">("idle");
  const [progress, setProgress] = useState("");
  const [count, setCount] = useState(0);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [classified, setClassified] = useState<Classified[]>([]);
  const [filter, setFilter] = useState("全部");
  const unlisten = useRef<null | (() => void)>(null);

  useEffect(() => {
    (async () => {
      const un = await onEvent<{ level: string; message: string; count?: number }>(
        "contacts-progress",
        (p) => {
          if (!p) return;
          setProgress(p.message);
          if (typeof p.count === "number") setCount(p.count);
        }
      );
      unlisten.current = un;
    })();
    return () => unlisten.current?.();
  }, []);

  const startExtract = useCallback(async () => {
    setStep("extract");
    setProgress("正在切换到通讯录…");
    setCount(0);
    try {
      const r = await api.wxContactsExtractAll();
      const list = (r.contacts ?? []).map((n: string) => ({ name: n }));
      setContacts(list);
      toast("ok", `提取到 ${list.length} 位联系人`);
      if (list.length === 0) {
        setStep("idle");
        toast("error", "没读到联系人。请确认微信已打开并授权辅助功能");
      } else {
        setStep("review");
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setStep("idle");
    }
  }, [toast]);

  const startClassify = useCallback(async () => {
    if (contacts.length === 0) return;
    setStep("classify");
    setProgress("AI 正在分类…");
    try {
      const r = await api.friendClassify(contacts.map((c) => c.name));
      setClassified(r.items ?? []);
      toast("ok", `分类完成 ${r.items?.length ?? 0} 位`);
      setStep("review");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setStep("review");
    }
  }, [contacts, toast]);

  const saveAll = useCallback(async () => {
    if (classified.length === 0) return;
    try {
      const r = await api.friendImportClassified(classified as unknown as Record<string, unknown>[]);
      toast("ok", `入库完成：新增 ${r.added}，更新 ${r.updated}，共 ${r.total} 位`);
      setStep("idle");
      setContacts([]);
      setClassified([]);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }, [classified, toast]);

  const shown = filter === "全部"
    ? classified
    : classified.filter((c) => c.category === filter);

  const catCount = (c: string) => classified.filter((x) => x.category === c).length;

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      {/* 顶部 */}
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Users size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>通讯录</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          从微信提取联系人，AI 自动分类打标签
        </span>
        <div className="ml-auto flex items-center gap-2">
          {step === "idle" && (
            <button onClick={startExtract}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
              <Download size={12} /> 提取全部联系人
            </button>
          )}
          {step === "review" && classified.length === 0 && contacts.length > 0 && (
            <button onClick={startClassify}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--violet)", color: "#fff" }}>
              <Wand2 size={12} /> AI 自动分类
            </button>
          )}
          {step === "review" && classified.length > 0 && (
            <button onClick={saveAll}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--ok)", color: "#fff" }}>
              <Check size={12} /> 全部入库
            </button>
          )}
        </div>
      </div>

      {/* 说明 */}
      <div className="flex items-start gap-2 px-5 py-2 shrink-0"
        style={{ background: "rgba(217,138,0,.06)", borderBottom: "1px solid rgba(217,138,0,.2)" }}>
          <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
          <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
            提取时微信会切到「通讯录」并自动往下滚，约 1-3 分钟。
            期间微信窗口会在前台，请不要操作微信。
          </span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 860 }}>

          {/* 进行中 */}
          {(step === "extract" || step === "classify") && (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Loader2 size={26} className="animate-spin" style={{ color: "var(--accent)", margin: "0 auto 12px" }} />
              <p style={{ fontSize: 13, color: "var(--text)" }}>{progress}</p>
              {step === "extract" && (
                <p style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6 }}>
                  已读到 {count} 位
                </p>
              )}
            </div>
          )}

          {/* 空状态 */}
          {step === "idle" && (
            <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
              <Users size={28} style={{ color: "var(--faint)", margin: "0 auto 10px" }} />
              <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 6 }}>还没有提取过通讯录</p>
              <p style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.9 }}>
                点右上「提取全部联系人」，会读取你微信通讯录里的所有人<br />
                然后用 AI 自动区分客户 / 同行 / 朋友 / 服务商，并给每人打标签
              </p>
            </div>
          )}

          {/* 已提取未分类 */}
          {step === "review" && classified.length === 0 && contacts.length > 0 && (
            <>
              <div className="mb-3 flex items-center gap-2">
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  已提取 <b style={{ color: "var(--text)" }}>{contacts.length}</b> 位联系人
                </span>
                <span style={{ fontSize: 11, color: "var(--faint)" }}>点「AI 自动分类」给它们打标签</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {contacts.map((c) => (
                  <span key={c.name} className="rounded"
                    style={{ padding: "3px 9px", fontSize: 11.5, background: "var(--surface)", border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                    {c.name}
                  </span>
                ))}
              </div>
            </>
          )}

          {/* 分类结果 */}
          {classified.length > 0 && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                {["全部", ...CATEGORIES].map((c) => {
                  const n = c === "全部" ? classified.length : catCount(c);
                  if (c !== "全部" && n === 0) return null;
                  const on = filter === c;
                  return (
                    <button key={c} onClick={() => setFilter(c)}
                      className="rounded-full"
                      style={{
                        padding: "3px 12px", fontSize: 11.5,
                        background: on ? (CAT_COLOR[c] ?? "var(--accent)") : "var(--surface)",
                        color: on ? "#fff" : "var(--text-dim)",
                        border: `1px solid ${on ? "transparent" : "var(--line)"}`,
                        fontWeight: on ? 700 : 500,
                      }}>
                      {c} {n}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col gap-1.5">
                {shown.map((it, i) => (
                  <div key={`${it.name}-${i}`} className="flex items-center gap-2.5 rounded-lg px-3 py-2"
                    style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <span className="shrink-0 rounded"
                      style={{
                        padding: "1px 7px", fontSize: 10, fontWeight: 700,
                        background: `${CAT_COLOR[it.category] ?? "var(--muted)"}14`,
                        color: CAT_COLOR[it.category] ?? "var(--muted)",
                      }}>
                      {it.category}
                    </span>
                    <span className="min-w-0" style={{ fontSize: 12.5, color: "var(--text)", flex: 1 }}>
                      {it.honorific || it.name}
                      {it.honorific && (
                        <span style={{ fontSize: 11, color: "var(--faint)", marginLeft: 6 }}>{it.name}</span>
                      )}
                    </span>
                    {it.industry && (
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>{it.industry}</span>
                    )}
                    {it.note && (
                      <span className="truncate" style={{ fontSize: 10.5, color: "var(--faint)", maxWidth: 180 }}>
                        {it.note}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
