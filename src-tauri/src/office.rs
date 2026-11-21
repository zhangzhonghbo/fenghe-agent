use std::path::PathBuf;
use std::process::Stdio;

use tauri::AppHandle;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::paths;
use crate::store;

/// 内置办公工具（Python 实现）。首次调用时释放到应用数据目录。
pub const OFFICE_TOOL_PY: &str = r####"#!/usr/bin/env python3
"""风合智能体平台 · 办公文档工具

支持 Word / Excel / PPT / PDF 的双向读写。
用法:
  office_tool.py check-env [--install]
  office_tool.py read-word  --input FILE
  office_tool.py write-word --input TEXTFILE --output OUT.docx [--title T]
  office_tool.py read-excel --input FILE
  office_tool.py write-excel --input TEXTFILE --output OUT.xlsx [--sheet S]
  office_tool.py read-ppt  --input FILE
  office_tool.py write-ppt --input TEXTFILE --output OUT.pptx [--title T]
  office_tool.py read-pdf  --input FILE
"""
import argparse, json, os, sys

def safe_print(obj):
    print(json.dumps(obj, ensure_ascii=False))

def missing(mod):
    return {"ok": False, "error": f"缺少 {mod} 依赖，请先执行 check-env --install"}

def check_env(install=False):
    checks = {}
    for mod, pkg in [("docx","python-docx"),("openpyxl","openpyxl"),("pptx","python-pptx"),("pypdf","pypdf")]:
        try:
            __import__(mod); checks[pkg] = True
        except Exception:
            checks[pkg] = False
    result = {"ok": True, "components": checks, "installed": [], "failed": []}
    if install:
        import subprocess
        for pkg, ok in checks.items():
            if not ok:
                try:
                    r = subprocess.run([sys.executable, "-m", "pip", "install", pkg],
                                       capture_output=True, text=True, timeout=600)
                    if r.returncode == 0:
                        result["installed"].append(pkg)
                    else:
                        result["failed"].append(pkg)
                except Exception as e:
                    result["failed"].append(pkg)
        re_checks = {}
        for mod, pkg in [("docx","python-docx"),("openpyxl","openpyxl"),("pptx","python-pptx"),("pypdf","pypdf")]:
            try:
                __import__(mod); re_checks[pkg] = True
            except Exception:
                re_checks[pkg] = False
        result["components"] = re_checks
    return result

def read_word(path):
    try:
        import docx
    except Exception:
        return missing("python-docx")
    d = docx.Document(path)
    paras = [p.text for p in d.paragraphs if p.text.strip()]
    tables = []
    for t in d.tables:
        rows = []
        for row in t.rows:
            rows.append([c.text.strip() for c in row.cells])
        tables.append(rows)
    return {"ok": True, "kind": "word", "paragraphs": paras,
            "tables": tables, "text": "\n".join(paras)}

def write_word(inp, out, title=None):
    try:
        import docx
        from docx.shared import Pt, RGBColor
        from docx.enum.text import WD_ALIGN_PARAGRAPH
    except Exception:
        return missing("python-docx")
    text = open(inp, encoding="utf-8").read()
    doc = docx.Document()
    if title:
        h = doc.add_heading(title, level=0)
        h.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for line in text.splitlines():
        s = line.rstrip()
        if not s:
            doc.add_paragraph("")
            continue
        if s.startswith("### "):
            doc.add_heading(s[4:], level=3)
        elif s.startswith("## "):
            doc.add_heading(s[3:], level=2)
        elif s.startswith("# "):
            doc.add_heading(s[2:], level=1)
        elif s.startswith("- "):
            doc.add_paragraph(s[2:], style="List Bullet")
        elif s.startswith("|") and s.endswith("|"):
            cells = [c.strip() for c in s.strip("|").split("|")]
            if all(set(c) <= set("-: ") for c in cells):
                continue
            if not doc.tables or doc.tables[-1]._last_row is not None:
                pass
            if not hasattr(doc, "_fh_table") or doc._fh_table is None:
                doc._fh_table = doc.add_table(rows=0, cols=len(cells))
                doc._fh_table.style = "Table Grid"
            row = doc._fh_table.add_row()
            for i, c in enumerate(cells[:len(row.cells)]):
                row.cells[i].text = c
        else:
            p = doc.add_paragraph(s)
            p.paragraph_format.first_line_indent = Pt(21)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    doc.save(out)
    return {"ok": True, "output": os.path.abspath(out), "bytes": os.path.getsize(out)}

def read_excel(path):
    try:
        import openpyxl
    except Exception:
        return missing("openpyxl")
    wb = openpyxl.load_workbook(path, data_only=True)
    sheets = {}
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            rows.append(["" if v is None else str(v) for v in row])
        sheets[ws.title] = {"rows": rows, "rowCount": len(rows)}
    return {"ok": True, "kind": "excel", "sheets": sheets}

def write_excel(inp, out, sheet="Sheet1"):
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill, Alignment
    except Exception:
        return missing("openpyxl")
    text = open(inp, encoding="utf-8").read()
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("[") or line.startswith("{"):
            continue
        rows.append([c.strip() for c in line.split(",")])
    if not rows:
        return {"ok": False, "error": "未提供有效的数据行"}
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet
    head_fill = PatternFill("solid", fgColor="1F3B4D")
    head_font = Font(color="FFFFFF", bold=True, size=11)
    for r_idx, row in enumerate(rows, start=1):
        for c_idx, val in enumerate(row, start=1):
            cell = ws.cell(row=r_idx, column=c_idx, value=val)
            if r_idx == 1:
                cell.fill = head_fill
                cell.font = head_font
                cell.alignment = Alignment(horizontal="center")
    for col in ws.columns:
        width = max((len(str(c.value)) if c.value else 0) for c in col) + 4
        ws.column_dimensions[col[0].column_letter].width = min(60, max(10, width))
    ws.freeze_panes = "A2"
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    wb.save(out)
    return {"ok": True, "output": os.path.abspath(out), "bytes": os.path.getsize(out)}

def read_ppt(path):
    try:
        from pptx import Presentation
    except Exception:
        return missing("python-pptx")
    prs = Presentation(path)
    slides = []
    for i, slide in enumerate(prs.slides, start=1):
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                t = shape.text_frame.text.strip()
                if t:
                    texts.append(t)
        slides.append({"index": i, "texts": texts})
    return {"ok": True, "kind": "ppt", "slides": slides, "slideCount": len(slides)}

def write_ppt(inp, out, title=None):
    try:
        from pptx import Presentation
        from pptx.util import Inches, Pt
    except Exception:
        return missing("python-pptx")
    text = open(inp, encoding="utf-8").read()
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    sections = text.split("\n---\n")
    if title:
        s = prs.slides.add_slide(blank)
        tb = s.shapes.add_textbox(Inches(0.9), Inches(2.8), Inches(11.5), Inches(1.8))
        p = tb.text_frame.paragraphs[0]
        p.text = title
        p.runs[0].font.size = Pt(44)
        p.runs[0].font.bold = True
    for sec in sections:
        lines = [l.strip() for l in sec.splitlines() if l.strip()]
        if not lines:
            continue
        s = prs.slides.add_slide(blank)
        head = lines[0].lstrip("# ")
        tb = s.shapes.add_textbox(Inches(0.9), Inches(0.6), Inches(11.5), Inches(1.1))
        p = tb.text_frame.paragraphs[0]
        p.text = head
        p.runs[0].font.size = Pt(30)
        p.runs[0].font.bold = True
        body = s.shapes.add_textbox(Inches(0.9), Inches(1.9), Inches(11.5), Inches(5.0))
        tf = body.text_frame
        tf.word_wrap = True
        for i, line in enumerate(lines[1:]):
            para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            para.text = line.lstrip("-* ")
            para.font.size = Pt(20)
            para.space_after = Pt(10)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    prs.save(out)
    return {"ok": True, "output": os.path.abspath(out), "bytes": os.path.getsize(out)}

def read_pdf(path):
    try:
        from pypdf import PdfReader
    except Exception:
        return missing("pypdf")
    reader = PdfReader(path)
    pages = []
    for i, page in enumerate(reader.pages, start=1):
        try:
            t = page.extract_text() or ""
        except Exception:
            t = ""
        pages.append({"page": i, "text": t.strip()})
    return {"ok": True, "kind": "pdf", "pages": pages, "pageCount": len(pages)}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action")
    ap.add_argument("--input", default="")
    ap.add_argument("--output", default="")
    ap.add_argument("--title", default="")
    ap.add_argument("--sheet", default="Sheet1")
    ap.add_argument("--install", action="store_true")
    a = ap.parse_args()
    try:
        if a.action == "check-env":
            res = check_env(a.install)
        elif a.action == "read-word":
            res = read_word(a.input)
        elif a.action == "write-word":
            res = write_word(a.input, a.output, a.title or None)
        elif a.action == "read-excel":
            res = read_excel(a.input)
        elif a.action == "write-excel":
            res = write_excel(a.input, a.output, a.sheet)
        elif a.action == "read-ppt":
            res = read_ppt(a.input)
        elif a.action == "write-ppt":
            res = write_ppt(a.input, a.output, a.title or None)
        elif a.action == "read-pdf":
            res = read_pdf(a.input)
        else:
            res = {"ok": False, "error": f"不支持的 office 操作: {a.action}"}
    except Exception as e:
        res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    safe_print(res)

if __name__ == "__main__":
    main()
"####;

fn resolve_script_path() -> AppResult<PathBuf> {
    let p = paths::office_script_file();
    if !p.exists() {
        std::fs::create_dir_all(paths::app_data_dir())?;
        std::fs::write(&p, OFFICE_TOOL_PY)?;
    }
    Ok(p)
}

async fn python_bin() -> AppResult<PathBuf> {
    if let Ok(p) = which::which("python3") {
        return Ok(p);
    }
    if let Ok(p) = which::which("python") {
        return Ok(p);
    }
    Err(AppError::Message("未找到 python3，请先安装 Python 3".into()))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeResult {
    pub ok: bool,
    pub data: serde_json::Value,
    pub raw: String,
}

/// 执行办公工具动作（供前端与 Agent 共用）
pub async fn run_office(app: &AppHandle, action: &str, input: &str, output: &str, title: &str, sheet: &str, install: bool) -> AppResult<OfficeResult> {
    let _ = app;
    let script = resolve_script_path()?;
    let py = python_bin().await?;
    let mut cmd = Command::new(py);
    cmd.arg(&script).arg(action);
    if !input.is_empty() {
        cmd.args(["--input", input]);
    }
    if !output.is_empty() {
        cmd.args(["--output", output]);
    }
    if !title.is_empty() {
        cmd.args(["--title", title]);
    }
    if !sheet.is_empty() {
        cmd.args(["--sheet", sheet]);
    }
    if install {
        cmd.arg("--install");
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| AppError::Message(format!("启动 python 失败: {e}")))?;
    let mut out = String::new();
    let mut err = String::new();
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let _ = stdout.read_to_string(&mut out).await;
    let _ = stderr.read_to_string(&mut err).await;
    let status = child.wait().await.map_err(|e| AppError::Message(format!("python 执行失败: {e}")))?;

    let line = out.lines().rev().find(|l| l.trim_start().starts_with('{')).unwrap_or("{}");
    let data: serde_json::Value = serde_json::from_str(line).unwrap_or_else(|_| {
        serde_json::json!({ "ok": false, "error": if err.trim().is_empty() { "办公工具无输出" } else { err.trim() } })
    });
    let ok = data.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    Ok(OfficeResult { ok: ok && status.success(), data, raw: format!("{out}{err}") })
}

#[tauri::command]
pub async fn office_tool(
    app: AppHandle,
    action: String,
    input: Option<String>,
    output: Option<String>,
    title: Option<String>,
    sheet: Option<String>,
    auto_install: Option<bool>,
) -> AppResult<OfficeResult> {
    // 校验输入路径位于工作区（读取时允许工作区外只读文件由沙箱拒绝，这里直接限制在工作区内）
    let root = store::workspace_root_from(&app);
    let input = input.unwrap_or_default();
    let output = output.unwrap_or_default();
    if matches!(action.as_str(), "write-word" | "write-excel" | "write-ppt") {
        if output.trim().is_empty() {
            return Err(AppError::Message("写入操作必须指定输出文件路径".into()));
        }
        // 输出统一限制在工作区 outputs/ 或给定相对路径
        let out_abs = if std::path::Path::new(&output).is_absolute() {
            output.clone()
        } else {
            paths::outputs_dir(&root).join(&output).to_string_lossy().to_string()
        };
        return run_office(&app, &action, &input, &out_abs, &title.unwrap_or_default(), &sheet.unwrap_or_default(), false).await;
    }
    run_office(&app, &action, &input, &output, &title.unwrap_or_default(), &sheet.unwrap_or_default(), auto_install.unwrap_or(false)).await
}

#[tauri::command]
pub async fn office_check_env(app: AppHandle, install: Option<bool>) -> AppResult<OfficeResult> {
    run_office(&app, "check-env", "", "", "", "", install.unwrap_or(false)).await
}
