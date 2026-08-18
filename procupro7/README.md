# ProcuPro

Extensión de Chrome (Manifest V3) para abogados y procuradores chilenos:
guarda y organiza causas judiciales, y autocompleta el formulario de búsqueda
de la Oficina Judicial Virtual (OJV) del Poder Judicial de Chile.

**Gratis, sin cuenta, sin límite de causas y de código abierto.**

## Sin servidor

ProcuPro no tiene backend ni cuentas de usuario. Tus causas se guardan
únicamente en el almacenamiento de tu navegador (IndexedDB y
`chrome.storage.local`) y **nunca salen de tu equipo**: la extensión no envía
datos a ningún servidor. Las únicas peticiones de red que hace van a la propia
OJV, y solo cuando tú buscas o autocompletas una causa.

Como no hay copia en la nube, **exporta tus causas a JSON de vez en cuando**
(botón *Exportar*). Es tu respaldo.

## Instalación

1. Descarga o clona este repositorio.
2. Abre `chrome://extensions` en Chrome (o el equivalente en Edge).
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. Haz clic en **Cargar descomprimida** y elige la carpeta `procupro7/`.
5. Fíjala en la barra de extensiones para acceder rápido al popup.

Para actualizar: vuelve a descargar y usa el botón de recargar (⟳) en
`chrome://extensions` sobre la tarjeta de ProcuPro.

## Funciones

- Autocompletado del formulario de búsqueda de la OJV en todas las
  competencias: Civil, Laboral, Cobranza, Apelaciones, Suprema y Penal.
  (Familia todavía no está soportado.)
- Botón flotante "Agregar a ProcuPro" sobre los resultados de la OJV, que
  guarda la causa con su carátula y tribunal ya cargados.
- Etiquetas múltiples por causa, filtros combinables (competencia, corte, año,
  abogado, prioridad), agrupación en secciones y vistas guardadas.
- Orden por prioridad, fecha de creación o carátula.
- Cliente, abogado, notas y prioridad Alta/Normal/Baja por causa.
- Exportar / importar en JSON, con detección de duplicados.

## Estructura

| Archivo | Qué hace |
|---|---|
| `manifest.json` | Configuración de la extensión (Manifest V3). |
| `content.js` | Autocompletado en la OJV + widget flotante para agregar causas. |
| `popup.html` / `popup.js` | Interfaz principal. |
| `sync.js` | Almacenamiento local (IndexedDB + `chrome.storage`). |
| `inject.js` | Puente para resolver el reCAPTCHA en el mundo principal de la página. |
| `tribunales.js` | Catálogo de cortes y tribunales por competencia. |

No hay service worker: la extensión no necesita correr nada en segundo plano.

## Permisos

- `storage` — guardar tus causas en el navegador.
- `activeTab` y `scripting` — autocompletar el formulario en la pestaña de la OJV.
- Acceso a `oficinajudicialvirtual.pjud.cl` y `ojv.pjud.cl` — los únicos sitios
  donde la extensión actúa.

## Licencia

MIT — ver [LICENSE](LICENSE).
