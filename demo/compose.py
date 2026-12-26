#!/usr/bin/env python3
"""Composites recorded DiskScope viewport frames onto a polished desktop backdrop
with rounded window chrome, soft shadow, smooth cursor sprite, click ripple,
bottom caption pill, exact frame deduplication, and high-quality ffmpeg GIF encoding.
"""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def _font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.load_default()


def make_backdrop(w: int, h: int) -> Image.Image:
    """Rich dark slate desktop gradient with subtle ambient glows tailored to DiskScope."""
    img = Image.new("RGB", (w, h), (13, 18, 28))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        r = int(14 + 14 * t)
        g = int(22 + 10 * (1 - abs(2 * t - 1)))
        b = int(38 + 20 * t)
        d.line([(0, y), (w, y)], fill=(r, g, b))

    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-int(w * 0.08), -int(h * 0.22), int(w * 0.58), int(h * 0.52)), fill=(38, 128, 172, 74))
    gd.ellipse((int(w * 0.48), int(h * 0.36), int(w * 1.12), int(h * 1.15)), fill=(142, 48, 92, 62))
    gd.ellipse((int(w * 0.05), int(h * 0.54), int(w * 0.55), int(h * 1.15)), fill=(54, 72, 148, 56))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=max(60, w // 14)))
    return Image.alpha_composite(img.convert("RGBA"), glow)


def make_window_template(
    canvas_w: int,
    canvas_h: int,
    win_x: int,
    win_y: int,
    win_w: int,
    win_h: int,
    titlebar_h: int,
    radius: int,
    title: str,
) -> tuple[Image.Image, Image.Image]:
    """Builds the pre-composited backdrop + shadow + window chrome, plus a rounded
    alpha mask for the viewport area so each frame pastes in O(1)."""
    base = make_backdrop(canvas_w, canvas_h)

    # Soft multi-layer drop shadow
    shadow = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle(
        (win_x, win_y + 10, win_x + win_w, win_y + win_h + 10),
        radius=radius,
        fill=(0, 0, 0, 155),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=22))
    base = Image.alpha_composite(base, shadow)

    # Window shell + titlebar
    chrome = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    cd = ImageDraw.Draw(chrome)
    cd.rounded_rectangle(
        (win_x, win_y, win_x + win_w, win_y + win_h),
        radius=radius,
        fill=(13, 16, 21, 255),
        outline=(255, 255, 255, 34),
        width=1,
    )
    # Titlebar strip
    cd.rounded_rectangle(
        (win_x + 1, win_y + 1, win_x + win_w - 1, win_y + titlebar_h),
        radius=radius - 1,
        fill=(21, 26, 35, 255),
    )
    cd.rectangle(
        (win_x + 1, win_y + titlebar_h - radius, win_x + win_w - 1, win_y + titlebar_h),
        fill=(21, 26, 35, 255),
    )
    cd.line(
        [(win_x + 1, win_y + titlebar_h), (win_x + win_w - 1, win_y + titlebar_h)],
        fill=(255, 255, 255, 20),
        width=1,
    )

    # Traffic lights
    cy = win_y + titlebar_h // 2
    for idx, color in enumerate(((238, 106, 95, 235), (245, 191, 79, 235), (97, 197, 84, 235))):
        cx = win_x + 18 + idx * 18
        cd.ellipse((cx - 5, cy - 5, cx + 5, cy + 5), fill=color)

    # Centered window title
    tf = _font(FONT_BOLD, 12)
    tw = cd.textlength(title, font=tf)
    cd.text(
        (win_x + (win_w - tw) / 2, win_y + (titlebar_h - 13) / 2),
        title,
        font=tf,
        fill=(186, 198, 214, 210),
    )
    base = Image.alpha_composite(base, chrome)

    # Viewport rounded-bottom mask (exact size of viewport)
    vp_w = win_w - 2
    vp_h = win_h - titlebar_h - 1
    mask = Image.new("L", (vp_w, vp_h), 0)
    md = ImageDraw.Draw(mask)
    md.rectangle((0, 0, vp_w, vp_h - radius), fill=255)
    md.rounded_rectangle((0, 0, vp_w, vp_h), radius=max(1, radius - 1), fill=255)
    return base.convert("RGB"), mask


def cursor_sprite(scale: float = 1.25):
    pts = [(0, 0), (0, 17), (4, 13), (7, 20), (9.5, 19), (6.5, 12), (12, 12)]
    img = Image.new("RGBA", (int(18 * scale), int(26 * scale)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    poly = [(2 * scale + x * scale, 2 * scale + y * scale) for x, y in pts]
    # Subtle cursor shadow
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.polygon([(x + 1.5, y + 2) for x, y in poly], fill=(0, 0, 0, 120))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=1.5))
    img = Image.alpha_composite(img, shadow)
    d = ImageDraw.Draw(img)
    d.polygon(poly, fill=(18, 20, 26, 255), outline=(255, 255, 255, 255), width=max(1, round(1.5 * scale)))
    return img, (int(2 * scale), int(2 * scale))


def draw_click_ripple(img: Image.Image, x: float, y: float, kind: str = "left"):
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    color = (77, 180, 231, 195) if kind != "right" else (242, 179, 92, 200)
    fill = (77, 180, 231, 48) if kind != "right" else (242, 179, 92, 52)
    r = 16
    od.ellipse((x - r, y - r, x + r, y + r), fill=fill, outline=color, width=2)
    r2 = 7
    od.ellipse((x - r2, y - r2, x + r2, y + r2), outline=(255, 255, 255, 170), width=1)
    composited = Image.alpha_composite(img.convert("RGBA"), overlay)
    img.paste(composited.convert("RGB"))


def draw_caption(img: Image.Image, text: str):
    d = ImageDraw.Draw(img)
    font_size = max(14, round(img.width / 56))
    f = _font(FONT_BOLD, font_size)
    tw = d.textlength(text, font=f)
    pad_x = font_size * 0.95
    pad_y = font_size * 0.46
    box_w = tw + 2 * pad_x
    box_h = font_size + 2 * pad_y
    x = (img.width - box_w) / 2
    y = img.height - box_h - max(10, font_size * 0.65)
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(overlay).rounded_rectangle(
        (x, y, x + box_w, y + box_h),
        radius=box_h / 2,
        fill=(11, 15, 22, 228),
        outline=(255, 255, 255, 42),
        width=1,
    )
    composited = Image.alpha_composite(img.convert("RGBA"), overlay)
    img.paste(composited.convert("RGB"))
    d = ImageDraw.Draw(img)
    d.text((x + pad_x, y + pad_y - font_size * 0.08), text, font=f, fill=(246, 250, 255))


def compose_gif(manifest_path: Path):
    spec = json.loads(manifest_path.read_text("utf-8"))
    frames = spec["frames"]
    if not frames:
        raise RuntimeError(f"No frames recorded in {manifest_path}")

    first_im = Image.open(frames[0]["path"])
    vp_w, vp_h = first_im.size
    first_im.close()

    pad_x = int(spec.get("padX", 34))
    pad_top = int(spec.get("padTop", 28))
    pad_bottom = int(spec.get("padBottom", 74))
    titlebar_h = int(spec.get("titlebarH", 28))
    radius = int(spec.get("radius", 12))
    out_width = int(spec.get("width", 920))
    window_title = spec.get("windowTitle", "DiskScope")
    out_gif = Path(spec["outputGif"])
    work_dir = manifest_path.parent / "composed"
    work_dir.mkdir(parents=True, exist_ok=True)

    win_w = vp_w + 2
    win_h = vp_h + titlebar_h + 1
    canvas_w = win_w + pad_x * 2
    canvas_h = win_h + pad_top + pad_bottom
    win_x = pad_x
    win_y = pad_top
    vp_x = win_x + 1
    vp_y = win_y + titlebar_h

    out_w = min(out_width, canvas_w) // 2 * 2
    out_h = round(canvas_h * out_w / canvas_w) // 2 * 2

    template, vp_mask = make_window_template(
        canvas_w, canvas_h, win_x, win_y, win_w, win_h, titlebar_h, radius, window_title
    )
    arrow, (hx, hy) = cursor_sprite(scale=1.22)

    entries = []
    last_hash = None
    for frame in frames:
        canvas = template.copy()
        vp = Image.open(frame["path"]).convert("RGB")
        if vp.size != (vp_w, vp_h):
            vp = vp.resize((vp_w, vp_h), Image.LANCZOS)
        canvas.paste(vp, (vp_x, vp_y), vp_mask)

        if frame.get("showCursor") and frame.get("cursor"):
            cx = vp_x + float(frame["cursor"][0])
            cy = vp_y + float(frame["cursor"][1])
            if frame.get("ripple"):
                draw_click_ripple(canvas, cx, cy, frame["ripple"])
            canvas.paste(arrow, (int(round(cx - hx)), int(round(cy - hy))), arrow)

        scaled = canvas.resize((out_w, out_h), Image.LANCZOS)
        caption = frame.get("caption")
        if caption:
            draw_caption(scaled, caption)

        digest = hashlib.md5(scaled.tobytes()).hexdigest()
        if digest == last_hash and entries:
            entries[-1][1] += int(frame["ms"])
            continue
        last_hash = digest
        png_path = work_dir / f"{len(entries):04d}.png"
        scaled.save(png_path, optimize=False)
        entries.append([png_path, int(frame["ms"])])

    listing = manifest_path.parent / "frames.txt"
    with listing.open("w", encoding="utf-8") as fh:
        fh.write("ffconcat version 1.0\n")
        for png_path, ms in entries:
            fh.write(f"file '{png_path}'\nduration {max(20, ms) / 1000:.3f}\n")
        fh.write(f"file '{entries[-1][0]}'\n")

    out_gif.parent.mkdir(parents=True, exist_ok=True)
    palette = (
        "split[a][b];"
        "[a]palettegen=stats_mode=diff:max_colors=255[p];"
        "[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(listing),
            "-vf",
            palette,
            "-loop",
            "0",
            str(out_gif),
        ],
        check=True,
    )
    size_kb = out_gif.stat().st_size / 1024
    total_s = sum(ms for _, ms in entries) / 1000
    print(f"{out_gif}: {out_w}x{out_h}, {len(entries)} frames, {total_s:.1f}s, {size_kb:.0f} KB")


if __name__ == "__main__":
    compose_gif(Path(sys.argv[1]))
