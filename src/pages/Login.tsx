import { useState } from "react";
import { ArrowRight, Check, Lock, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { useToast } from "../components/UI";
import { BrandMark } from "../components/Brand";

const POINTS = [
  { icon: <ShieldCheck />, text: "本地优先：对话、文件、技能、开发环境全部留在你自己的机器上" },
  { icon: <Zap />, text: "自带模型（BYOK）或本地 Ollama，零中转费用，密钥只存本机" },
  { icon: <Sparkles />, text: "内置办公套件：Word / Excel / PPT / PDF 双向读写与排版生成" },
  { icon: <Check />, text: "网页中继：复用已登录的 AI 网页，零 API 成本同时问多家" },
];

export default function Login() {
  const { setSession, settings } = useApp();
  const toast = useToast();
  const [mode, setMode] = useState<"local" | "password" | "code">("local");
  const [nickname, setNickname] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [codeSent, setCodeSent] = useState(false);

  const err = (e: unknown) => toast("error", e instanceof Error ? e.message : String(e));

  async function doLocal() {
    setBusy(true);
    try {
      const s = await api.loginLocal(nickname.trim() || undefined);
      setSession(s);
      toast("ok", "已进入本地模式");
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  }

  async function doPassword() {
    if (!phone.trim() || !password) {
      toast("error", "请填写手机号与密码");
      return;
    }
    setBusy(true);
    try {
      const s = await api.loginByPassword(phone.trim(), password);
      setSession(s);
      toast("ok", `欢迎回来，${s.profile.name}`);
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  }

  async function sendCode() {
    if (!phone.trim()) {
      toast("error", "请先填写手机号");
      return;
    }
    try {
      await api.sendCode(phone.trim());
      setCodeSent(true);
      toast("ok", "验证码已发送");
    } catch (e) {
      err(e);
    }
  }

  async function doCode() {
    if (!phone.trim() || !code.trim()) {
      toast("error", "请填写手机号与验证码");
      return;
    }
    setBusy(true);
    try {
      const s = await api.loginByCode(phone.trim(), code.trim());
      setSession(s);
      toast("ok", `欢迎回来，${s.profile.name}`);
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  }

  const offlineServer = !settings?.serverBaseUrl?.trim();

  return (
    <div className="login-wrap">
      <div className="login-hero">
        <div className="login-brand">
          <BrandMark size={52} />
          <div>
            <div className="login-title">风合智能体平台</div>
            <div className="login-tag">Fenghe Agent Platform</div>
          </div>
        </div>
        <div style={{ fontSize: 15, color: "var(--text-dim)", maxWidth: 430, lineHeight: 1.75 }}>
          多端个人 AI 提问 · 办公 · 开发一体化工作台。把提问、文档、代码与环境收拢在同一台机器上，
          模型可以是你自己的。
        </div>
        <div className="login-points">
          {POINTS.map((p, i) => (
            <div className="login-point" key={i}>
              {p.icon}
              <span>{p.text}</span>
            </div>
          ))}
        </div>
        <div
          className="row wrap"
          style={{ gap: 8, marginTop: 6, fontSize: 11.5, color: "var(--faint)" }}
        >
          <span className="badge accent">问AI · 多模型并列</span>
          <span className="badge accent">办公 · 文档生成</span>
          <span className="badge accent">开发 · 脚手架运行</span>
        </div>
      </div>

      <div className="login-panel">
        <div className="login-card">
          <h2>开始使用</h2>
          <div className="sub">选择登录方式，本地模式无需联网即可完整体验三大工作台</div>

          <div className="login-tabs">
            <button className={mode === "local" ? "active" : ""} onClick={() => setMode("local")}>
              本地模式
            </button>
            <button className={mode === "password" ? "active" : ""} onClick={() => setMode("password")}>
              账号密码
            </button>
            <button className={mode === "code" ? "active" : ""} onClick={() => setMode("code")}>
              验证码
            </button>
          </div>

          {mode === "local" && (
            <>
              <div className="field">
                <label>昵称（可选）</label>
                <input
                  className="input"
                  placeholder="例如：风合用户"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && doLocal()}
                />
                <div className="hint">
                  本地模式不创建任何云端账号，工作区、模型密钥、对话记录全部保存在本机。
                </div>
              </div>
              <button className="btn primary" style={{ width: "100%", height: 40 }} disabled={busy} onClick={doLocal}>
                {busy ? <span className="spinner" /> : <ArrowRight />}
                以本地模式进入
              </button>
            </>
          )}

          {mode !== "local" && (
            <>
              <div className="field">
                <label>手机号</label>
                <input
                  className="input"
                  placeholder="请输入手机号"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              {mode === "password" ? (
                <div className="field">
                  <label>密码</label>
                  <input
                    className="input"
                    type="password"
                    placeholder="请输入密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && doPassword()}
                  />
                </div>
              ) : (
                <div className="field">
                  <label>验证码</label>
                  <div className="row">
                    <input
                      className="input"
                      placeholder="6 位验证码"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && doCode()}
                    />
                    <button className="btn ghost" style={{ flexShrink: 0 }} onClick={sendCode}>
                      {codeSent ? "重新发送" : "发送验证码"}
                    </button>
                  </div>
                </div>
              )}
              <button
                className="btn primary"
                style={{ width: "100%", height: 40 }}
                disabled={busy}
                onClick={mode === "password" ? doPassword : doCode}
              >
                {busy ? <span className="spinner" /> : <Lock />}
                登录
              </button>
              {offlineServer && (
                <div className="login-note">
                  当前未配置服务端地址，账号登录不可用。你可以直接在「设置 · 服务端」里填写自建服务端地址，
                  或先使用本地模式。
                </div>
              )}
            </>
          )}

          <div className="login-divider">或者</div>
          <button className="btn ghost" style={{ width: "100%" }} onClick={() => setMode(mode === "local" ? "password" : "local")}>
            {mode === "local" ? "使用账号登录" : "改用本地模式"}
          </button>
          <div className="login-note">
            继续即表示你同意本地数据仅存储于本机；云端能力（订阅、远程接入）需先配置服务端。
          </div>
        </div>
      </div>
    </div>
  );
}
