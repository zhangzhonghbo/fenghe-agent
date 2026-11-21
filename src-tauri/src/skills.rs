use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::sandbox;
use crate::store;
use crate::types::Skill;

pub struct BuiltinSkill {
    pub name: &'static str,
    pub display_name: &'static str,
    pub category: &'static str,
    pub description: &'static str,
    pub keywords: &'static [&'static str],
    pub body: &'static str,
}

pub const BUILTIN_SKILLS: &[BuiltinSkill] = &[
    BuiltinSkill {
        name: "office-word",
        display_name: "Word 文档处理",
        category: "office",
        description: "Word 文档专业处理与排版生成：双向读取解析合同/公文，提取条款与表格；将方案、制度、通知输出为符合商务公文排版规范的 .docx。",
        keywords: &["word", "docx", "文档", "合同", "公文", "排版"],
        body: r#"## 技能定位
为企业经营与日常办公提供专业、严谨的 Word (.docx) 文档处理能力。

## 工作流程
1. 读取：调用 office_tool(action="read-word", input="<文件路径>") 提取正文、标题层级与表格。
2. 生成：先用 Markdown 组织大纲（标题、加粗、正文缩进、规范表格），再调用 office_tool(action="write-word", input="<Markdown 内容>", output="outputs/xxx.docx")。
3. 落盘：所有生成文件统一保存到工作区 outputs/ 目录，并向用户回报完整路径。

## 排版规范
- 一级标题居中加粗，二级标题左对齐加粗
- 正文首行缩进两字符，行距 1.5
- 表格带表头、自适应列宽、浅色底纹
- 公文类文档遵循「标题—主送—正文—落款—日期」结构
"#,
    },
    BuiltinSkill {
        name: "office-excel",
        display_name: "Excel 台账分析",
        category: "office",
        description: "Excel 表格数据分析与格式化生成：读取 xlsx/xls/csv，清洗提取与统计汇总；将经营报表、客户台账导出为带深色表头与自适应列宽的高清 .xlsx。",
        keywords: &["excel", "xlsx", "表格", "台账", "报表", "统计"],
        body: r#"## 技能定位
面向经营分析与数据整理场景，提供电子表格的读取、清洗、汇总与高质量导出。

## 工作流程
1. 读取：office_tool(action="read-excel", input="<文件路径>")，按 Sheet 返回行数据与列名。
2. 分析：在回答中给出关键指标（总量、均值、同比/环比、Top N、异常值）。
3. 导出：office_tool(action="write-excel", input="<CSV 或 JSON 行数据>", sheet="<Sheet 名>", output="outputs/xxx.xlsx")。
4. 文件统一落在工作区 outputs/。

## 格式规范
- 表头使用深色底、白色加粗字
- 数字右对齐，金额保留两位小数
- 冻结首行、自适应列宽、斑马纹
"#,
    },
    BuiltinSkill {
        name: "office-ppt",
        display_name: "PPT 演示文稿",
        category: "office",
        description: "PPT 演示文稿提炼与排版生成：读取现有 pptx 提取每页标题与要点；将商业企划、工作总结、汇报方案一键生成 16:9 专业演示文稿。",
        keywords: &["ppt", "pptx", "演示", "汇报", "企划", "幻灯片"],
        body: r#"## 技能定位
把长文档或业务思路提炼为结构清晰、视觉专业的 16:9 演示文稿。

## 工作流程
1. 提炼：先输出「封面 / 目录 / 分章节要点 / 结论」结构，确认信息密度。
2. 生成：office_tool(action="write-ppt", input="<Markdown 大纲>", title="<标题>", output="outputs/xxx.pptx")。
3. 每页遵循「一个结论 + 三条论据」原则，避免满屏文字。

## 版式规范
- 统一的标题字号与配色（主色 + 中性灰 + 强调色）
- 关键数字放大展示
- 图表优先于文字列表
"#,
    },
    BuiltinSkill {
        name: "office-pdf",
        display_name: "PDF 解析提炼",
        category: "office",
        description: "PDF 文档高保真读取、解析与提炼：逐页提取合同条款、行业研报、公文与扫描文本，支持归纳摘要、条款核查与导出整理。",
        keywords: &["pdf", "研报", "条款", "摘要", "解析"],
        body: r#"## 技能定位
处理合同、研报、公文等 PDF 长文档，完成逐页提取与结构化归纳。

## 工作流程
1. 读取：office_tool(action="read-pdf", input="<文件路径>") 获取逐页文本。
2. 归纳：按章节输出摘要，标注页码来源，避免编造。
3. 交付：需要另存时联动 office-word 生成整理文档到 outputs/。

## 注意事项
- 扫描件若无可提取文本层，需明确告知用户并提供 OCR 建议
- 引用条款时必须给出页码定位
"#,
    },
    BuiltinSkill {
        name: "contract-review",
        display_name: "合同智能审查",
        category: "office",
        description: "商务与法律合同智能审查：针对合作、劳动用工、采购销售、租赁与加盟协议逐条排查合规与风险，输出高/中/低风险清单及「原条款 vs 建议修改」对照表。",
        keywords: &["合同", "审查", "合规", "风险", "法务", "条款"],
        body: r#"## 审查框架
1. 主体与效力：签约主体资质、授权、签署要件
2. 权利义务：交付、验收、付款、保密、知识产权
3. 违约与救济：违约金比例、赔偿上限、解除条件
4. 争议解决：管辖约定、适用法律、仲裁条款
5. 特别风险：免责条款、单方变更权、自动续约

## 输出格式
- 风险清单表格：序号 / 条款位置 / 风险等级 / 问题描述 / 法律依据
- 修订对照表：原条款 vs 建议修改条款
- 结论与谈判建议（3 条以内）

## 交付
需要文件时调用 office_tool 导出《合同审查意见书》到 outputs/。
"#,
    },
    BuiltinSkill {
        name: "mindmap",
        display_name: "思维导图 / 流程图",
        category: "office",
        description: "将复杂业务方案、会议纪要、SOP 或系统架构拆解为 Mermaid mindmap 思维导图、flowchart 流程图，并同步保存 markdown 文件到工作区。",
        keywords: &["思维导图", "流程图", "mermaid", "架构", "sop"],
        body: r#"## 适用场景
把知识密度高的方案、纪要、流程整理为可渲染的结构图。

## 输出要求
- 优先输出 Mermaid：mindmap 用于分类拆解，flowchart TD 用于流程
- 节点文案简洁明确，避免未转义特殊符号（含括号/斜杠时用双引号包裹）
- 图后附 3~5 条要点解释

## 交付
如需持久化，使用 write_file 保存到 outputs/ 目录（.md 文件）。
"#,
    },
    BuiltinSkill {
        name: "brain-topic-architect",
        display_name: "商业诊断与选题立项",
        category: "analysis",
        description: "面向内容与商业方向的诊断助手：分析赛道、受众与竞品，给出选题矩阵、差异化定位与可执行立项方案。",
        keywords: &["选题", "定位", "竞品", "商业", "立项", "诊断"],
        body: r#"## 诊断框架
1. 赛道扫描：市场阶段、增长驱动、政策与技术变量
2. 受众画像：核心人群、真实痛点、付费意愿
3. 竞品拆解：头部方案、价格带、口碑缺口
4. 差异化：我们凭什么赢（资源 / 效率 / 体验 / 成本）

## 输出
- 一页纸立项书：目标 / 用户 / 价值主张 / 关键动作 / 验证指标
- 选题矩阵：热度 × 竞争度 × 与自身能力匹配度
- 30 天最小验证计划

## 要求
所有结论标注假设边界，不把推测写成事实。
"#,
    },
    BuiltinSkill {
        name: "dev-agent",
        display_name: "开发工程 Agent",
        category: "dev",
        description: "全栈与工程化开发助手：脚手架搭建、环境配置、自动化脚本、排错调试。支持 Python/FastAPI、Node、Web 前端与 Rust 工程化。",
        keywords: &["开发", "脚手架", "debug", "报错", "接口", "项目", "cargo", "npm"],
        body: r#"## 工程准则
1. 新建项目优先调用 scaffold_project（模板：fastapi / node / web），再 setup_dev_project_env 安装依赖。
2. 模块拆分清晰、注释简洁、不泄露凭证；修改文件使用 write_file 覆盖前先 read_file 确认内容。
3. 运行验证：run_project 执行脚本或启动受控服务，查看输出定位问题。
4. 修复后运行单元测试或类型检查，确认修复彻底且无副作用。

## 排错流程
- 先复现：拿到完整报错与最小复现路径
- 再定位：二分定位到文件/函数
- 后修复：最小改动，说明根因
- 最后验证：重跑并贴出结果

## 安全
危险命令会被审计弹窗确认，绝不绕过审批。
"#,
    },
    BuiltinSkill {
        name: "skill-creator",
        display_name: "技能创造与导入",
        category: "general",
        description: "技能创造官与外部技能导入专家：将对话中的最佳 SOP 封装为可复用 SKILL.md，也支持从 GitHub / HTTP URL 或本地路径导入外部技能到工作区技能库。",
        keywords: &["创建技能", "导入技能", "封装技能", "保存为技能", "skill"],
        body: r#"## 创建技能
1. 提炼 SOP：触发场景、输入、步骤、输出、边界
2. 调用 create_skill(name, displayName, description, keywords, promptContent)
3. 名称仅允许英文字母、数字、连字符、下划线；SKILL.md 最大 64KB；至少一个触发关键词

## 导入技能
调用 import_skill_from_source(source)，支持：
- https://... （直接返回 SKILL.md 文本的 URL）
- 本地文件路径或以 / 结尾的原始链接

## SKILL.md 结构
---
name: my-skill
version: 1.0.0
description: 一句话说明
activation:
  keywords: [关键词1, 关键词2]
---
技能正文（Markdown）
"#,
    },
];

fn skill_md(s: &BuiltinSkill) -> String {
    format!(
        "---\nname: {}\nversion: 1.0.0\ndescription: {}\ncategory: {}\nactivation:\n  keywords: [{}]\n---\n\n# {}\n\n{}\n",
        s.name,
        s.description,
        s.category,
        s.keywords.iter().map(|k| format!("\"{k}\"")).collect::<Vec<_>>().join(", "),
        s.display_name,
        s.body
    )
}

/// 首次启动时把内置技能释放到工作区 skills/ 目录
pub fn seed_builtin_skills(root: &Path) -> AppResult<()> {
    let dir = paths::skills_dir(root);
    std::fs::create_dir_all(&dir)?;
    for s in BUILTIN_SKILLS {
        let target = dir.join(s.name).join("SKILL.md");
        if !target.exists() {
            std::fs::create_dir_all(target.parent().unwrap())?;
            std::fs::write(&target, skill_md(s))?;
        }
    }
    // 同时释放一份到应用数据目录，便于内置技能被用户重新释放
    let bdir = paths::builtin_skills_dir();
    let _ = std::fs::create_dir_all(&bdir);
    for s in BUILTIN_SKILLS {
        let target = bdir.join(s.name).join("SKILL.md");
        if !target.exists() {
            let _ = std::fs::create_dir_all(target.parent().unwrap());
            let _ = std::fs::write(&target, skill_md(s));
        }
    }
    Ok(())
}

fn parse_frontmatter(text: &str) -> Option<(Vec<(String, String)>, String)> {
    let trimmed = text.trim_start();
    if !trimmed.starts_with("---") {
        return None;
    }
    let rest = &trimmed[3..];
    let end = rest.find("\n---")?;
    let head = &rest[..end];
    let body = rest[end + 4..].trim_start_matches('\n').to_string();
    let mut map = Vec::new();
    let mut last_key = String::new();
    for line in head.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(colon) = line.find(':') {
            let indent = line.len() - line.trim_start().len();
            let key = line[..colon].trim().to_string();
            let val = line[colon + 1..].trim().to_string();
            if indent > 0 && (last_key == "activation" || last_key == "keywords") {
                map.push(("keywords".into(), val.trim_matches(['[', ']']).to_string()));
                continue;
            }
            if key == "activation" {
                last_key = "activation".into();
                continue;
            }
            map.push((key, val));
            last_key = line[..colon].trim().to_string();
        }
    }
    Some((map, body))
}

fn keywords_from(map: &[(String, String)]) -> Vec<String> {
    let mut out = Vec::new();
    for (k, v) in map {
        if k == "keywords" {
            for part in v.split(',') {
                let p = part.trim().trim_matches(['[', ']', '"', '\'']).to_string();
                if !p.is_empty() {
                    out.push(p);
                }
            }
        }
    }
    out
}

fn read_one(path: &Path, is_builtin: bool, source: &str) -> Option<Skill> {
    let text = std::fs::read_to_string(path).ok()?;
    let (map, body) = parse_frontmatter(&text)?;
    let get = |k: &str| {
        map.iter()
            .find(|(mk, _)| mk == k)
            .map(|(_, v)| v.trim_matches('"').to_string())
            .unwrap_or_default()
    };
    let name = path.parent()?.file_name()?.to_string_lossy().to_string();
    Some(Skill {
        display_name: if get("displayName").is_empty() { name.clone() } else { get("displayName") },
        name,
        version: if get("version").is_empty() { "1.0.0".into() } else { get("version") },
        description: get("description"),
        keywords: keywords_from(&map),
        category: if get("category").is_empty() { "custom".into() } else { get("category") },
        source: source.to_string(),
        path: path.to_string_lossy().to_string(),
        is_builtin,
        prompt_content: body,
    })
}

/// 扫描工作区技能库 + 用户自定义技能目录
pub fn read_all_skills(root: &Path) -> AppResult<Vec<Skill>> {
    let mut out = Vec::new();
    for (dir, builtin, source) in [
        (paths::skills_dir(root), true, "workspace"),
        (paths::app_data_dir().join("custom_skills"), false, "custom"),
    ] {
        if !dir.exists() {
            continue;
        }
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let md = p.join("SKILL.md");
            if let Some(s) = read_one(&md, builtin, source) {
                out.push(s);
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
pub fn list_skills(app: AppHandle) -> AppResult<Vec<Skill>> {
    let root = store::workspace_root_from(&app);
    seed_builtin_skills(&root)?;
    read_all_skills(&root)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMutationResult {
    pub skill: Skill,
    pub path: String,
}

#[tauri::command]
pub fn create_custom_skill(
    app: AppHandle,
    name: String,
    display_name: String,
    description: String,
    keywords: Vec<String>,
    prompt_content: String,
) -> AppResult<SkillMutationResult> {
    let root = store::workspace_root_from(&app);
    sandbox::validate_skill_name(&name)?;
    if prompt_content.trim().is_empty() {
        return Err(AppError::Message("技能提示词内容不能为空".into()));
    }
    if keywords.is_empty() {
        return Err(AppError::Message("至少需要一个触发关键词".into()));
    }
    if prompt_content.len() > 64 * 1024 {
        return Err(AppError::Message("SKILL.md 文件过大（最大 64KB）".into()));
    }
    if BUILTIN_SKILLS.iter().any(|s| s.name == name) {
        return Err(AppError::Message(format!("{name} 为系统内置技能名称，请使用其他自定义名称")));
    }
    let dir = paths::app_data_dir().join("custom_skills").join(&name);
    std::fs::create_dir_all(&dir)?;
    let md = format!(
        "---\nname: {}\nversion: 1.0.0\ndescription: {}\ncategory: custom\nactivation:\n  keywords: [{}]\n---\n\n{}\n",
        name,
        description,
        keywords.iter().map(|k| format!("\"{k}\"")).collect::<Vec<_>>().join(", "),
        prompt_content
    );
    let target = dir.join("SKILL.md");
    std::fs::write(&target, md)?;
    let skill = read_one(&target, false, "custom")
        .ok_or_else(|| AppError::Message("技能写入后解析失败".into()))?;
    let skill = Skill { display_name: if display_name.trim().is_empty() { skill.display_name } else { display_name }, ..skill };
    let _ = seed_builtin_skills(&root);
    Ok(SkillMutationResult { path: target.to_string_lossy().to_string(), skill })
}

#[tauri::command]
pub fn delete_custom_skill(app: AppHandle, name: String) -> AppResult<()> {
    let _root = store::workspace_root_from(&app);
    sandbox::validate_skill_name(&name)?;
    if BUILTIN_SKILLS.iter().any(|s| s.name == name) {
        return Err(AppError::Message("内置技能不可删除".into()));
    }
    let dir = paths::app_data_dir().join("custom_skills").join(&name);
    if dir.exists() {
        std::fs::remove_dir_all(&dir)
            .map_err(|e| AppError::Message(format!("删除技能目录失败: {e}")))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn import_skill_from_source(app: AppHandle, source: String) -> AppResult<SkillMutationResult> {
    let _root = store::workspace_root_from(&app);
    let source = source.trim().to_string();
    let text = if source.starts_with("http://") || source.starts_with("https://") {
        let resp = reqwest::get(&source)
            .await
            .map_err(|e| AppError::Message(format!("拉取远程技能失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Message(format!(
                "拉取远程技能返回异常状态码: {}",
                resp.status()
            )));
        }
        resp.text()
            .await
            .map_err(|e| AppError::Message(format!("读取远程技能文本失败: {e}")))?
    } else {
        let p = if source.starts_with("~/") {
            dirs::home_dir().unwrap_or_default().join(&source[2..])
        } else {
            PathBuf::from(&source)
        };
        std::fs::read_to_string(&p)
            .map_err(|e| AppError::Message(format!("读取本地技能文件失败: {e}")))?
    };

    let (map, body) = parse_frontmatter(&text)
        .ok_or_else(|| AppError::Message("SKILL.md 必须以 --- 开头的 YAML frontmatter".into()))?;
    let get = |k: &str| {
        map.iter()
            .find(|(mk, _)| mk == k)
            .map(|(_, v)| v.trim_matches('"').to_string())
            .unwrap_or_default()
    };
    let name = get("name");
    sandbox::validate_skill_name(&name)?;
    let dir = paths::app_data_dir().join("custom_skills").join(&name);
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("SKILL.md"), &text)?;
    let skill = read_one(&dir.join("SKILL.md"), false, "custom")
        .ok_or_else(|| AppError::Message("导入技能解析失败".into()))?;
    let skill = Skill { prompt_content: body, ..skill };
    Ok(SkillMutationResult { path: dir.join("SKILL.md").to_string_lossy().to_string(), skill })
}

#[tauri::command]
pub fn get_skill_content(app: AppHandle, name: String) -> AppResult<String> {
    let root = store::workspace_root_from(&app);
    let skills = read_all_skills(&root)?;
    let s = skills
        .into_iter()
        .find(|s| s.name == name)
        .ok_or_else(|| AppError::Message(format!("未找到技能: {name}")))?;
    Ok(s.prompt_content)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"---
name: office-word
version: 1.0.0
description: "Word 文档处理"
category: office
activation:
  keywords: ["word", "docx", "文档"]
---

# Word 文档处理

## 技能定位
为企业提供 Word 能力。
"#;

    #[test]
    fn parses_frontmatter_and_body() {
        let (map, body) = parse_frontmatter(SAMPLE).expect("应能解析 frontmatter");
        let get = |k: &str| {
            map.iter()
                .find(|(mk, _)| mk == k)
                .map(|(_, v)| v.trim_matches('"').to_string())
                .unwrap_or_default()
        };
        assert_eq!(get("name"), "office-word");
        assert_eq!(get("version"), "1.0.0");
        assert_eq!(get("description"), "Word 文档处理");
        assert_eq!(get("category"), "office");
        assert!(body.starts_with("# Word 文档处理"));
        assert!(body.contains("技能定位"));
    }

    #[test]
    fn extracts_keywords() {
        let (map, _) = parse_frontmatter(SAMPLE).unwrap();
        let kws = keywords_from(&map);
        assert_eq!(kws, vec!["word", "docx", "文档"]);
    }

    #[test]
    fn rejects_missing_frontmatter() {
        assert!(parse_frontmatter("# 没有元信息").is_none());
        assert!(parse_frontmatter("---\nname: x\n没有结束分隔符").is_none());
    }

    #[test]
    fn builtin_skills_are_complete() {
        assert_eq!(BUILTIN_SKILLS.len(), 9, "内置技能应为 9 个");
        let mut names: Vec<&str> = Vec::new();
        for s in BUILTIN_SKILLS {
            assert!(!s.display_name.is_empty(), "{} 缺少显示名", s.name);
            assert!(s.description.chars().count() > 10, "{} 描述过短", s.name);
            assert!(!s.keywords.is_empty(), "{} 缺少触发关键词", s.name);
            assert!(s.body.chars().count() > 50, "{} 提示词过短", s.name);
            assert!(sandbox::validate_skill_name(s.name).is_ok(), "{} 名称非法", s.name);
            assert!(!names.contains(&s.name), "{} 重名", s.name);
            names.push(s.name);
        }
    }

    #[test]
    fn builtin_skills_roundtrip_frontmatter() {
        for s in BUILTIN_SKILLS {
            let md = format!(
                "---\nname: {}\nversion: 1.0.0\ndescription: {}\ncategory: {}\nactivation:\n  keywords: {}\n---\n\n{}\n",
                s.name,
                s.description,
                s.category,
                serde_json::to_string(s.keywords).unwrap(),
                s.body
            );
            let (map, body) = parse_frontmatter(&md).expect("内置技能生成的 SKILL.md 必须可解析");
            let kws = keywords_from(&map);
            assert_eq!(kws.len(), s.keywords.len(), "{} 关键词数量不匹配", s.name);
            assert!(body.starts_with("## "), "{} 正文丢失", s.name);
        }
    }
}
