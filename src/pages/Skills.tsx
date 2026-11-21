import { useEffect, useState } from "react";
import { Blocks, Download, Eye, Plus, RefreshCw, Sparkles, Trash2, Upload } from "lucide-react";
import { api } from "../lib/api";
import { Empty, Field, Modal, useToast } from "../components/UI";
import type { Skill } from "../lib/types";

const CATEGORY_LABEL: Record<string, string> = {
  office: "办公",
  dev: "开发",
  analysis: "分析",
  general: "通用",
  custom: "自定义",
};

export default function Skills() {
  const toast = useToast();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewing, setViewing] = useState<Skill | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importSrc, setImportSrc] = useState("");
  const [form, setForm] = useState({
    name: "",
    displayName: "",
    description: "",
    keywords: "",
    promptContent: "",
  });
  const [cat, setCat] = useState<string>("all");

  async function load() {
    setLoading(true);
    try {
      setSkills(await api.listSkills());
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function create() {
    try {
      await api.createSkill({
        name: form.name.trim(),
        displayName: form.displayName.trim(),
        description: form.description.trim(),
        keywords: form.keywords.split(/[,，\s]+/).filter(Boolean),
        promptContent: form.promptContent,
      });
      toast("ok", "技能已创建");
      setCreating(false);
      setForm({ name: "", displayName: "", description: "", keywords: "", promptContent: "" });
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function doImport() {
    if (!importSrc.trim()) return;
    try {
      const r = await api.importSkill(importSrc.trim());
      toast("ok", `已导入技能：${r.skill.displayName}`);
      setImporting(false);
      setImportSrc("");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  async function del(s: Skill) {
    if (!window.confirm(`确认删除技能「${s.displayName}」？`)) return;
    try {
      await api.deleteSkill(s.name);
      toast("ok", "已删除");
      load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    }
  }

  const categories = ["all", ...Array.from(new Set(skills.map((s) => s.category)))];
  const filtered = cat === "all" ? skills : skills.filter((s) => s.category === cat);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">技能库</div>
          <div className="page-desc">内置办公 / 开发 / 分析技能，也可以把最佳实践封装成你自己的技能</div>
        </div>
        <div className="spacer" />
        <button className="btn ghost sm" onClick={load} disabled={loading}>
          <RefreshCw />
          刷新
        </button>
        <button className="btn ghost sm" onClick={() => setImporting(true)}>
          <Upload />
          导入技能
        </button>
        <button className="btn primary sm" onClick={() => setCreating(true)}>
          <Plus />
          新建技能
        </button>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {categories.map((c) => (
          <button key={c} className={`tab ${cat === c ? "active" : ""}`} onClick={() => setCat(c)}>
            {c === "all" ? "全部" : CATEGORY_LABEL[c] ?? c}
          </button>
        ))}
      </div>

      {loading && <div className="progress-line"><span className="spinner" />加载技能中…</div>}

      {!loading && filtered.length === 0 && (
        <Empty
          icon={<Blocks />}
          title="还没有技能"
          desc="内置技能会在首次启动时自动释放到工作区 skills/ 目录"
          action={<button className="btn ghost sm" onClick={() => setCreating(true)}>新建第一个技能</button>}
        />
      )}

      <div className="grid c2">
        {filtered.map((s) => (
          <div className="card" key={s.name}>
            <div className="row" style={{ marginBottom: 8 }}>
              <div className="li-icon">
                <Sparkles size={16} />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="li-title">
                  {s.displayName}
                  {s.isBuiltin && <span className="badge">内置</span>}
                  <span className="badge accent">{CATEGORY_LABEL[s.category] ?? s.category}</span>
                </div>
                <div className="li-sub">v{s.version} · {s.name}</div>
              </div>
            </div>
            <div style={{ fontSize: 12.6, color: "var(--text-dim)", lineHeight: 1.65, minHeight: 44 }}>{s.description}</div>
            <div className="row wrap" style={{ gap: 6, margin: "10px 0 12px" }}>
              {s.keywords.slice(0, 6).map((k) => (
                <span className="badge" key={k}>
                  {k}
                </span>
              ))}
            </div>
            <div className="row">
              <button className="btn ghost sm" onClick={() => setViewing(s)}>
                <Eye size={13} />
                查看提示词
              </button>
              <div className="spacer" />
              {!s.isBuiltin && (
                <button className="btn danger sm" onClick={() => del(s)}>
                  <Trash2 size={13} />
                  删除
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {viewing && (
        <Modal title={`${viewing.displayName} · SKILL.md`} onClose={() => setViewing(null)} width={760}>
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="badge accent">{viewing.category}</span>
            <span className="badge">v{viewing.version}</span>
            <span className="badge">{viewing.source}</span>
          </div>
          <div className="file-preview-body" style={{ maxHeight: 460, border: "1px solid var(--line)", borderRadius: 10 }}>
            {viewing.promptContent}
          </div>
          <div className="modal-foot">
            <button
              className="btn ghost"
              onClick={() => {
                navigator.clipboard?.writeText(viewing.promptContent);
                toast("ok", "提示词已复制");
              }}
            >
              复制内容
            </button>
            <button className="btn primary" onClick={() => setViewing(null)}>
              关闭
            </button>
          </div>
        </Modal>
      )}

      {creating && (
        <Modal
          title="新建技能"
          onClose={() => setCreating(false)}
          width={640}
          footer={
            <>
              <button className="btn ghost" onClick={() => setCreating(false)}>
                取消
              </button>
              <button className="btn primary" onClick={create}>
                创建技能
              </button>
            </>
          }
        >
          <div className="grid c2">
            <Field label="技能短名（英文）" hint="仅允许英文字母、数字、连字符、下划线">
              <input className="input" placeholder="my-skill" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="中文显示名">
              <input className="input" placeholder="我的技能" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
            </Field>
          </div>
          <Field label="一句话描述">
            <input className="input" placeholder="这个技能解决什么问题" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <Field label="触发关键词" hint="用逗号分隔，至少一个">
            <input className="input" placeholder="合同, 审查, 风险" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
          </Field>
          <Field label="技能提示词（Markdown）" hint="会被注入到系统提示中，建议写清触发场景、步骤、输出格式与边界">
            <textarea
              className="textarea"
              style={{ minHeight: 180 }}
              placeholder={"## 技能定位\n...\n\n## 工作流程\n1. ...\n\n## 输出格式\n..."}
              value={form.promptContent}
              onChange={(e) => setForm({ ...form, promptContent: e.target.value })}
            />
          </Field>
        </Modal>
      )}

      {importing && (
        <Modal
          title="导入外部技能"
          onClose={() => setImporting(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setImporting(false)}>
                取消
              </button>
              <button className="btn primary" onClick={doImport}>
                <Download size={14} />
                导入
              </button>
            </>
          }
        >
          <Field
            label="技能来源"
            hint="支持 https://… 直接返回 SKILL.md 文本的地址，或本机文件路径。文件需以 --- 开头并包含 name / description / keywords。"
          >
            <input className="input" placeholder="https://example.com/skill.md 或 /Users/me/skills/foo/SKILL.md" value={importSrc} onChange={(e) => setImportSrc(e.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}
