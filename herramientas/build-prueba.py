#!/usr/bin/env python3
"""Genera la versión de PRUEBA de la extensión a partir de extension/.

    python3 herramientas/build-prueba.py

Copia extension/ a extension-prueba/ (fuera de git) y la marca para que no se
confunda con la estable cuando ambas están instaladas a la vez:

  - Color naranja en vez de azul (panel, widget de la OJV e iconos).
  - Nombre "ProcuPro PRUEBA" y la versión visible en el panel, en el widget
    flotante de la OJV, en el título del icono y en chrome://extensions.
  - Insignia "TEST" sobre el icono de la barra.

extension/ sigue siendo la única fuente: no se edita la carpeta generada,
se vuelve a correr este script. Cada reemplazo exige encontrar su texto en el
original; si el código cambió y ya no calza, el script falla en vez de generar
una prueba a medio pintar.

Instalarla: chrome://extensions → Cargar descomprimida → extension-prueba/.
Al ser otra carpeta, Chrome le da otro ID y su almacenamiento es aparte: las
causas de la prueba no tocan las de la estable.
"""
import colorsys
import json
import shutil
import sys
from pathlib import Path

from PIL import Image

RAIZ = Path(__file__).resolve().parent.parent
ORIGEN = RAIZ / "extension"
DESTINO = RAIZ / "extension-prueba"

NARANJA = "#ea580c"
NARANJA_OSC = "#c2410c"

# Azules de la estable → naranjas (popup.html)
COLORES_PANEL = {
    "#2563eb": NARANJA,
    "#1d4ed8": NARANJA_OSC,
    "rgba(37,99,235,": "rgba(234,88,12,",
    "#bfcffd": "#fed7aa",
    "#eff4ff": "#fff7ed",
    "#eff6ff": "#fff7ed",
    "#93b4f8": "#fdba74",
    "#fafcff": "#fffaf5",
}
# Azules del widget y la barra del reproductor (content.js)
COLORES_WIDGET = {
    "#1a5fb4": NARANJA_OSC,
    "#1e6fd4": NARANJA,
    "rgba(26,95,180,": "rgba(194,65,12,",
    "#93b8e8": "#fdba74",
}


def reemplazar(texto, viejo, nuevo, archivo, minimo=1):
    n = texto.count(viejo)
    if n < minimo:
        sys.exit(f"✗ {archivo}: no se encontró {viejo!r} (¿cambió el original?)")
    return texto.replace(viejo, nuevo)


def main():
    manifest = json.loads((ORIGEN / "manifest.json").read_text())
    version = manifest["version"]
    etiqueta = f"PRUEBA v{version}"

    if DESTINO.exists():
        shutil.rmtree(DESTINO)
    shutil.copytree(ORIGEN, DESTINO, ignore=shutil.ignore_patterns(".DS_Store"))

    # ── manifest ─────────────────────────────────────────────────────────
    manifest["name"] = "ProcuPro PRUEBA"
    manifest["version_name"] = f"{version} PRUEBA"
    manifest["action"]["default_title"] = f"ProcuPro {etiqueta}"
    (DESTINO / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

    # ── panel (popup.html) ───────────────────────────────────────────────
    p = DESTINO / "popup.html"
    html = p.read_text()
    for viejo, nuevo in COLORES_PANEL.items():
        html = reemplazar(html, viejo, nuevo, "popup.html")
    html = reemplazar(html, "<title>ProcuPro</title>",
                      f"<title>ProcuPro {etiqueta}</title>", "popup.html")
    html = reemplazar(
        html, '<span class="brand-name">ProcuPro</span>',
        f'<span class="brand-name">ProcuPro</span>'
        f'<span class="pp-prueba">{etiqueta}</span>', "popup.html")
    estilo = f"""
/* ══ MARCA DE PRUEBA (la agrega herramientas/build-prueba.py) ═══════ */
header {{ border-top: 4px solid {NARANJA}; }}
.brand-col {{ flex-direction: row; align-items: center; gap: 8px; }}
.pp-prueba {{
  background: {NARANJA}; color: #fff; border-radius: 5px;
  font: 700 10px/1 'JetBrains Mono', monospace; letter-spacing: .04em;
  padding: 4px 7px; white-space: nowrap;
}}
</style>"""
    html = html.replace("</style>", estilo, 1)
    p.write_text(html)

    # ── widget y banners en la OJV (content.js) ──────────────────────────
    c = DESTINO / "content.js"
    js = c.read_text()
    for viejo, nuevo in COLORES_WIDGET.items():
        js = reemplazar(js, viejo, nuevo, "content.js")
    js = reemplazar(js, "strong.textContent = 'ProcuPro';",
                    f"strong.textContent = 'ProcuPro {etiqueta}';", "content.js")
    js = reemplazar(js, "<span>⚡ ProcuPro</span>",
                    f"<span>⚡ ProcuPro {etiqueta}</span>", "content.js")
    js = reemplazar(js, '<span id="fab-label">⚡ ProcuPro</span>',
                    f'<span id="fab-label">⚡ ProcuPro {etiqueta}</span>', "content.js")
    c.write_text(js)

    # ── avisos que el panel inyecta en la OJV y el TDLC (popup.js) ───────
    pj = DESTINO / "popup.js"
    js = pj.read_text()
    for viejo, nuevo in COLORES_WIDGET.items():
        if viejo in js:
            js = js.replace(viejo, nuevo)
    js = reemplazar(js, "strong.textContent = 'ProcuPro';",
                    f"strong.textContent = 'ProcuPro {etiqueta}';", "popup.js")
    pj.write_text(js)

    # ── insignia "TEST" sobre el icono de la barra ───────────────────────
    with (DESTINO / "background.js").open("a") as f:
        f.write(f"""
// ── Marca de prueba (la agrega herramientas/build-prueba.py) ──
chrome.action.setBadgeText({{ text: 'TEST' }});
chrome.action.setBadgeBackgroundColor({{ color: '{NARANJA}' }});
chrome.action.setBadgeTextColor?.({{ color: '#ffffff' }});
""")

    # ── iconos: azul → naranja girando el tono ───────────────────────────
    for icono in (DESTINO / "icons").glob("*.png"):
        img = Image.open(icono).convert("RGBA")
        px = img.load()
        for y in range(img.height):
            for x in range(img.width):
                r, g, b, a = px[x, y]
                h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
                if s > 0.25 and 0.5 < h < 0.75:          # solo los azules
                    # el azul del icono es oscuro: girado tal cual queda café,
                    # así que se aclara para que lea como naranja
                    h, v = 22 / 360, min(1.0, v * 1.6)
                    r, g, b = (round(k * 255) for k in colorsys.hsv_to_rgb(h, s, v))
                    px[x, y] = (r, g, b, a)
        img.save(icono)

    print(f"✓ {DESTINO.relative_to(RAIZ)}/ generada — ProcuPro {etiqueta}")


if __name__ == "__main__":
    main()
