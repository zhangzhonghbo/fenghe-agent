#!/usr/bin/env python3
"""风合智能体平台 · 激活码发码工具
用法：
  python3 tools/keygen.py month 2026-12-31     # 月度版，到期 2026-12-31
  python3 tools/keygen.py year 2027-11-21 3    # 年度版，发 3 个码
套餐：trial / month / quarter / year
密钥：tools/.secret（若存在则用之，否则用内置默认——发布后请创建 .secret 更换）
"""
import sys, hmac, hashlib, os, datetime

B32 = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
DEFAULT_SECRET = "Fenghe-License-Secret-2025-v1"

def load_secret():
    p = os.path.join(os.path.dirname(__file__), ".secret")
    if os.path.exists(p):
        return open(p, encoding="utf-8").read().strip()
    return DEFAULT_SECRET

def b32(data: bytes) -> str:
    out, buf, bits = [], 0, 0
    for b in data:
        buf = (buf << 8) | b
        bits += 8
        while bits >= 5:
            bits -= 5
            out.append(chr(B32[(buf >> bits) & 31]))
    if bits:
        out.append(chr(B32[(buf << (5 - bits)) & 31]))
    return "".join(out)

def keygen(plan: str, expiry: str, secret: str) -> str:
    plans = ["trial", "month", "quarter", "year"]
    idx = plans.index(plan)
    d = datetime.date.fromisoformat(expiry)
    days = (d - datetime.date(1970, 1, 1)).days
    body = bytes([idx, 0]) + days.to_bytes(2, "big") + b"\x00\x00\x00\x00"
    sig = hmac.new(secret.encode(), body, hashlib.sha256).digest()[:5]
    enc = b32(body + sig)
    groups = [enc[i:i+5] for i in range(0, len(enc), 5)]
    return "FH-" + "-".join(groups)

def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    plan, expiry = sys.argv[1], sys.argv[2]
    count = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    secret = load_secret()
    for _ in range(count):
        print(keygen(plan, expiry, secret))

if __name__ == "__main__":
    main()
