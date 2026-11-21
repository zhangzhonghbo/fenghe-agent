# 风合智能体平台 · Fenghe Agent Platform

> 多端个人 AI 提问 · 办公 · 开发一体化智能体工作台
> 本地优先（local-first）：对话、密钥、文件、技能、项目全部留在你自己的机器上；模型可以是你自己的。

## 界面

| | |
|---|---|
| ![工作台概览](docs/shots/dashboard.png) | ![智能对话](docs/shots/chat.png) |
| ![工作区](docs/shots/workspace.png) | ![技能库](docs/shots/skills.png) |
| ![开发环境](docs/shots/devenv.png) | ![网页中继](docs/shots/relay.png) |
| ![办公套件](docs/shots/office.png) | ![设置](docs/shots/settings.png) |

> 以上为浏览器渲染稿；真实桌面端窗口截图见 [`docs/shots/live/`](docs/shots/live/)。

## 这是什么

风合智能体平台是一款 macOS 桌面应用（Tauri 2 + Rust + React），把四件事收拢在一个窗口里：

1. **智能对话**：可调工具的 Agent，能读写工作区文件、生成办公文档、搭建并运行项目；
2. **办公套件**：Word / Excel / PPT / PDF 双向读写与专业排版生成，全部本地 Python 完成；
3. **开发工作台**：四套脚手架模板、依赖自动安装、受控命令执行、后台进程管理；
4. **网页中继**：复用你已登录的 AI 网页（DeepSeek / 豆包 / 千问 / 元宝），零 API 费用实时对话。

模型接入支持两种模式：**BYOK**（任何 OpenAI 兼容接口，如 DeepSeek / 通义 / 自建网关）与 **本地 Ollama**。
没有服务端也能完整使用——账号、订阅、远程接入属于可选的云端能力，服务端地址可替换为你自己的部署。

## 功能一览

| 模块 | 能力 |
|---|---|
| 智能对话 | 多轮会话、工具调用可视化、推理过程折叠、人工审批、取消、导出 Markdown |
| Agent 工具 | `read_file` `write_file` `list_dir` `delete_file` `run_shell` `inspect_env` `scaffold_project` `run_project` `office_tool` `create_skill` `list_skills` |
| 办公套件 | 环境自检与一键装依赖、Word/Excel/PPT/PDF 读取、Word/Excel/PPT 生成（深色表头、冻结首行、自适应列宽、16:9） |
| 技能库 | 9 个内置技能（办公 5 + 分析 1 + 开发 1 + 元技能 1 + 导图 1）、自建技能、外部导入、按轮次激活 |
| 开发环境 | uv/python/node/npm/git/cargo/ffmpeg 探测、fastapi/node/web/rust 脚手架、`uv`/`venv`/`npm` 装依赖、受控运行、后台进程管理 |
| 网页中继 | Chrome MV3 扩展、4 平台适配、SSE/JSON 抓取、滑动窗口限流 + 拟人抖动、标签页识别、扩展一键加载 |
| 安全护栏 | 工作区围栏（禁止越界读写）、`src/` 与 `*.rs` 保护、命令风险四级（low/medium/high/blocked）、注入检测、审批超时自动取消 |
| 设置 | 模型接入与连通性测试、服务端地址、审批策略、工作区路径、本机路径总览 |

## 快速开始（开发）

```bash
# 依赖：Node.js ≥ 20、Rust ≥ 1.77、Python 3（办公套件用）
pnpm install
pnpm tauri dev          # 开发模式（自动起 Vite + Tauri）
pnpm build              # 仅构建前端
pnpm tauri build        # 打包 .app / .dmg
```

办公套件首次使用前，在应用内「办公套件 → 检测环境 → 检测并自动安装缺失依赖」，
或手工：

```bash
python3 -m pip install python-docx openpyxl python-pptx pypdf
```

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/安装与使用.md`](docs/安装与使用.md) | 安装、首启、模型配置、办公套件、扩展加载、FAQ |
| [`docs/交付说明.md`](docs/交付说明.md) | 交付清单、复刻方式、功能对齐表、验证记录、已知限制 |
| [`docs/REA-逆向分析报告.md`](docs/REA-逆向分析报告.md) | 逆向方法、原产品结构、能力矩阵、合规边界 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本能力清单 |

## 目录结构

```
fenghe-agent/
├── src/                       # React 前端
│   ├── App.tsx                # 外壳 + 路由 + 顶栏状态
│   ├── styles.css             # 设计系统（深海 × 青玉）
│   ├── components/            # Brand / UI（Toast、Modal、Markdown 渲染器）
│   ├── lib/                   # api 封装、全局 store、类型定义
│   └── pages/                 # Dashboard / Chat / Workspace / Skills / DevEnv / Office / Relay / Settings / About / Login
├── src-tauri/                 # Rust 后端
│   ├── src/lib.rs             # 命令注册 + 启动装配
│   ├── src/agent.rs           # Agent 循环、工具执行、审批流
│   ├── src/llm.rs             # BYOK / Ollama（含流式）
│   ├── src/office.rs          # 内嵌 Python 办公工具
│   ├── src/devenv.rs          # 环境探测、脚手架、受控运行
│   ├── src/skills.rs          # SKILL.md 解析、内置技能释放、导入
│   ├── src/workspace.rs       # 工作区文件读写与预览
│   ├── src/sandbox.rs         # 路径围栏、命令分级、注入检测
│   ├── src/relay.rs           # 本地 WebSocket 中继服务（127.0.0.1:19836）
│   ├── src/remote.rs          # 可选远程接入
│   ├── src/auth.rs / src/billing.rs  # 可选账号与订阅
│   └── src/store.rs / src/types.rs / src/paths.rs / src/error.rs
├── extension/                 # Chrome MV3 网页中继扩展（独立可加载）
├── scripts/make_icon.py       # 品牌图标生成（PIL）
└── docs/REA-逆向分析报告.md    # 竞品逆向分析与能力矩阵
```

## 界面主题

v1.0 界面采用**浅色「云白 × 靛蓝」主题**（白底、主色 `#1058F8`），对齐参考设计稿：

- 顶栏一级标签：**问AI / 办公 / 开发** 三个工作台一键切换，右侧常驻模型与中继状态；
- 问AI：选 1–3 家已登录平台（DeepSeek / 豆包 / 千问 / 元宝），回答**并排展示**、分别计时、可复制对比；
- 办公 / 开发：主区「快捷技能栏 → 欢迎卡片 → 输入框」，右侧**固定工作区文件浏览器**（点文件 📎 即可附带进对话）；
- 侧边栏保留 概览 / 智能体对话 / 工作区 / 技能库 / 网页中继 / 设置 / 关于 全部页面。

浅色主题截图见 [`docs/shots/light/`](docs/shots/light/)。

## 测试与自检

```bash
cargo test --lib          # Rust 单元测试（17 个：安全护栏 / 工作区 / 技能解析）
./scripts/verify.sh       # 一键全量自检（前端构建 + Rust 测试 + 扩展语法 + 办公工具 + 品牌清扫 + 产物签名）
./scripts/verify.sh --quick   # 跳过前端构建与打包，只跑静态检查
```

## 数据与隐私

| 数据 | 位置 |
|---|---|
| 应用设置（含模型密钥） | `~/Library/Application Support/com.fenghe.desktop/settings.json` |
| 对话历史 | 同目录 `app_state.json` |
| 设备标识 | 同目录 `device_id.txt` |
| 工作区 | `~/FengheWorkspace/`（`outputs/` `dev_projects/` `skills/`） |
| 办公工具脚本 | 同目录 `office_tool.py` |

- 模型请求由本机**直连**模型服务商，不经过任何中转；
- 网页中继的 Cookie 与登录态始终留在浏览器，本应用只接收回复文本；
- 卸载应用不会删除工作区目录。

## 安全模型

1. **路径围栏**：所有文件操作解析为绝对路径后校验 `starts_with(workspace)`，`..` 越界直接拒绝；
2. **受保护路径**：工作区顶层 `src/` 目录与任意 `.rs` 文件禁止读写删；
3. **命令分级**：`sudo`、`rm -rf`、`git push`、`chmod`、`kill` 等为 high；`mkfs`、fork 炸弹、`dd if=`、`rm -rf /` 等为 blocked（直接拒绝、不可审批通过）；
4. **注入检测**：`$(...)`、反引号、`| sh`、`eval` 等模式判为 high；
5. **人工审批**：high/blocked 必弹审批；5 分钟无操作自动取消；
6. **非交互降级**：远程/无头执行时，高危工具一律拒绝，不弹窗。

## 浏览器扩展安装

1. 应用内「网页中继 → 启动浏览器并加载扩展」（自动带 `--load-extension` 启动 Chrome）；
2. 或手工：Chrome 打开 `chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」→ 选择 `extension/` 目录；
3. 在浏览器登录 DeepSeek / 豆包 / 千问 / 元宝，保持标签页打开；
4. 回到应用，「网页中继」显示「已连接」即可派发提问。

## 与原产品的边界

风合智能体平台是**独立实现**：桌面外壳、前端、Rust 逻辑、扩展、图标、文案、内置技能均为重写。
`docs/REA-逆向分析报告.md` 记录了仅基于公开发行二进制的元数据、随包扩展源码与字符串表的观察结论，
用于理解产品能力边界，未复制其闭源代码或素材。

## License

本项目代码为私有交付物。第三方依赖遵循各自许可证（Tauri: MIT/Apache-2.0；React: MIT）。
