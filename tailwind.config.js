/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  corePlugins: {
    // 关键：禁用 preflight，避免重置样式破坏已有的手写 CSS 页面
    preflight: false,
  },
  theme: {
    extend: {},
  },
  plugins: [],
};
