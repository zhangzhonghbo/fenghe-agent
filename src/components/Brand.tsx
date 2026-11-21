import React from "react";

/** 品牌标记：靛蓝渐变圆角方块 + 三道风线 */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <div className="brand-mark" style={{ width: size, height: size, borderRadius: size * 0.29 }}>
      <svg viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M6.6 10.4h7.2c1.4 0 1.4 2 0 2H6.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M6.6 14.3h5.1c1.3 0 1.3 1.9 0 1.9H6.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.8" />
        <path d="M8.2 6.5h4.6c1.3 0 1.3 1.9 0 1.9H8.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.6" />
      </svg>
    </div>
  );
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <div className="brand">
      <BrandMark />
      {!compact && (
        <div className="brand-text">
          <div className="brand-name">风合智能体平台</div>
          <div className="brand-sub">Fenghe Agent</div>
        </div>
      )}
    </div>
  );
}
