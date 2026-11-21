"use strict";
(() => {
  // ../../packages/shared/src/types.ts
  var DEFAULT_RATE_LIMIT_CONFIG = {
    minIntervalMs: 4e3,
    maxRpm: 12,
    jitterMinMs: 300,
    jitterMaxMs: 800
  };
  var KNOWN_PROVIDERS = {
    deepseek: {
      id: "deepseek",
      name: "DeepSeek",
      url: "https://chat.deepseek.com/",
      supportsStreaming: true,
      accentColor: "#4D6BFE"
    },
    doubao: {
      id: "doubao",
      name: "\u8C46\u5305",
      url: "https://www.doubao.com/chat/",
      supportsStreaming: true,
      accentColor: "#0066FF"
    },
    yuanbao: {
      id: "yuanbao",
      name: "\u817E\u8BAF\u5143\u5B9D",
      url: "https://yuanbao.tencent.com/",
      supportsStreaming: false,
      accentColor: "#00A870"
    },
    qianwen: {
      id: "qianwen",
      name: "\u5343\u95EE",
      url: "https://www.qianwen.com/",
      supportsStreaming: true,
      accentColor: "#635BFF"
    }
  };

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
  function fillComposerElement(composer, text) {
    composer.focus();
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
      fillComposerElement(composer, prompt);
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
      fillComposerElement(composer, prompt);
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
      fillComposerElement(composer, prompt);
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
      fillComposerElement(composer, prompt);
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
  function getAdapterByProvider(provider) {
    return SITE_ADAPTERS.find((adapter) => adapter.provider === provider) ?? null;
  }

  // src/background/service-worker.ts
  var WS_URL = "ws://127.0.0.1:19836";
  var AUTH_TOKEN = "";
  (async () => {
    try {
      const r = await fetch(chrome.runtime.getURL("token.json"), { cache: "no-store" });
      const j = await r.json();
      AUTH_TOKEN = j.token || "";
    } catch {
      /* token 文件缺失：旧版桌面端，无鉴权 */
    }
    if (AUTH_TOKEN) WS_URL = WS_URL + "?token=" + encodeURIComponent(AUTH_TOKEN);
  })();
  var KEEPALIVE_ALARM = "fenghe-ws-keepalive";
  var RATE_LIMIT_STORAGE_KEY = "fenghe_rate_limit_config";
  var SLIDING_WINDOW_MS = 6e4;
  var EXT_VERSION = chrome.runtime.getManifest().version;
  var socket = null;
  var reconnectAttempt = 0;
  var reconnectTimer = null;
  var pendingWsQueue = [];
  var rateLimitConfig = { ...DEFAULT_RATE_LIMIT_CONFIG };
  var configVersion = 0;
  var configLoaded = false;
  var configLoadPromise = null;
  var providerLimiters = /* @__PURE__ */ new Map();
  function sanitizeRateLimitConfig(raw) {
    const minIntervalMs = typeof raw?.minIntervalMs === "number" && Number.isFinite(raw.minIntervalMs) ? Math.max(0, Math.round(raw.minIntervalMs)) : DEFAULT_RATE_LIMIT_CONFIG.minIntervalMs;
    const maxRpm = typeof raw?.maxRpm === "number" && Number.isFinite(raw.maxRpm) ? Math.max(1, Math.round(raw.maxRpm)) : DEFAULT_RATE_LIMIT_CONFIG.maxRpm;
    const jitterMinMs = typeof raw?.jitterMinMs === "number" && Number.isFinite(raw.jitterMinMs) ? Math.max(0, Math.round(raw.jitterMinMs)) : DEFAULT_RATE_LIMIT_CONFIG.jitterMinMs;
    const rawJitterMax = typeof raw?.jitterMaxMs === "number" && Number.isFinite(raw.jitterMaxMs) ? Math.round(raw.jitterMaxMs) : DEFAULT_RATE_LIMIT_CONFIG.jitterMaxMs;
    const jitterMaxMs = Math.max(jitterMinMs, rawJitterMax);
    return { minIntervalMs, maxRpm, jitterMinMs, jitterMaxMs };
  }
  async function ensureRateLimitConfigLoaded() {
    if (configLoaded) return;
    if (!configLoadPromise) {
      const startVersion = configVersion;
      configLoadPromise = (async () => {
        try {
          const stored = await chrome.storage.local.get(RATE_LIMIT_STORAGE_KEY);
          if (configVersion === startVersion && stored?.[RATE_LIMIT_STORAGE_KEY]) {
            rateLimitConfig = sanitizeRateLimitConfig(
              stored[RATE_LIMIT_STORAGE_KEY]
            );
          }
        } catch (err) {
          console.warn("[\u98CE\u5408\u667A\u80FD\u4F53 Web \u4E2D\u7EE7] \u8BFB\u53D6\u9650\u6D41\u914D\u7F6E\u5931\u8D25:", err);
        } finally {
          configLoaded = true;
        }
      })();
    }
    await configLoadPromise;
  }
  async function updateRateLimitConfig(raw) {
    configVersion += 1;
    configLoaded = true;
    rateLimitConfig = sanitizeRateLimitConfig(raw);
    try {
      await chrome.storage.local.set({ [RATE_LIMIT_STORAGE_KEY]: rateLimitConfig });
    } catch (err) {
      console.warn("[\u98CE\u5408\u667A\u80FD\u4F53 Web \u4E2D\u7EE7] \u6301\u4E45\u5316\u9650\u6D41\u914D\u7F6E\u5931\u8D25:", err);
    }
  }
  function getLimiter(provider) {
    let state = providerLimiters.get(provider);
    if (!state) {
      state = {
        queueTail: Promise.resolve(),
        pendingCount: 0,
        recentTimestamps: [],
        lastDispatchedAt: 0,
        waitingUntil: 0
      };
      providerLimiters.set(provider, state);
    }
    return state;
  }
  function pruneRecentTimestamps(state, now) {
    const cutoff = now - SLIDING_WINDOW_MS;
    while (state.recentTimestamps.length > 0 && state.recentTimestamps[0] <= cutoff) {
      state.recentTimestamps.shift();
    }
  }
  function computeNextAllowedAt(state, now) {
    pruneRecentTimestamps(state, now);
    let readyAt = now;
    if (state.lastDispatchedAt > 0 && rateLimitConfig.minIntervalMs > 0) {
      readyAt = Math.max(readyAt, state.lastDispatchedAt + rateLimitConfig.minIntervalMs);
    }
    if (state.recentTimestamps.length >= rateLimitConfig.maxRpm) {
      const oldestRelevant = state.recentTimestamps[state.recentTimestamps.length - rateLimitConfig.maxRpm];
      if (oldestRelevant !== void 0) {
        readyAt = Math.max(readyAt, oldestRelevant + SLIDING_WINDOW_MS);
      }
    }
    return readyAt;
  }
  function buildRateLimitStatusesSnapshot() {
    const now = Date.now();
    const providers = /* @__PURE__ */ new Set([...Object.keys(KNOWN_PROVIDERS), ...providerLimiters.keys()]);
    const result = {};
    for (const provider of providers) {
      const state = providerLimiters.get(provider);
      if (!state) {
        result[provider] = {
          provider,
          queueLength: 0,
          cooldownMs: 0,
          recentCount: 0,
          maxRpm: rateLimitConfig.maxRpm,
          lastDispatchedAt: null
        };
        continue;
      }
      const nextAllowedAt = Math.max(computeNextAllowedAt(state, now), state.waitingUntil);
      result[provider] = {
        provider,
        queueLength: state.pendingCount,
        cooldownMs: Math.max(0, nextAllowedAt - now),
        recentCount: state.recentTimestamps.length,
        maxRpm: rateLimitConfig.maxRpm,
        lastDispatchedAt: state.lastDispatchedAt > 0 ? state.lastDispatchedAt : null
      };
    }
    return result;
  }
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  async function enqueueProviderDispatch(provider, requestId, resolveTab, dispatchToTab) {
    const limiter = getLimiter(provider);
    limiter.pendingCount += 1;
    const currentRun = limiter.queueTail.then(async () => {
      try {
        await ensureRateLimitConfigLoaded();
        let matchedTab = await resolveTab();
        if (!matchedTab) {
          sendWs({
            type: "stream_error",
            requestId,
            provider,
            error: `\u672A\u5728 Chrome \u4E2D\u627E\u5230\u5DF2\u6253\u5F00\u7684 ${provider} \u6807\u7B7E\u9875`
          });
          return;
        }
        let waited = false;
        let notifiedWait = false;
        while (true) {
          const now = Date.now();
          const readyAt = computeNextAllowedAt(limiter, now);
          const waitMs2 = Math.max(0, readyAt - now);
          if (waitMs2 <= 0) break;
          waited = true;
          limiter.waitingUntil = readyAt;
          if (!notifiedWait || waitMs2 > 50) {
            notifiedWait = true;
            sendWs(
              {
                type: "rate_limit_wait",
                requestId,
                provider,
                waitMs: waitMs2
              },
              true
            );
          }
          await sleep(waitMs2);
          limiter.waitingUntil = 0;
        }
        if (waited) {
          matchedTab = await resolveTab();
          if (!matchedTab) {
            sendWs({
              type: "stream_error",
              requestId,
              provider,
              error: `\u9650\u6D41\u6392\u961F\u7B49\u5F85\u671F\u95F4\uFF0CChrome \u4E2D\u7684 ${provider} \u6807\u7B7E\u9875\u5DF2\u5173\u95ED\u6216\u4E0D\u53EF\u7528`
            });
            return;
          }
        }
        try {
          await dispatchToTab(matchedTab);
        } finally {
          const dispatchedAt = Date.now();
          limiter.lastDispatchedAt = dispatchedAt;
          limiter.recentTimestamps.push(dispatchedAt);
          pruneRecentTimestamps(limiter, dispatchedAt);
        }
      } finally {
        limiter.waitingUntil = 0;
        limiter.pendingCount = Math.max(0, limiter.pendingCount - 1);
      }
    });
    limiter.queueTail = currentRun.catch(() => {
    });
    await currentRun;
  }
  function isWsConnected() {
    return socket !== null && socket.readyState === WebSocket.OPEN;
  }
  function sendWs(message, queueIfDisconnected = false) {
    if (!isWsConnected() || !socket) {
      if (queueIfDisconnected && pendingWsQueue.length < 2e3) {
        pendingWsQueue.push(message);
        connectWebSocket();
      }
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }
  var reloadedPreExistingTabs = /* @__PURE__ */ new Set();
  async function ensureTabScriptsInjected(tabId) {
    try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: "PING_TAB" });
      if (ping?.ok) {
        return Boolean(ping.ready);
      }
    } catch {
      if (!reloadedPreExistingTabs.has(tabId)) {
        reloadedPreExistingTabs.add(tabId);
        try {
          await chrome.tabs.reload(tabId);
          return false;
        } catch {
        }
      }
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["main-world.js"],
        world: "MAIN"
      });
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["isolated-bridge.js"],
        world: "ISOLATED"
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const rePing = await chrome.tabs.sendMessage(tabId, { type: "PING_TAB" });
      return Boolean(rePing?.ready);
    } catch (err) {
      console.warn(`[\u98CE\u5408\u667A\u80FD\u4F53 Web \u4E2D\u7EE7] Failed to inject scripts into tab ${tabId}:`, err);
      return false;
    }
  }
  async function detectLoginState(tabId) {
    // 轻量登录态探测：页面内存在聊天输入框（textarea/contenteditable）视为已登录
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: "PROBE_LOGIN" });
      if (res && typeof res.loggedIn === "boolean") return res.loggedIn;
    } catch (err) {
      /* 脚本未注入 */
    }
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const composer = document.querySelector("textarea, [contenteditable=true]");
          const loginBtn = document.querySelector("[class*=login], [class*=sign-in], [data-testid*=login]");
          return Boolean(composer) && !Boolean(loginBtn && document.querySelectorAll("textarea, [contenteditable=true]").length === 0);
        }
      });
      return res ? Boolean(res.result) : null;
    } catch (err) {
      return null;
    }
  }
  async function collectSupportedTabs() {
    const chromeTabs = await chrome.tabs.query({});
    const result = [];
    for (const tab of chromeTabs) {
      if (typeof tab.id !== "number" || !tab.url) continue;
      const adapter = findAdapterForUrl(tab.url);
      if (!adapter) continue;
      const ready = await ensureTabScriptsInjected(tab.id);
      const loggedIn = await detectLoginState(tab.id);
      result.push({
        tabId: tab.id,
        provider: adapter.provider,
        title: tab.title || adapter.name,
        url: tab.url,
        active: Boolean(tab.active),
        ready,
        loggedIn,
        supportsStreaming: adapter.supportsStreaming
      });
    }
    return result;
  }
  async function broadcastTabsSnapshot() {
    if (!isWsConnected()) return;
    const tabs = await collectSupportedTabs();
    sendWs({ type: "tabs_updated", tabs });
  }
  let heartbeatTimer = null;
  function startHeartbeat() {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = setInterval(async () => {
      if (!isWsConnected()) return;
      try {
        const tabs = await collectSupportedTabs();
        sendWs({ type: "ping", tabs });
      } catch (err) {
        /* 忽略 */
      }
    }, 30000);
  }
  function stopHeartbeat() {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }
  function scheduleReconnect() {
    if (reconnectTimer !== null) return;
    const delayMs = Math.min(1e3 * Math.pow(1.6, reconnectAttempt), 15e3);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWebSocket();
    }, delayMs);
  }
  function connectWebSocket() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    try {
      const ws = new WebSocket(WS_URL);
      socket = ws;
      ws.addEventListener("open", async () => {
        reconnectAttempt = 0;
        startHeartbeat();
        const tabs = await collectSupportedTabs();
        sendWs({
          type: "hello",
          extensionVersion: EXT_VERSION,
          token: AUTH_TOKEN,
          tabs
        });
        while (pendingWsQueue.length > 0 && isWsConnected()) {
          const queued = pendingWsQueue.shift();
          if (queued) sendWs(queued);
        }
      });
      ws.addEventListener("message", async (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          await handleDesktopMessage(msg);
        } catch (err) {
          console.warn("[\u98CE\u5408\u667A\u80FD\u4F53 Web \u4E2D\u7EE7] Failed to parse desktop WS message:", err);
        }
      });
      ws.addEventListener("close", () => {
        if (socket === ws) socket = null;
        stopHeartbeat();
        scheduleReconnect();
      });
      ws.addEventListener("error", () => {
        if (socket === ws) {
          try {
            ws.close();
          } catch {
          }
          socket = null;
        }
        scheduleReconnect();
      });
    } catch {
      scheduleReconnect();
    }
  }
  async function handleDesktopMessage(msg) {
    if (msg.type === "get_tabs") {
      await broadcastTabsSnapshot();
      return;
    }
    if (msg.type === "pong") {
      return;
    }
    if (msg.type === "update_rate_limit") {
      await updateRateLimitConfig(msg.config);
      return;
    }
    if (msg.type === "open_tabs") {
      for (const provider of msg.providers) {
        await ensureProviderTab(provider);
      }
      await broadcastTabsSnapshot();
      return;
    }
    if (msg.type === "dispatch_prompt") {
      await Promise.all(
        msg.targets.map(
          (target) => enqueueProviderDispatch(
            target.provider,
            msg.requestId,
            async () => {
              const tabs = await collectSupportedTabs();
              return (target.tabId ? tabs.find((t) => t.tabId === target.tabId) : void 0) ?? tabs.find((t) => t.provider === target.provider);
            },
            async (matchedTab) => {
              try {
                const response = await chrome.tabs.sendMessage(matchedTab.tabId, {
                  type: "DISPATCH_PROMPT",
                  requestId: msg.requestId,
                  prompt: msg.prompt,
                  newChat: msg.newChat,
                  jitterMinMs: rateLimitConfig.jitterMinMs,
                  jitterMaxMs: rateLimitConfig.jitterMaxMs
                });
                if (!response?.ok) {
                  sendWs({
                    type: "stream_error",
                    requestId: msg.requestId,
                    provider: target.provider,
                    error: response?.error || "\u5411\u9875\u9762\u6CE8\u5165\u63D0\u793A\u8BCD\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u5BF9\u5E94\u7F51\u9875\u540E\u91CD\u8BD5"
                  });
                }
              } catch (err) {
                sendWs({
                  type: "stream_error",
                  requestId: msg.requestId,
                  provider: target.provider,
                  error: err instanceof Error ? `\u6807\u7B7E\u9875\u901A\u4FE1\u5931\u8D25 (${err.message})\uFF0C\u8BF7\u5237\u65B0\u9875\u9762` : "\u6807\u7B7E\u9875\u901A\u4FE1\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u9875\u9762"
                });
              }
            }
          )
        )
      );
    }
  }
  async function ensureProviderTab(provider) {
    const tabs = await collectSupportedTabs();
    const existing = tabs.find((t) => t.provider === provider);
    if (existing) {
      await chrome.tabs.update(existing.tabId, { active: true });
      return;
    }
    const adapter = getAdapterByProvider(provider);
    if (adapter) {
      await chrome.tabs.create({ url: adapter.defaultUrl, active: false });
    }
  }
  var debugSampleCount = /* @__PURE__ */ new Map();
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "MAIN_STREAM_EVENT" && message.payload) {
      const tabId = sender.tab?.id ?? -1;
      const p = message.payload;
      if (!isWsConnected()) connectWebSocket();
      if (p.type === "stream_start") {
        sendWs(
          {
            type: "stream_start",
            requestId: p.requestId,
            provider: p.provider,
            tabId,
            url: p.url ?? ""
          },
          true
        );
      } else if (p.type === "stream_raw_chunk") {
        (() => {
          const key = p.requestId + ":" + p.provider;
          const n = debugSampleCount.get(key) ?? 0;
          debugSampleCount.set(key, n + 1);
          if (debugSampleCount.size > 64) debugSampleCount.clear();
          const shouldSample = n < 2;
          if (shouldSample && (p.rawChunk ?? "").length > 0) {
            sendWs(
              {
                type: "stream_debug",
                requestId: p.requestId,
                provider: p.provider,
                sample: "[#" + n + "] " + (p.rawChunk ?? "").slice(0, 1600)
              },
              true
            );
          }
        })();
        sendWs(
          {
            type: "stream_raw_chunk",
            requestId: p.requestId,
            provider: p.provider,
            rawChunk: p.rawChunk ?? "",
            isSnapshotJson: Boolean(p.isSnapshotJson)
          },
          true
        );
      } else if (p.type === "stream_done") {
        sendWs(
          {
            type: "stream_done",
            requestId: p.requestId,
            provider: p.provider
          },
          true
        );
      } else if (p.type === "stream_error") {
        sendWs(
          {
            type: "stream_error",
            requestId: p.requestId,
            provider: p.provider,
            error: p.error ?? "Unknown stream error"
          },
          true
        );
      }
      return false;
    }
    if (message?.type === "POPUP_GET_STATUS") {
      void (async () => {
        await ensureRateLimitConfigLoaded();
        const tabs = await collectSupportedTabs();
        const status = {
          connected: isWsConnected(),
          tabs,
          wsUrl: WS_URL,
          rateLimitConfig: { ...rateLimitConfig },
          rateLimitStatuses: buildRateLimitStatusesSnapshot()
        };
        sendResponse(status);
      })();
      return true;
    }
    if (message?.type === "POPUP_RECONNECT") {
      reconnectAttempt = 0;
      connectWebSocket();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "POPUP_OPEN_PROVIDER" && message.provider) {
      void ensureProviderTab(message.provider).then(() => broadcastTabsSnapshot());
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    if (changeInfo.status === "complete" || changeInfo.url) {
      void broadcastTabsSnapshot();
    }
  });
  chrome.tabs.onRemoved.addListener(() => {
    void broadcastTabsSnapshot();
  });
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== KEEPALIVE_ALARM) return;
    if (!isWsConnected()) {
      connectWebSocket();
    } else {
      sendWs({ type: "ping", ts: Date.now() });
    }
  });
  chrome.runtime.onInstalled.addListener(() => {
    void ensureRateLimitConfigLoaded();
    void collectSupportedTabs();
    connectWebSocket();
  });
  chrome.runtime.onStartup.addListener(() => {
    void ensureRateLimitConfigLoaded();
    connectWebSocket();
  });
  void ensureRateLimitConfigLoaded();
  connectWebSocket();
})();
