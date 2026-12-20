import { useEffect, useRef, useState } from "react";
import { BookOpen, FileUp, ClipboardPaste, Library, Search, Sparkles, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useToast } from "../components/UI";
import type { KbItem } from "../lib/types";

/**
 * 知识库页：把用户的资料（文件/备忘/任务结论/粘贴文本）收进本地智脑，
 * 智能体执行任务时自动检索相关片段注入提示词。
 */
export default function Knowledge() {
  const toast = useToast();
  const [items, setItems] = useState<KbItem[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; source: string; snippet: string; score: number }[] | null>(null);
  const [viewing, setViewing] = useState<KbItem | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState(false);
  // 数字分身
  const [profile, setProfile] = useState<{
    filled: number; total: number; percent: number;
    items: { name: string; filled: boolean; id?: string; size: number }[];
    stale: { id: string; title: string; expiresAt: string }[];
  } | null>(null);
  const [style, setStyle] = useState({ samples: 0, chats: 0 });
  const [styleBusy, setStyleBusy] = useState("");
  const [candOpen, setCandOpen] = useState(false);
  const [candChat, setCandChat] = useState("");
  const [cands, setCands] = useState<{ text: string; already: boolean; on: boolean }[]>([]);
  const [pasteOpen2, setPasteOpen2] = useState(false);
  const [pasteBlock, setPasteBlock] = useState("");
  const [askQ, setAskQ] = useState("");
  const [askRes, setAskRes] = useState<{ hitCount: number; topTitle: string; hits: { title: string; score: number; snippet: string }[]; verdict: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = () => api.kbList().then(setItems).catch(() => {});

  const loadProfile = async () => {
    try {
      const [p, st] = await Promise.all([api.kbProfileStatus(), api.styleStatus()]);
      setProfile(p);
      setStyle({ samples: st.samples ?? 0, chats: st.chats ?? 0 });
    } catch { /* ignore */ }
  };

  useEffect(() => {
    load();
    loadProfile();
  }, []);

  async function onFilesPicked(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const paths: string[] = [];
      const plainTexts: { name: string; text: string }[] = [];

      for (const f of Array.from(files)) {
        const name = f.name.toLowerCase();
        const path = (f as File & { path?: string }).path;
        if (name.endsWith(".txt") || name.endsWith(".md") || name.endsWith(".markdown") || name.endsWith(".csv")) {
          // 有真实路径就走后端统一切片；否则前端读文本后作为单卡
          if (path) paths.push(path);
          else plainTexts.push({ name: f.name, text: await f.text() });
        } else if (name.endsWith(".docx") || name.endsWith(".pdf")) {
          if (path) paths.push(path);
          else toast("error", `${f.name}：请把文件放进工作区再导入`);
        } else {
          toast("error", `暂不支持 ${f.name}，请用 txt/md/docx/pdf/csv`);
        }
      }

      // 批量切片入库
      if (paths.length > 0) {
        const r = await api.kbIngestBatch(paths, ["客服"]);
        if (r.created > 0) {
          toast("ok", `已入库 ${r.created} 张知识卡（来自 ${paths.length} 个文件，自动切成 ${r.chunks} 段）`);
        }
        if (r.failed.length > 0) {
          toast("error", `${r.failed.length} 个文件失败：${r.failed[0].error}`);
        }
      }

      // 无路径的纯文本文件
      for (const pt of plainTexts) {
        await api.kbSave({
          id: "",
          title: pt.name.replace(/\.[^.]+$/, ""),
          content: pt.text,
          source: `文件：${pt.name}`,
          tags: ["客服"],
          enabled: true,
          size: pt.text.length,
          createdAt: "",
          updatedAt: "",
        });
      }
      if (plainTexts.length) toast("ok", `已入库 ${plainTexts.length} 个文本文件`);

      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function collectFromInternal() {
    setBusy(true);
    try {
      // 收编全部备忘 + 有结论的任务
      const [memos, tasks] = await Promise.all([api.memoList().catch(() => []), api.taskList().catch(() => [])]);
      const n = await api.kbCollectInternal(
        memos.map((m) => m.id),
        tasks.filter((t) => t.summary).map((t) => t.id)
      );
      toast(n > 0 ? "ok" : "info", n > 0 ? `已收编 ${n} 条（备忘 + 任务结论）` : "没有可收编的内容");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function savePaste() {
    if (!pasteText.trim()) {
      toast("error", "内容为空");
      return;
    }
    try {
      await api.kbSave({
        id: "",
        title: pasteTitle.trim() || pasteText.trim().slice(0, 24),
        content: pasteText,
        source: "手动粘贴",
        tags: [],
        enabled: true,
        size: pasteText.length,
        createdAt: "",
        updatedAt: "",
      });
      setPasteOpen(false);
      setPasteTitle("");
      setPasteText("");
      load();
      toast("ok", "已入库");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function doSearch() {
    if (!query.trim()) return;
    setHits(await api.kbSearch(query).catch(() => []));
  }

  async function toggle(x: KbItem) {
    setItems(await api.kbToggle(x.id).catch(() => items));
  }

  async function del(x: KbItem) {
    await api.kbDelete(x.id).catch(() => {});
    load();
    toast("info", `已删除「${x.title.slice(0, 16)}」`);
  }

  return (
    <>
    {candOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
        style={{ background: "rgba(10,12,20,.45)" }} onClick={() => setCandOpen(false)}>
        <div className="flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-2xl"
          style={{ background: "var(--surface)" }} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-2 px-5 py-3" style={{ borderBottom: "1px solid var(--line)" }}>
            <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>选哪些是你发的</span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>{candChat}</span>
            <button onClick={() => setCandOpen(false)} className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>关闭</button>
          </div>
          <div className="px-5 py-2" style={{ borderBottom: "1px solid var(--line)", background: "var(--surface-2)" }}>
            <span style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.7 }}>
              微信不提供消息方向，所以要你点一下。只勾<b>你自己发出去</b>的那些（AI 学的是你怎么说，不是别人怎么说）。
            </span>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-3">
            <div className="flex items-center gap-2 mb-2">
              <button onClick={() => setCands((c) => c.map((x) => ({ ...x, on: true })))}
                style={{ fontSize: 11, color: "var(--accent)" }}>全选</button>
              <button onClick={() => setCands((c) => c.map((x) => ({ ...x, on: false })))}
                style={{ fontSize: 11, color: "var(--faint)" }}>全不选</button>
              <span className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>
                已选 {cands.filter((x) => x.on).length} / {cands.length}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              {cands.map((c, i) => (
                <label key={i} className="flex items-start gap-2 rounded-lg px-2.5 py-2"
                  style={{ background: c.on ? "var(--violet)10" : "var(--surface-2)", border: `1px solid ${c.on ? "var(--violet)55" : "var(--line)"}`, cursor: "pointer" }}>
                  <input type="checkbox" checked={c.on}
                    onChange={(e) => setCands((cs) => cs.map((x, j) => j === i ? { ...x, on: e.target.checked } : x))}
                    style={{ accentColor: "var(--violet)", marginTop: 2 }} />
                  <span style={{ fontSize: 12, lineHeight: 1.7, color: "var(--text)" }}>{c.text}</span>
                  {c.already && <span style={{ fontSize: 9.5, color: "var(--faint)", marginLeft: "auto", flexShrink: 0 }}>已收录</span>}
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 px-5 py-3" style={{ borderTop: "1px solid var(--line)", background: "var(--surface-2)" }}>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>建议扫 3-5 个对话，累计 30 句以上更准</span>
            <button
              onClick={async () => {
                const picked = cands.filter((x) => x.on && !x.already).map((x) => x.text);
                if (picked.length === 0) { toast("error", "没有选中新消息"); return; }
                try {
                  const r = await api.styleAddSamples(picked);
                  toast("ok", `加入 ${r.added} 句，累计 ${r.total} 条`);
                  setCandOpen(false); loadProfile();
                } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
              }}
              className="ml-auto rounded-lg"
              style={{ padding: "6px 16px", fontSize: 12, fontWeight: 600, background: "var(--violet)", color: "#fff" }}>
              加入样本
            </button>
          </div>
        </div>
      </div>
    )}
    <div className="kb-page">
      <div className="agents-head">
        <div>
          <h2 className="page-title">数字分身</h2>
          <div className="page-sub">
            把"另一个你"喂给 AI：事实、判断、说话方式 · 共 {items.length} 条
            {items.filter((i) => i.enabled).length > 0 && `（${items.filter((i) => i.enabled).length} 条参与检索）`}
          </div>
        </div>
      </div>

      {/* 分身完善度 */}
      {profile && (
        <div style={{ padding: "0 0 14px" }}>
          <div className="flex items-center gap-3 mb-2">
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>分身完善度</span>
            <span style={{ fontSize: 16, fontWeight: 700, color: profile.percent >= 70 ? "var(--ok)" : profile.percent >= 40 ? "var(--warn)" : "var(--danger)" }}>
              {profile.percent}%
            </span>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>{profile.filled} / {profile.total} 类已填</span>
            <button
              onClick={async () => {
                try {
                  const r = await api.kbFillPreset();
                  toast("ok", `已写入你的资料：新增 ${r.added} 张，更新 ${r.updated} 张`);
                  load(); loadProfile();
                } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
              }}
              className="rounded-lg"
              style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--ok)", color: "#fff" }}>
              填入我的资料
            </button>
            {profile.filled < profile.total && (
              <button
                onClick={async () => {
                  try {
                    const r = await api.kbSeedTemplates();
                    toast("ok", r.added > 0 ? `已生成 ${r.added} 张模板卡，点开按提示填` : "模板已存在");
                    load(); loadProfile();
                  } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                }}
                className="ml-auto rounded-lg"
                style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
                生成 9 类模板
              </button>
            )}
          </div>
          <div style={{ height: 6, borderRadius: 3, background: "var(--surface-3)", overflow: "hidden", marginBottom: 8 }}>
            <div style={{ width: `${Math.max(2, profile.percent)}%`, height: "100%", background: profile.percent >= 70 ? "var(--ok)" : profile.percent >= 40 ? "var(--warn)" : "var(--danger)", borderRadius: 3 }} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {profile.items.map((it) => (
              <span key={it.name}
                className="rounded-full"
                style={{
                  padding: "2px 9px", fontSize: 10.5,
                  background: it.filled ? "var(--ok)14" : "var(--surface-2)",
                  color: it.filled ? "var(--ok)" : "var(--faint)",
                  border: `1px solid ${it.filled ? "var(--ok)44" : "var(--line)"}`,
                }}>
                {it.filled ? "✓ " : "○ "}{it.name}
              </span>
            ))}
          </div>

          {/* 过期提醒 */}
          {profile.stale.length > 0 && (
            <div className="mt-2 rounded-lg px-3 py-2"
              style={{ background: "rgba(229,72,77,.06)", border: "1px solid rgba(229,72,77,.2)" }}>
              <span style={{ fontSize: 11, color: "var(--danger)" }}>
                ⚠ 有 {profile.stale.length} 条资料已过期，AI 可能答错：{profile.stale.map((x) => x.title).join("、")}
              </span>
            </div>
          )}

          {/* 学习我说话 */}
          <div className="mt-3 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
            <div className="flex items-center gap-2 mb-1.5">
              <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>学习我说话</span>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                已收集 {style.samples} 条你的真实消息（来自 {style.chats} 个对话）
              </span>
              {style.samples > 0 && (
                <button
                  onClick={async () => {
                    setStyleBusy("build");
                    try {
                      const r = await api.styleBuild();
                      toast("ok", `语言指纹已生成（基于 ${r.samples} 条，平均 ${r.avgLen} 字/句）`);
                      load(); loadProfile();
                    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                    finally { setStyleBusy(""); }
                  }}
                  disabled={!!styleBusy}
                  className="ml-auto rounded-lg"
                  style={{ padding: "4px 12px", fontSize: 11.5, fontWeight: 600, background: "var(--violet)", color: "#fff" }}>
                  {styleBusy === "build" ? "分析中…" : "生成语言指纹"}
                </button>
              )}
            </div>
            <p style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.75, marginBottom: 8 }}>
              在微信里打开一个你聊得最自然的对话，然后点下面按钮。AI 只统计<b>你发出去</b>的消息，
              学会你的句长、口头禅、用词习惯，让分身说话像你。建议扫 3-5 个对话。
            </p>
            <div className="flex items-center gap-1.5">
              <button
                onClick={async () => {
                  setStyleBusy("scan");
                  try {
                    const r = await api.styleCandidates();
                    if (r.messages.length === 0) { toast("error", "当前对话没有可用的文字消息，换一个试试"); return; }
                    setCandChat(r.chatTitle);
                    setCands(r.messages.map((m) => ({ ...m, on: false })));
                    setCandOpen(true);
                  } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                  finally { setStyleBusy(""); }
                }}
                disabled={!!styleBusy}
                className="rounded-lg"
                style={{ padding: "5px 14px", fontSize: 11.5, border: "1px solid var(--violet)55", color: "var(--violet)", background: "var(--violet)10" }}>
                {styleBusy === "scan" ? "读取中…" : "学习这个对话"}
              </button>
              <button
                onClick={() => setPasteOpen2((v) => !v)}
                className="rounded-lg"
                style={{ padding: "5px 12px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                粘贴我的文字
              </button>
            </div>

            {pasteOpen2 && (
              <div className="mt-2">
                <textarea
                  value={pasteBlock}
                  onChange={(e) => setPasteBlock(e.target.value)}
                  rows={4}
                  placeholder="把你平时发微信的话贴进来（多贴几句），会自动按句拆开学习"
                  style={{ width: "100%", padding: "7px 10px", fontSize: 12, lineHeight: 1.7, borderRadius: 7, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)", outline: "none", resize: "vertical", fontFamily: "inherit" }}
                />
                <button
                  onClick={async () => {
                    try {
                      const r = await api.styleAddText(pasteBlock);
                      toast("ok", `加入 ${r.added} 句，累计 ${r.total} 条`);
                      setPasteBlock(""); setPasteOpen2(false); loadProfile();
                    } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                  }}
                  disabled={!pasteBlock.trim()}
                  className="mt-1 rounded-lg"
                  style={{ padding: "4px 14px", fontSize: 11.5, fontWeight: 600, background: "var(--violet)", color: "#fff", opacity: pasteBlock.trim() ? 1 : 0.45 }}>
                  加入样本
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 三来源导入 */}
      <div className="kb-import-row">
        <>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.md,.markdown,.docx,.pdf"
            style={{ display: "none" }}
            onChange={(e) => {
              onFilesPicked(e.target.files);
              e.target.value = "";
            }}
          />
          <button className="btn primary sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
            <FileUp size={13} />
            {busy ? "解析中…" : "上传文件（txt/md/docx/pdf）"}
          </button>
        </>
        <button className="btn ghost sm" disabled={busy} onClick={collectFromInternal}>
          <Sparkles size={13} />
          一键收编备忘与任务结论
        </button>
        <button className="btn ghost sm" onClick={() => setPasteOpen(true)}>
          <ClipboardPaste size={13} />
          粘贴文本入库
        </button>
      </div>

      {/* 检索测试 */}
      <div className="kb-search-bar">
        <Search size={14} />
        <input
          className="input"
          placeholder="试检索：输入关键词，看智能体会命中什么"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && doSearch()}
        />
        <button className="btn ghost sm" onClick={doSearch}>
          检索
        </button>
      </div>
      {/* 客服问答自测 */}
      <div className="card" style={{ marginTop: 14 }}>
        <div className="card-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={14} />
          客服问答自测
          <span className="page-sub" style={{ marginLeft: "auto", fontWeight: 400 }}>
            输入客户可能问的话，看 AI 会不会答对
          </span>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <input
            className="input"
            placeholder="例如：你们这个是不是算命啊？ / 一年多少钱？"
            value={askQ}
            onChange={(e) => setAskQ(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key !== "Enter" || !askQ.trim()) return;
              setAsking(true);
              try { setAskRes(await api.kbTestReply(askQ)); } catch (err) {
                toast("error", err instanceof Error ? err.message : String(err));
              } finally { setAsking(false); }
            }}
          />
          <button
            className="btn primary sm"
            disabled={asking || !askQ.trim()}
            onClick={async () => {
              setAsking(true);
              try { setAskRes(await api.kbTestReply(askQ)); } catch (err) {
                toast("error", err instanceof Error ? err.message : String(err));
              } finally { setAsking(false); }
            }}
          >
            {asking ? "测试中…" : "测试"}
          </button>
        </div>

        {askRes && (
          <div style={{ marginTop: 10 }}>
            <div
              style={{
                fontSize: 12.5, fontWeight: 600, padding: "8px 12px", borderRadius: 8,
                background: askRes.hitCount === 0 ? "rgba(229,72,77,.08)" : "rgba(24,160,88,.08)",
                color: askRes.hitCount === 0 ? "var(--danger)" : "var(--ok)",
              }}
            >
              {askRes.verdict}
            </div>
            {askRes.hits.map((h, i) => (
              <div key={i} className="kb-hit" style={{ marginTop: 6 }}>
                <div className="kb-hit-head">
                  <b>{h.title}</b>
                  <span>相关度 {Math.round(h.score * 100)}%</span>
                </div>
                <div className="kb-hit-snippet">{h.snippet}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {hits !== null && (
        <div className="kb-hits">
          {hits.length === 0 ? (
            <div className="page-sub">无命中——智能体也不会注入该话题的资料</div>
          ) : (
            hits.map((h) => (
              <div key={h.id} className="kb-hit">
                <div className="kb-hit-head">
                  <b>{h.title}</b>
                  <span>
                    {h.source} · 相关度 {Math.round(h.score * 100)}%
                  </span>
                </div>
                <div className="kb-hit-snippet">{h.snippet}</div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 条目列表 */}
      <div className="kb-list">
        {items.length === 0 ? (
          <div className="empty">
            <BookOpen size={30} />
            <div className="empty-title">知识库还是空的</div>
            <div className="empty-desc">上传你的文风规范、账号资料、往期爆款文章…智能体干活时会自动参考</div>
          </div>
        ) : (
          items.map((x) => (
            <div key={x.id} className="kb-item" onClick={() => setViewing(x)}>
              <div className="kb-item-main">
                <div className="kb-item-title">{x.title}</div>
                <div className="kb-item-meta">
                  {x.source} · {x.size} 字 · {x.updatedAt.slice(5, 16).replace("T", " ")}
                </div>
              </div>
              <button
                className={`kb-toggle ${x.enabled ? "on" : ""}`}
                title={x.enabled ? "参与检索：开" : "参与检索：关"}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(x);
                }}
              >
                {x.enabled ? "检索中" : "已停用"}
              </button>
              <button
                className="btn ghost sm"
                style={{ height: 24, color: "var(--danger)" }}
                onClick={(e) => {
                  e.stopPropagation();
                  del(x);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))
        )}
      </div>

      {/* 粘贴弹窗 */}
      {pasteOpen && (
        <div className="modal-mask" onClick={() => setPasteOpen(false)}>
          <div className="modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <Library />
              粘贴文本入库
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              <input className="input" placeholder="标题（可留空自动取首行）" value={pasteTitle} onChange={(e) => setPasteTitle(e.target.value)} />
              <textarea className="input" rows={8} placeholder="粘贴网页文章、聊天记录里的关键信息…" value={pasteText} onChange={(e) => setPasteText(e.target.value)} />
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setPasteOpen(false)}>
                取消
              </button>
              <button className="btn primary sm" onClick={savePaste}>
                入库
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 查看全文 */}
      {viewing && (
        <div className="modal-mask" onClick={() => setViewing(null)}>
          <div className="modal" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 8 }}>
              <BookOpen />
              {viewing.title}
            </div>
            <div className="page-sub" style={{ marginBottom: 10 }}>
              {viewing.source}
            </div>
            <div className="kb-view">{viewing.content}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn ghost sm" onClick={() => setViewing(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
