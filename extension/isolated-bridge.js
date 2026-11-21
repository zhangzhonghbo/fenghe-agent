"use strict";
(() => {
  // src/adapters/base.ts
  function isVisibleElement(el) {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function queryFirstVisible(selectors) {
    for (const selector of selectors) {
      const candidates = document.querySelectorAll(selector);
      for (const node of candidates) {
        if (isVisibleElement(node)) return node;
      }
    }
    return null;
  }
  function findButtonBySelectorsOrText(selectors, textKeywords) {
    const bySelector = queryFirstVisible(selectors);
    if (bySelector) return bySelector;
    const buttons = document.querySelectorAll('button, [role="button"]');
    for (const btn of buttons) {
      if (!isVisibleElement(btn)) continue;
      const text = (btn.textContent ?? "").trim();
      const aria = btn.getAttribute("aria-label") ?? "";
      const title = btn.getAttribute("title") ?? "";
      const combined = `${text} ${aria} ${title}`;
      if (textKeywords.some((kw) => combined.includes(kw))) {
        return btn;
      }
    }
    return null;
  }
  function waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  async function fillComposerElement(composer, text) {
    composer.focus();
    // 拟人：聚焦后先"想想"（150~600ms）
    await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 450)));
    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      const proto = composer instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (nativeSetter) {
        nativeSetter.call(composer, text);
      } else {
        composer.value = text;
      }
      composer.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      composer.dispatchEvent(new Event("change", { bubbles: true }));
      composer.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
      return;
    }
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const probe = text.slice(0, Math.min(8, text.length));
    const execOk = document.execCommand?.("insertText", false, text) ?? false;
    const execApplied = Boolean(probe) && (composer.textContent ?? "").includes(probe);
    if (!execOk || !execApplied) {
      let pasteWorked = false;
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        const pasteEvent = new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        });
        composer.dispatchEvent(pasteEvent);
        pasteWorked = Boolean(probe) && (composer.textContent ?? "").includes(probe);
      } catch {
        pasteWorked = false;
      }
      if (!pasteWorked) {
        composer.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            data: text,
            inputType: "insertText"
          })
        );
        composer.textContent = text;
      }
    }
    composer.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: text }));
    composer.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: text }));
    composer.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
    composer.dispatchEvent(
      new InputEvent("input", { bubbles: true, cancelable: true, data: text, inputType: "insertText" })
    );
    composer.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
  }
  function isModeToggleLabel(label) {
    return /思考|搜索|联网|上传|附件|深度|助理|视频|创作|生图|更多|语音|麦克风|Think|Search|Attach/i.test(
      label
    );
  }
  function isDisabledControl(el) {
    const style = window.getComputedStyle(el);
    if (style.pointerEvents === "none") return true;
    const cls = typeof el.className === "string" ? el.className.toLowerCase() : "";
    return el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true" || cls.includes("disabled");
  }
  async function triggerSubmit(composer, sendButtonSelectors) {
    const findEnabledSendButton = () => {
      for (const selector of sendButtonSelectors) {
        const candidates = document.querySelectorAll(selector);
        for (const node of candidates) {
          if (!isVisibleElement(node)) continue;
          const label = `${node.textContent ?? ""} ${node.getAttribute("aria-label") ?? ""}`.trim();
          if (isModeToggleLabel(label)) continue;
          if (!isDisabledControl(node)) {
            return node;
          }
        }
      }
      const composerRect = composer.getBoundingClientRect();
      let container = composer.parentElement;
      for (let depth = 0; depth < 8 && container && container !== document.body; depth += 1) {
        const containerRect = container.getBoundingClientRect();
        if (containerRect.height > 460) break;
        const candidates = container.querySelectorAll(
          'button, [role="button"], [class*="send" i], [class*="submit" i], div:has(> svg), span:has(> svg)'
        );
        let rightmostSend = null;
        let rightmostX = -1;
        for (const node of candidates) {
          if (!isVisibleElement(node) || node === composer || composer.contains(node)) continue;
          if (isDisabledControl(node)) continue;
          const text = (node.textContent ?? "").trim();
          const aria = (node.getAttribute("aria-label") ?? "").trim();
          const title = (node.getAttribute("title") ?? "").trim();
          if (text.length > 0 || isModeToggleLabel(`${aria} ${title}`)) continue;
          const style = window.getComputedStyle(node);
          const isInteractive = node.tagName === "BUTTON" || node.getAttribute("role") === "button" || style.cursor === "pointer" || typeof node.className === "string" && /send|submit|btn/i.test(node.className);
          if (!isInteractive) continue;
          const rect = node.getBoundingClientRect();
          if (rect.width < 18 || rect.height < 18 || rect.width > 80 || rect.height > 80) continue;
          if (rect.left < composerRect.left + composerRect.width * 0.5) continue;
          if (rect.right > rightmostX) {
            rightmostX = rect.right;
            rightmostSend = node;
          }
        }
        if (rightmostSend) {
          return rightmostSend;
        }
        container = container.parentElement;
      }
      return null;
    };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await waitMs(80);
      const btn = findEnabledSendButton();
      if (btn) {
        btn.click();
        return;
      }
    }
    const enterInit = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      shiftKey: false
    };
    composer.dispatchEvent(new KeyboardEvent("keydown", enterInit));
    composer.dispatchEvent(new KeyboardEvent("keypress", enterInit));
    composer.dispatchEvent(new KeyboardEvent("keyup", enterInit));
  }

  // src/adapters/deepseek.ts
  var deepseekAdapter = {
    provider: "deepseek",
    name: "DeepSeek",
    defaultUrl: "https://chat.deepseek.com/",
    supportsStreaming: true,
    matchesHost(hostname) {
      return hostname === "chat.deepseek.com" || hostname.endsWith(".deepseek.com");
    },
    findComposer() {
      return queryFirstVisible([
        "textarea#chat-input",
        'textarea[placeholder*="DeepSeek"]',
        'textarea[placeholder*="\u53D1\u9001"]',
        'textarea[placeholder*="\u6D88\u606F"]',
        "textarea"
      ]);
    },
    async clickNewChat() {
      const btn = findButtonBySelectorsOrText(
        ['[data-testid="new-chat-button"]', 'button[aria-label*="\u65B0\u5BF9\u8BDD"]', 'a[href="/"]'],
        ["\u5F00\u542F\u65B0\u5BF9\u8BDD", "\u65B0\u5BF9\u8BDD", "New chat"]
      );
      if (!btn) return false;
      btn.click();
      await waitMs(450);
      return true;
    },
    async injectAndSubmit(prompt) {
      const composer = this.findComposer();
      if (!composer) {
        throw new Error("\u672A\u627E\u5230 DeepSeek \u8F93\u5165\u6846\uFF0C\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55\u5E76\u505C\u7559\u5728\u5BF9\u8BDD\u9875\u9762");
      }
      await fillComposerElement(composer, prompt);
      await triggerSubmit(composer, [
        'button[data-testid="send-button"]',
        'button[aria-label*="\u53D1\u9001"]',
        'button[type="submit"]'
      ]);
    }
  };

  // src/adapters/doubao.ts
  var doubaoAdapter = {
    provider: "doubao",
    name: "\u8C46\u5305",
    defaultUrl: "https://www.doubao.com/chat/",
    supportsStreaming: true,
    matchesHost(hostname) {
      return hostname === "www.doubao.com" || hostname.endsWith(".doubao.com");
    },
    findComposer() {
      return queryFirstVisible([
        'textarea[data-testid="chat_input_input"]',
        'textarea[placeholder*="\u95EE\u95EE"]',
        'textarea[placeholder*="\u53D1\u6D88\u606F"]',
        'div[contenteditable="true"][data-testid="chat_input_input"]',
        "textarea",
        'div[contenteditable="true"]'
      ]);
    },
    async clickNewChat() {
      const btn = findButtonBySelectorsOrText(
        ['button[data-testid="create_conversation_button"]', 'a[href="/chat/"]'],
        ["\u65B0\u5BF9\u8BDD", "\u53D1\u8D77\u65B0\u5BF9\u8BDD", "New chat"]
      );
      if (!btn) return false;
      btn.click();
      await waitMs(450);
      return true;
    },
    async injectAndSubmit(prompt) {
      const composer = this.findComposer();
      if (!composer) {
        throw new Error("\u672A\u627E\u5230\u8C46\u5305\u8F93\u5165\u6846\uFF0C\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55\u5E76\u5728\u5BF9\u8BDD\u9875");
      }
      await fillComposerElement(composer, prompt);
      await triggerSubmit(composer, [
        'button[data-testid="chat_input_send_button"]',
        "button#flow-end-msg-send",
        'button[aria-label*="\u53D1\u9001"]',
        'button[type="submit"]'
      ]);
    }
  };

  // src/adapters/qianwen.ts
  var qianwenAdapter = {
    provider: "qianwen",
    name: "\u5343\u95EE",
    defaultUrl: "https://www.qianwen.com/",
    supportsStreaming: true,
    matchesHost(hostname) {
      return hostname === "qianwen.com" || hostname.endsWith(".qianwen.com") || hostname === "tongyi.aliyun.com";
    },
    findComposer() {
      return queryFirstVisible([
        'textarea[placeholder*="\u5343\u95EE"]',
        'textarea[placeholder*="\u901A\u4E49"]',
        'textarea[placeholder*="\u63D0\u95EE"]',
        'div[contenteditable="true"][role="textbox"]',
        "textarea",
        'div[contenteditable="true"]'
      ]);
    },
    async clickNewChat() {
      const btn = findButtonBySelectorsOrText(
        ['button[data-testid="new-chat"]', '[class*="newChat"]'],
        ["\u65B0\u5BF9\u8BDD", "\u65B0\u5EFA\u5BF9\u8BDD", "New Chat"]
      );
      if (!btn) return false;
      btn.click();
      await waitMs(450);
      return true;
    },
    async injectAndSubmit(prompt) {
      const composer = this.findComposer();
      if (!composer) {
        throw new Error("\u672A\u627E\u5230\u5343\u95EE\u8F93\u5165\u6846\uFF0C\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55\u5E76\u505C\u7559\u5728\u5343\u95EE\u7F51\u9875");
      }
      await fillComposerElement(composer, prompt);
      await triggerSubmit(composer, [
        'button[aria-label*="\u53D1\u9001"]',
        '[data-testid*="send" i]',
        'div[class*="operateBtn"] button',
        'div[class*="sendBtn"]',
        'span[class*="sendBtn"]',
        'button[type="submit"]'
      ]);
    }
  };

  // src/adapters/yuanbao.ts
  var yuanbaoAdapter = {
    provider: "yuanbao",
    name: "\u817E\u8BAF\u5143\u5B9D",
    defaultUrl: "https://yuanbao.tencent.com/",
    supportsStreaming: false,
    matchesHost(hostname) {
      return hostname === "yuanbao.tencent.com" || hostname.endsWith(".yuanbao.tencent.com");
    },
    findComposer() {
      return queryFirstVisible([
        'div.ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea[placeholder*="\u5143\u5B9D"]',
        'div[contenteditable="true"]',
        "textarea"
      ]);
    },
    async clickNewChat() {
      const btn = findButtonBySelectorsOrText(
        ['button[data-testid="new-chat"]', '[class*="new-chat"]'],
        ["\u65B0\u5BF9\u8BDD", "\u65B0\u5EFA\u5BF9\u8BDD"]
      );
      if (!btn) return false;
      btn.click();
      await waitMs(450);
      return true;
    },
    async injectAndSubmit(prompt) {
      const composer = this.findComposer();
      if (!composer) {
        throw new Error("\u672A\u627E\u5230\u817E\u8BAF\u5143\u5B9D\u8F93\u5165\u6846\uFF0C\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55\u5E76\u5728\u5BF9\u8BDD\u9875");
      }
      await fillComposerElement(composer, prompt);
      await triggerSubmit(composer, [
        "a#yuanbao-send-btn",
        'button[data-testid="send-button"]',
        'button[aria-label*="\u53D1\u9001"]',
        'button[type="submit"]'
      ]);
    }
  };

  // src/adapters/index.ts
  var SITE_ADAPTERS = [
    deepseekAdapter,
    doubaoAdapter,
    qianwenAdapter,
    yuanbaoAdapter
  ];
  function findAdapterForUrl(rawUrl) {
    if (!rawUrl) return null;
    try {
      const { hostname } = new URL(rawUrl);
      return SITE_ADAPTERS.find((adapter) => adapter.matchesHost(hostname)) ?? null;
    } catch {
      return null;
    }
  }

  // src/content/isolated-bridge.ts
  var ISOLATED_FLAG = "__FENGHE_ISOLATED_LOADED__";
  var EVT_MAIN_TO_ISOLATED = "__fenghe_main_stream__";
  var EVT_ISOLATED_TO_MAIN = "__fenghe_set_request_id__";
  var EVT_YUANBAO_CHAT_DONE = "__fenghe_yuanbao_chat_done__";
  if (!window[ISOLATED_FLAG]) {
    let forwardToBackground = function(payload) {
      void chrome.runtime.sendMessage({
        type: "MAIN_STREAM_EVENT",
        payload
      }).catch(() => {
      });
    };
    forwardToBackground2 = forwardToBackground;
    window[ISOLATED_FLAG] = true;
    const adapter = findAdapterForUrl(window.location.href);
    document.addEventListener(
      EVT_MAIN_TO_ISOLATED,
      (event) => {
        const detail = event.detail;
        if (typeof detail !== "string") return;
        try {
          const payload = JSON.parse(detail);
          if (!payload.type) return;
          forwardToBackground(payload);
        } catch {
        }
      },
      true
    );
    document.addEventListener(
      EVT_YUANBAO_CHAT_DONE,
      (event) => {
        if (adapter?.provider !== "yuanbao") return;
        const detail = event.detail;
        let requestId = `yb-fallback-${Date.now()}`;
        try {
          const parsed = JSON.parse(detail);
          if (parsed.requestId) requestId = parsed.requestId;
        } catch {
        }
        const fallbackJson = extractYuanbaoDomFallback();
        if (!fallbackJson) return;
        forwardToBackground({
          type: "stream_start",
          provider: "yuanbao",
          requestId,
          url: window.location.href
        });
        forwardToBackground({
          type: "stream_raw_chunk",
          provider: "yuanbao",
          requestId,
          rawChunk: fallbackJson,
          isSnapshotJson: true
        });
        forwardToBackground({
          type: "stream_done",
          provider: "yuanbao",
          requestId
        });
      },
      true
    );
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === "PING_TAB") {
        const ready = Boolean(adapter?.findComposer());
        sendResponse({ ok: true, ready, provider: adapter?.provider ?? null });
        return false;
      }
      if (message.type === "PROBE_LOGIN") {
        const composer = Boolean(adapter?.findComposer?.());
        // 登录态粗判：有输入框即视为已登录（未登录页通常无 composer 且有登录引导）
        sendResponse({ ok: true, loggedIn: composer, provider: adapter?.provider ?? null });
        return false;
      }
      if (message.type === "DISPATCH_PROMPT") {
        void (async () => {
          try {
            if (!adapter) {
              throw new Error(`\u5F53\u524D\u9875\u9762\u672A\u5339\u914D\u4EFB\u4F55\u53D7\u652F\u6301\u7684 AI \u5E73\u53F0\u9002\u914D\u5668: ${window.location.hostname}`);
            }
            const minJitter = typeof message.jitterMinMs === "number" && Number.isFinite(message.jitterMinMs) ? Math.max(0, Math.round(message.jitterMinMs)) : 300;
            const maxJitter = typeof message.jitterMaxMs === "number" && Number.isFinite(message.jitterMaxMs) ? Math.max(minJitter, Math.round(message.jitterMaxMs)) : Math.max(minJitter, 800);
            const jitterDelayMs = minJitter + Math.floor(Math.random() * (maxJitter - minJitter + 1));
            if (jitterDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, jitterDelayMs));
            }
            if (message.newChat) {
              await adapter.clickNewChat();
              // 拟人：新对话后像人在"看页面"，随机停留 1~4 秒并轻微滚动
              await humanPause(1000, 4000);
              humanScroll();
              await humanPause(300, 900);
            }
            // 等待页面就绪：上一轮还在生成时输入框被禁用，直接注入会被吞掉。
            // 检测：输入框可见可交互，且页面无"停止生成"类按钮；最长等 90s。
            for (let wait = 0; wait < 90; wait++) {
              const composerReady = Boolean(adapter.findComposer());
              const stopBtn = document.querySelector(
                '[class*="stop" i]:not([class*="stop-watch" i]), button[aria-label*="停止" i], button[aria-label*="Stop" i]'
              );
              const stopVisible = stopBtn && stopBtn.offsetParent !== null && !isDisabledControl(stopBtn);
              if (composerReady && !stopVisible) break;
              await new Promise((r) => setTimeout(r, 1000));
            }
            document.dispatchEvent(
              new CustomEvent(EVT_ISOLATED_TO_MAIN, {
                detail: JSON.stringify({
                  requestId: message.requestId,
                  provider: adapter.provider
                })
              })
            );
            // 拟人：输入前最后停顿（0.5~1.8s）
            await humanPause(500, 1800);
            await adapter.injectAndSubmit(message.prompt ?? "");
            sendResponse({ ok: true, provider: adapter.provider });
          } catch (err) {
            sendResponse({
              ok: false,
              provider: adapter?.provider,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        })();
        return true;
      }
      return false;
    });
  }
  var forwardToBackground2;

  // 拟人行为：随机停顿 + 轻微滚动（降低自动化行为特征）
  function humanPause(minMs, maxMs) {
    const ms = minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs + 1));
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function humanScroll() {
    try {
      const steps = 1 + Math.floor(Math.random() * 3);
      let done = 0;
      const tick = () => {
        if (done >= steps) return;
        window.scrollBy({ top: 40 + Math.floor(Math.random() * 120), behavior: "smooth" });
        done += 1;
        setTimeout(tick, 200 + Math.floor(Math.random() * 300));
      };
      tick();
    } catch (_) { /* 无关紧要 */ }
  }

  function queryFirstByPriority(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }
  function domChildrenToMarkdown(node) {
    let out = "";
    node.childNodes.forEach((child) => {
      out += domNodeToMarkdown(child);
    });
    return out;
  }
  function tableElementToMarkdown(table) {
    const rows = [];
    table.querySelectorAll("tr").forEach((tr) => {
      const cells = [];
      tr.querySelectorAll("th, td").forEach((cell) => {
        cells.push(domChildrenToMarkdown(cell).replace(/\s*\n+\s*/g, " ").replace(/\|/g, "\\|").trim());
      });
      if (cells.length > 0) rows.push(cells);
    });
    if (rows.length === 0) return "";
    const colCount = Math.max(...rows.map((r) => r.length));
    const normalizeRow = (r) => `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? "").join(" | ")} |`;
    const lines = [
      normalizeRow(rows[0]),
      `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`,
      ...rows.slice(1).map(normalizeRow)
    ];
    return `

${lines.join("\n")}

`;
  }
  function domNodeToMarkdown(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node;
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === "string" ? el.className : "";
    if (tag === "button" || tag === "svg" || tag === "style" || tag === "script" || tag === "sup" || tag === "cite" || /think|reason|citation|source|search-guid|bubble|toolcall|footer|action|copy|toolbar|mark-underline|ref|footnote/i.test(cls) || /mark.?underline|citation|footnote/i.test(el.getAttribute("data-type") || "") || el.getAttribute("data-mark") != null) {
      return "";
    }
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n\n---\n\n";
    if (/^h[1-6]$/.test(tag)) {
      const level = "#".repeat(Number(tag[1]));
      const inner = domChildrenToMarkdown(el).trim();
      return inner ? `

${level} ${inner}

` : "";
    }
    if (tag === "strong" || tag === "b") {
      const inner = domChildrenToMarkdown(el).trim();
      return inner ? `**${inner}**` : "";
    }
    if (tag === "em" || tag === "i") {
      const inner = domChildrenToMarkdown(el).trim();
      return inner ? `*${inner}*` : "";
    }
    if (tag === "pre") {
      const code = (el.textContent ?? "").trim();
      return code ? `

\`\`\`
${code}
\`\`\`

` : "";
    }
    if (tag === "code") {
      const code = (el.textContent ?? "").trim();
      return code ? `\`${code}\`` : "";
    }
    if (tag === "blockquote") {
      const inner = domChildrenToMarkdown(el).trim();
      if (!inner) return "";
      return `

${inner.split("\n").map((line) => `> ${line}`).join("\n")}

`;
    }
    if (tag === "ul" || tag === "ol") {
      const items = [];
      Array.from(el.children).forEach((li, idx) => {
        if (li.tagName.toLowerCase() !== "li") return;
        const text = domChildrenToMarkdown(li).trim().replace(/\n+/g, "\n  ");
        if (text) items.push(tag === "ol" ? `${idx + 1}. ${text}` : `- ${text}`);
      });
      return items.length > 0 ? `

${items.join("\n")}

` : "";
    }
    if (tag === "table") {
      return tableElementToMarkdown(el);
    }
    if (tag === "a") {
      const href = el.getAttribute("href") ?? "";
      const text = domChildrenToMarkdown(el).trim();
      if (!text) return "";
      return href && /^https?:\/\//i.test(href) ? `[${text}](${href})` : text;
    }
    if (tag === "p" || tag === "div") {
      const inner = domChildrenToMarkdown(el).trim();
      return inner ? `

${inner}

` : "";
    }
    return domChildrenToMarkdown(el);
  }
  function extractYuanbaoDomFallback() {
    const aiTurnSelectors = [
      '[class*="agent-chat__list__item--ai"]',
      '[data-speaker="ai"]',
      '[class*="chat-message-ai"]',
      '[class*="markdown"]'
    ];
    let latestNode = null;
    for (const sel of aiTurnSelectors) {
      const list = document.querySelectorAll(sel);
      if (list.length > 0) {
        latestNode = list[list.length - 1];
        break;
      }
    }
    if (!latestNode) return null;
    const thinkEl = queryFirstByPriority(latestNode, [
      '[class*="think" i] [class*="markdown" i]',
      '[class*="think" i] [class*="content" i]',
      '[class*="reason" i]',
      '[class*="think" i]'
    ]);
    const thinkText = thinkEl?.textContent?.trim() ?? "";
    const markdownEls = Array.from(
      latestNode.querySelectorAll('[class*="hyc-component-text"] [class*="markdown" i], [class*="markdown" i]')
    ).filter((el) => !el.closest('[class*="think" i], [class*="reason" i]'));
    const bodyEl = markdownEls[markdownEls.length - 1] ?? queryFirstByPriority(latestNode, ['[class*="speech" i]', '[class*="content" i]']) ?? latestNode;
    const answerText = domChildrenToMarkdown(bodyEl).replace(/\n{3,}/g, "\n\n").trim();
    if (!answerText) return null;
    return JSON.stringify({
      convs: [
        {
          speaker: "ai",
          speechesV2: [
            {
              chatModelId: "yuanbao-web",
              content: [
                ...thinkText ? [
                  {
                    type: "deepSearchAgent",
                    contents: [{ cmpid: "1", type: "think", text: thinkText }]
                  }
                ] : [],
                {
                  type: "text",
                  msg: answerText
                }
              ]
            }
          ]
        }
      ]
    });
  }
})();
