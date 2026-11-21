#!/usr/bin/env bash
# 风合智能体平台 · 一键自检
#
# 依次检查：前端类型与构建、Rust 编译与单元测试、扩展语法、内嵌办公工具、
# 品牌残留、产物完整性。任一步失败即以非零退出码结束。
#
# 用法：
#   ./scripts/verify.sh            # 完整自检
#   ./scripts/verify.sh --quick    # 跳过前端生产构建与 Rust 打包（只跑静态检查）

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

QUICK=0
[[ "${1:-}" == "--quick" ]] && QUICK=1

PASS=0
FAIL=0
SKIP=0

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; PASS=$((PASS + 1)); }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; FAIL=$((FAIL + 1)); }
skip() { printf '  \033[33m-\033[0m %s（已跳过）\n' "$1"; SKIP=$((SKIP + 1)); }
section() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# 找到可用的 node（优先 PATH，其次工程内便携版）
find_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  local cand
  cand="$(find "$ROOT/.." -maxdepth 4 -type f -path '*/node-v*/bin/node' 2>/dev/null | head -1)"
  [[ -n "$cand" ]] && { echo "$cand"; return 0; }
  return 1
}

NODE="$(find_node || true)"
[[ -n "$NODE" ]] && export PATH="$(dirname "$NODE"):$PATH"

CARGO_HOME_DIR="${CARGO_HOME:-$ROOT/.cargohome}"
CARGO_BIN="$(command -v cargo || echo "$HOME/.cargo/bin/cargo")"

section "1/6 前端：类型检查与生产构建"
if [[ $QUICK -eq 1 ]]; then
  skip "pnpm build"
elif [[ -n "$NODE" && -x "$ROOT/node_modules/.bin/tsc" ]]; then
  if "$ROOT/node_modules/.bin/tsc" --noEmit -p tsconfig.json 2>/tmp/fh-tsc.log; then
    ok "tsc --noEmit 通过"
  else
    bad "tsc 报错：$(tail -3 /tmp/fh-tsc.log | tr '\n' ' ')"
  fi
  if "$ROOT/node_modules/.bin/vite" build >/tmp/fh-vite.log 2>&1; then
    BUNDLE="$(sed -n 's/.*\(index-[A-Za-z0-9_-]*\.js\).*/\1/p' /tmp/fh-vite.log | sed -n 1p)"
    ok "vite build 通过（${BUNDLE:-dist 已生成}）"
  else
    bad "vite build 失败：$(tail -3 /tmp/fh-vite.log | tr '\n' ' ')"
  fi
else
  bad "未找到 node 或前端依赖（请先 pnpm install）"
fi

section "2/6 Rust：编译检查与单元测试"
if [[ -x "$CARGO_BIN" ]]; then
  if CARGO_HOME="$CARGO_HOME_DIR" "$CARGO_BIN" test --lib --quiet \
      --manifest-path src-tauri/Cargo.toml >/tmp/fh-cargo.log 2>&1; then
    TESTSUM="$(sed -n 's/.*\(result: ok\. [0-9]* passed\).*/\1/p' /tmp/fh-cargo.log | sed -n 1p)"
    ok "cargo test 通过（${TESTSUM:-全部通过}）"
  else
    bad "cargo test 失败：$(grep -E '^error|panicked' /tmp/fh-cargo.log | head -3 | tr '\n' ' ')"
  fi
else
  bad "未找到 cargo"
fi

section "3/6 浏览器扩展：语法与清单"
EXT_FAIL=0
for f in extension/background.js extension/isolated-bridge.js extension/main-world.js extension/popup.js; do
  if [[ -n "$NODE" ]]; then
    if "$NODE" --check "$f" >/dev/null 2>&1; then :; else bad "语法错误：$f"; EXT_FAIL=1; fi
  fi
done
[[ $EXT_FAIL -eq 0 ]] && ok "4 个 JS 文件语法通过"
if [[ -n "$NODE" ]]; then
  if "$NODE" -e '
    const m = require("./extension/manifest.json");
    const need = ["manifest_version","name","version","background","permissions"];
    for (const k of need) if (!(k in m)) { console.log("缺少字段 " + k); process.exit(1); }
    if (m.manifest_version !== 3) { console.log("manifest_version 必须为 3"); process.exit(1); }
    if (!Array.isArray(m.host_permissions) || m.host_permissions.length < 4) { console.log("host_permissions 不完整"); process.exit(1); }
  ' >/tmp/fh-manifest.log 2>&1; then
    ok "manifest.json（MV3）字段完整"
  else
    bad "manifest.json：$(cat /tmp/fh-manifest.log | head -1)"
  fi
fi
if [[ -f extension/icons/icon16.png && -f extension/icons/icon48.png && -f extension/icons/icon128.png ]]; then
  ok "扩展图标齐全（16/48/128）"
else
  bad "扩展图标缺失"
fi

section "4/6 内嵌办公工具：Python 语法与依赖"
PY_BIN="$(command -v python3 || true)"
if [[ -n "$PY_BIN" ]]; then
  "$PY_BIN" - <<'PYEOF' >/tmp/fh-office.log 2>&1
import re, sys, ast, pathlib
src = pathlib.Path("src-tauri/src/office.rs").read_text(encoding="utf-8")
m = re.search(r'r#+"(#!/usr/bin/env python3.*?)"#+;', src, re.S)
if not m:
    print("未找到内嵌 Python 常量 OFFICE_TOOL_PY"); sys.exit(1)
code = m.group(1)
ast.parse(code)
print(len(code))
PYEOF
  if [[ $? -eq 0 ]]; then
    ok "OFFICE_TOOL_PY 可提取且语法正确（$(cat /tmp/fh-office.log) 字节）"
  else
    bad "办公工具脚本异常：$(tail -2 /tmp/fh-office.log | tr '\n' ' ')"
  fi
  PYTHONPATH= "$PY_BIN" - <<'PYEOF' >/tmp/fh-office2.log 2>&1
import importlib
missing = [m for m in ("docx", "openpyxl", "pptx", "pypdf") if not importlib.util.find_spec(m)]
print("missing:" + ",".join(missing) if missing else "all-present")
PYEOF
  if grep -q "all-present" /tmp/fh-office2.log; then
    ok "办公依赖齐全（python-docx / openpyxl / python-pptx / pypdf）"
  else
    skip "办公依赖未装全（$(cat /tmp/fh-office2.log)），应用内可一键安装"
  fi
else
  skip "未找到 python3"
fi

section "5/6 品牌残留清扫（源码层）"
LEAKS="$(grep -rIl --exclude-dir=node_modules --exclude-dir=.cargohome \
  --exclude-dir=target --exclude-dir=.pnpmstore --exclude-dir=.chromehome \
  --exclude-dir=docs --exclude-dir=release \
  '登登\|chathub\|dengdeng\|ChatHub' \
  src src-tauri/src extension src-tauri/tauri.conf.json src-tauri/Cargo.toml package.json index.html 2>/dev/null || true)"
if [[ -z "$LEAKS" ]]; then
  ok "源码 / 配置 / 扩展中 0 命中"
else
  bad "发现残留：$LEAKS"
fi

section "6/6 产物完整性"
DMG="$(ls src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null | sed -n 1p)"
APP="$(ls -d src-tauri/target/release/bundle/macos/*.app 2>/dev/null | sed -n 1p)"
[[ -z "$APP" ]] && APP="$(ls -d release/*.app 2>/dev/null | sed -n 1p)"
if [[ -n "$DMG" ]]; then
  ok "DMG 存在：$(basename "$DMG")（$(du -h "$DMG" | cut -f1)）"
elif [[ -n "$APP" ]]; then
  ok "已构建 .app（DMG 未生成）"
elif [[ $QUICK -eq 1 ]]; then
  skip "打包产物"
else
  skip "尚未打包（pnpm tauri build 可生成）"
fi
if [[ -n "$APP" ]]; then
  if codesign --verify --deep --strict "$APP" >/dev/null 2>&1; then
    ok ".app 签名校验通过"
  else
    bad ".app 签名校验失败"
  fi
  if [[ -d "$APP/Contents/Resources/extension" ]]; then
    ok "扩展已随包（Resources/extension）"
  else
    bad "扩展未随包"
  fi
fi

printf '\n──────────────────────────────\n'
printf '通过 %d · 失败 %d · 跳过 %d\n' "$PASS" "$FAIL" "$SKIP"
[[ $FAIL -eq 0 ]] && { printf '\033[32m全部检查通过\033[0m\n'; exit 0; }
printf '\033[31m存在失败项\033[0m\n'
exit 1
