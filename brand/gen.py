"""Génère le logo OPSEC-IT en SVG (texte vectorisé, police Inter, OFL).

Usage : uvx --with fonttools --with brotli python -I gen.py <dossier-sortie> <inter-800.woff2>
La police Inter ExtraBold (800) se récupère sur https://rsms.me/inter/ ou via @fontsource/inter.
"""
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import sys, os

OUT = sys.argv[1]
NAVY, ORANGE, WHITE = "#0D1B2A", "#D2742F", "#FFFFFF"

font = TTFont(sys.argv[2])
gs, cmap = font.getGlyphSet(), font.getBestCmap()
UPM, CAP = font["head"].unitsPerEm, font["OS/2"].sCapHeight
hmtx = font["hmtx"]


def text_paths(text, cap_px, x0, baseline, tracking=0.03):
    """Retourne [(char, d)] et la largeur ; y vers le bas."""
    s = cap_px / CAP
    x, out = x0, []
    for ch in text:
        g = cmap[ord(ch)]
        dy = 0
        if ch == "-":  # tiret centré sur la hauteur de capitale
            b = BoundsPen(gs); gs[g].draw(b)
            dy = CAP / 2 - (b.bounds[1] + b.bounds[3]) / 2
        pen = SVGPathPen(gs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
        gs[g].draw(TransformPen(pen, (s, 0, 0, -s, x, baseline - dy * s)))
        out.append((ch, pen.getCommands()))
        x += hmtx[g][0] * s + tracking * cap_px / (CAP / UPM)
    return out, x - x0 - tracking * cap_px / (CAP / UPM)


# Marque : bouclier + réseau de 3 nœuds, repris de icon-512.png (repère 512).
def mark(color, tx=0, ty=0, k=1.0):
    return f"""<g transform="translate({tx:.2f} {ty:.2f}) scale({k:.4f}) translate(-167 -142)" fill="none" stroke="{color}" stroke-width="14" stroke-linejoin="round" stroke-linecap="round">
    <path d="M256 156 L181 188 V250 C181 299 211 333 256 355 C301 333 331 299 331 250 V188 Z"/>
    <path d="M218 229 H293 L255 290 Z"/>
    <g fill="{color}" stroke="none"><circle cx="218" cy="229" r="18"/><circle cx="293" cy="229" r="18"/><circle cx="255" cy="290" r="21"/></g>
  </g>"""

MARK_W, MARK_H = 178, 220  # boîte 167..345 x 142..362


def svg(w, h, body, bg=None, title="OPSEC-IT"):
    rect = f'<rect width="{w}" height="{h}" fill="{bg}"/>' if bg else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.0f} {h:.0f}" '
            f'width="{w:.0f}" height="{h:.0f}" role="img" aria-label="{title}">'
            f'<title>{title}</title>{rect}{body}</svg>\n')


def horizontal(text_color, bg=None):
    mh = 120; k = mh / MARK_H; mw = MARK_W * k
    pad = 0 if bg is None else 28
    cap = mh * 0.40
    gap = mh * 0.22
    x0 = pad + mw + gap
    base = pad + mh / 2 + cap / 2
    glyphs, tw = text_paths("OPSEC-IT", cap, x0, base)
    paths = "".join(
        f'<path fill="{ORANGE if i >= 5 else text_color}" d="{d}"/>'
        for i, (ch, d) in enumerate(glyphs))
    w, h = x0 + tw + pad, mh + 2 * pad
    return svg(w, h, mark(ORANGE, pad, pad, k) + paths, bg)


def square(bg=None, rounded=False):
    size = 512
    mh = 300 if bg else 460  # icône seule : marge réduite
    k = mh / MARK_H; mw = MARK_W * k
    body = mark(ORANGE, (size - mw) / 2, (size - mh) / 2, k)
    if bg and rounded:
        return svg(size, size, f'<rect width="512" height="512" rx="112" fill="{bg}"/>' + body)
    return svg(size, size, body, bg)


files = {
    "opsec-it-logo-clair.svg": horizontal(NAVY),                 # fond clair, transparent
    "opsec-it-logo-sombre.svg": horizontal(WHITE),               # fond sombre, transparent
    "opsec-it-logo-sombre-fond.svg": horizontal(WHITE, NAVY),    # bloc bleu nuit
    "opsec-it-icone.svg": square(),                              # icône seule, transparente
    "opsec-it-icone-fond.svg": square(NAVY, rounded=True),       # icône d'app
}
for name, content in files.items():
    open(os.path.join(OUT, name), "w").write(content)
    print(name)
