import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri 使用固定端口，失败时直接报错而不是自动切换端口
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    target: "safari15",
    minify: "esbuild",
    sourcemap: false,
  },
});
