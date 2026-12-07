"""Builds the My Life OS brand assets from the traced symbol path.
Outputs into /home/claude/pwa/icons: logo-symbol.svg, logo-symbol-mono.svg, logo-horizontal-dark.svg,
logo-horizontal-light.svg, icon.svg (app icon tile), maskable.svg, and PNGs (192/512, maskable, apple-touch,
favicon-32, monochrome-512)."""
import subprocess, os, re
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

B = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(B, '..', 'icons')
os.makedirs(OUT, exist_ok=True)
PATH = open(f'{B}/symbol-path.txt').read()
x0, x1, y0, y1 = map(float, open(f'{B}/bbox.txt').read().split())
W, H = x1 - x0, y1 - y0
VB = f'{x0:.2f} {y0:.2f} {W:.2f} {H:.2f}'
# brand gradient: purple (bottom-left) -> blue -> cyan (top-right)
DARK = ('#8a2cff', '#2f8cff', '#14f0ff')      # for dark surfaces
LIGHT = ('#7a24f0', '#2b6df0', '#00b4e8')     # a touch deeper so the cyan keeps contrast on white

TXT = ('#2f9bff', '#14e8ff'); TXT_L = ('#2b6df0', '#00b4e8')   # the "OS" in the wordmark is the blue-to-cyan end of the gradient

def grad(i, c):
    return (f'<linearGradient id="{i}" gradientUnits="objectBoundingBox" x1=".12" y1=".98" x2=".88" y2=".04">'
            f'<stop offset="0" stop-color="{c[0]}"/><stop offset=".5" stop-color="{c[1]}"/><stop offset="1" stop-color="{c[2]}"/></linearGradient>')

def symbol_g(fill, tx=0, ty=0, scale=1.0):
    return f'<g transform="translate({tx:.2f} {ty:.2f}) scale({scale:.5f}) translate({-x0:.2f} {-y0:.2f})"><path fill="{fill}" fill-rule="evenodd" d="{PATH}"/></g>'

def write(name, s):
    open(f'{OUT}/{name}', 'w').write(s)

# --- plain symbol (transparent) ---
write('logo-symbol.svg', f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{VB}"><title>My Life OS</title><defs>{grad("g", DARK)}</defs><path fill="url(#g)" fill-rule="evenodd" d="{PATH}"/></svg>')
write('logo-symbol-mono.svg', f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{VB}"><title>My Life OS</title><path fill="#fff" fill-rule="evenodd" d="{PATH}"/></svg>')

# --- app icon tile ---
def tile(size, radius, sym_frac, border=True, full_bleed=False):
    s = size; sw = W if W > H else H
    k = s * sym_frac / sw
    tx = (s - W * k) / 2; ty = (s - H * k) / 2 + s * 0.004
    r = 0 if full_bleed else radius * s
    bg = (f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1340"/><stop offset="1" stop-color="#040818"/></linearGradient>'
          f'<radialGradient id="gl" cx=".5" cy=".5" r=".55"><stop offset="0" stop-color="#2f6bff" stop-opacity=".34"/><stop offset="1" stop-color="#2f6bff" stop-opacity="0"/></radialGradient>'
          f'<linearGradient id="bd" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#8a2cff"/><stop offset="1" stop-color="#14c8ff"/></linearGradient>{grad("sg", DARK)}</defs>')
    body = f'<rect width="{s}" height="{s}" rx="{r}" fill="url(#bg)"/><rect width="{s}" height="{s}" rx="{r}" fill="url(#gl)"/>'
    if border and not full_bleed:
        bw = s * 0.012
        body += f'<rect x="{bw/2}" y="{bw/2}" width="{s-bw}" height="{s-bw}" rx="{r-bw/2}" fill="none" stroke="url(#bd)" stroke-width="{bw}" stroke-opacity=".85"/>'
    body += symbol_g('url(#sg)', tx, ty, k)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {s} {s}" width="{s}" height="{s}"><title>My Life OS</title>{bg}{body}</svg>'

write('icon.svg', tile(512, 0.225, 0.62))
write('maskable.svg', tile(512, 0, 0.56, full_bleed=True))       # symbol inside the 80% safe zone
write('apple-touch.svg', tile(512, 0, 0.64, full_bleed=True))    # iOS rounds the corners itself
write('favicon.svg', tile(512, 0.22, 0.78, border=False))

# --- horizontal logo: symbol + "My Life OS" outlined from Poppins Bold ---
font = TTFont('/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf'); gs = font.getGlyphSet(); cmap = font.getBestCmap(); upm = font['head'].unitsPerEm
def text_path(txt, size, x, y):
    pen = SVGPathPen(gs); cur = x; k = size / upm; hmtx = font['hmtx']
    for ch in txt:
        gn = cmap[ord(ch)]
        tp = TransformPen(pen, (k, 0, 0, -k, cur, y)); gs[gn].draw(tp); cur += hmtx[gn][0] * k
    return pen.getCommands(), cur
def horizontal(dark):
    fg = '#ffffff' if dark else '#0b1230'; c = DARK if dark else LIGHT
    sh = 100; k = sh / H; sw_ = W * k           # symbol height 100
    fs = 62; base = 50 + fs * 0.35
    d1, xe = text_path('My Life ', fs, sh + 26, base)
    d2, xe2 = text_path('OS', fs, xe, base)
    wtot = xe2 + 6
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {wtot:.1f} {sh}"><title>My Life OS</title><defs>{grad("g", c)}<linearGradient id="t" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="{TXT[0] if dark else TXT_L[0]}"/><stop offset="1" stop-color="{TXT[1] if dark else TXT_L[1]}"/></linearGradient></defs>'
            f'{symbol_g("url(#g)", 0, 0, k)}<path fill="{fg}" d="{d1}"/><path fill="url(#t)" d="{d2}"/></svg>')
write('logo-horizontal-dark.svg', horizontal(True))
write('logo-horizontal-light.svg', horizontal(False))

# --- PNGs ---
def png(svg, name, px, bg=None):
    cmd = ['rsvg-convert', '-w', str(px), '-h', str(px), f'{OUT}/{svg}', '-o', f'{OUT}/{name}']
    if bg: cmd[1:1] = ['-b', bg]
    subprocess.run(cmd, check=True)
png('icon.svg', 'icon-512.png', 512); png('icon.svg', 'icon-192.png', 192)
png('maskable.svg', 'maskable-512.png', 512); png('maskable.svg', 'maskable-192.png', 192)
png('apple-touch.svg', 'apple-touch-icon.png', 180)
png('favicon.svg', 'favicon-32.png', 32)
# monochrome (Android themed icons): white symbol centred on transparent
mono = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">{symbol_g("#fff", (512-W*(512*.56/W))/2, (512-H*(512*.56/W))/2, 512*.56/W)}</svg>'
write('monochrome.svg', mono); png('monochrome.svg', 'monochrome-512.png', 512)
os.remove(f'{OUT}/apple-touch.svg')
print('built', sorted(os.listdir(OUT)))
