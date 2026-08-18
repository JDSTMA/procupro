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
- Orden por prioridad, fecha de creación o carátula.
- Exportar / importar en JSON, con detección de duplicados.

## Estructura del repositorio

| Carpeta | Qué es |
|---|---|
| [`procupro7/`](procupro7) | La extensión (Manifest V3). Es lo que se instala en Chrome o Edge — ver su [README](procupro7/README.md). |
| [`ProcuPro/`](ProcuPro) | Puerto a Safari: app de macOS que empaqueta la misma extensión como Safari Web Extension (proyecto Xcode). |
| [`procupro-landing/`](procupro-landing) | El sitio [procupro.cl](https://www.procupro.cl), estático y sin dependencias de JS. |

## Instalación

No está en la Chrome Web Store: se instala manualmente en menos de dos minutos.

1. Descarga el ZIP desde [procupro.cl](https://www.procupro.cl) o clona este repositorio.
2. Abre `chrome://extensions` (o `edge://extensions`).
3. Activa **Modo de desarrollador**.
4. **Cargar descomprimida** → elige la carpeta `procupro7/`.

## Aviso

ProcuPro es una herramienta de organización personal, sin relación ni convenio
con el Poder Judicial de Chile. No tiene acceso privilegiado a sus sistemas y
no garantiza la disponibilidad ni la exactitud de la información que entrega la
OJV. Se distribuye sin garantías: revisa siempre la fuente oficial.

## Licencia

[MIT](procupro7/LICENSE).
