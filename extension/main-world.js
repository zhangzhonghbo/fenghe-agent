"use strict";
(() => {
  // src/main-world/fetch-hook.ts
  (() => {
    const FLAG = "__FENGHE_FETCH_HOOKED__";
    if (window[FLAG]) return;
    window[FLAG] = true;
    const EVT_MAIN_TO_ISOLATED = "__fenghe_main_stream__";
    const EVT_ISOLATED_TO_MAIN = "__fenghe_set_request_id__";
    const EVT_YUANBAO_CHAT_DONE = "__fenghe_yuanbao_chat_done__";
    const RULES = [
      {
        provider: "deepseek",
        mode: "sse",
        match: (url, method) => method === "POST" && url.includes("/api/v0/chat/completion")
      },
      {
        provider: "doubao",
        mode: "sse",
        match: (url, method) => method === "POST" && url.includes("/chat/completion")
      },
      {
        provider: "qianwen",
        mode: "sse",
        match: (url, method) => method === "POST" && url.includes("/api/v2/chat")
      },
      {
        provider: "yuanbao",
        mode: "json",
        match: (url, method) => method === "POST" && url.includes("/api/user/agent/conversation/v1/detail")
      }
    ];
    let pendingRequestId = null;
    let lastOrganicRequestId = null;
    let lastYuanbaoDetailAt = 0;
    let lastValidYuanbaoDetailAt = 0;
    let lastYuanbaoAiConvId = null;
    let lastYuanbaoConversationId = null;
    let lastYuanbaoAgentId = null;
    const startedYuanbaoRequests = /* @__PURE__ */ new Set();
    const yuanbaoCapturedHeaders = {};
    let underlyingFetch = window.fetch.bind(window);
    const FORBIDDEN_HEADER_PREFIXES = ["sec-", "proxy-"];
    const FORBIDDEN_HEADERS = /* @__PURE__ */ new Set([
      "host",
      "cookie",
      "origin",
      "referer",
      "content-length",
      "user-agent",
      "connection",
      "accept-encoding",
      "priority"
    ]);
    function isYuanbaoHost() {
      const host = window.location.hostname;
      return host === "yuanbao.tencent.com" || host.endsWith(".yuanbao.tencent.com");
    }
    function isYuanbaoChatUrl(url) {
      if (!isYuanbaoHost() && !url.includes("yuanbao.tencent.com")) return false;
      if (!url.includes("/api/chat")) return false;
      return !/\/api\/chat\/(stop|feedback|like|unlike|delete|rename|title|share)\b/i.test(url);
    }
    function recordYuanbaoHeader(name, value) {
      if (!isYuanbaoHost()) return;
      const lower = name.trim().toLowerCase();
      if (!lower) return;
      if (FORBIDDEN_HEADERS.has(lower)) return;
      if (FORBIDDEN_HEADER_PREFIXES.some((p) => lower.startsWith(p))) return;
      yuanbaoCapturedHeaders[lower] = value;
      if (lower === "x-agentid" && value.includes("/")) {
        const [agent, conv] = value.split("/");
        if (agent) lastYuanbaoAgentId = agent;
        if (conv) lastYuanbaoConversationId = conv;
      }
    }
    function recordHeadersInit(headers) {
      if (!headers || !isYuanbaoHost()) return;
      if (headers instanceof Headers) {
        headers.forEach((v, k) => recordYuanbaoHeader(k, v));
      } else if (Array.isArray(headers)) {
        for (const [k, v] of headers) {
          recordYuanbaoHeader(k, v);
        }
      } else {
        for (const [k, v] of Object.entries(headers)) {
          if (typeof v === "string") recordYuanbaoHeader(k, v);
        }
      }
    }
    function extractIdsFromText(text) {
      const convMatch = text.match(/"conversationId"\s*:\s*"([^"]+)"/);
      if (convMatch?.[1]) lastYuanbaoConversationId = convMatch[1];
      const agentMatch = text.match(/"agentId"\s*:\s*"([^"]+)"/);
      if (agentMatch?.[1]) lastYuanbaoAgentId = agentMatch[1];
    }
    function resolveYuanbaoIds(chatUrl) {
      let conversationId = lastYuanbaoConversationId;
      let agentId = lastYuanbaoAgentId;
      const pathMatch = window.location.pathname.match(/\/chat\/([^/?#]+)\/([^/?#]+)/);
      if (pathMatch) {
        agentId = pathMatch[1] || agentId;
        conversationId = pathMatch[2] || conversationId;
      } else {
        const agentOnlyMatch = window.location.pathname.match(/\/chat\/([^/?#]+)/);
        if (agentOnlyMatch?.[1]) {
          agentId = agentOnlyMatch[1];
        }
      }
      if (!conversationId && chatUrl) {
        const chatMatch = chatUrl.match(/\/api\/chat\/([^/?#]+)/);
        if (chatMatch?.[1] && chatMatch[1] !== "create") {
          conversationId = chatMatch[1];
        }
      }
      return {
        conversationId: conversationId || null,
        agentId: agentId || "naQivTmsDa"
      };
    }
    document.addEventListener(
      EVT_ISOLATED_TO_MAIN,
      (event) => {
        const detail = event.detail;
        if (typeof detail !== "string") return;
        try {
          const data = JSON.parse(detail);
          if (typeof data.requestId === "string") {
            pendingRequestId = { requestId: data.requestId, setAt: Date.now() };
            lastOrganicRequestId = null;
          }
        } catch {
        }
      },
      true
    );
    function resolveRequestId(rule) {
      if (pendingRequestId && Date.now() - pendingRequestId.setAt < 18e4) {
        const id = pendingRequestId.requestId;
        if (rule.mode === "json") {
          return id;
        }
        lastOrganicRequestId = id;
        return id;
      }
      if (lastOrganicRequestId) {
        return lastOrganicRequestId;
      }
      const generated = `organic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      lastOrganicRequestId = generated;
      return generated;
    }
    function resolveYuanbaoChatRequestId() {
      if (pendingRequestId && Date.now() - pendingRequestId.setAt < 18e4) {
        return pendingRequestId.requestId;
      }
      const generated = `organic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      lastOrganicRequestId = generated;
      return generated;
    }
    function postBridge(payload) {
      document.dispatchEvent(
        new CustomEvent(EVT_MAIN_TO_ISOLATED, {
          detail: JSON.stringify(payload)
        })
      );
    }
    function emitYuanbaoStart(requestId, url) {
      if (startedYuanbaoRequests.has(requestId)) return;
      startedYuanbaoRequests.add(requestId);
      postBridge({ type: "stream_start", provider: "yuanbao", requestId, url });
    }
    function inspectYuanbaoDetailJson(rawText, prevAiConvId) {
      try {
        const data = JSON.parse(rawText);
        const convs = Array.isArray(data.convs) ? data.convs : [];
        const aiConvs = convs.filter((c) => c.speaker === "ai");
        const humanConvs = convs.filter((c) => c.speaker === "human");
        const latestAi = aiConvs.length > 0 ? aiConvs.reduce((a, b) => (b.index ?? -1) > (a.index ?? -1) ? b : a) : void 0;
        const latestHuman = humanConvs.length > 0 ? humanConvs.reduce((a, b) => (b.index ?? -1) > (a.index ?? -1) ? b : a) : void 0;
        if (!latestAi) {
          return { hasValidAiTurn: false, aiConvId: null, conversationId: data.id ?? null };
        }
        const aiIdx = typeof latestAi.index === "number" ? latestAi.index : 0;
        const humanIdx = typeof latestHuman?.index === "number" ? latestHuman.index : -1;
        const isAfterHuman = !latestHuman || aiIdx > humanIdx;
        const isFreshAi = !prevAiConvId || latestAi.id !== prevAiConvId;
        const blocks = latestAi.speechesV2?.[0]?.content ?? [];
        const hasContent = Boolean(latestAi.speech?.trim()) || blocks.some(
          (b) => b.type === "text" && Boolean(b.msg?.trim()) || b.type === "deepSearchAgent" && Boolean(b.contents?.some((s) => Boolean(s.text?.trim())))
        );
        return {
          hasValidAiTurn: isAfterHuman && isFreshAi && hasContent,
          aiConvId: latestAi.id ?? null,
          conversationId: data.id ?? null
        };
      } catch {
        return { hasValidAiTurn: false, aiConvId: null, conversationId: null };
      }
    }
    function emitYuanbaoDetailJson(requestId, url, rawText) {
      emitYuanbaoStart(requestId, url);
      postBridge({
        type: "stream_raw_chunk",
        provider: "yuanbao",
        requestId,
        rawChunk: rawText,
        isSnapshotJson: true
      });
      postBridge({ type: "stream_done", provider: "yuanbao", requestId });
      startedYuanbaoRequests.delete(requestId);
      if (pendingRequestId?.requestId === requestId) {
        pendingRequestId = null;
      }
      if (lastOrganicRequestId === requestId) {
        lastOrganicRequestId = null;
      }
    }
    async function fetchYuanbaoDetailDirectly(conversationId, agentId) {
      const detailUrl = `${window.location.origin}/api/user/agent/conversation/v1/detail`;
      const headers = {
        ...yuanbaoCapturedHeaders,
        accept: "application/json, text/plain, */*",
        "content-type": "application/json",
        "x-requested-with": "XMLHttpRequest",
        "x-agentid": `${agentId}/${conversationId}`
      };
      const body = JSON.stringify({
        conversationId,
        offset: 0,
        limit: 10,
        agentId
      });
      const res = await underlyingFetch(detailUrl, {
        method: "POST",
        headers,
        body,
        credentials: "include",
        mode: "cors"
      });
      if (!res.ok) {
        return { ok: false, text: "", url: detailUrl };
      }
      const text = await res.text();
      return { ok: Boolean(text.trim()), text, url: detailUrl };
    }
    async function finalizeYuanbaoChatTurn(requestId, chatStartedAt, chatUrl, prevAiConvId) {
      await new Promise((resolve) => setTimeout(resolve, 650));
      if (lastValidYuanbaoDetailAt >= chatStartedAt) {
        return;
      }
      const { conversationId, agentId } = resolveYuanbaoIds(chatUrl);
      if (conversationId) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (lastValidYuanbaoDetailAt >= chatStartedAt) {
            return;
          }
          try {
            const fetched = await fetchYuanbaoDetailDirectly(conversationId, agentId);
            if (fetched.ok) {
              const check = inspectYuanbaoDetailJson(fetched.text, prevAiConvId);
              if (check.hasValidAiTurn) {
                lastYuanbaoDetailAt = Date.now();
                lastValidYuanbaoDetailAt = lastYuanbaoDetailAt;
                if (check.aiConvId) lastYuanbaoAiConvId = check.aiConvId;
                emitYuanbaoDetailJson(requestId, fetched.url, fetched.text);
                return;
              }
            }
          } catch {
          }
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 750));
          }
        }
      }
      if (lastValidYuanbaoDetailAt >= chatStartedAt) {
        return;
      }
      document.dispatchEvent(
        new CustomEvent(EVT_YUANBAO_CHAT_DONE, {
          detail: JSON.stringify({ requestId })
        })
      );
      startedYuanbaoRequests.delete(requestId);
      if (pendingRequestId?.requestId === requestId) {
        pendingRequestId = null;
      }
    }
    async function drainYuanbaoChatFetch(res, requestId, chatStartedAt, chatUrl, prevAiConvId) {
      try {
        const cloned = res.clone();
        const reader = cloned.body?.getReader();
        if (reader) {
          const decoder = new TextDecoder("utf-8");
          let scannedBytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && scannedBytes < 32768) {
              const text = decoder.decode(value, { stream: true });
              scannedBytes += value.byteLength;
              extractIdsFromText(text);
            }
          }
        }
      } catch {
      }
      await finalizeYuanbaoChatTurn(requestId, chatStartedAt, chatUrl, prevAiConvId);
    }
    let activeFetchDepth = 0;
    const handledResponses = /* @__PURE__ */ new WeakSet();
    const handledBodies = /* @__PURE__ */ new WeakSet();
    function wrapFetchImplementation(baseFetch) {
      underlyingFetch = baseFetch;
      const wrapped = async function patchedFetch(input, init) {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : String(input);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (isYuanbaoHost()) {
          if (input instanceof Request) recordHeadersInit(input.headers);
          if (init?.headers) recordHeadersInit(init.headers);
          if (typeof init?.body === "string") extractIdsFromText(init.body);
        }
        const isOutermostHook = activeFetchDepth === 0;
        const matchedRule = RULES.find((r) => r.match(url, method));
        const isYuanbaoChat = isOutermostHook && !matchedRule && method === "POST" && isYuanbaoChatUrl(url);
        const yuanbaoChatStartedAt = isYuanbaoChat ? Date.now() : 0;
        const yuanbaoPrevAiConvId = isYuanbaoChat ? lastYuanbaoAiConvId : null;
        const yuanbaoChatReqId = isYuanbaoChat ? resolveYuanbaoChatRequestId() : "";
        if (isYuanbaoChat) {
          emitYuanbaoStart(yuanbaoChatReqId, url);
        }
        activeFetchDepth += 1;
        let responsePromise;
        try {
          responsePromise = baseFetch.call(window, input, init);
        } finally {
          activeFetchDepth -= 1;
        }
        const response = await responsePromise;
        if (!isOutermostHook || !matchedRule) {
          if (isOutermostHook && isYuanbaoChat) {
            void drainYuanbaoChatFetch(
              response,
              yuanbaoChatReqId,
              yuanbaoChatStartedAt,
              url,
              yuanbaoPrevAiConvId
            );
          }
          return response;
        }
        if (!response.ok || !response.body) {
          return response;
        }
        if (handledResponses.has(response) || handledBodies.has(response.body)) {
          return response;
        }
        handledResponses.add(response);
        handledBodies.add(response.body);
        const requestId = resolveRequestId(matchedRule);
        const cloned = response.clone();
        if (matchedRule.mode === "json") {
          lastYuanbaoDetailAt = Date.now();
          void readJsonSnapshot(cloned, matchedRule.provider, requestId, url);
        } else {
          void pumpSseStream(cloned, matchedRule.provider, requestId, url);
        }
        return response;
      };
      wrapped.__fengheWrapped = true;
      return wrapped;
    }
    function ensureFetchWrapped() {
      const current = window.fetch;
      if (!current || current.__fengheWrapped) {
        return;
      }
      try {
        window.fetch = wrapFetchImplementation(current.bind(window));
      } catch {
      }
    }
    ensureFetchWrapped();
    window.addEventListener("DOMContentLoaded", ensureFetchWrapped, true);
    window.addEventListener("load", ensureFetchWrapped, true);
    setTimeout(ensureFetchWrapped, 800);
    setTimeout(ensureFetchWrapped, 2500);
    const xhrMetaMap = /* @__PURE__ */ new WeakMap();
    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function patchedOpen(method, url, asyncFlag, username, password) {
      xhrMetaMap.set(this, {
        method: (method || "GET").toUpperCase(),
        url: String(url)
      });
      return origXhrOpen.apply(
        this,
        [method, url, asyncFlag ?? true, username ?? null, password ?? null]
      );
    };
    XMLHttpRequest.prototype.setRequestHeader = function patchedSetRequestHeader(name, value) {
      recordYuanbaoHeader(name, value);
      return origXhrSetRequestHeader.call(this, name, value);
    };
    XMLHttpRequest.prototype.send = function patchedSend(body) {
      const meta = xhrMetaMap.get(this);
      if (meta) {
        if (isYuanbaoHost() && typeof body === "string") {
          extractIdsFromText(body);
        }
        const matchedRule = RULES.find((r) => r.match(meta.url, meta.method));
        if (matchedRule) {
          const requestId = resolveRequestId(matchedRule);
          let sentOffset = 0;
          let started = false;
          if (matchedRule.mode === "sse") {
            this.addEventListener("progress", () => {
              if (this.status < 200 || this.status >= 300) return;
              const fullText = typeof this.responseText === "string" ? this.responseText : "";
              if (fullText.length <= sentOffset) return;
              const delta = fullText.slice(sentOffset);
              sentOffset = fullText.length;
              if (!started) {
                started = true;
                postBridge({ type: "stream_start", provider: matchedRule.provider, requestId, url: meta.url });
              }
              postBridge({
                type: "stream_raw_chunk",
                provider: matchedRule.provider,
                requestId,
                rawChunk: delta,
                isSnapshotJson: false
              });
            });
          }
          this.addEventListener("load", () => {
            if (this.status < 200 || this.status >= 300) return;
            let text = "";
            if (this.responseType === "" || this.responseType === "text") {
              text = this.responseText ?? "";
            } else if (this.responseType === "json" && this.response != null) {
              try {
                text = JSON.stringify(this.response);
              } catch {
                text = "";
              }
            }
            if (matchedRule.mode === "json") {
              if (!text.trim()) return;
              lastYuanbaoDetailAt = Date.now();
              const check = inspectYuanbaoDetailJson(text, null);
              if (check.conversationId) lastYuanbaoConversationId = check.conversationId;
              if (check.aiConvId) lastYuanbaoAiConvId = check.aiConvId;
              if (check.hasValidAiTurn) lastValidYuanbaoDetailAt = lastYuanbaoDetailAt;
              emitYuanbaoDetailJson(requestId, meta.url, text);
            } else {
              const tail = text.slice(sentOffset);
              if (!started) {
                started = true;
                postBridge({ type: "stream_start", provider: matchedRule.provider, requestId, url: meta.url });
              }
              if (tail) {
                postBridge({
                  type: "stream_raw_chunk",
                  provider: matchedRule.provider,
                  requestId,
                  rawChunk: tail,
                  isSnapshotJson: false
                });
              }
              postBridge({ type: "stream_done", provider: matchedRule.provider, requestId });
            }
          });
        } else if (meta.method === "POST" && isYuanbaoChatUrl(meta.url)) {
          const chatStartedAt = Date.now();
          const prevAiConvId = lastYuanbaoAiConvId;
          const requestId = resolveYuanbaoChatRequestId();
          emitYuanbaoStart(requestId, meta.url);
          this.addEventListener("loadend", () => {
            if (this.responseType === "" || this.responseType === "text") {
              if (typeof this.responseText === "string" && this.responseText) {
                extractIdsFromText(this.responseText.slice(0, 32768));
              }
            }
            void finalizeYuanbaoChatTurn(requestId, chatStartedAt, meta.url, prevAiConvId);
          });
        }
      }
      return origXhrSend.call(this, body);
    };
    async function readJsonSnapshot(res, provider, requestId, url) {
      try {
        const text = await res.text();
        if (!text.trim()) return;
        if (provider === "yuanbao") {
          const check = inspectYuanbaoDetailJson(text, null);
          if (check.conversationId) lastYuanbaoConversationId = check.conversationId;
          if (check.aiConvId) lastYuanbaoAiConvId = check.aiConvId;
          if (check.hasValidAiTurn) lastValidYuanbaoDetailAt = Date.now();
          emitYuanbaoDetailJson(requestId, url, text);
          return;
        }
        postBridge({ type: "stream_start", provider, requestId, url });
        postBridge({
          type: "stream_raw_chunk",
          provider,
          requestId,
          rawChunk: text,
          isSnapshotJson: true
        });
        postBridge({ type: "stream_done", provider, requestId });
      } catch (err) {
        postBridge({
          type: "stream_error",
          provider,
          requestId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    async function pumpSseStream(res, provider, requestId, url) {
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder("utf-8");
      postBridge({ type: "stream_start", provider, requestId, url });
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            const tail = decoder.decode();
            if (tail) {
              postBridge({
                type: "stream_raw_chunk",
                provider,
                requestId,
                rawChunk: tail,
                isSnapshotJson: false
              });
            }
            postBridge({ type: "stream_done", provider, requestId });
            break;
          }
          const chunk = decoder.decode(value, { stream: true });
          if (chunk) {
            postBridge({
              type: "stream_raw_chunk",
              provider,
              requestId,
              rawChunk: chunk,
              isSnapshotJson: false
            });
          }
        }
      } catch (err) {
        postBridge({
          type: "stream_error",
          provider,
          requestId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  })();
})();
