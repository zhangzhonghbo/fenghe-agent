<div align="center">

# 风合 · 微信生态经营系统

**用一个窗口，管完微信里的获客 · 培育 · 转化 · 复购**

本地优先 · 数据不出本机 · 自带 AI 员工

[![Release](https://img.shields.io/github/v/release/zhangzhonghbo/fenghe-agent?color=B87A2E&label=最新版本)](https://github.com/zhangzhonghbo/fenghe-agent/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-5C6B3A)](https://github.com/zhangzhonghbo/fenghe-agent/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/zhangzhonghbo/fenghe-agent/total?color=A84B35)](https://github.com/zhangzhonghbo/fenghe-agent/releases)
[![License](https://img.shields.io/badge/license-All%20Rights%20Reserved-8B8B8B)](LICENSE)

[下载安装](#-下载安装) · [功能说明](docs/FEATURES.md) · [使用场景](docs/USE-CASES.md) · [安装教程](docs/INSTALL.md) · [常见问题](docs/FAQ.md)

</div>

<div align="center">

![产品演示：客户来消息 → AI 准备三条回复 → 你点发送](docs/shots/demo.gif)

<sub>30 秒看懂它做什么</sub>

</div>

---

## 它解决什么问题

微信里的生意，卡在三个地方：

| 痛点 | 现实 |
|---|---|
| **回不过来** | 客户问一句话，你要切窗口、想措辞、还要记住上次聊到哪 |
| **记不住** | 3000 个好友，谁是意向、谁该跟、谁该放，全在脑子里 |
| **写不出** | 想发个朋友圈、做个短视频，文案和剪辑要折腾半天 |

这套系统把这三件事交给 AI 员工：**它读微信、它起草、它提醒你下一步**——但**每一条发出去的话，都由你点头**。

---

## 核心功能

<table>
<tr>
<td width="50%" valign="top">

### 🤖 微信 AI 私助
客户来消息，用你的口吻准备好三条回复，顺势约电话。

**零鼠标设计**：只读界面、只写输入框——不点击、不滚动、不抢你的鼠标。

</td>
<td width="50%" valign="top">

### 🎯 三线六岗
获客猎人 / 闲聊跟进 / 群主助理 / 朋友圈策划 / 客户阶段诊断 / 转化推进。六个岗位，各有独立的作战台。

</td>
</tr>
<tr>
<td valign="top">

### 🧠 数字分身
Know / Believe / Speak 三层九卡。**语言指纹从你真实发过的微信消息里自动学习**，不是让你手写。

</td>
<td valign="top">

### 📣 群运营
群分析找接话机会 + 群成员读取 + 朋友圈排期、配图、定时自动发布。

</td>
</tr>
<tr>
<td valign="top">

### ✍️ 风合手绘
口播稿 → 手绘动画故事片。297 种画风、30 套配色，分镜到渲染全流程本地完成。

</td>
<td valign="top">

### ✂️ 风合剪辑
一句话指挥剪片：转竖版、剪头尾、加字幕（6 种样式）、多段拼接、片头片尾。

</td>
</tr>
<tr>
<td valign="top">

### 💻 代码工作台
文件树 + 编辑器 + 实时预览 + 运行输出 + AI 改代码。

</td>
<td valign="top">

### 📇 通讯录 + 作战台
批量提取联系人、AI 按关系分类、按阶段告诉你今天该跟谁。

</td>
</tr>
</table>

> 完整逐项说明见 **[功能说明](docs/FEATURES.md)** ｜ 真实场景见 **[使用场景](docs/USE-CASES.md)**

---

## 📸 界面

<div align="center">

| 工作台 | 智能对话 |
|---|---|
| ![工作台](docs/shots/live/04-最终版主界面.png) | ![对话](docs/shots/live/02-智能对话.png) |

| 连接状态 | 登录 |
|---|---|
| ![连接](docs/shots/live/03-连接状态.png) | ![登录](docs/shots/live/01-登录页.png) |

</div>

---

## 📥 下载安装

前往 **[Releases](https://github.com/zhangzhonghbo/fenghe-agent/releases/latest)** 下载：

| 平台 | 文件 | 说明 |
|---|---|---|
| **macOS** | `fenghe-platform_v*.dmg` | 全功能版（19 个模块）|
| **macOS** | `fenghe-wxcs_v*.dmg` | 微信经营精简版（11 个模块）|
| **Windows** | `fenghe-v*-Windows-x64.zip` | 含免安装版 + 两个安装包 |

**安装三步**：

```
① 下载 → 拖进「应用程序」（Windows 直接解压运行）
② 首次打开：右键 → 打开（未做 Apple 公证签名）
③ 系统设置 → 隐私与安全性 → 辅助功能 → 勾选 WxBridge
```

详细步骤（含首次配置 5 步）见 **[安装教程](docs/INSTALL.md)**

---

## 🏗 技术栈

```
桌面框架    Tauri 2 + Rust
前端        React 19 + TypeScript + Vite
微信读取    macOS Accessibility API（WxBridge，Swift）
音视频      ffmpeg + Remotion
模型接入    BYOK（任意 OpenAI 兼容接口）
构建        GitHub Actions（macOS + Windows 双端）
```

---

## 📁 仓库结构

```
src/               前端
  App.tsx          全功能版入口
  AppLite.tsx      精简版入口
  pages/           各功能页面
src-tauri/src/     Rust 后端
  wechat.rs        微信桥接调用
  wxassist.rs      微信 AI 私助
  greet.rs         通讯录与客户阶段
  kb.rs            数字分身知识库
  group.rs         群运营
  clip.rs          视频剪辑
  handdrawn.rs     手绘视频
  devserver.rs     开发预览
docs/              文档与截图
.github/workflows/ 双端构建流水线
```

---

## 🔒 安全边界

这套系统的设计前提是：**AI 可以读、可以写草稿，但不能替你做决定。**

| ✅ 做 | ❌ 不做 |
|---|---|
| 读微信界面、读通讯录、读群消息 | 批量群发 |
| 生成回复草稿，**人点一下才发送** | 自动加好友 |
| 生成开场白，你自己去加 | 无人值守轰炸 |
| 人工确认后发朋友圈（每天最多一条）| 绕过微信风控 |
| 数据全在本机 | 上传任何服务器 |

**任何改变外部世界的动作，都要经过人点一下。**

---

## ❓ 遇到问题

- 先看 **[使用场景](docs/USE-CASES.md)** —— 看哪个像你的生意
- 再看 **[常见问题 FAQ](docs/FAQ.md)**
- 微信读不到 → 大概率是「辅助功能」权限
- 私助没反应 → 看客户是否有未读、助手开关、时间窗
- 其他问题请开 [Issue](https://github.com/zhangzhonghbo/fenghe-agent/issues)

---

## 📄 许可

本项目为**闭源授权软件**，保留所有权利。可自由下载安装使用，但未经许可不得复制、修改、二次分发或商用。详见 [LICENSE](LICENSE)。

商业授权 / 定制开发 / 代理合作请联系作者。

---

<div align="center">
<sub>风合 · 让每个老板都有一支 AI 团队</sub>
</div>
