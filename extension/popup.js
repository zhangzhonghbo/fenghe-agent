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

  // src/popup/popup.ts
  var PROVIDERS = ["deepseek", "doubao", "yuanbao", "qianwen"];
  function formatRateStatus(rate, maxRpmFallback = 12) {
    if (!rate) {
      return {
        text: `\u9650\u6D41\u961F\u5217: \u7A7A\u95F2 \xB7 \u8FD11\u5206\u949F 0/${maxRpmFallback}`,
        className: "row-rate idle"
      };
    }
    const parts = [];
    if (rate.queueLength > 0) {
      parts.push(`\u6392\u961F ${rate.queueLength}`);
    }
    if (rate.cooldownMs > 0) {
      parts.push(`\u51B7\u5374 ${(rate.cooldownMs / 1e3).toFixed(1)}s`);
    }
    if (parts.length === 0) {
      parts.push("\u7A7A\u95F2");
    }
    parts.push(`\u8FD11\u5206\u949F ${rate.recentCount}/${rate.maxRpm}`);
    const isBusy = rate.queueLength > 0 || rate.cooldownMs > 0;
    return {
      text: `\u9650\u6D41\u961F\u5217: ${parts.join(" \xB7 ")}`,
      className: isBusy ? "row-rate cooldown" : "row-rate idle"
    };
  }
  function renderStatus(res) {
    const badge = document.getElementById("ws-badge");
    const summary = document.getElementById("rate-limit-summary");
    const list = document.getElementById("provider-list");
    if (!badge || !list) return;
    badge.textContent = res.connected ? "\u5DF2\u8FDE\u63A5\u684C\u9762\u7AEF" : "\u672A\u8FDE\u63A5\u684C\u9762\u7AEF";
    badge.className = `badge ${res.connected ? "on" : "off"}`;
    const cfg = res.rateLimitConfig ?? DEFAULT_RATE_LIMIT_CONFIG;
    if (summary) {
      const intervalSec = (cfg.minIntervalMs / 1e3).toFixed(1).replace(/\.0$/, "");
      summary.textContent = `\u9632\u5C01\u4FDD\u62A4: \u5355\u5E73\u53F0\u6700\u5C0F\u95F4\u9694 ${intervalSec}s \xB7 \u6ED1\u7A97\u4E0A\u9650 ${cfg.maxRpm} \u6B21/\u5206 \xB7 \u62DF\u4EBA\u6296\u52A8 ${cfg.jitterMinMs}~${cfg.jitterMaxMs}ms`;
    }
    list.innerHTML = "";
    for (const providerId of PROVIDERS) {
      const meta = KNOWN_PROVIDERS[providerId];
      const matched = res.tabs.find((t) => t.provider === providerId);
      const rate = res.rateLimitStatuses?.[providerId];
      const row = document.createElement("div");
      row.className = "row";
      const left = document.createElement("div");
      left.className = "row-info";
      const nameEl = document.createElement("div");
      nameEl.className = "row-name";
      nameEl.textContent = meta?.name ?? providerId;
      const statusEl = document.createElement("div");
      statusEl.className = "row-meta";
      statusEl.textContent = matched ? matched.ready ? "\u6807\u7B7E\u9875\u5DF2\u5C31\u7EEA" : "\u5DF2\u6253\u5F00 (\u52A0\u8F7D/\u5F85\u767B\u5F55)" : "\u672A\u6253\u5F00\u6807\u7B7E\u9875";
      const rateInfo = formatRateStatus(rate, cfg.maxRpm);
      const rateEl = document.createElement("div");
      rateEl.className = rateInfo.className;
      rateEl.textContent = rateInfo.text;
      left.append(nameEl, statusEl, rateEl);
      const actionBtn = document.createElement("button");
      actionBtn.textContent = matched ? "\u5207\u6362" : "\u6253\u5F00";
      actionBtn.addEventListener("click", () => {
        chrome.runtime.sendMessage({ type: "POPUP_OPEN_PROVIDER", provider: providerId }, () => {
          setTimeout(refresh, 400);
        });
      });
      row.append(left, actionBtn);
      list.append(row);
    }
  }
  var refreshInFlight = false;
  function refresh() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    chrome.runtime.sendMessage({ type: "POPUP_GET_STATUS" }, (res) => {
      refreshInFlight = false;
      if (chrome.runtime.lastError) return;
      if (res) renderStatus(res);
    });
  }
  document.getElementById("reconnect-btn")?.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "POPUP_RECONNECT" }, () => {
      setTimeout(refresh, 500);
    });
  });
  refresh();
  setInterval(refresh, 500);
})();
