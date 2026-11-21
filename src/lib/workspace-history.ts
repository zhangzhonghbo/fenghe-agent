import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { ChatMessage, ChatSession } from "../lib/types";

export interface WTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * 办公 / 开发工作台的历史会话持久化：
 * 复用 app_state.json 的 sessions 体系，用 origin 区分来源页面。
 * 打开页面恢复最近会话（或指定会话），每轮完成自动落盘。
 */
let flushChain: Promise<void> = Promise.resolve();

export function useWorkspaceHistory(origin: "office" | "devenv", defaultTitle: string) {
  const [turns, setTurns] = useState<WTurn[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [query, setQuery] = useState("");
  const loadedRef = useRef(false);

  // 打开页面：加载历史会话列表并恢复最近一次
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    (async () => {
      try {
        const data = await api.loadAppState();
        const mine = (data.sessions ?? [])
          .filter((s) => (s.origin ?? "chat") === origin)
          .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
        setSessions(mine.slice(0, 20));
        const cur = mine[0];
        if (cur) {
          setSessionId(cur.id);
          setTurns(
            cur.messages.map((m) => ({
              role: m.role === "assistant" ? "assistant" : "user",
              content: m.content,
            }))
          );
        }
      } catch {
        /* 首次启动无历史 */
      }
    })();
  }, [origin]);

  const flush = useCallback(
    (nextTurns: WTurn[], sid: string): Promise<void> => {
      const task = async () => {
        try {
          const data = await api.loadAppState();
          const all: ChatSession[] = [...(data.sessions ?? [])];
          const title = nextTurns.find((t) => t.role === "user")?.content.slice(0, 24) || defaultTitle;
          const messages: ChatMessage[] = nextTurns.map((t, i) => ({
            id: `${sid}-m${i}`,
            role: t.role,
            content: t.content,
            createdAt: new Date().toISOString(),
          }));
          const idx = all.findIndex((s) => s.id === sid);
          const entry: ChatSession = {
            id: sid,
            title,
            model: "",
            messages,
            createdAt: all[idx]?.createdAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            origin,
          };
          if (idx >= 0) all[idx] = entry;
          else all.unshift(entry);
          await api.saveAppState({
            sessions: all,
            activeSessionId: data.activeSessionId || all.find((s) => (s.origin ?? "chat") === "chat")?.id || sid,
            model: data.model ?? "",
          });
          setSessions((prev) => {
            const others = prev.filter((s) => s.id !== sid);
            return [entry, ...others].slice(0, 20);
          });
        } catch {
          /* 落盘失败不打断对话 */
        }
      };
      return task();
    },
    [origin, defaultTitle]
  );

  /** 追加一轮并落盘（flush 串行排队，避免并发读改写互相覆盖） */
  const appendTurn = useCallback(
    (turn: WTurn) => {
      let sid = sessionId;
      if (!sid) {
        sid = `${origin}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setSessionId(sid);
      }
      setTurns((prev) => {
        const next = [...prev, turn];
        // 链式 promise：上一个落盘完成才开始下一个
        flushChain = flushChain.then(() => flush(next, sid));
        return next;
      });
    },
    [sessionId, flush]
  );

  /** 开新会话（当前会话保留在历史里） */
  const newSession = useCallback(() => {
    setSessionId("");
    setTurns([]);
  }, []);

  /** 切换到某条历史会话 */
  const switchSession = useCallback(
    (id: string) => {
      const s = sessions.find((x) => x.id === id);
      if (!s) return;
      setSessionId(id);
      setTurns(
        s.messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        }))
      );
    },
    [sessions]
  );

  /** 删除某条历史会话 */
  const deleteSession = useCallback(
    (id: string) => {
      setSessions((prev) => prev.filter((s) => s.id !== id));
      (async () => {
        try {
          const data = await api.loadAppState();
          await api.saveAppState({
            sessions: (data.sessions ?? []).filter((s) => s.id !== id),
            activeSessionId: data.activeSessionId,
            model: data.model ?? "",
          });
        } catch {
          /* 忽略 */
        }
        if (id === sessionId) {
          setSessionId("");
          setTurns([]);
        }
      })();
    },
    [sessionId]
  );

  const filtered = query.trim()
    ? sessions.filter(
        (s) =>
          s.title.toLowerCase().includes(query.trim().toLowerCase()) ||
          s.messages.some((m) => m.content.toLowerCase().includes(query.trim().toLowerCase()))
      )
    : sessions;

  return { turns, sessionId, sessions: filtered, appendTurn, newSession, switchSession, deleteSession, query, setQuery };
}
