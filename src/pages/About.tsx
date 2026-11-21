import { useEffect, useState } from "react";
import {
  Blocks,
  Cpu,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Heart,
  Info,
  Layers,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { BrandMark } from "../components/Brand";
import type { AboutInfo } from "../lib/types";

export default function About() {
  const { paths, session } = useApp();
  const [about, setAbout] = useState<AboutInfo | null>(null);

  useEffect(() => {
    api.about().then(setAbout).catch(() => {});
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">关于</div>
          <div className="page-desc">版本信息、技术栈与本机路径</div>
        </div>
      </div>

      <div className="card glow" style={{ marginBottom: 16 }}>
        <div className="row" style={{ gap: 16 }}>
          <BrandMark size={64} />
          <div>
            <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 0.3 }}>
              {about?.name ?? "风合智能体平台"}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 4 }}>
              {about?.description ?? "多端个人 AI 提问·办公·开发一体化智能体平台"}
            </div>
            <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
              <span className="badge accent">v{about?.version ?? paths?.version ?? "1.0.0"}</span>
              <span className="badge">{about?.identifier ?? "com.fenghe.desktop"}</span>
              <span className="badge">{paths?.os ?? "macos"} / {paths?.arch ?? "aarch64"}</span>
              <span className="badge violet">{session?.profile.plan ?? "本地版"}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-title">
            <Layers />
            技术栈
          </div>
          <table className="table">
            <tbody>
              <tr><td>桌面外壳</td><td className="mono">Tauri 2 (Rust)</td></tr>
              <tr><td>前端</td><td className="mono">React 18 + TypeScript + Vite</td></tr>
              <tr><td>本地中继</td><td className="mono">tokio-tungstenite WebSocket</td></tr>
              <tr><td>浏览器扩展</td><td className="mono">Chrome MV3</td></tr>
              <tr><td>办公引擎</td><td className="mono">Python · python-docx / openpyxl / python-pptx / pypdf</td></tr>
              <tr><td>模型接入</td><td className="mono">OpenAI 兼容 / Ollama</td></tr>
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-title">
            <HardDrive />
            本机路径
          </div>
          <table className="table">
            <tbody>
              <tr><td>应用数据</td><td className="mono" style={{ wordBreak: "break-all" }}>{paths?.appDataDir ?? "—"}</td></tr>
              <tr><td>工作区</td><td className="mono" style={{ wordBreak: "break-all" }}>{paths?.workspaceRoot ?? "—"}</td></tr>
              <tr><td>设备标识</td><td className="mono">{paths?.deviceId ?? "—"}</td></tr>
              <tr><td>远程协议</td><td className="mono">{about?.protocol ?? "fenghe://"}</td></tr>
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn ghost sm" onClick={() => api.openWorkspacePath().catch(() => {})}>
              <FolderOpen size={13} />
              打开工作区
            </button>
          </div>
        </div>
      </div>

      <div className="grid c3" style={{ marginBottom: 16 }}>
        <Cap icon={<ShieldCheck />} title="本地优先" desc="对话、密钥、文件、技能与项目全部留在你自己的机器上" />
        <Cap icon={<Cpu />} title="模型自由" desc="BYOK 或本地 Ollama，随时切换，不绑定单一厂商" />
        <Cap icon={<Terminal />} title="可执行" desc="读写文件、跑命令、建项目，带审批与安全审计" />
        <Cap icon={<Blocks />} title="可扩展" desc="技能库支持自建与外部导入，SOP 可以沉淀复用" />
        <Cap icon={<Globe />} title="网页中继" desc="复用已登录的 AI 网页，零 API 费用实时对话" />
        <Cap icon={<Info />} title="可接管" desc="服务端地址可替换为你自己的部署，数据主权在你" />
      </div>

      <div className="card">
        <div className="card-title">
          <Heart />
          致谢与说明
        </div>
        <div style={{ fontSize: 12.6, color: "var(--text-dim)", lineHeight: 1.9 }}>
          风合智能体平台是一款本地优先的个人 AI 工作台。桌面外壳采用 Tauri 2，前端为 React + TypeScript，
          办公能力由本地 Python 工具链提供，网页中继通过自研 Chrome MV3 扩展与本机 WebSocket 服务协作完成。
          <br />
          本项目为独立实现，仅借鉴交互形态与产品思路，不包含任何第三方闭源代码、素材或文案。
          {about?.credits && (
            <>
              <br />
              <span style={{ color: "var(--faint)" }}>{about.credits} · {about.year}</span>
            </>
          )}
        </div>
        {(about?.links ?? []).length > 0 && (
          <div className="row wrap" style={{ marginTop: 14 }}>
            {about!.links.map((l) => (
              <button key={l.url} className="btn ghost sm" onClick={() => window.open(l.url, "_blank")}>
                <ExternalLink size={13} />
                {l.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Cap({ icon, title, desc }: { icon: React.ReactNode; title: string; desc: string }) {
  return (
    <div className="card">
      <div className="li-icon" style={{ marginBottom: 10 }}>{icon}</div>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{title}</div>
      <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.6 }}>{desc}</div>
    </div>
  );
}
