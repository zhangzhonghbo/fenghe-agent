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
  const [askQ, setAskQ] = useState("");
  const [askRes, setAskRes] = useState<{ hitCount: number; topTitle: string; hits: { title: string; score: number; snippet: string }[]; verdict: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = () => api.kbList().then(setItems).catch(() => {});
  useEffect(() => { load(); }, []);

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
    <div className="kb-page">
      <div className="agents-head">
        <div>
          <h2 className="page-title">知识库</h2>
          <div className="page-sub">
            你的本地智脑：智能体干活时自动检索这里的资料注入上下文 · 共 {items.length} 条
            {items.filter((i) => i.enabled).length > 0 && `（${items.filter((i) => i.enabled).length} 条参与检索）`}
          </div>
        </div>
      </div>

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
  );
}
