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

> En **Safari** la extensión mantiene el popup clásico: el panel lateral es una
> API que solo existe en Chrome.

1. Descarga el ZIP desde [procupro.cl](https://www.procupro.cl), o clona este
   repositorio y usa la carpeta `procupro7/` directamente.
2. Si bajaste el ZIP, **descomprímelo**: Chrome no acepta el archivo
   comprimido, necesita la carpeta.
3. Déjala donde se vaya a quedar. Chrome la lee desde esa ruta cada vez que
   arranca: si la borras o la mueves, la extensión deja de funcionar.
4. Abre `chrome://extensions` en Chrome (o el equivalente en Edge).
5. Activa **Modo de desarrollador** (arriba a la derecha).
6. Haz clic en **Cargar extensión sin empaquetar** y elige la **carpeta**.
7. Fíjala en la barra de extensiones: al hacer clic en el icono se abre el
   panel lateral.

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
- **Panel lateral:** ProcuPro se abre como panel a la derecha del navegador, no
  como popup. Se queda abierto mientras navegas por la OJV, así puedes lanzar
  una lista y seguir viendo tus causas al lado.
- **Listas de reproducción:** recorre tus causas abriéndolas una por una en la
  OJV — rellena el formulario, busca y abre la carpeta, espera a que la mires y
  sigue con la siguiente. Una barra sobre la OJV te deja pausar cuando notes un
  cambio, saltar adelante o atrás, y regular cuánto se queda en cada causa
  (de 2 segundos a 1 minuto; por defecto 2). Puedes reproducir lo que tengas filtrado en ese
  momento o guardar la selección como lista con nombre. **Cada lista guarda su
  propio orden:** el botón ☰ del chip abre un editor donde arrastras las causas
  (o usas las flechas) y esa secuencia queda fija para esa lista.
- **Dos vistas:** tarjetas (con notas y etiquetas a la vista) o lista compacta
  tipo carpeta de archivos, una causa por línea. El botón junto a "Agrupar"
  alterna entre ambas y recuerda tu elección. En lista, las acciones aparecen
  al pasar el mouse sobre la fila.
- Orden por prioridad, fecha de creación, carátula o **manual**: arrastra las
  causas en la lista para fijar tu propia secuencia. Funciona con filtros
  puestos (mover una causa no descoloca las que están ocultas) y el orden queda
  guardado. Al guardar una lista, se captura tal cual.
- Cliente, abogado, notas y prioridad Alta/Normal/Baja por causa.
- Exportar / importar en JSON, con detección de duplicados.

## Estructura

| Archivo | Qué hace |
|---|---|
| `manifest.json` | Configuración de la extensión (Manifest V3). |
| `content.js` | Autocompletado en la OJV + widget flotante para agregar causas. |
| `popup.html` / `popup.js` | Interfaz principal. |
| `sync.js` | Almacenamiento local (IndexedDB + `chrome.storage`). |
| `background.js` | Service worker mínimo: solo hace que el clic en el icono abra el panel lateral. |
| `inject.js` | Puente para resolver el reCAPTCHA en el mundo principal de la página. |
| `tribunales.js` | Catálogo de cortes y tribunales por competencia. |

El service worker existe solo para abrir el panel lateral al hacer clic en el
icono (`setPanelBehavior` no se puede llamar desde el panel mismo). No hace red,
no guarda nada y no escucha mensajes.

## Permisos

- `storage` — guardar tus causas en el navegador.
- `sidePanel` — abrir la interfaz como panel lateral.
- `activeTab` y `scripting` — autocompletar el formulario en la pestaña de la OJV.
- Acceso a `oficinajudicialvirtual.pjud.cl` y `ojv.pjud.cl` — los únicos sitios
  donde la extensión actúa.

## Licencia

MIT — ver [LICENSE](LICENSE).
