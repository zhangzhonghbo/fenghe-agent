import { useEffect, useState } from "react";
import {
  AlertCircle, Check, Copy, Loader2, MessageSquare, Send, Sparkles, Users,
  Calendar, RefreshCw,
} from "lucide-react";
import { api } from "../lib/api";
import { onEvent } from "../lib/events";
import { useToast } from "../components/UI";

/**
 * 群运营：读当前群 → 话题捕手找机会 + 群主助理拟发言 + 朋友圈排期
 * AI 只生成，人工确认后才发（群发言风险高于私聊）
 */

type Opp = { quote: string; why: string; reply: string; strength: number };
type Moment = { date: string; type: string; title: string; text: string; image?: string };

export default function GroupOps({ initialTab = "group" }: { initialTab?: "group" | "moments" } = {}) {
  const toast = useToast();
  const [tab, setTab] = useState<"group" | "moments">(initialTab);

  // 群分析
  const [chatTitle, setChatTitle] = useState("");
  const [opps, setOpps] = useState<Opp[]>([]);
  const [post, setPost] = useState("");
  const [postDraft, setPostDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [msgCount, setMsgCount] = useState(0);
  const [posted, setPosted] = useState(false);
  const [members, setMembers] = useState<{ chatTitle: string; total: number; list: string[]; partial: boolean } | null>(null);

  // 朋友圈
  const [moments, setMoments] = useState<Moment[]>([]);
  const [momentsOn, setMomentsOn] = useState(false);
  const [momentsTime, setMomentsTime] = useState("09:30");
  const [imgs, setImgs] = useState<Record<number, string>>({});
  const [imgUrls, setImgUrls] = useState<Record<number, string>>({});
  const [imgBusy, setImgBusy] = useState<number>(-1);
  const [pubBusy, setPubBusy] = useState<number>(-1);
  const [autoPub, setAutoPub] = useState(false);
  const [autoTime, setAutoTime] = useState("09:30");

  async function analyze() {
    setBusy("analyze");
    setOpps([]);
    setPost("");
    setPosted(false);
    try {
      const r = await api.groupAnalyze();
      setChatTitle(r.chatTitle ?? "");
      setMsgCount(r.messageCount ?? 0);
      setOpps((r.opportunities ?? []) as Opp[]);
      setPost(r.suggestedPost ?? "");
      setPostDraft(r.suggestedPost ?? "");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function readMembers() {
    setBusy("members");
    try {
      const r = await api.groupMembers();
      setMembers({ chatTitle: r.chatTitle, total: r.totalMembers, list: r.members, partial: r.partial });
      toast("ok", `读到 ${r.members.length} 位（群共 ${r.totalMembers} 人）`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  async function sendToGroup() {
    if (!postDraft.trim()) return;
    setBusy("post");
    try {
      const r = await api.groupPost(postDraft);
      setPosted(true);
      toast("ok", r.message || "已发到群里");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  // 载入朋友圈提醒设置 + 监听定时事件
  useEffect(() => {
    api.friendList().then((r) => {
      const c = r.config as unknown as { momentsEnabled?: boolean; momentsTime?: string; momentsAuto?: boolean; momentsAutoTime?: string };
      setMomentsOn(!!c.momentsEnabled);
      if (c.momentsTime) setMomentsTime(c.momentsTime);
      setAutoPub(!!c.momentsAuto);
      if (c.momentsAutoTime) setAutoTime(c.momentsAutoTime);
    }).catch(() => {});
    let un: (() => void) | null = null;
    (async () => {
      // 每天自动发布：到点自动挑今天第一条发布
      await onEvent("moments-auto-due", async () => {
        try {
          const plan = await api.momentsPlan(1);
          const m = (plan.items ?? [])[0] as Moment | undefined;
          if (!m) return;
          const img = await api.imageGenerate(
            `温暖的生活摄影，${m.image || m.title || m.type}。柔和自然光，真实质感，正能量。画面干净，不要文字，不要人脸特写。`,
            "1024x1024",
          );
          const r = await api.momentsPublish(m.text, { url: img.url });
          toast(r.published ? "ok" : "error", r.published ? "朋友圈已自动发布" : r.message);
        } catch (e) {
          toast("error", `自动发布失败：${e instanceof Error ? e.message : String(e)}`);
        }
      });

      un = await onEvent("moments-due", () => {
        setTab("moments");
        toast("ok", "到点发朋友圈了：文案和配图准备好了吗？");
        if (moments.length === 0) planMoments();
      });
    })();
    return () => un?.();
  }, []);

  async function saveAuto(enabled: boolean, time: string) {
    setAutoPub(enabled);
    setAutoTime(time);
    try {
      await api.momentsAutoConfig(enabled, time);
      toast("ok", enabled ? `每天 ${time} 自动发布朋友圈` : "已关闭自动发布");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function saveMomentsCfg(enabled: boolean, time: string) {
    setMomentsOn(enabled);
    setMomentsTime(time);
    try {
      const r = await api.friendList();
      await api.greetConfigSave({
        ...(r.config as unknown as Record<string, unknown>),
        momentsEnabled: enabled,
        momentsTime: time,
      });
      toast("ok", enabled ? `每天 ${time} 提醒你发朋友圈` : "已关闭朋友圈提醒");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function genImage(i: number, m: Moment) {
    setImgBusy(i);
    try {
      const scene = m.image || m.title || m.type;
      const prompt = `温暖的生活摄影，${scene}。柔和自然光，真实质感，色调温暖，正能量，让中年老板看了会心一笑。画面干净，不要文字，不要水印，不要人脸特写。`;
      const r = await api.imageGenerate(prompt, "1024x1024");
      setImgs((x) => ({ ...x, [i]: r.dataUrl }));
      setImgUrls((x) => ({ ...x, [i]: r.url }));
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setImgBusy(-1);
    }
  }

  async function genAllImages() {
    for (let i = 0; i < moments.length; i++) {
      if (imgs[i]) continue;
      await genImage(i, moments[i]);
    }
  }

  async function planMoments() {
    setBusy("moments");
    try {
      const r = await api.momentsPlan(7);
      setMoments((r.items ?? []) as Moment[]);
      toast("ok", `已排 ${r.items?.length ?? 0} 天`);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <Users size={15} style={{ color: "var(--violet)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>群运营</span>
        <div className="ml-3 flex items-center gap-1">
          <button onClick={() => setTab("group")} className="rounded-lg"
            style={{
              padding: "4px 12px", fontSize: 12,
              background: tab === "group" ? "var(--violet)" : "transparent",
              color: tab === "group" ? "#fff" : "var(--muted)", fontWeight: tab === "group" ? 700 : 500,
            }}>群分析</button>
          <button onClick={() => setTab("moments")} className="rounded-lg"
            style={{
              padding: "4px 12px", fontSize: 12,
              background: tab === "moments" ? "var(--violet)" : "transparent",
              color: tab === "moments" ? "#fff" : "var(--muted)", fontWeight: tab === "moments" ? 700 : 500,
            }}>朋友圈</button>
        </div>
        <div className="ml-auto">
          {tab === "group" ? (
            <button onClick={analyze} disabled={!!busy}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--violet)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
              {busy === "analyze" ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {busy === "analyze" ? "分析中…" : "分析当前群"}
            </button>
          ) : (
            <button onClick={planMoments} disabled={!!busy}
              className="flex items-center gap-1.5 rounded-lg"
              style={{ padding: "6px 14px", fontSize: 12, fontWeight: 600, background: "var(--violet)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
              {busy === "moments" ? <Loader2 size={12} className="animate-spin" /> : <Calendar size={12} />}
              {busy === "moments" ? "排期中…" : "排 7 天朋友圈"}
            </button>
          )}
        </div>
      </div>

      <div className="flex items-start gap-2 px-5 py-2 shrink-0"
        style={{ background: "rgba(217,138,0,.06)", borderBottom: "1px solid rgba(217,138,0,.2)" }}>
        <AlertCircle size={12} style={{ color: "var(--warn)", marginTop: 2, flexShrink: 0 }} />
        <span style={{ fontSize: 11, lineHeight: 1.7, color: "var(--text-dim)" }}>
          群发言风险高于私聊。AI 只负责拟稿，<b style={{ color: "var(--warn)" }}>发不发、发什么由你决定</b>。
          建议每天最多在 1-2 个群发言，别在每个群都刷。
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 820 }}>

          {/* ===== 群分析 ===== */}
          {tab === "group" && (
            <>
              <div className="mb-3 flex items-center gap-2">
                <button onClick={readMembers} disabled={!!busy}
                  className="flex items-center gap-1.5 rounded-lg"
                  style={{ padding: "5px 12px", fontSize: 11.5, fontWeight: 600, border: "1px solid var(--violet)55", color: "var(--violet)", background: "var(--violet)10" }}>
                  {busy === "members" ? <Loader2 size={11} className="animate-spin" /> : <Users size={11} />}
                  {busy === "members" ? "读取中…" : "读取本群成员"}
                </button>
                <span style={{ fontSize: 10.5, color: "var(--faint)" }}>需先在微信里打开一个群</span>
              </div>

              {members && (
                <div className="mb-4 rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--violet)33" }}>
                  <div className="flex items-center gap-2 mb-2">
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{members.chatTitle}</span>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>共 {members.total} 人</span>
                    <button onClick={() => setMembers(null)} className="ml-auto" style={{ fontSize: 11, color: "var(--faint)" }}>关闭</button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {members.list.map((m, i) => (
                      <span key={i} className="rounded-full"
                        style={{ padding: "2px 9px", fontSize: 11, background: "var(--surface-2)", color: "var(--text-dim)", border: "1px solid var(--line)" }}>
                        {m}
                      </span>
                    ))}
                  </div>
                  {members.partial && (
                    <p style={{ fontSize: 10.5, color: "var(--warn)", marginTop: 8, lineHeight: 1.7 }}>
                      ⚠ 微信只暴露群信息面板里的前 {members.list.length} 位成员（共 {members.total} 人）。
                      完整名单微信没提供接口，这里拿不到。
                    </p>
                  )}
                </div>
              )}

              {!chatTitle && !busy && (
                <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <MessageSquare size={26} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
                  <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 4 }}>先在微信里点开一个群</p>
                  <p style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.9 }}>
                    然后回来点右上「分析当前群」<br />
                    AI 会找出群里的接话机会，并拟一条有价值的群消息
                  </p>
                </div>
              )}

              {busy === "analyze" && (
                <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <Loader2 size={24} className="animate-spin" style={{ color: "var(--violet)", margin: "0 auto 10px" }} />
                  <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>正在读群消息并分析…</p>
                </div>
              )}

              {chatTitle && !busy && (
                <>
                  <div className="mb-3 flex items-center gap-2">
                    <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{chatTitle}</span>
                    <span style={{ fontSize: 11, color: "var(--faint)" }}>读了最近 {msgCount} 条消息</span>
                  </div>

                  {/* 话题捕手 */}
                  <div className="mb-4">
                    <div className="mb-2 flex items-center gap-2">
                      <span style={{ width: 3, height: 13, background: "var(--accent)", borderRadius: 2 }} />
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>话题捕手 · 可以接的话</span>
                    </div>
                    {opps.length === 0 ? (
                      <p style={{ fontSize: 12, color: "var(--faint)", padding: "10px 0" }}>
                        这个群暂时没有值得接的话题
                      </p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {opps.map((o, i) => (
                          <div key={i} className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                            <div className="flex items-center gap-1.5 mb-1.5">
                              <span className="rounded" style={{ padding: "1px 6px", fontSize: 9.5, fontWeight: 700, background: "var(--accent-soft)", color: "var(--accent)" }}>
                                强度 {o.strength}
                              </span>
                              <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{o.why}</span>
                            </div>
                            <p style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}>「{o.quote}」</p>
                            <textarea
                              value={o.reply}
                              onChange={(e) => setOpps((arr) => arr.map((x, j) => j === i ? { ...x, reply: e.target.value } : x))}
                              rows={3}
                              style={{
                                width: "100%", fontSize: 12.5, color: "var(--text)", lineHeight: 1.7,
                                background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8,
                                padding: "6px 9px", outline: "none", resize: "vertical", fontFamily: "inherit",
                              }} />
                            <div className="mt-1 flex items-center gap-1.5">
                              <span style={{ fontSize: 9, color: "var(--faint)" }}>可直接改再复制或发送</span>
                              <button onClick={() => { navigator.clipboard.writeText(o.reply); toast("ok", "已复制（含你的修改）"); }}
                                className="ml-auto flex items-center gap-1 rounded shrink-0"
                                style={{ padding: "3px 9px", fontSize: 11, border: "1px solid var(--line)", color: "var(--muted)" }}>
                                <Copy size={10} /> 复制
                              </button>
                              <button onClick={async () => {
                                try {
                                  const r = await api.wxSend(o.reply);
                                  toast(r.ok ? "ok" : "error", r.ok ? `已发到「${r.chatTitle || "当前会话"}」` : "发送失败");
                                } catch (e) { toast("error", e instanceof Error ? e.message : String(e)); }
                              }}
                                className="flex items-center gap-1 rounded shrink-0"
                                style={{ padding: "3px 10px", fontSize: 11, fontWeight: 600, background: "var(--accent)", color: "#fff" }}>
                                发到当前群
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 群主助理 */}
                  <div>
                    <div className="mb-2 flex items-center gap-2">
                      <span style={{ width: 3, height: 13, background: "var(--ok)", borderRadius: 2 }} />
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>群主助理 · 可以发的消息</span>
                    </div>
                    <div className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                      <textarea
                        value={postDraft}
                        onChange={(e) => setPostDraft(e.target.value)}
                        rows={5}
                        style={{
                          width: "100%", padding: "8px 10px", fontSize: 12.5, lineHeight: 1.75,
                          borderRadius: 8, border: "1px solid var(--line)",
                          background: "var(--surface-2)", color: "var(--text)",
                          outline: "none", resize: "vertical", fontFamily: "inherit",
                        }}
                      />
                      <div className="mt-2 flex items-center gap-2">
                        <span style={{ fontSize: 10.5, color: "var(--faint)" }}>{postDraft.length} 字</span>
                        <button onClick={() => { navigator.clipboard.writeText(postDraft); toast("ok", "已复制"); }}
                          className="flex items-center gap-1 rounded-lg"
                          style={{ padding: "5px 12px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--muted)" }}>
                          <Copy size={11} /> 复制
                        </button>
                        <button onClick={() => setPostDraft(post)} className="flex items-center gap-1 rounded-lg"
                          style={{ padding: "5px 10px", fontSize: 11.5, color: "var(--faint)" }}>
                          <RefreshCw size={10} /> 还原
                        </button>
                        <button onClick={sendToGroup} disabled={!!busy || posted || !postDraft.trim()}
                          className="ml-auto flex items-center gap-1.5 rounded-lg"
                          style={{ padding: "6px 16px", fontSize: 12, fontWeight: 600, background: "var(--ok)", color: "#fff", opacity: busy || posted ? 0.5 : 1 }}>
                          {busy === "post" ? <Loader2 size={12} className="animate-spin" /> : posted ? <Check size={12} /> : <Send size={12} />}
                          {posted ? "已发到群里" : "发到群里"}
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* ===== 朋友圈 ===== */}
          {tab === "moments" && (
            <>
              {moments.length === 0 && !busy && (
                <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <Calendar size={26} style={{ color: "var(--faint)", margin: "0 auto 8px" }} />
                  <p style={{ fontSize: 13, color: "var(--text-dim)", marginBottom: 4 }}>还没排朋友圈</p>
                  <p style={{ fontSize: 11.5, color: "var(--faint)", lineHeight: 1.9 }}>
                    点右上「排 7 天朋友圈」<br />
                    AI 会按 干货/案例/生活/观点 轮流搭配，不像广告
                  </p>
                </div>
              )}

              {busy === "moments" && (
                <div className="rounded-xl py-16 text-center" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                  <Loader2 size={24} className="animate-spin" style={{ color: "var(--violet)", margin: "0 auto 10px" }} />
                  <p style={{ fontSize: 12.5, color: "var(--text-dim)" }}>正在排期…</p>
                </div>
              )}

              {/* 每日提醒设置 */}
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2"
                style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                <label className="flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--text-dim)", cursor: "pointer" }}>
                  <input type="checkbox" checked={momentsOn}
                    onChange={(e) => saveMomentsCfg(e.target.checked, momentsTime)}
                    style={{ accentColor: "var(--accent)", width: 14, height: 14 }} />
                  每天提醒我发朋友圈
                </label>
                <input type="time" value={momentsTime}
                  onChange={(e) => saveMomentsCfg(momentsOn, e.target.value)}
                  style={{ padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)" }} />
                <span style={{ fontSize: 10.5, color: "var(--faint)" }}>
                  到点提醒，文案和配图提前备好
                </span>
                <span style={{ width: 1, height: 14, background: "var(--line)", margin: "0 4px" }} />
                <label className="flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--danger)", cursor: "pointer" }}>
                  <input type="checkbox" checked={autoPub}
                    onChange={(e) => saveAuto(e.target.checked, autoTime)}
                    style={{ accentColor: "var(--danger)", width: 14, height: 14 }} />
                  每天自动发布
                </label>
                <input type="time" value={autoTime}
                  onChange={(e) => saveAuto(autoPub, e.target.value)}
                  style={{ padding: "3px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface-2)", color: "var(--text)" }} />
                <span style={{ fontSize: 10, color: "var(--faint)" }}>（会自动配图并真发出去）</span>
              </div>

              {moments.length > 0 && (
                <div className="mb-2 flex items-center gap-2">
                  <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    共 {moments.length} 条，已配图 {Object.keys(imgs).length} 张
                  </span>
                  {Object.keys(imgs).length > 0 && (
                    <button onClick={async () => {
                      let n = 0;
                      for (const key of Object.keys(imgs)) {
                        const i = Number(key);
                        const m = moments[i];
                        if (!m) continue;
                        try {
                          await api.imageSave({
                            url: imgUrls[i] || undefined,
                            dataUrl: imgUrls[i] ? undefined : imgs[i],
                            filename: `${m.date}_${m.title || m.type}`,
                          });
                          n++;
                        } catch { /* 单张失败跳过 */ }
                      }
                      toast("ok", `已保存 ${n} 张到「朋友圈配图」文件夹`);
                    }}
                      className="flex items-center gap-1.5 rounded-lg"
                      style={{ padding: "5px 12px", fontSize: 11.5, border: "1px solid var(--line)", color: "var(--text-dim)" }}>
                      全部保存
                    </button>
                  )}
                  <button onClick={genAllImages} disabled={imgBusy >= 0}
                    className="ml-auto flex items-center gap-1.5 rounded-lg"
                    style={{ padding: "5px 12px", fontSize: 11.5, background: "var(--violet)", color: "#fff", opacity: imgBusy >= 0 ? 0.6 : 1 }}>
                    {imgBusy >= 0 ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                    全部配图
                  </button>
                </div>
              )}

              <div className="flex flex-col gap-2">
                {moments.map((m, i) => (
                  <div key={i} className="rounded-xl p-3" style={{ background: "var(--surface)", border: "1px solid var(--line)" }}>
                    <div className="flex items-center gap-1.5 mb-2">
                      <span style={{ fontSize: 11, fontWeight: 700, color: "var(--violet)" }}>{m.date}</span>
                      <span className="rounded" style={{ padding: "1px 6px", fontSize: 9.5, background: "var(--violet)14", color: "var(--violet)", fontWeight: 700 }}>
                        {m.type}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>{m.title}</span>
                      <div className="ml-auto flex items-center gap-1">
                        <button onClick={async () => {
                          if (!imgs[i]) { toast("error", "先生成配图再发布"); return; }
                          setPubBusy(i);
                          try {
                            const r = await api.momentsPublish(m.text, {
                              url: imgUrls[i] || undefined,
                              dataUrl: imgUrls[i] ? undefined : imgs[i],
                            });
                            if (r.published) toast("ok", r.message);
                            else toast("error", r.message);
                          } catch (e) {
                            toast("error", e instanceof Error ? e.message : String(e));
                          } finally { setPubBusy(-1); }
                        }}
                          disabled={pubBusy >= 0}
                          className="flex items-center gap-1 rounded"
                          style={{ padding: "3px 10px", fontSize: 10.5, fontWeight: 600, background: "var(--ok)", color: "#fff", opacity: pubBusy >= 0 ? 0.6 : 1 }}>
                          {pubBusy === i ? <Loader2 size={9} className="animate-spin" /> : <Send size={9} />}
                          发布到朋友圈
                        </button>
                        <button onClick={async () => {
                          try {
                            const r = await api.momentsPrepare(m.text, imgUrls[i]);
                            toast("ok", r.message);
                          } catch (e) {
                            toast("error", e instanceof Error ? e.message : String(e));
                          }
                        }}
                          className="rounded"
                          style={{ padding: "3px 8px", fontSize: 10, border: "1px solid var(--line)", color: "var(--muted)" }}>
                          半自动
                        </button>
                      </div>
                    </div>
                    <textarea
                      value={m.text}
                      onChange={(e) => setMoments((arr) => arr.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                      rows={4}
                      style={{
                        width: "100%", fontSize: 12.5, lineHeight: 1.8, color: "var(--text)",
                        background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8,
                        padding: "8px 10px", outline: "none", resize: "vertical", fontFamily: "inherit",
                      }} />
                    <div className="mt-1 flex items-center gap-1.5">
                      <span style={{ fontSize: 9, color: "var(--faint)" }}>可直接改，「半自动」和「发布」都用你改后的文案</span>
                      <button onClick={() => { navigator.clipboard.writeText(m.text); toast("ok", "已复制"); }}
                        className="ml-auto rounded"
                        style={{ padding: "2px 9px", fontSize: 10, border: "1px solid var(--line)", color: "var(--muted)" }}>
                        复制
                      </button>
                    </div>

                    {/* 配图 */}
                    <div className="mt-2">
                      {imgs[i] ? (
                        <div className="relative">
                          <img src={imgs[i]} alt="" style={{ width: "100%", borderRadius: 8, display: "block" }} />
                          <div className="absolute flex gap-1.5" style={{ right: 8, bottom: 8 }}>
                            <button onClick={() => genImage(i, m)} disabled={imgBusy === i}
                              className="rounded"
                              style={{ padding: "4px 10px", fontSize: 11, background: "rgba(0,0,0,.55)", color: "#fff" }}>
                              换一张
                            </button>
                            <button onClick={async () => {
                              try {
                                const r = await api.imageSave({
                                  url: imgUrls[i] || undefined,
                                  dataUrl: imgUrls[i] ? undefined : imgs[i],
                                  filename: `${m.date}_${m.title || m.type}`,
                                });
                                toast("ok", `已保存到：${r.path}`);
                                await api.revealFile(r.path).catch(() => {});
                              } catch (e) {
                                toast("error", e instanceof Error ? e.message : String(e));
                              }
                            }}
                              className="rounded"
                              style={{ padding: "4px 10px", fontSize: 11, background: "rgba(0,0,0,.55)", color: "#fff" }}>
                              保存
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button onClick={() => genImage(i, m)} disabled={imgBusy === i}
                          className="flex items-center gap-1.5 rounded-lg"
                          style={{ padding: "5px 12px", fontSize: 11.5, border: "1px dashed var(--line-strong)", color: "var(--violet)" }}>
                          {imgBusy === i ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                          {imgBusy === i ? "出图中…" : "生成配图"}
                        </button>
                      )}
                      {m.image && !imgs[i] && (
                        <p style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 4 }}>画面：{m.image}</p>
                      )}
                    </div>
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
