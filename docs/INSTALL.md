# 安装与首次配置

> 返回 [README](../README.md) ｜ 功能见 [FEATURES.md](FEATURES.md) ｜ 问题见 [FAQ.md](FAQ.md)

## 系统要求

| | 最低 | 建议 |
|---|---|---|
| macOS | 12 及以上（Apple Silicon / Intel）| macOS 14+ |
| Windows | Windows 10 及以上（需 WebView2，Win11 自带）| Windows 11 |
| 内存 | 4GB | 8GB |
| 磁盘 | 500MB | 2GB（视频渲染需要更多）|
| 微信 | **Mac 版微信 4.x**（Windows 版暂不支持直接读取）| —— |

> 微信相关的读取与发送能力目前只在 macOS 上可用；Windows 版可以使用 AI 对话、办公、剪辑等其余功能。

---

## macOS 安装

1. 下载 `fenghe-platform_*.dmg`（全功能）或 `fenghe-wxcs_*.dmg`（精简版）
2. 双击打开，把 App 拖进「应用程序」
3. **首次打开**：右键 App → 打开（因为没有 Apple 公证签名，双击会提示"无法验证开发者"）

如果提示仍然打不开，终端执行一次：

```bash
xattr -rc "/Applications/风合智能体平台.app"
```

4. **授予辅助功能权限**（读取微信必需）：

```
系统设置 → 隐私与安全性 → 辅助功能
→ 点 + → 添加 /Users/你的用户名/FengheWorkspace/poc/WxBridge.app
→ 打开开关
```

> `WxBridge.app` 是随软件一起安装的微信读取组件，位置在 `~/FengheWorkspace/poc/`。

5. 打开微信并登录，保持微信窗口不要最小化

---

## Windows 安装

下载 `fenghe-v3.2.0-Windows-x64.zip`，里面有两个版本：

| 文件 | 说明 |
|---|---|
| `fenghe-platform-*-portable.exe` | 免安装，双击直接用 |
| `fenghe-platform-*-setup.exe` | 全功能版安装包 |
| `fenghe-wxcs-*-setup.exe` | 微信经营精简版安装包 |

**首次运行**如果被 SmartScreen 拦：

```
点「更多信息」→ 点「仍要运行」
```

---

## 首次配置（5 步）

### ① 填模型 Key

```
设置 → 模型 → 填入你的 API Key
```

支持任何 OpenAI 兼容接口（DeepSeek / 通义 / OpenRouter / 自建网关）。**Key 只存在你本机的配置文件里，不会上传。**

### ② 提取通讯录

```
通讯录 → 「提取全部联系人」→ 等 1-3 分钟 → 「AI 分类」
```

分类会按关系打标签（客户 / 朋友 / 家人 / 同行 / 服务商 / 其他）。

### ③ 写数字分身

```
数字分身 → 填 9 张卡
  必填：身份、服务、价格口径、拒绝清单
  可选：案例、FAQ、判断标准、反常识观点
```

**价格口径一定要写**——AI 回复里的价格会和它严格对齐，不写就容易答错。

### ④ 学语言指纹

```
数字分身 → 语言指纹 → 「从聊天记录学习」
```

会读你已发过的微信消息，提炼你的说话习惯。

### ⑤ 打开微信私助

```
微信私助 → 点开关（变成"已开启"）→ 点「立即跑一轮」
```

看到「待处理」里有客户就说明通了。详细用法见软件内 **使用说明** 页。

---

## 数据在哪里

所有数据都在本机，不上传任何服务器：

| 内容 | macOS 位置 |
|---|---|
| 通讯录 / 数字分身 / 备忘 / 设置 | `~/Library/Application Support/com.fenghe.desktop/` |
| 生成的项目与视频 | `~/FengheWorkspace/` |
| 微信读取组件 | `~/FengheWorkspace/poc/WxBridge.app` |

备份就复制这两个目录。

---

## 卸载

1. 退出软件
2. 把 App 从「应用程序」拖到废纸篓
3. 如需彻底清除：删除 `~/Library/Application Support/com.fenghe.desktop/` 和 `~/FengheWorkspace/`
4. 系统设置 → 辅助功能 → 移除 `WxBridge`
