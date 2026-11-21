import { useEffect, useRef, useState } from "react";
import { Flame, Github, Globe, Plus, RefreshCw, Radar, Trash2, UserRoundSearch } from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";
import type { FeedEntry, FeedResult, WatchAccount } from "../lib/types";

/**
 * 情报中心：热榜聚合 / GitHub Trending / 对标账号 / 网页抓取——智能体的信息来源。
 */
const HOT_TABS = [
  { key: "weibo", label: "微博" },
  { key: "zhihu", label: "知乎" },
  { key: "toutiao", label: "头条" },
  { key: "baidu", label: "百度" },
];

export default function Intel() {
  const toast = useToast();
  const [tab, setTab] = useState<"hot" | "github" | "watch" | "web">("hot");
  const [hot, setHot] = useState<FeedResult[]>([]);
  const [hotTab, setHotTab] = useState("toutiao");
  const [ghLang, setGhLang] = useState("");
  const [gh, setGh] = useState<FeedResult | null>(null);
  const [accounts, setAccounts] = useState<WatchAccount[]>([]);
  const [accDraft, setAccDraft] = useState<WatchAccount | null>(null);
  const [accFeeds, setAccFeeds] = useState<Record<string, FeedResult>>({});
  const [webUrl, setWebUrl] = useState("");
  const [webText, setWebText] = useState("");
  const [subs, setSubs] = useState<import("../lib/types").GhSubscription[]>([]);
  const [subDraft, setSubDraft] = useState<import("../lib/types").GhSubscription | null>(null);
  const [subResults, setSubResults] = useState<Record<string, import("../lib/types").FeedResult>>({});
  const [busy, setBusy] = useState(false);
  const hotRef = useRef<FeedResult[]>([]);
  const [cc, setCc] = useState<{
    extensionConnected: boolean;
    extensionAlive: boolean;
    extensionVersion: string;
    pingAgeSecs: number | null;
    providers: { id: string; name: string; url: string; tabCount: number; ready: boolean; loggedIn: boolean | null; state: string }[];
  } | null>(null);
  const [fallbackNote, setFallbackNote] = useState("");

  const refreshHealth = () =>
    (api as unknown as { connectionCenter?: () => Promise<never> }).connectionCenter
      ? api.connectionCenter().then(setCc).catch(() => {})
      : api.relayHealth().catch(() => {});
  useEffect(() => {
    api.accountList().then(setAccounts).catch(() => {});
    api.ghSubList().then(setSubs).catch(() => {});
    refreshHot();
    refreshHealth();
    loadGh("");
    let off: (() => void) | undefined;
    onEvent("relay-delta", (d: { stage?: string; message?: string }) => {
      if (d?.stage === "fallback") setFallbackNote(d.message || "已自动切换引擎");
    }).then((u) => (off = u));
    return () => off?.();
  }, []);

  async function refreshHot() {
    setBusy(true);
    try {
      const rs = await api.intelHot();
      hotRef.current = rs;
      setHot(rs);
    } catch {
      /* 忽略 */
    } finally {
      setBusy(false);
    }
  }

  async function loadGh(lang: string) {
    setGhLang(lang);
    setBusy(true);
    try {
      setGh(await api.intelGithub(lang));
    } catch {
      /* 忽略 */
    } finally {
      setBusy(false);
    }
  }

  async function fetchAccount(a: WatchAccount) {
    setBusy(true);
    try {
      const r = await api.accountFetch(a.id);
      setAccFeeds((m) => ({ ...m, [a.id]: r }));
      if (r.error) toast("error", r.error);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function fetchWeb() {
    if (!webUrl.trim().startsWith("http")) {
      toast("error", "请输入 http(s) 网址");
      return;
    }
    setBusy(true);
    try {
      setWebText(await api.intelWebRead(webUrl.trim()));
      toast("ok", "抓取完成");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveAccount() {
    if (!accDraft) return;
    if (!accDraft.name.trim() || !accDraft.url.trim()) {
      toast("error", "请填写名称和主页 URL");
      return;
    }
    try {
      await api.accountSave(accDraft);
      setAccDraft(null);
      setAccounts(await api.accountList());
      toast("ok", "对标账号已登记");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function intoKb(entries: FeedEntry[], source: string) {
    try {
      const text = entries.map((e) => `${e.title}${e.metric ? `（${e.metric}）` : ""}${e.extra ? `\n${e.extra}` : ""}`).join("\n\n");
      await api.kbSave({
        id: "",
        title: `${source} ${new Date().toLocaleDateString("zh-CN")}`,
        content: text,
        source: `情报采集：${source}`,
        tags: ["情报"],
        enabled: true,
        size: text.length,
        createdAt: "",
        updatedAt: "",
      });
      toast("ok", `已把 ${entries.length} 条存入知识库（智能体可检索）`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const activeHot = hot.find((h) => h.source.startsWith(HOT_TABS.find((t) => t.key === hotTab)?.label || ""));

  return (
    <div className="kb-page">
      <div className="agents-head">
        <div>
          <h2 className="page-title">情报中心</h2>
          <div className="page-sub">智能体的信息来源：热榜 · GitHub · 对标账号 · 网页抓取（智能体干活时可自动调用）</div>
        </div>
        <button className="btn ghost sm" style={{ height: 26 }} onClick={refreshHealth}>
          <RefreshCw size={12} />
          通道体检
        </button>
      </div>

      {/* 连接中心：中继/扩展/各平台实时状态 + 一键自愈 */}
      {cc && (
        <div className="kb-hits" style={{ marginBottom: 12 }}>
          <div className="kb-hit">
            <div className="kb-hit-head" style={{ flexWrap: "wrap", gap: 10 }}>
              <span style={{ fontWeight: 650 }}>
                本地中继 <span style={{ color: "var(--ok)" }}>✅ 运行中</span>
              </span>
              <span style={{ fontWeight: 650 }}>
                浏览器扩展{" "}
                <span style={{ color: cc.extensionAlive ? "var(--ok)" : "var(--danger)" }}>
                  {cc.extensionAlive ? `✅ 已连接${cc.extensionVersion ? ` · v${cc.extensionVersion}` : ""}${cc.pingAgeSecs !== null ? ` · 心跳 ${cc.pingAgeSecs}s 前` : ""}` : "❌ 未连接"}
                </span>
              </span>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              {cc.providers.map((p) => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 10px", border: "1px solid var(--line)", borderRadius: 999, fontSize: 12 }}>
                  <b>{p.name}</b>
                  <span style={{ color: p.state === "ok" ? "var(--ok)" : p.state === "warn" ? "var(--warning, #e6a23c)" : "var(--danger)" }}>
                    {p.state === "ok" ? "✅ 就绪" : p.state === "warn" ? "⚠ 登录存疑" : "❌ 无网页"}
                  </span>
                  {p.state !== "ok" && (
                    <button
                      className="btn ghost sm"
                      style={{ height: 20, fontSize: 11, padding: "0 6px" }}
                      onClick={async () => {
                        try {
                          await api.openAiTabs([p.id]);
                          toast("ok", `已请求打开${p.name}，浏览器会新开网页`);
                          setTimeout(refreshHealth, 4000);
                        } catch {
                          toast("error", "扩展未连接——请先打开浏览器");
                        }
                      }}
                    >
                      打开
                    </button>
                  )}
                </div>
              ))}
            </div>
            {!cc.extensionAlive && (
              <div className="page-sub" style={{ marginTop: 8 }}>
                自愈指引：① 确认浏览器已打开 ② 扩展已启用（地址栏拼图图标）③ 若刚更新应用，在扩展管理页点「刷新」
              </div>
            )}
          </div>
        </div>
      )}
      {fallbackNote && (
        <div className="kb-hit" style={{ marginBottom: 12, borderColor: "var(--warning, #e6a23c)" }}>
          <div className="kb-hit-head">
            <b>⚠ 引擎降级</b>
          </div>
          <div className="kb-hit-snippet">{fallbackNote}</div>
        </div>
      )}

      <div className="tabs" style={{ marginBottom: 14 }}>
        {[
          { k: "hot", label: "全网热榜", icon: <Flame size={13} /> },
          { k: "github", label: "GitHub 热门", icon: <Github size={13} /> },
          { k: "watch", label: "对标账号", icon: <UserRoundSearch size={13} /> },
          { k: "web", label: "网页抓取", icon: <Globe size={13} /> },
        ].map((t) => (
          <button key={t.k} className={`tab ${tab === t.k ? "active" : ""}`} onClick={() => setTab(t.k as typeof tab)}>
            {t.icon}
            {t.label}
          </button>
        ))}
        <div className="spacer" />
      </div>

      {/* 热榜 */}
      {tab === "hot" && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            {HOT_TABS.map((t) => (
              <button key={t.key} className={`btn sm ${hotTab === t.key ? "primary" : "ghost"}`} style={{ height: 28 }} onClick={() => setHotTab(t.key)}>
                {t.label}
              </button>
            ))}
            <button className="btn ghost sm" style={{ height: 28 }} disabled={busy} onClick={refreshHot}>
              <RefreshCw size={12} />
            </button>
            {activeHot && activeHot.entries.length > 0 && (
              <button className="btn ghost sm" style={{ height: 28, marginLeft: "auto" }} onClick={() => intoKb(activeHot.entries, activeHot.source)}>
                存入知识库
              </button>
            )}
          </div>
          {activeHot ? (
            activeHot.entries.length === 0 ? (
              <div className="empty">
                <div className="empty-title">{activeHot.error || "暂无数据"}</div>
                <div className="empty-desc">点刷新重试，或换一个榜单</div>
              </div>
            ) : (
              <div className="kb-list">
                {activeHot.entries.map((e, i) => (
                  <a key={i} className="kb-item" href={e.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                    <span className="kb-rank">{i + 1}</span>
                    <div className="kb-item-main">
                      <div className="kb-item-title">{e.title}</div>
                      {e.extra && <div className="kb-item-meta">{e.extra}</div>}
                    </div>
                    <span className="kb-metric">{e.metric}</span>
                  </a>
                ))}
              </div>
            )
          ) : (
            <div className="empty">
              <div className="empty-title">加载中…</div>
            </div>
          )}
        </>
      )}

      {/* GitHub */}
      {tab === "github" && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            {[
              { v: "", label: "全部语言" },
              { v: "python", label: "Python" },
              { v: "rust", label: "Rust" },
              { v: "typescript", label: "TypeScript" },
              { v: "go", label: "Go" },
            ].map((l) => (
              <button key={l.v} className={`btn sm ${ghLang === l.v ? "primary" : "ghost"}`} style={{ height: 28 }} onClick={() => loadGh(l.v)}>
                {l.label}
              </button>
            ))}
            {gh && gh.entries.length > 0 && (
              <button className="btn ghost sm" style={{ height: 28, marginLeft: "auto" }} onClick={() => intoKb(gh.entries, "GitHub Trending")}>
                存入知识库
              </button>
            )}
          </div>
          {/* 关键词订阅 */}
          <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
            <button
              className="btn primary sm"
              onClick={() => setSubDraft({ id: "", name: "", keywords: "", since: "weekly", minStars: 50, status: "enabled", lastDigest: "", lastRunAt: "", createdAt: "" })}
            >
              <Plus size={13} />
              新建关键词订阅
            </button>
            <div className="page-sub">按领域关键词盯 GitHub 新兴项目（如：agent RAG）</div>
          </div>
          {subs.length > 0 && (
            <div className="kb-list" style={{ marginBottom: 16 }}>
              {subs.map((x) => (
                <div key={x.id} className="kb-item" style={{ cursor: "default" }}>
                  <div className="kb-item-main">
                    <div className="kb-item-title">
                      {x.name}
                      <span className="agent-badge" style={{ marginLeft: 6 }}>
                        {x.since === "monthly" ? "近 30 天" : x.since === "quarter" ? "近 90 天" : "本周"} · ⭐≥{x.minStars}
                      </span>
                    </div>
                    <div className="kb-item-meta">关键词：{x.keywords}</div>
                    {x.lastDigest && <div className="kb-item-meta">最近：{x.lastDigest}</div>}
                    {subResults[x.id] && subResults[x.id].entries.length > 0 && (
                      <div className="kb-hit-snippet" style={{ marginTop: 6 }}>
                        {subResults[x.id].entries.slice(0, 6).map((e, i) => (
                          <div key={i}>
                            · <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> {e.metric}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    className="btn ghost sm"
                    style={{ height: 24 }}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const r = await api.ghSubCheck(x.id, true);
                        setSubResults((m) => ({ ...m, [x.id]: r }));
                        setSubs(await api.ghSubList());
                        toast(r.entries.length > 0 ? "ok" : "error", r.entries.length > 0 ? `抓到 ${r.entries.length} 条，已存知识库` : r.error);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <RefreshCw size={12} />
                    检查
                  </button>
                  <button
                    className="btn ghost sm"
                    style={{ height: 24, color: "var(--danger)" }}
                    onClick={async () => {
                      await api.ghSubDelete(x.id).catch(() => {});
                      setSubs(await api.ghSubList());
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {gh ? (
            gh.entries.length === 0 ? (
              <div className="empty">
                <div className="empty-title">{gh.error || "暂无数据"}</div>
                <div className="empty-desc">GitHub API 每小时限 60 次，稍后再试</div>
              </div>
            ) : (
              <div className="kb-list">
                {gh.entries.map((e, i) => (
                  <a key={i} className="kb-item" href={e.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                    <span className="kb-rank">{i + 1}</span>
                    <div className="kb-item-main">
                      <div className="kb-item-title">{e.title}</div>
                      <div className="kb-item-meta">{e.extra}</div>
                    </div>
                    <span className="kb-metric">{e.metric}</span>
                  </a>
                ))}
              </div>
            )
          ) : (
            <div className="empty">
              <Radar size={26} />
              <div className="empty-title">选择语言后加载本周热门</div>
            </div>
          )}
        </>
      )}

      {/* 对标账号 */}
      {tab === "watch" && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <button
              className="btn primary sm"
              onClick={() => setAccDraft({ id: "", name: "", platform: "toutiao", url: "https://", note: "", addedAt: "" })}
            >
              <Plus size={13} />
              登记对标账号
            </button>
            <div className="page-sub" style={{ alignSelf: "center" }}>
              填对标账号的主页/文章列表 URL，智能体可用 watch_account 采集
            </div>
          </div>
          {accounts.length === 0 ? (
            <div className="empty">
              <UserRoundSearch size={28} />
              <div className="empty-title">还没有对标账号</div>
              <div className="empty-desc">例如同行头条号主页、公众号文章列表页</div>
            </div>
          ) : (
            <div className="kb-list">
              {accounts.map((a) => (
                <div key={a.id} className="kb-item" style={{ cursor: "default" }}>
                  <div className="kb-item-main">
                    <div className="kb-item-title">
                      {a.name} <span className="agent-badge">{a.platform}</span>
                    </div>
                    <div className="kb-item-meta" style={{ maxWidth: 480, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {a.url}
                    </div>
                    {accFeeds[a.id] && (
                      <div className="kb-hit-snippet" style={{ marginTop: 6 }}>
                        {accFeeds[a.id].error
                          ? `⚠ ${accFeeds[a.id].error}`
                          : accFeeds[a.id].entries.slice(0, 8).map((e, i) => <div key={i}>· {e.title}</div>)}
                      </div>
                    )}
                  </div>
                  <button className="btn ghost sm" style={{ height: 24 }} disabled={busy} onClick={() => fetchAccount(a)}>
                    <RefreshCw size={12} />
                    采集
                  </button>
                  <button
                    className="btn ghost sm"
                    style={{ height: 24, color: "var(--danger)" }}
                    onClick={async () => {
                      await api.accountDelete(a.id).catch(() => {});
                      setAccounts(await api.accountList());
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* 网页抓取 */}
      {tab === "web" && (
        <>
          <div className="kb-search-bar">
            <Globe size={14} />
            <input className="input" placeholder="https://… 粘贴任意文章/资讯页 URL" value={webUrl} onChange={(e) => setWebUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && fetchWeb()} />
            <button className="btn primary sm" disabled={busy} onClick={fetchWeb}>
              {busy ? "抓取中…" : "抓取正文"}
            </button>
            {webText && (
              <button
                className="btn ghost sm"
                onClick={async () => {
                  await api.kbSave({
                    id: "",
                    title: webUrl.replace(/^https?:\/\//, "").slice(0, 40),
                    content: webText,
                    source: `网页：${webUrl}`,
                    tags: ["网页"],
                    enabled: true,
                    size: webText.length,
                    createdAt: "",
                    updatedAt: "",
                  });
                  toast("ok", "已存入知识库");
                }}
              >
                存入知识库
              </button>
            )}
          </div>
          {webText ? (
            <div className="kb-view" style={{ maxHeight: 480 }}>
              {webText}
            </div>
          ) : (
            <div className="empty">
              <Globe size={28} />
              <div className="empty-title">抓取后可一键存入知识库</div>
              <div className="empty-desc">部分站点有反爬，失败时可在浏览器打开后复制粘贴入库</div>
            </div>
          )}
        </>
      )}

      {/* 订阅编辑弹窗 */}
      {subDraft && (
        <div className="modal-mask" onClick={() => setSubDraft(null)}>
          <div className="modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <Github />
              GitHub 关键词订阅
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              <input className="input" placeholder="订阅名（如：AI Agent 生态）" value={subDraft.name} onChange={(e) => setSubDraft({ ...subDraft, name: e.target.value })} />
              <input className="input" placeholder="关键词（空格分隔，如：agent rag mcp）" value={subDraft.keywords} onChange={(e) => setSubDraft({ ...subDraft, keywords: e.target.value })} />
              <div style={{ display: "flex", gap: 8 }}>
                <select className="input" value={subDraft.since} onChange={(e) => setSubDraft({ ...subDraft, since: e.target.value })}>
                  <option value="weekly">近 7 天新建</option>
                  <option value="monthly">近 30 天新建</option>
                  <option value="quarter">近 90 天新建</option>
                </select>
                <input
                  type="number"
                  className="input"
                  style={{ width: 140 }}
                  value={subDraft.minStars}
                  onChange={(e) => setSubDraft({ ...subDraft, minStars: Number(e.target.value) || 0 })}
                  placeholder="最低 star"
                />
              </div>
              <div className="page-sub">点「检查」抓最新列表并自动存入知识库；配合定时任务可每周自动盯一次</div>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setSubDraft(null)}>
                取消
              </button>
              <button
                className="btn primary sm"
                onClick={async () => {
                  if (!subDraft.name.trim() || !subDraft.keywords.trim()) {
                    toast("error", "请填写名称和关键词");
                    return;
                  }
                  await api.ghSubSave(subDraft);
                  setSubDraft(null);
                  setSubs(await api.ghSubList());
                  toast("ok", "订阅已保存");
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 登记账号弹窗 */}
      {accDraft && (
        <div className="modal-mask" onClick={() => setAccDraft(null)}>
          <div className="modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title" style={{ marginBottom: 12 }}>
              <UserRoundSearch />
              登记对标账号
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              <input className="input" placeholder="账号名（如：XX书单）" value={accDraft.name} onChange={(e) => setAccDraft({ ...accDraft, name: e.target.value })} />
              <select className="input" value={accDraft.platform} onChange={(e) => setAccDraft({ ...accDraft, platform: e.target.value })}>
                <option value="toutiao">今日头条</option>
                <option value="gzh">公众号</option>
                <option value="weibo">微博</option>
                <option value="zhihu">知乎</option>
                <option value="custom">其他网站</option>
              </select>
              <input className="input" placeholder="主页或文章列表页 URL" value={accDraft.url} onChange={(e) => setAccDraft({ ...accDraft, url: e.target.value })} />
              <input className="input" placeholder="备注（选题方向等，可空）" value={accDraft.note} onChange={(e) => setAccDraft({ ...accDraft, note: e.target.value })} />
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn ghost sm" onClick={() => setAccDraft(null)}>
                取消
              </button>
              <button className="btn primary sm" onClick={saveAccount}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
