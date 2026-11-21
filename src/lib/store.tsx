import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { AppPaths, AuthSession, Settings } from "./types";

interface AppCtx {
  ready: boolean;
  settings: Settings | null;
  paths: AppPaths | null;
  session: AuthSession | null;
  saveSettings: (s: Settings) => Promise<void>;
  setSession: (s: AuthSession | null) => void;
  logout: () => Promise<void>;
  refreshPaths: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

export const DEFAULT_SETTINGS: Settings = {
  serverBaseUrl: "https://api.fenghe.ai",
  workspaceDir: "",
  theme: "light",
  language: "zh-CN",
  autoApproveLowRisk: true,
  llm: {
    mode: "byok",
    webProvider: "deepseek",
    byokEndpoint: "https://api.deepseek.com/v1",
    byokApiKey: "",
    byokModel: "deepseek-chat",
    ollamaEndpoint: "http://127.0.0.1:11434",
    ollamaModel: "qwen2.5:14b",
    temperature: 0.4,
    deepseekApiKey: "",
    mimoApiKey: "",
    doubaoApiKey: "",
  },
  relay: { minIntervalMs: 4000, maxRpm: 12, jitterMinMs: 300, jitterMaxMs: 800 },
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [paths, setPaths] = useState<AppPaths | null>(null);
  const [session, setSessionState] = useState<AuthSession | null>(null);
  const mounted = useRef(true);

  const refreshPaths = useCallback(async () => {
    try {
      const p = await api.getAppPaths();
      if (mounted.current) setPaths(p);
    } catch {
      /* 忽略启动早期的路径读取失败 */
    }
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const s = await api.getSession();
      if (mounted.current) setSessionState(s);
    } catch {
      if (mounted.current) setSessionState(null);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const s = await api.loadSettings();
        if (mounted.current) setSettings(s);
      } catch {
        if (mounted.current) setSettings(DEFAULT_SETTINGS);
      }
      await Promise.all([refreshPaths(), refreshSession()]);
      if (mounted.current) setReady(true);
    })();
    return () => {
      mounted.current = false;
    };
  }, [refreshPaths, refreshSession]);

  const saveSettings = useCallback(async (s: Settings) => {
    const saved = await api.saveSettings(s);
    setSettings(saved);
    await refreshPaths();
  }, [refreshPaths]);

  const setSession = useCallback((s: AuthSession | null) => setSessionState(s), []);

  const logout = useCallback(async () => {
    await api.clearSession();
    setSessionState(null);
  }, []);

  return (
    <Ctx.Provider value={{ ready, settings, paths, session, saveSettings, setSession, logout, refreshPaths, refreshSession }}>
      {children}
    </Ctx.Provider>
  );
}
