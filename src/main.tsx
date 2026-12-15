import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

// 构建时通过 VITE_EDITION=lite 切换成精简版（微信客服）
const isLite = import.meta.env.VITE_EDITION === "lite";
const App = React.lazy(() =>
  isLite ? import("./AppLite") : import("./App")
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}>
      <App />
    </React.Suspense>
  </React.StrictMode>
);
