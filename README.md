# ProcuPro

Extensión de navegador para abogados y procuradores chilenos: guarda y organiza
causas judiciales, y autocompleta el formulario de búsqueda de la
[Oficina Judicial Virtual](https://oficinajudicialvirtual.pjud.cl) (OJV) del
Poder Judicial de Chile.

**Gratis, sin cuentas, sin límite de causas y de código abierto.**

👉 **[Descargar desde procupro.cl](https://www.procupro.cl)**

## Sin servidor

ProcuPro no tiene backend. Las causas se guardan únicamente en el
almacenamiento de tu navegador (IndexedDB y `chrome.storage.local`) y **nunca
salen de tu equipo**: no hay registro de usuarios, ni sincronización, ni
analítica, ni telemetría. Las únicas peticiones de red van a la propia OJV, y
solo cuando buscas o autocompletas una causa.

Como no existe copia en la nube, conviene exportar las causas a JSON de vez en
cuando (botón *Exportar*).

## Qué hace

- Autocompleta la búsqueda por Rol en Civil, Laboral, Cobranza, Corte de
  Apelaciones, Corte Suprema y Penal. *(Familia aún no está soportado.)*
- Botón flotante sobre los resultados de la OJV para guardar una causa con su
  carátula y tribunal ya cargados.
- Etiquetas múltiples, filtros combinables, agrupación en secciones y vistas
  guardadas.
- También guarda causas del Tribunal de Defensa de la Libre Competencia: la
  lupa las abre en la consulta pública del TDLC.
- Listas de reproducción: abre tus causas una por una en la OJV (rellenar,
  buscar y abrir la carpeta), con pausa y velocidad regulable, para revisar una
  tanda sin ir tecleando Rol por Rol. Cada lista guarda su propio orden.
- **La lista deja la revisión hecha:** mientras recorre las causas, ProcuPro
  anota lo que la carpeta muestra — última resolución, cuadernos y escritos que
  esperan providencia — y lo guarda en cada causa junto con su historial de
  movimientos. No consulta nada extra: lee lo que ya tienes a la vista.
- Se abre como panel lateral del navegador, no como popup: queda a la vista
  mientras trabajas en la OJV. *(En Safari sigue siendo popup.)*
- Orden por prioridad, fecha de creación o carátula.
- Exportar / importar en JSON, con detección de duplicados.

## Estructura del repositorio

| Carpeta | Qué es |
|---|---|
| [`extension/`](extension) | La extensión (Manifest V3). Es lo que se instala en Chrome o Edge — ver su [README](extension/README.md). |
| [`ProcuPro/`](ProcuPro) | Puerto a Safari **en beta**: app de macOS que empaqueta la misma extensión como Safari Web Extension (proyecto Xcode). Ver [Safari (beta)](#safari-beta). |
| [`procupro-landing/`](procupro-landing) | El sitio [procupro.cl](https://www.procupro.cl), estático y sin dependencias de JS. |
| [`herramientas/`](herramientas) | Scripts de apoyo. `build-prueba.py` genera la versión de PRUEBA (naranja) de la extensión en `extension-prueba/`. |

## Instalación

No está en la Chrome Web Store: se instala manualmente en menos de dos minutos.

1. Descarga el ZIP desde [procupro.cl](https://www.procupro.cl) o clona este
   repositorio.
2. **Descomprime el ZIP.** Queda una carpeta `procupro-extension`. Chrome no
   acepta el archivo comprimido: necesita la carpeta.
3. Déjala donde se vaya a quedar. Chrome la lee desde esa ruta cada vez que
   arranca: si la borras o la mueves, la extensión deja de funcionar.
4. Abre `chrome://extensions` (o `edge://extensions`).
5. Activa **Modo de desarrollador**, arriba a la derecha.
6. Pulsa **Cargar extensión sin empaquetar** y elige la **carpeta**, no el ZIP.
7. Fija ProcuPro en la barra. Al hacer clic en su icono se abre el panel lateral.

### Safari (beta)

El puerto a Safari empaqueta exactamente los mismos archivos que la versión de
Chrome y compila sin errores, pero **todavía no se ha probado contra la OJV
real**: trátalo como experimental. En particular está sin verificar el puente
de `inject.js` que resuelve el reCAPTCHA en Apelaciones, Suprema y Penal, que
es donde Safari más se aparta de Chrome.

Safari tampoco instala extensiones desde un ZIP, así que por ahora solo se usa
compilándola:

1. Abre `ProcuPro/ProcuPro.xcodeproj` en Xcode y ejecuta el esquema **ProcuPro**.
2. En Safari: Ajustes → Avanzado → **Mostrar funciones para desarrolladores web**.
3. Menú Desarrollo → **Permitir extensiones sin firmar** (se desactiva cada vez
   que reinicias Safari).
4. Activa ProcuPro en Ajustes → Extensiones.

## Aviso

ProcuPro es una herramienta de organización personal, sin relación ni convenio
con el Poder Judicial de Chile. No tiene acceso privilegiado a sus sistemas y
no garantiza la disponibilidad ni la exactitud de la información que entrega la
OJV. Se distribuye sin garantías: revisa siempre la fuente oficial.

## Licencia

[MIT](extension/LICENSE).
