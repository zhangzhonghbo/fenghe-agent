"""生成风合智能体平台的应用图标（1024x1024 PNG）。

设计：深海军蓝圆角方块 + 青绿到天蓝的渐变圆环 + 三道风线（"风"的意象）。
"""
from PIL import Image, ImageDraw, ImageFilter
import math

S = 1024
SS = 4  # supersample
W = S * SS

img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 背景：圆角方块，深色
r = int(W * 0.225)
bg = Image.new("RGBA", (W, W), (0, 0, 0, 0))
bd = ImageDraw.Draw(bg)

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

# 竖向线性渐变：顶部 #0b1526 -> 底部 #0a1a24
top, bot = (11, 21, 38), (8, 26, 34)
grad = Image.new("RGB", (1, W))
for y in range(W):
    t = y / (W - 1)
    grad.putpixel((0, y), lerp(top, bot, t))
grad = grad.resize((W, W))
mask = Image.new("L", (W, W), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=r, fill=255)
bg.paste(grad, (0, 0), mask)
img = Image.alpha_composite(img, bg)

# 渐变圆环：青绿 -> 天蓝，用弧段逐段绘制
cx, cy = W // 2, W // 2
ring_r = int(W * 0.315)
ring_w = int(W * 0.075)
c1, c2 = (45, 212, 191), (56, 189, 248)   # teal -> sky
segments = 240
ring = Image.new("RGBA", (W, W), (0, 0, 0, 0))
rd = ImageDraw.Draw(ring)
for i in range(segments):
    a0 = -90 + 360 * i / segments
    a1 = -90 + 360 * (i + 1) / segments + 1.2
    t = i / segments
    col = lerp(c1, c2, t)
    box = [cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r]
    rd.arc(box, a0, a1, fill=col + (255,), width=ring_w)
ring = ring.filter(ImageFilter.GaussianBlur(SS * 0.6))
img = Image.alpha_composite(img, ring)

# 内部圆盘（更深的玻璃感）
inner_r = int(ring_r - ring_w * 1.45)
disc = Image.new("RGBA", (W, W), (0, 0, 0, 0))
dd = ImageDraw.Draw(disc)
dd.ellipse([cx - inner_r, cy - inner_r, cx + inner_r, cy + inner_r], fill=(10, 24, 36, 235))
img = Image.alpha_composite(img, disc)

# 三道风线：左右两端收细，中间略粗
lines = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ld = ImageDraw.Draw(lines)
line_defs = [(-0.115, 0.196), (0.0, 0.232), (0.115, 0.164)]
for dy, half in line_defs:
    y = cy + int(W * dy)
    x0 = cx - int(W * half)
    x1 = cx + int(W * half) * (0.72 if dy > 0 else 1.0)
    n = 260
    for i in range(n):
        t = i / (n - 1)
        x = x0 + (x1 - x0) * t
        # 两端细、中间粗
        thick = (1 - abs(t - 0.42) * 1.35)
        thick = max(0.25, min(1.0, thick))
        w = max(2, int(W * 0.0165 * thick))
        tt = t
        col = lerp((226, 255, 250), (77, 208, 225), tt)
        a = int(255 * (0.55 + 0.45 * thick))
        ld.ellipse([x - w, y - w, x + w, y + w], fill=col + (a,))
lines = lines.filter(ImageFilter.GaussianBlur(SS * 0.55))
img = Image.alpha_composite(img, lines)

# 收尾：轻微外发光
glow = img.filter(ImageFilter.GaussianBlur(SS * 6))
glow.putalpha(70)
img = Image.alpha_composite(glow, img)

img = img.resize((S, S), Image.LANCZOS)
img.save("icon-source.png")
print("wrote icon-source.png", img.size)
