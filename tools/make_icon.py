"""Generate web/assets/icon.png and icon.ico for Space Explorer."""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "web" / "assets"
SIZE = 512
SS = 2  # supersampling


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def ellipse_orbit_layer(size: int, rx: float, ry: float, angle_deg: float, width: int, color: tuple[int, int, int, int]) -> Image.Image:
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx = cy = size / 2
    points = []
    for i in range(361):
        t = math.radians(i)
        x = rx * math.cos(t)
        y = ry * math.sin(t)
        a = math.radians(angle_deg)
        points.append((cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)))
    draw.line(points, fill=color, width=width, joint="curve")
    return layer


def main():
    S = SIZE * SS
    # Background: rounded square with cosmic gradient
    grad = Image.radial_gradient("L").resize((S, S), Image.LANCZOS)
    # radial_gradient: 0 center -> 255 edge
    bg = ImageOps.colorize(grad, black="#132557", mid="#08102c", white="#02040c")
    bg = bg.convert("RGBA")

    # Nebula clouds
    clouds = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    cd = ImageDraw.Draw(clouds)
    cd.ellipse((S * 0.52, S * 0.02, S * 1.05, S * 0.5), fill=(255, 111, 216, 62))
    cd.ellipse((-S * 0.08, S * 0.48, S * 0.48, S * 0.98), fill=(60, 190, 255, 64))
    cd.ellipse((S * 0.28, S * 0.28, S * 0.72, S * 0.72), fill=(255, 190, 90, 42))
    clouds = clouds.filter(ImageFilter.GaussianBlur(S * 0.075))
    bg = Image.alpha_composite(bg, clouds)

    # Glow behind the star
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r = S * 0.29
    cx = cy = S * 0.5
    gd.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(255, 202, 96, 125))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.07))
    bg = Image.alpha_composite(bg, glow)

    # Orbits with glow
    orbit_rx, orbit_ry = S * 0.36, S * 0.15
    orbits_glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    orbit1 = ellipse_orbit_layer(S, orbit_rx, orbit_ry, -28, int(S * 0.012), (118, 214, 255, 225))
    orbit2 = ellipse_orbit_layer(S, orbit_rx * 0.7, orbit_ry * 0.68, -28, int(S * 0.006), (180, 160, 255, 150))
    orbits_glow = Image.alpha_composite(orbits_glow, orbit1.filter(ImageFilter.GaussianBlur(S * 0.018)))
    orbits_glow = Image.alpha_composite(orbits_glow, orbit1)
    orbits_glow = Image.alpha_composite(orbits_glow, orbit2)
    bg = Image.alpha_composite(bg, orbits_glow)

    # Four-point star (with glow + bright core)
    star = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(star)
    long_r = S * 0.235
    waist = S * 0.058
    pts = []
    for i in range(8):
        ang = -math.pi / 2 + i * math.pi / 4
        rr = long_r if i % 2 == 0 else waist * (0.92 if i % 4 == 1 else 0.78)
        pts.append((cx + math.cos(ang) * rr, cy + math.sin(ang) * rr))
    # soft rounded star silhouette via polygon + blur
    star_soft = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(star_soft).polygon(pts, fill=(255, 214, 120, 255))
    glow_star = star_soft.filter(ImageFilter.GaussianBlur(S * 0.035))
    star_glow_tint = Image.new("RGBA", (S, S), (255, 170, 70, 150))
    star_glow_tint.putalpha(glow_star.split()[3].point(lambda v: int(v * 0.75)))
    bg = Image.alpha_composite(bg, star_glow_tint)

    # Gradient-filled star
    star_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(star_mask).polygon(pts, fill=255)
    star_mask = star_mask.filter(ImageFilter.GaussianBlur(S * 0.004))
    star_grad = ImageOps.colorize(Image.linear_gradient("L").resize((S, S)), black="#fff6dd", mid="#ffd166", white="#ff9a45")
    star_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    star_layer.paste(star_grad, (0, 0), star_mask)
    bg = Image.alpha_composite(bg, star_layer)
    # Hot core
    core = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    cd2 = ImageDraw.Draw(core)
    rc = S * 0.085
    cd2.ellipse((cx - rc, cy - rc, cx + rc, cy + rc), fill=(255, 255, 255, 130))
    core = core.filter(ImageFilter.GaussianBlur(S * 0.03))
    bg = Image.alpha_composite(bg, core)

    # Planets
    planets = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    pd = ImageDraw.Draw(planets)
    # pink planet upper right on the outer orbit
    px, py = cx + orbit_rx * 0.94, cy - S * 0.225
    pr = S * 0.036
    pg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(pg).ellipse((px - pr * 1.9, py - pr * 1.9, px + pr * 1.9, py + pr * 1.9), fill=(255, 111, 216, 150))
    pg = pg.filter(ImageFilter.GaussianBlur(S * 0.022))
    bg = Image.alpha_composite(bg, pg)
    pd.ellipse((px - pr, py - pr, px + pr, py + pr), fill=(255, 126, 219, 255))
    pd.ellipse((px - pr * 0.35, py - pr * 0.4, px + pr * 0.3, py + pr * 0.25), fill=(255, 228, 247, 255))
    # cyan planet lower left
    qx, qy = cx - orbit_rx * 0.86, cy + S * 0.2
    qr = S * 0.025
    qg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(qg).ellipse((qx - qr * 2, qy - qr * 2, qx + qr * 2, qy + qr * 2), fill=(127, 233, 255, 140))
    qg = qg.filter(ImageFilter.GaussianBlur(S * 0.02))
    bg = Image.alpha_composite(bg, qg)
    pd.ellipse((qx - qr, qy - qr, qx + qr, qy + qr), fill=(127, 233, 255, 255))
    # small distant stars
    for sx, sy, sr, col in [(0.22, 0.22, 0.008, (255, 255, 255, 210)), (0.79, 0.82, 0.010, (255, 231, 176, 210)), (0.72, 0.34, 0.006, (255, 255, 255, 170)), (0.32, 0.69, 0.007, (190, 220, 255, 190))]:
        pd.ellipse(((sx - sr) * S, (sy - sr) * S, (sx + sr) * S, (sy + sr) * S), fill=col)
    bg = Image.alpha_composite(bg, planets)

    # Rounded corners + inner border
    mask = rounded_mask(S, int(S * 0.225))
    final = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    final.paste(bg, (0, 0), mask)
    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    inset = int(S * 0.012)
    bd.rounded_rectangle((inset, inset, S - inset - 1, S - inset - 1), radius=int(S * 0.215), outline=(165, 190, 255, 70), width=max(2, int(S * 0.006)))
    bd.rounded_rectangle((S * 0.04, S * 0.04, S * 0.96, S * 0.48), radius=int(S * 0.19), fill=(255, 255, 255, 0))
    # subtle top highlight arc
    hl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(hl).rounded_rectangle((S * 0.07, S * 0.055, S * 0.93, S * 0.93), radius=int(S * 0.17), outline=(255, 255, 255, 22), width=max(2, int(S * 0.008)))
    final = Image.alpha_composite(final, border)
    final = Image.alpha_composite(final, hl)

    final = final.resize((SIZE, SIZE), Image.LANCZOS)
    ASSETS.mkdir(parents=True, exist_ok=True)
    final.save(ASSETS / "icon.png")
    final256 = final.resize((256, 256), Image.LANCZOS)
    final256.save(ASSETS / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    # also a larger preview for docs / shortcuts
    final512 = final.resize((512, 512), Image.LANCZOS)
    final512.save(ASSETS / "icon-512.png")
    print("Icons generated:", [p.name for p in ASSETS.glob("icon*")])


if __name__ == "__main__":
    main()
