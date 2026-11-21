import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { IN_TAURI } from "./mock";

/**
 * 安全的 Tauri 事件订阅：在浏览器预览环境（非 Tauri 容器）中退化为空订阅，
 * 避免 @tauri-apps/api 因缺少 IPC 通道而抛错。
 */
export async function onEvent<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!IN_TAURI) return () => {};
  return listen<T>(name, (e) => handler(e.payload));
}
