// popup.js — ProcuPro — UI del popup. Sin cuentas ni servidor:
// todas las causas viven en este navegador.

// ── Estado global ─────────────────────────────────────────────────────────────
let causas = [], carpetas = [], filteredCausas = [];
let editingId = null, deleteTargetId = null;
// Filtros combinables (multi-dimensión)
let filtroTags = [], filtroPrioridad = '', filtroAbogado = '';
let filtroCompetencia = '', filtroCorte = '', filtroAño = '', filtroTribunal = '';
let filtroRevError = false;          // sólo las que fallaron en la última revisión
let filtroNovedad = false;            // sólo las causas con novedad sin ver
let filtroMovimiento = '';           // '' | '1' (hoy) | '3' | '7' | '30': días hacia atrás

// Fecha (AAAAMMDD) del movimiento más reciente que se conoce de la causa, en
// cualquier cuaderno: resoluciones (Fec. Trámite) y escritos por resolver
// (fecha de ingreso). 0 si nunca se ha revisado.
function ddmmNum(f) { const x = String(f || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return x ? (+x[3]) * 10000 + (+x[2]) * 100 + (+x[1]) : 0; }
function ultimoMovNum(c) {
  let m = ddmmNum(c.ultimaResolucion && c.ultimaResolucion.fecha);
  (c.resolucionesCuadernos || []).forEach(r => { m = Math.max(m, ddmmNum(r && r.fecha)); });
  (c.escritosPorResolver || []).forEach(e => { m = Math.max(m, ddmmNum(e && e.fechaIngreso)); });
  return m;
}
// AAAAMMDD de hace (dias - 1) días: dias=1 es hoy.
function desdeNum(dias) {
  const d = new Date(); d.setDate(d.getDate() - (dias - 1));
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
// Icono del botón "revisar esta causa" (flecha circular).
const ICONO_REVISAR = '<svg class="ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
let agruparPor = '';                 // '' | tag | competencia | corte | tribunal | abogado | cliente | año | prioridad
let ordenPor   = 'prioridad';        // prioridad | movimiento | reciente | antigua | caratula | manual
let ordenManual = [];                // ids de causa en el orden fijado a mano
let vistaCompacta = false;           // false = tarjetas, true = lista tipo carpeta
let gruposColapsados = new Set();     // nombres de grupos colapsados
let vistas = [];                     // vistas guardadas [{name, filtros, agruparPor, ordenPor}]
let seleccion = new Set();            // ids de causas marcadas con la casilla
let selUltimoId = null;               // ancla para Mayús+clic (rango)
let formTags = [];                   // etiquetas de la causa que se edita en el formulario

// carpetas[] es la LISTA MAESTRA de etiquetas. Migra causas antiguas:
// si no tienen tags[], se siembra desde su carpeta única.
function migrarTags(lista) {
  (lista || []).forEach(c => {
    if (!Array.isArray(c.tags)) c.tags = c.carpeta ? [c.carpeta] : [];
    // Se eliminó la clasificación activa/archivada. Las causas archivadas pasan a
    // llevar la etiqueta "Archivada" (no se pierde la info) y vuelven a 'activa'.
    if (c.estado === 'archivada') {
      if (!c.tags.includes('Archivada')) c.tags.push('Archivada');
      c.estado = 'activa';
    }
  });
  return lista;
}

const $ = id => document.getElementById(id);
let _tToast = null;
const toast = (msg, type = 'ok') => {
  const t = $('toast');
  t.textContent = msg;
  t.className = type === 'error' ? 'show error' : 'show';
  // Un aviso nuevo reinicia el plazo: si no, el temporizador del anterior lo
  // escondería antes de tiempo (p. ej. el error de guardado tras "guardado ✓").
  clearTimeout(_tToast);
  _tToast = setTimeout(() => { t.className = ''; }, type === 'error' ? 5000 : 2500);
};
function generateId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function escHtml(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

// ══════════════════════════════════════════════════════════════════════════════
// ARRANQUE
// ══════════════════════════════════════════════════════════════════════════════
// ProcuPro no tiene cuentas ni servidor: todo vive en este navegador
// (IndexedDB + chrome.storage). No hay login que mostrar.
async function initMainScreen() {
  [causas, carpetas] = await Promise.all([loadCausas(), loadCarpetas()]);
  migrarTags(causas);
  await cargarVistas();
  await cargarListas();
  await cargarOrdenManual();
  await cargarVista();
  $('f-año').value = new Date().getFullYear();
  renderCarpetas();
  renderList();
  renderListas();

  procesarPendientesOJV();          // causas agregadas desde el widget de la OJV
  procesarPendientesResolucion();   // lo que anotó el reproductor mientras corría
  busIniciar();                     // búsqueda por nombre en curso o terminada
  revIniciar();                     // revisión en curso o resultados sin aplicar
  docIniciar();                     // resoluciones bajadas por la revisión, sin leer aún
}


// ══════════════════════════════════════════════════════════════════════════════
// PRIORIDAD
// ══════════════════════════════════════════════════════════════════════════════
let prioridadActual = 'Normal';
document.querySelectorAll('.prioridad-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.prioridad-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    prioridadActual = btn.dataset.val;
  });
});
function setPrioridad(val) {
  prioridadActual = val || 'Normal';
  document.querySelectorAll('.prioridad-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.val === prioridadActual);
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// CARPETAS
// ══════════════════════════════════════════════════════════════════════════════
// Renderiza la barra de ETIQUETAS (multi-selección) + reconstruye los dropdowns
// de filtro dinámicos + autocompletado del formulario + barra de vistas.
// carpetas[] = lista maestra de etiquetas.
function renderCarpetas() {
  // Asegurar que toda etiqueta usada por alguna causa esté en la lista maestra
  // (cubre la etiqueta "Archivada" migrada y cualquier etiqueta importada).
  causas.forEach(c => (c.tags || []).forEach(t => { if (t && !carpetas.includes(t)) carpetas.push(t); }));
  const bar = $('carpetasBar');
  bar.innerHTML = '';
  // Chip "Todas" → limpia filtroTags
  const todas = document.createElement('div');
  todas.className = 'carpeta-chip' + (filtroTags.length === 0 ? ' active' : '');
  todas.textContent = 'Todas';
  todas.addEventListener('click', () => { filtroTags = []; renderCarpetas(); renderList(); });
  bar.appendChild(todas);

  carpetas.forEach(c => {
    const chip = document.createElement('div');
    chip.className = 'carpeta-chip' + (filtroTags.includes(c) ? ' active' : '');
    chip.dataset.carpeta = c;
    chip.innerHTML = `<span class="carpeta-label">${escHtml(c)}</span>
      <span class="carpeta-edit" data-carpeta="${escHtml(c)}" title="Renombrar">✎</span>
      <span class="carpeta-delete" data-carpeta="${escHtml(c)}" title="Eliminar">×</span>`;
    chip.addEventListener('click', e => {
      if (e.target.classList.contains('carpeta-edit'))   { handleRenameCarpeta(c); return; }
      if (e.target.classList.contains('carpeta-delete')) { handleDeleteCarpeta(c); return; }
      // Toggle multi-selección (match ANY)
      if (filtroTags.includes(c)) filtroTags = filtroTags.filter(t => t !== c);
      else filtroTags = [...filtroTags, c];
      renderCarpetas(); renderList();
    });
    bar.appendChild(chip);
  });

  const addBtn = document.createElement('div');
  addBtn.className = 'carpeta-chip add';
  addBtn.id = 'btnNuevaCarpeta';
  addBtn.textContent = '+ Etiqueta';
  addBtn.addEventListener('click', () => $('carpetaModal').classList.add('open'));
  bar.appendChild(addBtn);

  // Autocompletado del input de etiquetas del formulario
  const dl = $('tagSugerencias');
  if (dl) { dl.innerHTML = ''; carpetas.forEach(c => { const o = document.createElement('option'); o.value = c; dl.appendChild(o); }); }

  // Dropdown de abogados (distinct)
  const abogados = [...new Set(causas.map(c => c.abogado).filter(Boolean))].sort();
  rebuildSelect('filtroAbogado', abogados, 'Todos los abogados');
  // Dropdown de cortes (distinct)
  const cortes = [...new Set(causas.map(c => c.corte).filter(Boolean))].sort();
  rebuildSelect('filtroCorte', cortes, 'Corte');
  // Dropdown de años (distinct, desc)
  const años = [...new Set(causas.map(c => String(c.año || '')).filter(Boolean))].sort((a, b) => b.localeCompare(a));
  rebuildSelect('filtroAño', años, 'Año');
  // Tribunales (distinct, en orden natural: 2º antes que 10º), con cuántas causas tiene cada uno.
  const porTribunal = {};
  causas.forEach(c => { const t = c.tribunal; if (t && t !== 'Todos') porTribunal[t] = (porTribunal[t] || 0) + 1; });
  const tribunales = Object.keys(porTribunal).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const selT = $('filtroTribunal');
  selT.innerHTML = '<option value="">Todos los tribunales</option>' +
    tribunales.map(t => `<option value="${escHtml(t)}">${escHtml(t)} (${porTribunal[t]})</option>`).join('');
  if (!tribunales.includes(filtroTribunal)) filtroTribunal = '';
  selT.value = filtroTribunal;

  renderFormTags();
  renderVistas();
}

// Reconstruye un <select> de filtro preservando el valor elegido si sigue válido.
function rebuildSelect(id, valores, placeholder) {
  const sel = $(id);
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = `<option value="">${placeholder}</option>`;
  valores.forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
  sel.value = valores.includes(prev) ? prev : '';
}

// ══════════════════════════════════════════════════════════════════════════════
// INPUT DE ETIQUETAS (formulario)  — formTags es el estado de la causa en edición
// ══════════════════════════════════════════════════════════════════════════════
function renderFormTags() {
  const wrap = $('f-tags-wrap');
  const input = $('f-tags-input');
  if (!wrap || !input) return;
  // Quitar chips previos (todo menos el input)
  wrap.querySelectorAll('.tag-input-chip').forEach(el => el.remove());
  formTags.forEach(t => {
    const chip = document.createElement('span');
    chip.className = 'tag-input-chip';
    chip.innerHTML = `${escHtml(t)} <span class="x" title="Quitar">×</span>`;
    chip.querySelector('.x').addEventListener('click', () => { formTags = formTags.filter(x => x !== t); renderFormTags(); });
    wrap.insertBefore(chip, input);
  });
}

function addFormTag(nombre) {
  const t = (nombre || '').trim();
  if (!t) return;
  if (!formTags.includes(t)) formTags.push(t);
  $('f-tags-input').value = '';
  renderFormTags();
}

(function bindTagInput() {
  const input = $('f-tags-input');
  if (!input) return;
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addFormTag(input.value); }
    else if (e.key === 'Backspace' && !input.value && formTags.length) { formTags.pop(); renderFormTags(); }
  });
  // Selección desde el datalist (autocompletado) dispara 'change'
  input.addEventListener('change', () => { if (input.value) addFormTag(input.value); });
  input.addEventListener('blur', () => { if (input.value.trim()) addFormTag(input.value); });
})();

// ══════════════════════════════════════════════════════════════════════════════
// VISTAS GUARDADAS  (combinaciones de filtros + agrupación)
// ══════════════════════════════════════════════════════════════════════════════
async function cargarVistas() {
  const r = await new Promise(res => chrome.storage.local.get(['procupro_vistas'], res));
  vistas = Array.isArray(r.procupro_vistas) ? r.procupro_vistas : [];
}
function persistVistas() {
  chrome.storage.local.set({ procupro_vistas: vistas });
}
function snapshotFiltros() {
  return {
    filtros: {
      tags: [...filtroTags], abogado: filtroAbogado, prioridad: filtroPrioridad,
      competencia: filtroCompetencia, corte: filtroCorte,
      'año': filtroAño, tribunal: filtroTribunal, movimiento: filtroMovimiento, q: $('searchInput').value,
    },
    agruparPor,
    ordenPor,
  };
}
function aplicarVista(v) {
  const f = v.filtros || {};
  filtroTags        = Array.isArray(f.tags) ? [...f.tags] : [];
  filtroAbogado     = f.abogado     || '';
  filtroPrioridad   = f.prioridad   || '';
  filtroCompetencia = f.competencia || '';
  filtroCorte       = f.corte       || '';
  filtroAño         = f['año']      || '';
  filtroTribunal    = f.tribunal    || '';
  filtroMovimiento  = f.movimiento || '';
  agruparPor        = v.agruparPor  || '';
  ordenPor          = v.ordenPor    || 'prioridad';
  // Reflejar en los controles
  $('searchInput').value      = f.q || '';
  $('filtroAbogado').value    = filtroAbogado;
  $('filtroPrioridad').value  = filtroPrioridad;
  $('filtroCompetencia').value= filtroCompetencia;
  $('filtroCorte').value      = filtroCorte;
  $('filtroAño').value        = filtroAño;
  $('filtroTribunal').value   = filtroTribunal;
  $('filtroMovimiento').value = filtroMovimiento;
  $('agruparPor').value       = agruparPor;
  $('ordenPor').value         = ordenPor;
  gruposColapsados.clear();
  renderCarpetas(); renderList();
}
function renderVistas() {
  const bar = $('vistasBar');
  if (!bar) return;
  bar.innerHTML = '';
  vistas.forEach((v, i) => {
    const chip = document.createElement('div');
    chip.className = 'vista-chip';
    chip.innerHTML = `<svg class="ic" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg> <span class="vname">${escHtml(v.name)}</span> <span class="vx" title="Eliminar vista">×</span>`;
    chip.querySelector('.vname').addEventListener('click', () => aplicarVista(v));
    chip.querySelector('.vx').addEventListener('click', e => { e.stopPropagation(); vistas.splice(i, 1); persistVistas(); renderVistas(); toast('Vista eliminada'); });
    bar.appendChild(chip);
  });
  const add = document.createElement('div');
  add.className = 'vista-chip add';
  add.innerHTML = `<svg class="ic" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Guardar vista`;
  add.addEventListener('click', () => { $('inputNuevaVista').value = ''; $('vistaModal').classList.add('open'); setTimeout(() => $('inputNuevaVista').focus(), 30); });
  bar.appendChild(add);
}
function guardarVistaActual(nombre) {
  const n = (nombre || '').trim();
  if (!n) return;
  vistas.push({ name: n, ...snapshotFiltros() });
  persistVistas();
  renderVistas();
  toast(`Vista "${n}" guardada`);
}
$('btnConfirmVista').addEventListener('click', () => { guardarVistaActual($('inputNuevaVista').value); $('vistaModal').classList.remove('open'); });
$('btnCancelVista').addEventListener('click', () => $('vistaModal').classList.remove('open'));
$('btnCancelVistaX').addEventListener('click', () => $('vistaModal').classList.remove('open'));

// ══════════════════════════════════════════════════════════════════════════════
// LISTAS DE REPRODUCCIÓN
// ══════════════════════════════════════════════════════════════════════════════
//
// El popup solo arma la lista y la deja en chrome.storage; quien la reproduce
// es el content script de la OJV (este popup se cierra al abrir la pestaña).

let listas = [];                     // [{ id, nombre, causas: [...] }]
const VELOCIDADES = [
  { ms: 2000,  label: '2s por causa'  },
  { ms: 3000,  label: '3s por causa'  },
  { ms: 5000,  label: '5s por causa'  },
  { ms: 8000,  label: '8s por causa'  },
  { ms: 15000, label: '15s por causa' },
  { ms: 30000, label: '30s por causa' },
  { ms: 60000, label: '1 min por causa' },
];

async function cargarListas() {
  const r = await new Promise(res => chrome.storage.local.get(['procupro_listas', 'procupro_playlist_vel'], res));
  listas = Array.isArray(r.procupro_listas) ? r.procupro_listas : [];
  const sel = $('velReproduccion');
  if (sel && !sel.options.length) {
    VELOCIDADES.forEach(v => {
      const o = document.createElement('option');
      o.value = String(v.ms);
      o.textContent = v.label;
      sel.appendChild(o);
    });
    sel.value = String(r.procupro_playlist_vel || 2000);
    sel.addEventListener('change', () => {
      chrome.storage.local.set({ procupro_playlist_vel: parseInt(sel.value, 10) });
    });
  }
}
function persistListas() {
  chrome.storage.local.set({ procupro_listas: listas });
}

// Solo los campos que necesita el autocompletado de la OJV, más la carátula
// para poder mostrar en el reproductor qué causa está abierta.
function causaParaPlaylist(c) {
  return {
    id: c.id, rit: c.rit, 'año': c['año'], competencia: c.competencia,
    corte: c.corte, codCorte: c.codCorte, tribunal: c.tribunal, tribunalValue: c.tribunalValue,
    libro: c.libro, tipoBusqueda: c.tipoBusqueda || '', caratula: c.caratula || '',
  };
}

// Con causas marcadas, Reproducir y Revisar trabajan sólo con ellas (en el
// orden de la lista); sin marcas, con todo lo que deja ver el filtro.
function causasParaAccion() {
  const lista = filteredCausas || [];
  return seleccion.size ? lista.filter(c => seleccion.has(c.id)) : lista;
}
function actualizarPlayCount() {
  const base = causasParaAccion();
  const n = base.length;
  const el = $('playCount'); if (el) el.textContent = String(n);
  const btn = $('btnReproducir'); if (btn) btn.disabled = n === 0;
  const nr = base.filter(c => c.competencia !== 'TDLC').length;
  const rc = $('revCount'); if (rc) rc.textContent = String(nr);
  const rb = $('btnRevisar'); if (rb) rb.disabled = nr === 0;
  const sel = seleccion.size > 0;
  if (btn) btn.title = sel ? 'Abrir una por una las causas seleccionadas en la OJV' : 'Abrir una por una las causas filtradas en la OJV';
  if (rb) rb.title = sel ? 'Revisar en la OJV, sin abrirlas, sólo las causas seleccionadas' : 'Revisar en la OJV, sin abrirlas, si las causas filtradas tienen resoluciones o escritos nuevos';
}

function renderListas() {
  const cont = $('listasChips');
  if (!cont) return;
  cont.innerHTML = '';
  listas.forEach((l, i) => {
    const chip = document.createElement('div');
    chip.className = 'vista-chip lista-chip';
    chip.innerHTML = `<svg class="ic" width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> <span class="lname"></span> <span class="lcount"></span> <span class="vord" title="Cambiar el orden de reproducción">☰</span> <span class="vx" title="Eliminar lista">×</span>`;
    chip.querySelector('.lname').textContent  = l.nombre;
    chip.querySelector('.lcount').textContent = `(${l.causas.length})`;
    chip.querySelector('.lname').addEventListener('click', () => reproducir(l.causas, l.nombre));
    chip.querySelector('.vord').addEventListener('click', e => { e.stopPropagation(); abrirOrden(i); });
    chip.querySelector('.vx').addEventListener('click', e => {
      e.stopPropagation();
      listas.splice(i, 1); persistListas(); renderListas();
      toast('Lista eliminada');
    });
    cont.appendChild(chip);
  });
  const add = document.createElement('div');
  add.className = 'vista-chip add';
  add.innerHTML = `<svg class="ic" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Guardar lista`;
  add.addEventListener('click', () => {
    if (!filteredCausas || !filteredCausas.length) { toast('No hay causas filtradas para guardar'); return; }
    $('inputNuevaLista').value = '';
    $('listaModal').classList.add('open');
    setTimeout(() => $('inputNuevaLista').focus(), 30);
  });
  cont.appendChild(add);
  actualizarPlayCount();
}

function guardarListaActual(nombre) {
  const n = (nombre || '').trim();
  if (!n) return;
  listas.push({
    id: 'l' + Date.now(),
    nombre: n,
    causas: filteredCausas.map(causaParaPlaylist),
  });
  persistListas();
  renderListas();
  toast(`Lista "${n}" guardada con ${filteredCausas.length} causas`);
}

// Deja la lista en storage y abre/activa la pestaña de la OJV. El content
// script la reclama y empieza a reproducir.
async function reproducir(causasArr, nombre) {
  // El reproductor recorre la OJV; las causas del TDLC no están ahí.
  const todas = causasArr || [];
  const lista = todas.filter(c => c.competencia !== 'TDLC').map(c => (c.competencia ? causaParaPlaylist(c) : c));
  if (!lista.length) { toast(todas.length ? 'Las causas del TDLC no se reproducen: ábrelas con la lupa' : 'No hay causas para reproducir'); return; }
  if (lista.length < todas.length) toast(`Se omiten ${todas.length - lista.length} causa(s) del TDLC`);

  const dwellMs = parseInt(($('velReproduccion') || {}).value || '2000', 10);
  // El interruptor de "todos los cuadernos" vive en la barra de la OJV; su
  // última elección se respeta en la lista siguiente.
  const pref = await new Promise(res => chrome.storage.local.get(['procupro_playlist_cuadernos'], res));
  const playlist = {
    nombre: nombre || 'Filtro actual',
    causas: lista,
    idx: 0,
    estado: 'play',
    dwellMs,
    owner: null,       // la reclama la pestaña de la OJV que la tome primero
    error: null,
    resumen: null,
    iniciadaEn: Date.now(),
    todosLosCuadernos: !!pref.procupro_playlist_cuadernos,
  };

  chrome.storage.local.set({ procupro_playlist: playlist }, activarOJV);
}

// Lleva a la pestaña de la OJV (o abre una) para que tome lo que el panel dejó
// en storage: la lista de reproducción o la búsqueda por nombre.
// Ojo: al actualizar la extensión, Chrome NO recarga las pestañas abiertas; la
// de la OJV queda con el content script viejo, desconectado, y nunca ve el
// encargo (el panel se queda en "Esperando la pestaña de la OJV…"). Por eso se
// le pregunta si está viva y, si no contesta, se recarga.
function activarOJV() {
  chrome.tabs.query({ url: '*://oficinajudicialvirtual.pjud.cl/*' }, tabs => {
    if (!tabs.length) { chrome.tabs.create({ url: 'https://oficinajudicialvirtual.pjud.cl/indexN.php' }); return; }
    const id = tabs[0].id;
    chrome.tabs.update(id, { active: true });
    chrome.tabs.sendMessage(id, { action: 'ping' }, r => {
      if (chrome.runtime.lastError || !r || !r.ok) chrome.tabs.reload(id);
    });
  });
}

$('btnReproducir').addEventListener('click', () => reproducir(causasParaAccion(), seleccion.size ? 'Selección' : 'Filtro actual'));
$('btnConfirmLista').addEventListener('click', () => {
  guardarListaActual($('inputNuevaLista').value);
  $('listaModal').classList.remove('open');
});
$('btnCancelLista').addEventListener('click',  () => $('listaModal').classList.remove('open'));
$('btnCancelListaX').addEventListener('click', () => $('listaModal').classList.remove('open'));

$('inputNuevaVista').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnConfirmVista').click(); });

function handleRenameCarpeta(nombre) {
  $('inputNuevaCarpeta').value = nombre;
  $('carpetaModal').dataset.renaming = nombre;
  $('carpetaModalTitle').textContent = 'Renombrar etiqueta';
  $('carpetaModal').classList.add('open');
}
function handleDeleteCarpeta(nombre) {
  if (!confirm(`¿Eliminar la etiqueta "${nombre}"? Se quitará de todas las causas que la tengan.`)) return;
  carpetas = carpetas.filter(c => c !== nombre);
  causas.forEach(c => {
    if (Array.isArray(c.tags)) c.tags = c.tags.filter(t => t !== nombre);
    if (c.carpeta === nombre) c.carpeta = (c.tags && c.tags[0]) || '';
  });
  filtroTags = filtroTags.filter(t => t !== nombre);
  persistAndSync(() => { renderCarpetas(); renderList(); toast(`Etiqueta "${nombre}" eliminada`); });
}

$('btnCancelCarpetaX').addEventListener('click', () => {
  $('carpetaModal').classList.remove('open');
  $('inputNuevaCarpeta').value = '';
  delete $('carpetaModal').dataset.renaming;
  $('carpetaModalTitle').textContent = 'Nueva etiqueta';
});
$('btnCancelCarpeta').addEventListener('click', () => {
  $('carpetaModal').classList.remove('open');
  $('inputNuevaCarpeta').value = '';
  delete $('carpetaModal').dataset.renaming;
  $('carpetaModalTitle').textContent = 'Nueva etiqueta';
});
$('btnConfirmCarpeta').addEventListener('click', () => {
  const nombre = $('inputNuevaCarpeta').value.trim();
  if (!nombre) return;
  const renaming = $('carpetaModal').dataset.renaming;
  if (renaming) {
    const idx = carpetas.indexOf(renaming);
    if (idx > -1) carpetas[idx] = nombre;
    causas.forEach(c => {
      if (Array.isArray(c.tags)) c.tags = c.tags.map(t => t === renaming ? nombre : t);
      if (c.carpeta === renaming) c.carpeta = nombre;
    });
    filtroTags = filtroTags.map(t => t === renaming ? nombre : t);
    delete $('carpetaModal').dataset.renaming;
    $('carpetaModalTitle').textContent = 'Nueva etiqueta';
    persistAndSync(() => { renderCarpetas(); renderList(); toast(`Etiqueta renombrada a "${nombre}"`); });
  } else {
    if (!carpetas.includes(nombre)) {
      carpetas.push(nombre);
      persistAndSync(() => { renderCarpetas(); renderList(); });
    }
    toast(`Etiqueta "${nombre}" creada`);
  }
  $('carpetaModal').classList.remove('open');
  $('inputNuevaCarpeta').value = '';
});
$('inputNuevaCarpeta').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnConfirmCarpeta').click(); });

// ══════════════════════════════════════════════════════════════════════════════
// RENDER LISTA
// ══════════════════════════════════════════════════════════════════════════════

// Ordena in situ según el selector de orden. Las causas viejas o importadas
// pueden no traer createdAt: se mandan al final para no mezclarlas arriba.
function ordenarCausas(lista) {
  const PRIO = { Alta: 0, Normal: 1, Baja: 2 };

  // Orden manual: manda la posición guardada en ordenManual. Lo que no esté
  // ahí (causas nuevas) va al final, conservando su orden relativo.
  if (ordenPor === 'manual') {
    const pos = new Map(ordenManual.map((id, i) => [id, i]));
    lista.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Infinity) -
                         (pos.has(b.id) ? pos.get(b.id) : Infinity));
    return;
  }

  const creada = c => (typeof c.createdAt === 'number' && isFinite(c.createdAt)) ? c.createdAt : null;

  if (ordenPor === 'movimiento') {
    // Las sin revisar (0) quedan al final.
    lista.sort((a, b) => ultimoMovNum(b) - ultimoMovNum(a));
    return lista;
  }

  if (ordenPor === 'reciente' || ordenPor === 'antigua') {
    const desc = ordenPor === 'reciente';
    lista.sort((a, b) => {
      const ta = creada(a), tb = creada(b);
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;          // sin fecha → al final
      if (tb === null) return -1;
      return desc ? tb - ta : ta - tb;
    });
  } else if (ordenPor === 'caratula') {
    lista.sort((a, b) => (a.caratula || '').localeCompare(b.caratula || '', 'es', { sensitivity: 'base' }));
  } else {
    lista.sort((a, b) => (PRIO[a.prioridad] ?? 1) - (PRIO[b.prioridad] ?? 1));
  }
  return lista;
}

function renderList() {
  const q = $('searchInput').value.trim().toLowerCase();

  const movDesde = filtroMovimiento ? desdeNum(+filtroMovimiento) : 0;
  filteredCausas = causas.filter(c => {
    // Etiquetas: visible si tiene ALGUNA de las seleccionadas (match ANY)
    if (filtroTags.length) {
      const ct = Array.isArray(c.tags) ? c.tags : [];
      if (!filtroTags.some(t => ct.includes(t))) return false;
    }
    if (filtroAbogado     && c.abogado     !== filtroAbogado)       return false;
    if (filtroPrioridad   && c.prioridad   !== filtroPrioridad)     return false;
    if (filtroCompetencia && c.competencia !== filtroCompetencia)   return false;
    if (filtroCorte       && c.corte       !== filtroCorte)         return false;
    if (filtroAño         && String(c.año || '') !== filtroAño)     return false;
    if (filtroTribunal    && c.tribunal    !== filtroTribunal)      return false;
    if (filtroNovedad     && !c.novedad)                            return false;
    if (filtroRevError    && c.revisionEstado !== 'error')           return false;
    if (filtroMovimiento  && ultimoMovNum(c) < movDesde)              return false;
    if (q) {
      const haystack = [c.caratula, c.rit, c.tribunal, c.cliente, c.abogado, c.notas, (c.tags || []).join(' ')].join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  ordenarCausas(filteredCausas);
  actualizarPlayCount();
  podarSeleccion();
  pintarFiltrosBadge();

  const total = causas.length;
  if($('causaCount')) $('causaCount').textContent = `${total} causa${total !== 1 ? 's' : ''}`;

  const list = $('causaList');
  if (filteredCausas.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-linecap="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg></div>
      <p>${(q || filtroNovedad || filtroRevError || filtroMovimiento || filtroTags.length || filtroAbogado || filtroPrioridad || filtroCompetencia || filtroCorte || filtroAño || filtroTribunal) ? 'Sin resultados para estos filtros.' : 'Aún no tienes causas guardadas.<br>Usa "+ Agregar" para comenzar.'}</p></div>`;
    return;
  }

  // Lista plana
  if (!agruparPor) {
    list.innerHTML = filteredCausas.map(tarjetaHTML()).join('');
    return;
  }

  // Lista agrupada en secciones colapsables
  const grupos = {};
  filteredCausas.forEach(c => grupoKeys(c, agruparPor).forEach(k => { (grupos[k] = grupos[k] || []).push(c); }));
  const nombres = Object.keys(grupos).sort(ordenarGrupos(agruparPor));
  list.innerHTML = nombres.map(nombre => {
    const colapsado = gruposColapsados.has(nombre);
    return `
    <div class="group-section${colapsado ? ' collapsed' : ''}">
      <div class="group-header" data-grupo="${escHtml(nombre)}">
        <svg class="chev ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>
        <span class="group-name">${escHtml(nombre)}</span>
        <span class="group-count">${grupos[nombre].length}</span>
      </div>
      <div class="group-body">${grupos[nombre].map(tarjetaHTML()).join('')}</div>
    </div>`;
  }).join('');
  list.querySelectorAll('.group-header').forEach(h => {
    h.addEventListener('click', () => {
      const g = h.dataset.grupo;
      if (gruposColapsados.has(g)) gruposColapsados.delete(g); else gruposColapsados.add(g);
      h.parentElement.classList.toggle('collapsed');
    });
  });
}

// Devuelve el/los grupo(s) a los que pertenece una causa según el modo de agrupación.
// Para 'tag' una causa puede caer en varios grupos (uno por etiqueta).
function grupoKeys(c, modo) {
  if (modo === 'tag') {
    const ts = Array.isArray(c.tags) ? c.tags : [];
    return ts.length ? ts : ['(Sin etiqueta)'];
  }
  const valor = {
    competencia: c.competencia, corte: c.corte, tribunal: c.tribunal,
    abogado: c.abogado, cliente: c.cliente,
    'año': String(c.año || ''), prioridad: c.prioridad || 'Normal',
  }[modo];
  if (valor && String(valor).trim()) return [String(valor)];
  const nombre = { competencia:'competencia', corte:'corte', tribunal:'tribunal', abogado:'abogado', cliente:'cliente', 'año':'año' }[modo] || 'dato';
  return [`(Sin ${nombre})`];
}

// Ordena nombres de grupo: "(Sin …)" al final; años descendente; resto alfabético.
function ordenarGrupos(modo) {
  return (a, b) => {
    const av = a.startsWith('('), bv = b.startsWith('(');
    if (av !== bv) return av ? 1 : -1;
    if (modo === 'año') return b.localeCompare(a);
    return a.localeCompare(b, 'es');
  };
}

// HTML de una tarjeta de causa (reutilizado en lista plana y agrupada).
// Devuelve la plantilla activa según la vista elegida.
function tarjetaHTML() { return vistaCompacta ? causaRowHTML : causaCardHTML; }

// ── Escritos por resolver, legibles ─────────────────────────────────────────
// La OJV a veces lista como "por resolver" escritos de hace años que nadie va a
// proveer ya (causas viejas, cuadernos cerrados). No se borran ni se ocultan:
// se apartan bajo "antiguos" para que los recientes, que sí importan, se vean.
const ESCRITO_ANTIGUO_DIAS = 180;

/** Días desde una fecha DD/MM/AAAA hasta hoy (null si no se puede leer). */
function diasDesde(f) {
  const x = String(f || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!x) return null;
  const d = new Date(+x[3], +x[2] - 1, +x[1]);
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  return Math.round((hoy - d) / 86400000);
}

/** "hoy", "ayer", "hace 3 días", "hace 2 semanas", "hace 5 meses", "hace 2 años". */
function haceCuanto(f) {
  const d = diasDesde(f);
  if (d === null) return '';
  if (d <= 0) return 'hoy';
  if (d === 1) return 'ayer';
  if (d < 14) return `hace ${d} días`;
  if (d < 60) return `hace ${Math.floor(d / 7)} semanas`;
  if (d < 730) { const m = Math.floor(d / 30.44); return `hace ${m} ${m === 1 ? 'mes' : 'meses'}`; }
  return `hace ${Math.floor(d / 365.25)} años`;
}

/** Separa los escritos en recientes y antiguos, los más nuevos primero. Sin fecha cuenta como reciente. */
function escritosPartidos(c) {
  const lista = (Array.isArray(c.escritosPorResolver) ? c.escritosPorResolver : []).slice()
    .sort((a, b) => ddmmNum(b && b.fechaIngreso) - ddmmNum(a && a.fechaIngreso));
  const recientes = [], antiguos = [];
  lista.forEach(e => {
    const d = diasDesde(e && e.fechaIngreso);
    (d !== null && d > ESCRITO_ANTIGUO_DIAS ? antiguos : recientes).push(e);
  });
  return { recientes, antiguos };
}

/** Una línea por escrito: tipo · solicitante · hace cuánto (fecha y cuaderno en el título). */
function escritoLineaHTML(e, conCuaderno) {
  const tipo = (e.tipo || 'Escrito').replace(/\s+/g, ' ').trim();
  const titulo = [e.fechaIngreso, e.cuaderno, e.doc ? 'Doc. ' + e.doc : ''].filter(Boolean).join(' · ');
  return `<li title="${escHtml(titulo)}"><span class="esc-tipo">${escHtml(tipo)}</span>`
    + (e.solicitante ? ` <span class="esc-solic">· ${escHtml(e.solicitante)}</span>` : '')
    + (conCuaderno && e.cuaderno ? ` <span class="esc-solic">· ${escHtml(e.cuaderno)}</span>` : '')
    + (e.fechaIngreso ? ` <span class="esc-hace">${escHtml(haceCuanto(e.fechaIngreso))}</span>` : '')
    + '</li>';
}

const ESCRITOS_A_LA_VISTA = 3;

/** Título del ⏳ de la vista de lista: sólo los escritos recientes ('' si no hay). */
function escritosRecientesTitulo(c) {
  const { recientes } = escritosPartidos(c);
  if (!recientes.length) return '';
  return `${recientes.length} escrito${recientes.length > 1 ? 's' : ''} por resolver:\n`
    + recientes.slice(0, 5).map(e => `• ${(e.tipo || 'Escrito').trim()}${e.fechaIngreso ? ' — ' + haceCuanto(e.fechaIngreso) : ''}`).join('\n')
    + (recientes.length > 5 ? `\n… y ${recientes.length - 5} más` : '');
}

function escritosHTML(c) {
  const { recientes, antiguos } = escritosPartidos(c);
  if (!recientes.length && !antiguos.length) return '';
  const varios = new Set([...recientes, ...antiguos].map(e => e.cuaderno || '')).size > 1;
  const n = recientes.length;
  let h = '<div class="causa-escritos">';
  if (n) {
    h += `<div class="esc-titulo">⏳ ${n} escrito${n > 1 ? 's' : ''} por resolver</div><ul class="esc-lista">`;
    h += recientes.slice(0, ESCRITOS_A_LA_VISTA).map(e => escritoLineaHTML(e, varios)).join('');
    h += '</ul>';
    if (n > ESCRITOS_A_LA_VISTA) {
      h += `<details class="esc-mas"><summary>y ${n - ESCRITOS_A_LA_VISTA} más</summary><ul class="esc-lista">`
        + recientes.slice(ESCRITOS_A_LA_VISTA).map(e => escritoLineaHTML(e, varios)).join('') + '</ul></details>';
    }
  }
  if (antiguos.length) {
    h += `<details class="esc-antiguos"><summary>${antiguos.length} escrito${antiguos.length > 1 ? 's' : ''} sin proveer de hace más de 6 meses</summary><ul class="esc-lista">`
      + antiguos.map(e => escritoLineaHTML(e, varios)).join('') + '</ul></details>';
  }
  return h + '</div>';
}

// Línea de estado que dejó el reproductor: última resolución y escritos que
// esperan providencia. Si la causa nunca se ha reproducido, no muestra nada.
function estadoRevisionHTML(c) {
  const ur = c.ultimaResolucion;
  const escritos = Array.isArray(c.escritosPorResolver) ? c.escritosPorResolver : [];
  if (!ur && !escritos.length) return resolucionDocHTML(c);
  const cuad = (c.resolucionesCuadernos || []).length;
  const detalle = [ur && ur.tipo, ur && ur.descripcion].filter(Boolean).join(' — ');
  return `
    ${ur ? `<div class="causa-res"><span class="causa-res-fecha">${escHtml(ur.fecha || '')}</span> ${escHtml(detalle)}
      ${ur.cuaderno && cuad > 1 ? `<span class="causa-res-cuad">${escHtml(ur.cuaderno)}</span>` : ''}</div>` : ''}
    ${escritosHTML(c)}
    ${resolucionDocHTML(c)}`;
}

function causaCardHTML(c) {
  const PRIOS_VALIDAS = ['alta', 'normal', 'baja'];
  const prioRaw = (c.prioridad || '').toLowerCase();
  const prioSafe = PRIOS_VALIDAS.includes(prioRaw) ? prioRaw : 'normal';
  const prioClass = `prioridad-${prioSafe}`;
  const safeId = escHtml(c.id);

  // Chips de etiquetas (clicables → filtran) + badges de prioridad
  const chips = [];
  if (c.novedad) chips.push(`<span class="tag tag-novedad" data-action="visto" data-id="${safeId}" title="Marcar como vista">● Novedad</span>`);
  (Array.isArray(c.tags) ? c.tags : []).forEach(t =>
    chips.push(`<span class="tag tag-etiqueta" data-action="filtrar-tag" data-tag="${escHtml(t)}"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-etiqueta"/></svg> ${escHtml(t)}</span>`));
  if (c.prioridad === 'Alta') chips.push(`<span class="tag tag-alta"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-estrella"/></svg> Alta</span>`);
  if (c.prioridad === 'Baja') chips.push(`<span class="tag tag-baja"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-circulo"/></svg> Baja</span>`);

  return `
    <div class="causa-card ${prioClass}${c.novedad ? ' con-novedad' : ''}${seleccion.has(c.id) ? ' sel' : ''}" data-id="${safeId}" draggable="true">
      <div class="causa-header">
        <span class="sel-check" data-action="seleccionar" data-id="${safeId}" title="Seleccionar (Mayús+clic: un rango)"></span>
        <div style="min-width:0;flex:1">
          ${c.caratula ? `<div class="causa-caratula">${escHtml(c.caratula)}</div>` : ''}
          <div class="causa-rit">Rol ${escHtml(prefijoRol(c))}${escHtml(c.rit)} <span class="causa-año">/ ${escHtml(String(c.año || ''))}</span></div>
          ${c.tribunal && c.tribunal !== 'Todos' ? `<div class="causa-meta">🏛 ${escHtml(c.tribunal)}</div>` : ''}
          ${c.cliente ? `<div class="causa-meta">👤 ${escHtml(c.cliente)}</div>` : ''}
          ${c.abogado ? `<div class="causa-meta"><svg class="ic" width="11" height="11" viewBox="0 0 24 24"><use href="#i-persona"/></svg> ${escHtml(c.abogado)}</div>` : ''}
        </div>
        <div class="causa-actions">
          <button class="btn-icon ojv" data-action="autocompletar" data-id="${safeId}" title="Autocompletar en OJV (solo rellenar)"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lupa"/></svg></button>
          <button class="btn-icon ojv2" data-action="autocompletar-completo" data-id="${safeId}" title="Autocompletar + Buscar + Abrir causa"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lupa-mas"/></svg></button>
          ${c.competencia !== 'TDLC' ? `<button class="btn-icon" data-action="revisar" data-id="${safeId}" title="Revisar esta causa en la OJV">${ICONO_REVISAR}</button>` : ''}
          <button class="btn-icon" data-action="editar" data-id="${safeId}" title="Editar"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lapiz"/></svg></button>
          <button class="btn-icon danger" data-action="eliminar" data-id="${safeId}" title="Eliminar"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-tacho"/></svg></button>
        </div>
      </div>
      ${c.revisionEstado === 'error' ? `<div class="causa-rev-error">⚠ La última revisión falló: ${escHtml(c.revisionError || 'la OJV no respondió')}</div>` : ''}
      ${estadoRevisionHTML(c)}
      ${c.novedad && (c.novedadDetalle || []).length ? `<div class="causa-novedad-det">● ${escHtml(c.novedadDetalle.join(' · '))}</div>` : ''}
      ${c.notas ? `<div class="causa-notas">📝 ${escHtml(c.notas)}</div>` : ''}
      ${chips.length ? `<div class="causa-tags">${chips.join('')}</div>` : ''}
    </div>`;
}

// Fila compacta: una causa por línea, como un archivo en una carpeta. Conserva
// la clase .causa-card a propósito — el arrastre y la delegación de clics
// buscan ese selector, así ambas vistas comparten exactamente la misma lógica.
function causaRowHTML(c) {
  const PRIOS = ['alta', 'normal', 'baja'];
  const prioRaw = (c.prioridad || '').toLowerCase();
  const prioSafe = PRIOS.includes(prioRaw) ? prioRaw : 'normal';
  const safeId = escHtml(c.id);
  const meta = [c.tribunal && c.tribunal !== 'Todos' ? c.tribunal : '', c.abogado || '']
                 .filter(Boolean).join(' · ');
  const btn = (accion, titulo, svg, cls) =>
    `<button class="btn-icon ${cls || ''}" data-action="${accion}" data-id="${safeId}" title="${titulo}">${svg}</button>`;
  const lupa  = '<svg class="ic" width="12" height="12" viewBox="0 0 24 24"><use href="#i-lupa"/></svg>';
  const lupa2 = '<svg class="ic" width="12" height="12" viewBox="0 0 24 24"><use href="#i-lupa-mas"/></svg>';
  const lapiz = '<svg class="ic" width="12" height="12" viewBox="0 0 24 24"><use href="#i-lapiz"/></svg>';
  const tacho = '<svg class="ic" width="12" height="12" viewBox="0 0 24 24"><use href="#i-tacho"/></svg>';
  return `
    <div class="causa-card causa-row prioridad-${prioSafe}${c.novedad ? ' con-novedad' : ''}${seleccion.has(c.id) ? ' sel' : ''}" data-id="${safeId}" draggable="true">
      <span class="sel-check" data-action="seleccionar" data-id="${safeId}" title="Seleccionar (Mayús+clic: un rango)"></span>
      <span class="row-prio" title="Prioridad ${escHtml(c.prioridad || 'Normal')}"></span>
      ${c.novedad ? `<span class="row-nov" data-action="visto" data-id="${safeId}" title="Novedad${(c.novedadDetalle || []).length ? ': ' + escHtml(c.novedadDetalle.join(' · ')) : ''} — clic para marcarla como vista"></span>` : ''}
      <span class="row-txt">
        <span class="row-cara">${escHtml(c.caratula || '(sin carátula)')}</span>
        ${meta ? `<span class="row-meta">${escHtml(meta)}</span>` : ''}
      </span>
      ${(c.ultimaResolucion || {}).fecha ? `<span class="row-fecha" title="${escHtml([(c.ultimaResolucion.tipo || ''), (c.ultimaResolucion.descripcion || '')].filter(Boolean).join(' — '))}">${escHtml(c.ultimaResolucion.fecha)}</span>` : ''}
      ${c.revisionEstado === 'error' ? `<span class="row-esc" title="La última revisión falló: ${escHtml(c.revisionError || 'la OJV no respondió')}">⚠</span>` : ''}
      ${escritosRecientesTitulo(c) ? `<span class="row-esc" title="${escHtml(escritosRecientesTitulo(c))}">⏳</span>` : ''}
      <span class="row-rol">${escHtml(prefijoRol(c))}${escHtml(c.rit)}-${escHtml(String(c.año || ''))}</span>
      <span class="row-acciones">
        ${btn('autocompletar-completo', 'Autocompletar + Buscar + Abrir causa', lupa2, 'ojv2')}
        ${btn('autocompletar', 'Solo rellenar en la OJV', lupa, 'ojv')}
        ${c.competencia !== 'TDLC' ? btn('revisar', 'Revisar esta causa en la OJV', ICONO_REVISAR) : ''}
        ${btn('editar', 'Editar', lapiz)}
        ${btn('eliminar', 'Eliminar', tacho, 'danger')}
      </span>
    </div>`;
}

// ── Filtros ───────────────────────────────────────────────────────────────────
// Rebote: con cientos de causas, repintar en cada tecla hace que escribir se
// sienta pegajoso. 120 ms es imperceptible al tipear y ahorra casi todos los
// repintados de una palabra.
let _tBusqueda = null;
$('searchInput').addEventListener('input', () => {
  clearTimeout(_tBusqueda);
  _tBusqueda = setTimeout(renderList, 120);
});
$('filtroAbogado').addEventListener('change', () => { filtroAbogado = $('filtroAbogado').value; renderList(); });
$('filtroPrioridad').addEventListener('change', () => { filtroPrioridad = $('filtroPrioridad').value; renderList(); });
$('filtroCompetencia').addEventListener('change', () => { filtroCompetencia = $('filtroCompetencia').value; renderList(); });
$('filtroCorte').addEventListener('change', () => { filtroCorte = $('filtroCorte').value; renderList(); });
$('filtroAño').addEventListener('change', () => { filtroAño = $('filtroAño').value; renderList(); });
$('filtroTribunal').addEventListener('change', () => { filtroTribunal = $('filtroTribunal').value; renderList(); });
$('filtroMovimiento').addEventListener('change', () => { filtroMovimiento = $('filtroMovimiento').value; renderList(); revPintar(); });
$('agruparPor').addEventListener('change', () => { agruparPor = $('agruparPor').value; gruposColapsados.clear(); renderList(); });
$('ordenPor').addEventListener('change', () => { ordenPor = $('ordenPor').value; renderList(); });


// ══════════════════════════════════════════════════════════════════════════════
// FILTROS PLEGABLES
// ══════════════════════════════════════════════════════════════════════════════
// Filtros, orden y agrupación viven en un panel que se abre con el botón
// "Filtros" del buscador. Cerrado, el número del botón avisa cuántos filtros
// siguen aplicados, para que la lista recortada no confunda.
function filtrosActivos() {
  return [filtroAbogado, filtroPrioridad, filtroMovimiento, filtroCompetencia, filtroCorte, filtroAño, filtroTribunal, agruparPor]
    .filter(Boolean).length;
}
function pintarFiltrosBadge() {
  const n = filtrosActivos();
  const b = $('filtrosBadge');
  b.textContent = n || '';
  b.classList.toggle('on', n > 0);
}
function abrirFiltros(abierto) {
  $('filtrosPanel').classList.toggle('abierto', abierto);
  $('btnFiltros').classList.toggle('abierto', abierto);
}
chrome.storage.local.get(['procupro_filtros_abiertos'], r => abrirFiltros(!!r.procupro_filtros_abiertos));
$('btnFiltros').addEventListener('click', () => {
  const abierto = !$('filtrosPanel').classList.contains('abierto');
  abrirFiltros(abierto);
  chrome.storage.local.set({ procupro_filtros_abiertos: abierto });
});

// ══════════════════════════════════════════════════════════════════════════════
// SELECCIÓN MÚLTIPLE (modelo Gmail)
// ══════════════════════════════════════════════════════════════════════════════
// Casilla en cada causa; Mayús+clic marca un rango; la casilla de la barra
// marca o desmarca todas las que se ven. Con algo marcado, la barra ofrece
// Etiquetar (agregar/quitar etiquetas), Mover a (cambiar de etiqueta) y
// Eliminar. Sólo cuenta lo que está a la vista: al filtrar, lo que queda
// oculto se desmarca, para no tocar causas que el usuario no está viendo.
function podarSeleccion() {
  if (seleccion.size) {
    const visibles = new Set(filteredCausas.map(c => c.id));
    seleccion.forEach(id => { if (!visibles.has(id)) seleccion.delete(id); });
  }
  pintarSelBar();
}
function causasSeleccionadas() { return causas.filter(c => seleccion.has(c.id)); }

function pintarSelBar() {
  const n = seleccion.size, total = filteredCausas.length;
  const bar = $('selBar');
  bar.classList.toggle('activa', n > 0);
  $('causaList').classList.toggle('seleccionando', n > 0);
  const m = $('selMaster');
  m.classList.toggle('todo', n > 0 && n === total);
  m.classList.toggle('parcial', n > 0 && n < total);
  m.title = n === total && n ? 'Quitar la selección' : `Seleccionar las ${total} que se ven`;
  $('selTxt').textContent = n
    ? `${n} seleccionada${n !== 1 ? 's' : ''}`
    : `${total} causa${total !== 1 ? 's' : ''}${total !== causas.length ? ` de ${causas.length}` : ''}`;
  if (!n) cerrarSelMenu();
  actualizarPlayCount();
}

// Marca o desmarca sin repintar la lista entera (con cientos de causas se nota).
function marcarEnDOM(id, on) {
  $('causaList').querySelectorAll(`.causa-card[data-id="${CSS.escape(id)}"]`)
    .forEach(el => el.classList.toggle('sel', on));
}
function clicSeleccion(id, rango) {
  const on = !seleccion.has(id);
  if (rango && selUltimoId) {
    const ids = filteredCausas.map(c => c.id);
    const a = ids.indexOf(selUltimoId), b = ids.indexOf(id);
    if (a !== -1 && b !== -1) {
      ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => {
        if (on) seleccion.add(x); else seleccion.delete(x);
        marcarEnDOM(x, on);
      });
      selUltimoId = id;
      pintarSelBar();
      return;
    }
  }
  if (on) seleccion.add(id); else seleccion.delete(id);
  marcarEnDOM(id, on);
  selUltimoId = id;
  pintarSelBar();
}
function limpiarSeleccion() {
  seleccion.clear(); selUltimoId = null;
  $('causaList').querySelectorAll('.causa-card.sel').forEach(el => el.classList.remove('sel'));
  pintarSelBar();
}
$('selMaster').addEventListener('click', () => {
  if (seleccion.size && seleccion.size === filteredCausas.length) { limpiarSeleccion(); return; }
  filteredCausas.forEach(c => seleccion.add(c.id));
  $('causaList').querySelectorAll('.causa-card').forEach(el => el.classList.add('sel'));
  pintarSelBar();
});
$('selCerrar').addEventListener('click', limpiarSeleccion);
// Mayús+clic seleccionaría el texto entre las dos causas; se evita.
$('causaList').addEventListener('mousedown', e => { if (e.shiftKey && e.target.closest('.sel-check')) e.preventDefault(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !seleccion.size) return;
  if (document.querySelector('.modal-overlay.open')) return;
  if ($('selMenu').classList.contains('open')) { cerrarSelMenu(); return; }
  limpiarSeleccion();
});

$('selEliminar').addEventListener('click', () => {
  const n = seleccion.size;
  if (!n) return;
  cerrarSelMenu();
  deleteTargetId = new Set(seleccion);
  $('deleteModalTitle').textContent = n === 1 ? 'Eliminar causa' : `Eliminar ${n} causas`;
  $('deleteModalTxt').textContent = n === 1
    ? '¿Seguro que deseas eliminar esta causa? Esta acción no se puede deshacer.'
    : `¿Seguro que deseas eliminar las ${n} causas seleccionadas? Esta acción no se puede deshacer.`;
  $('deleteModal').classList.add('open');
});

// ── Menús Etiquetar / Mover a ─────────────────────────────────────────────────
let selMenuModo = null;   // 'etiquetar' | 'mover'
function cerrarSelMenu() { $('selMenu').classList.remove('open'); selMenuModo = null; }
document.addEventListener('click', e => {
  if (!selMenuModo) return;
  if (e.target.closest('#selMenu, #selEtiquetar, #selMover')) return;
  cerrarSelMenu();
});
$('selEtiquetar').addEventListener('click', () => selMenuModo === 'etiquetar' ? cerrarSelMenu() : abrirSelMenu('etiquetar'));
$('selMover').addEventListener('click', () => selMenuModo === 'mover' ? cerrarSelMenu() : abrirSelMenu('mover'));

function abrirSelMenu(modo) {
  selMenuModo = modo;
  const menu = $('selMenu');
  const sel = causasSeleccionadas();
  const items = carpetas.map(t => {
    const cuantas = sel.filter(c => (c.tags || []).includes(t)).length;
    const est = cuantas === 0 ? '' : cuantas === sel.length ? 'todo' : 'parcial';
    return `<div class="sel-menu-item" data-tag="${escHtml(t)}">
      ${modo === 'etiquetar' ? `<span class="sel-check ${est}"></span>` : '<svg class="ic" width="12" height="12" viewBox="0 0 24 24"><use href="#i-etiqueta"/></svg>'}
      <span>${escHtml(t)}</span></div>`;
  }).join('');
  const desde = filtroTags.length ? filtroTags.join(', ') : 'todas sus etiquetas';
  menu.innerHTML = `
    <div class="sel-menu-tit">${modo === 'etiquetar' ? 'Etiquetar como' : `Mover (sale de ${escHtml(desde)})`}</div>
    ${items || '<div class="sel-menu-tit" style="text-transform:none">Aún no hay etiquetas</div>'}
    ${modo === 'mover' ? '<div class="sel-menu-item" data-tag="" data-sin="1"><span style="width:12px"></span><span style="color:var(--muted)">Sin etiqueta</span></div>' : ''}
    <div class="sel-menu-sep"></div>
    <input type="text" id="selMenuNueva" placeholder="Nueva etiqueta y Enter…" maxlength="40">`;
  menu.classList.add('open');

  menu.querySelectorAll('.sel-menu-item').forEach(it => it.addEventListener('click', () => {
    const t = it.dataset.tag;
    if (modo === 'etiquetar') alternarEtiqueta(t);
    else moverA(it.dataset.sin ? '' : t);
  }));
  $('selMenuNueva').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const nombre = e.target.value.trim();
    if (!nombre) return;
    if (!carpetas.includes(nombre)) carpetas.push(nombre);
    if (modo === 'etiquetar') {
      // Etiqueta nueva: se pone a todas (no hay nada que alternar).
      causasSeleccionadas().forEach(c => { if (!(c.tags || []).includes(nombre)) c.tags = [...(c.tags || []), nombre]; c.carpeta = c.tags[0] || ''; });
      guardarCambioSeleccion(`Etiqueta "${nombre}" agregada a ${seleccion.size}`, true);
    } else moverA(nombre);
  });
}

// Gmail: si todas las marcadas ya la tienen, se quita; si no, se agrega a todas.
function alternarEtiqueta(t) {
  const sel = causasSeleccionadas();
  const todas = sel.every(c => (c.tags || []).includes(t));
  sel.forEach(c => {
    const tags = (c.tags || []).filter(x => x !== t);
    if (!todas) tags.push(t);
    c.tags = tags; c.carpeta = tags[0] || '';
  });
  guardarCambioSeleccion(todas ? `"${t}" quitada de ${sel.length}` : `"${t}" agregada a ${sel.length}`, true);
}

// Mover a: sale de las etiquetas que se están viendo (o de todas, si se ven
// Todas) y entra a la elegida. '' = dejarlas sin etiqueta.
function moverA(t) {
  const sel = causasSeleccionadas();
  sel.forEach(c => {
    let tags = filtroTags.length ? (c.tags || []).filter(x => !filtroTags.includes(x)) : [];
    if (t && !tags.includes(t)) tags.push(t);
    c.tags = tags; c.carpeta = tags[0] || '';
  });
  const n = sel.length;
  cerrarSelMenu();
  // Tras mover, las causas suelen salir de la vista actual: la selección se
  // vacía como en Gmail.
  seleccion.clear(); selUltimoId = null;
  guardarCambioSeleccion(`${n} causa${n !== 1 ? 's' : ''} movida${n !== 1 ? 's' : ''} a ${t ? `"${t}"` : 'Sin etiqueta'}`, false);
}

function guardarCambioSeleccion(msg, reabrir) {
  const modo = selMenuModo;
  persistAndSync(() => {
    renderCarpetas(); renderList();
    toast(msg);
    if (reabrir && modo && seleccion.size) abrirSelMenu(modo);
  });
}

// ── Tabs ──────────────────────────────────────────────────────────────────────
// Una sola carga de tribunales.js; los callbacks que llegan mientras carga se
// encolan y corren en el orden en que se pidieron (el de editar una causa debe
// correr DESPUÉS del de la pestaña, o éste le borra el tribunal recién puesto).
let _tribunalesCargado = false;
let _tribunalesEspera = null;
function cargarTribunalesJS(cb) {
  if (_tribunalesCargado) { if (cb) cb(); return; }
  if (_tribunalesEspera) { if (cb) _tribunalesEspera.push(cb); return; }
  _tribunalesEspera = cb ? [cb] : [];
  const s = document.createElement('script');
  s.src = 'tribunales.js';
  s.onload = () => {
    _tribunalesCargado = true;
    const cbs = _tribunalesEspera; _tribunalesEspera = null;
    cbs.forEach(f => { try { f(); } catch (e) { console.error(e); } });
  };
  s.onerror = () => { _tribunalesEspera = null; };
  document.head.appendChild(s);
}

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    $(`panel-${tab.dataset.tab}`).classList.add('active');
    if (tab.dataset.tab === 'lista') renderList();
    if (tab.dataset.tab === 'agregar') cargarTribunalesJS(actualizarTribunales);
    if (tab.dataset.tab === 'buscar') { cargarTribunalesJS(busEstimar); busPintar(); }
  });
});

// ── Acciones en tarjetas ──────────────────────────────────────────────────────
$('causaList').addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  // Click en chip de etiqueta → alternar ese filtro (no requiere causa)
  if (action === 'filtrar-tag') {
    e.stopPropagation();
    const t = btn.dataset.tag;
    if (filtroTags.includes(t)) filtroTags = filtroTags.filter(x => x !== t);
    else filtroTags = [...filtroTags, t];
    renderCarpetas(); renderList();
    return;
  }
  if (action === 'seleccionar') { e.stopPropagation(); clicSeleccion(id, e.shiftKey); return; }
  const causa = causas.find(c => c.id === id);
  if (!causa) return;
  if (action === 'visto') { e.stopPropagation(); marcarVista(causa); return; }
  if (action === 'revisar') { e.stopPropagation(); revisar([causa]); return; }
  if (action === 'resumir') {
    e.stopPropagation();
    // El clic es el gesto que Chrome exige para descargar el modelo la primera vez.
    iaActualizarEstado().then(st => {
      if (st === 'unavailable') { toast('Este Chrome no tiene el modelo local disponible', 'error'); renderList(); return; }
      resumirCausa(causa.id, true);
    });
    return;
  }
  // Abrir la causa en la OJV cuenta como haberla visto.
  if (action === 'autocompletar' || action === 'autocompletar-completo') marcarVista(causa);
  if (action === 'autocompletar') handleAutocompletar(causa, false);
  if (action === 'autocompletar-completo') handleAutocompletar(causa, true);
  if (action === 'editar')        handleEditar(causa);
  if (action === 'eliminar')      handleEliminar(id);
});

// ══════════════════════════════════════════════════════════════════════════════
// TRIBUNAL DINÁMICO (igual al original)
// ══════════════════════════════════════════════════════════════════════════════
function actualizarTribunales() {
  if (typeof TRIBUNALES === 'undefined') return;
  const comp  = $('f-competencia').value;
  const corte = $('f-corte').value;
  const sel   = $('f-tribunal');
  const hint  = $('tribunalHint');
  sel.innerHTML = '';
  const esSuprema     = comp === 'Corte Suprema';
  const esApelaciones = comp === 'Corte Apelaciones';
  if (esSuprema || esApelaciones || comp === 'TDLC') { sel.disabled = true; hint.textContent = ''; hint.className = 'tribunal-hint'; return; }
  const porCorte = TRIBUNALES[comp];
  if (!comp || !porCorte) { sel.innerHTML = '<option value="">— Selecciona Competencia primero —</option>'; sel.disabled = true; hint.textContent = ''; return; }
  if (!corte) { sel.innerHTML = '<option value="">— Selecciona Corte primero —</option>'; sel.disabled = true; hint.textContent = ''; return; }
  const lista = porCorte[corte] || [];
  if (lista.length === 0) { sel.innerHTML = '<option value="">— Sin tribunales registrados —</option>'; sel.disabled = true; hint.textContent = '⚠ Escribe el tribunal en Notas.'; hint.className = 'tribunal-hint warn'; return; }
  sel.innerHTML = '<option value="">— Seleccionar tribunal —</option>';
  lista.forEach(t => { const o = document.createElement('option'); o.value = t; o.textContent = t; sel.appendChild(o); });
  sel.disabled = false;
  hint.textContent = `✓ ${lista.length} tribunales disponibles`;
  hint.className = 'tribunal-hint ok';
}

const LIBROS_APELACIONES = ['Todos','Civil','Familia','Laboral - Cobranza','Penal','Contencioso Administrativo','Tributario Y Aduanero','Protección','Amparo','Policia Local','Exhorto','Ley De Navegación','Ambiental','Traspaso Corte Marcial','Ministro Primera Instancia Y Fuero','Com. Lib. Cond.'];
const LIBROS_PENAL = ['Ordinaria','Exhorto','Administrativa','Extradición','Militar'];

// Tribunal de Defensa de la Libre Competencia: no está en la OJV, tiene su
// propia consulta pública (consultas.tdlc.cl). El rol lleva delante el tipo
// de causa (C-540-2025), que en ProcuPro se guarda en "Libro / Tipo".
// [iniciales, nombre en el buscador del TDLC, id de procedimiento]
const TDLC_ORIGEN = 'https://consultas.tdlc.cl';
const TDLC_TIPOS = [
  ['C', 'Contencioso', 3],
  ['NC', 'No Contencioso', 2],
  ['CIP', 'Contencioso Indemnización de Perjuicios', 8],
  ['ERN', 'Expediente Recomendación Normativa', 6],
  ['NCA', 'Nombramiento Comisión Arbitral', 4],
  ['RRE', 'Recurso de Revisión Especial', 9],
  ['AE', 'Acuerdo Extrajudicial', 1],
  ['OP', 'Autorizaciones 39, F)', 7],
  ['39Ter', 'ART39Ter', 10],
  ['DES-SA', 'Desarchivo', 14],
];
function prefijoRol(c) {
  return c.competencia === 'TDLC' && c.libro ? c.libro + '-' : '';
}

$('f-competencia').addEventListener('change', () => {
  const comp = $('f-competencia').value;
  const esSuprema     = comp === 'Corte Suprema';
  const esApelaciones = comp === 'Corte Apelaciones';
  const esPenal       = comp === 'Penal';
  const esTDLC        = comp === 'TDLC';
  const usaSelect     = esApelaciones || esPenal || esTDLC;

  // Corte: se oculta para Suprema y TDLC
  $('grupo-corte').classList.toggle('campo-oculto', esSuprema || esTDLC);
  if (esSuprema || esTDLC) $('f-corte').value = '';

  // Tribunal: se oculta para Suprema, Apelaciones y TDLC (Penal SÍ usa tribunal)
  $('grupo-tribunal').classList.toggle('campo-oculto', esSuprema || esApelaciones || esTDLC);
  if (esSuprema || esApelaciones || esTDLC) $('f-tribunal').value = '';

  // Libro/Tipo: se oculta solo para Suprema
  $('grupo-libro').classList.toggle('campo-oculto', esSuprema);
  if (esSuprema) {
    $('f-libro-text').value = '';
    $('f-libro-select').value = '';
  }

  // Mostrar desplegable para Apelaciones y Penal; input texto para el resto
  $('f-libro-text').style.display   = usaSelect ? 'none' : '';
  $('f-libro-select').style.display = usaSelect ? '' : 'none';
  if (usaSelect) {
    const sel = $('f-libro-select');
    const prev = sel.value;
    sel.innerHTML = '';
    if (esApelaciones) { const o = document.createElement('option'); o.value = ''; o.textContent = '— Seleccionar —'; sel.appendChild(o); }
    if (esTDLC) {
      TDLC_TIPOS.forEach(([ini, nombre]) => {
        const o = document.createElement('option'); o.value = ini; o.textContent = `${ini} · ${nombre}`; sel.appendChild(o);
      });
      sel.value = TDLC_TIPOS.some(t => t[0] === prev) ? prev : 'C';
    } else {
      (esPenal ? LIBROS_PENAL : LIBROS_APELACIONES).forEach(t => {
        const o = document.createElement('option'); o.value = t; o.textContent = t; sel.appendChild(o);
      });
      sel.value = esPenal ? (LIBROS_PENAL.includes(prev) ? prev : 'Ordinaria') : prev;
    }
  }

  const selTipo = $('f-tipoBusqueda');
  selTipo.innerHTML = '';
  if (esSuprema) {
    [['Recurso Corte Suprema', true], ['Recurso Corte Apelaciones', false], ['Expediente de 1ª Instancia', false], ['Caratulado Recurso Corte Suprema', false]]
      .forEach(([t, s]) => { const o = document.createElement('option'); o.value = t; o.textContent = t; if (s) o.selected = true; selTipo.appendChild(o); });
  } else if (esApelaciones) {
    [['Recurso Corte Apelaciones', true], ['Expediente de 1ª Instancia', false]]
      .forEach(([t, s]) => { const o = document.createElement('option'); o.value = t; o.textContent = t; if (s) o.selected = true; selTipo.appendChild(o); });
  } else {
    const o = document.createElement('option'); o.value = ''; o.textContent = '— No aplica —'; selTipo.appendChild(o);
  }
  actualizarTribunales();
});
$('f-corte').addEventListener('change', actualizarTribunales);

// ══════════════════════════════════════════════════════════════════════════════
// AUTOCOMPLETAR OJV (igual al original)
// ══════════════════════════════════════════════════════════════════════════════
$('btnAbrirOJV').addEventListener('click', () => {
  chrome.tabs.query({ url: '*://oficinajudicialvirtual.pjud.cl/*' }, tabs => {
    if (tabs.length > 0) { chrome.tabs.update(tabs[0].id, { active: true }); }
    else { chrome.tabs.create({ url: 'https://oficinajudicialvirtual.pjud.cl/indexN.php' }); }
  });
});

function handleAutocompletar(causa, completo = false) {
  if (causa.competencia === 'TDLC') { handleAutocompletarTDLC(causa, completo); return; }
  // Si hay un barrido o una revisión corriendo en la OJV, que se aparten:
  // la lupa del usuario tiene prioridad (ver marcarManual en content.js).
  chrome.storage.local.set({ procupro_ojv_manual: Date.now() });
  chrome.tabs.query({ url: '*://oficinajudicialvirtual.pjud.cl/*' }, tabs => {
    if (tabs.length > 0) {
      chrome.scripting.executeScript({ target: { tabId: tabs[0].id }, func: ojvAutocompletar, args: [causa, completo] }, () => {
        chrome.tabs.update(tabs[0].id, { active: true });
        toast(`Autocompletando Rol ${causa.rit}…`);
      });
    } else {
      chrome.tabs.create({ url: 'https://oficinajudicialvirtual.pjud.cl/indexN.php' }, () => {
        chrome.storage.local.set({ procupro_pending: causa }, () => toast('Abriendo OJV… se autocompletará al cargar'));
      });
    }
  });
}

function ojvAutocompletar(causa, completo = false) {
  // Unifica el ordinal y quita acentos: la OJV mezcla "2\u00ba"/"2\u00b0" y no es
  // consistente con las tildes ("C.A. de Chillan", "Gar. de Cha\u00f1aral").
  function norm(s) {
    return s.trim().toLowerCase()
      .replace(/[\u00ba\u00b0]/g, '\u00ba')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  function selectOpt(sel, value) {
    if (!sel || !value) return false;
    const val = norm(value);
    for (let o of sel.options) { if (norm(o.text) === val) { sel.value = o.value; fire(sel); return true; } }
    for (let o of sel.options) { if (norm(o.text).includes(val)) { sel.value = o.value; fire(sel); return true; } }
    return false;
  }
  function fire(el) { el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true })); }
  function fillInput(el, val) {
    if (!el) return;
    el.focus();
    try { const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value'); d.set.call(el, String(val)); } catch(e) { el.value = String(val); }
    fire(el); el.blur();
  }
  function getSelects() { return Array.from(document.querySelectorAll('select')).filter(s => s.offsetParent !== null && !s.disabled); }
  function delay(ms) { return new Promise(r => setTimeout(r, ms)); }
  async function waitSel(idx, min = 2, tries = 30) { for (let i = 0; i < tries; i++) { const ss = getSelects(); if (ss[idx] && ss[idx].options.length >= min) return ss[idx]; await delay(300); } return getSelects()[idx] || null; }

  async function run() {
    const esSuprema     = (causa.competencia || '').toLowerCase().includes('suprema');
    const esApelaciones = (causa.competencia || '').toLowerCase().includes('apelacion');

    // 1. Competencia
    const sComp = await waitSel(0, 2);
    if (!sComp) { banner('No se encontró el campo Competencia', false); return; }
    if (!selectOpt(sComp, causa.competencia)) { banner('Opción no encontrada: ' + causa.competencia, false); return; }
    await delay(1000);

    // 2. Corte
    if (!esSuprema && causa.corte) {
      const sC = await waitSel(1, 2);
      if (sC) { selectOpt(sC, causa.corte); await delay(1000); }
    } else { await delay(300); }

    // 3. Tribunal (solo para no-Suprema y no-Apelaciones)
    if (!esSuprema && !esApelaciones && causa.tribunal && causa.tribunal !== 'Todos') {
      const sT = await waitSel(2, 2);
      if (sT) { selectOpt(sT, causa.tribunal); await delay(500); }
    }

    // 4. Tipo Busqueda
    // Para Apelaciones: setear valor SIN disparar change (el handler resetea Corte)
    if (causa.tipoBusqueda) {
      if (esApelaciones) {
        const selTipo = document.getElementById('conTipoBusApe');
        if (selTipo) {
          const val = norm(causa.tipoBusqueda);
          for (let o of selTipo.options) {
            if (norm(o.text) === val || norm(o.text).includes(val)) { selTipo.value = o.value; break; }
          }
          await delay(200);
        }
      } else {
        const ss = getSelects();
        const idx = esSuprema ? 1 : 3;
        if (ss[idx]) { selectOpt(ss[idx], causa.tipoBusqueda); await delay(400); }
      }
    }

    // 5. Año PRIMERO — su handler blur puede disparar cmbTipos.php en la OJV
    const anio = causa.año || causa.anio || '';
    const iAnio = document.getElementById('conEraCausa');
    if (iAnio) fillInput(iAnio, anio);

    // 6. Rol
    const iRol = document.getElementById('conRolCausa');
    if (iRol) fillInput(iRol, causa.rit);

    // 7. Libro/Tipo para Apelaciones
    if (esApelaciones && causa.libro) {
      const sLibro = document.getElementById('conTipoCausa');

      // Esperar hasta 3s a que la OJV cargue las opciones (via blur del año u otro handler)
      for (let i = 0; i < 15; i++) {
        if (sLibro && sLibro.options.length > 1) break;
        await delay(200);
      }

      // Si la OJV no las cargo sola, hacerlo nosotros via fetch
      if (!sLibro || sLibro.options.length <= 1) {
        const elComp  = document.getElementById('competencia');
        const elCorte = document.getElementById('conCorte');
        const codComp  = elComp  ? elComp.value  : '2';
        const codCorte = elCorte ? elCorte.value : '0';
        const codAnho  = String(anio || new Date().getFullYear());
        try {
          const resp = await fetch('/ADIR_871/json/cmbTipos.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
            credentials: 'include',
            body: 'codCompetencia=' + encodeURIComponent(codComp) + '&codCorte=' + encodeURIComponent(codCorte) + '&codAnho=' + encodeURIComponent(codAnho)
          });
          const html = await resp.text();
          if (sLibro && html && html.includes('option')) {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            sLibro.innerHTML = '';
            doc.querySelectorAll('option').forEach(opt => {
              const o = document.createElement('option');
              o.value = opt.value;
              o.textContent = opt.textContent;
              sLibro.appendChild(o);
            });
          }
        } catch(e) { /* silencioso en producción */ }
      }

      // Seleccionar libro con match exacto, luego parcial
      if (sLibro && sLibro.options.length > 1) {
        const libroNorm = norm(causa.libro);
        let found = false;
        for (let o of sLibro.options) {
          if (norm(o.text) === libroNorm) { sLibro.value = o.value; found = true; break; }
        }
        if (!found) {
          for (let o of sLibro.options) {
            if (norm(o.text).includes(libroNorm)) { sLibro.value = o.value; found = true; break; }
          }
        }
        if (found) {
          if (window.jQuery) { window.jQuery(sLibro).trigger('change'); }
          else { fire(sLibro); }
          await delay(200);
        }
      }
    }

    // 8. Libro para tribunales ordinarios/laborales
    if (!esSuprema && !esApelaciones && causa.libro) {
      const ss = getSelects();
      const sL = ss[ss.length - 1];
      if (sL && !sL.disabled) { selectOpt(sL, causa.libro); }
    }

    // Hacer clic en Buscar + abrir resultado (solo si modo completo)
    let abierta = false;
    if (completo) {
      const btnBuscar = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"]'))
        .find(b => /buscar/i.test(b.textContent || b.value));
      if (btnBuscar) {
        await delay(300);
        btnBuscar.click();
        // Esperar que carguen los resultados y hacer clic en la primera lupa
        for (let i = 0; i < 30; i++) {
          await delay(300);
          const lupa = document.querySelector('a.toggle-modal');
          if (lupa) { lupa.click(); abierta = true; break; }
        }
      }
    }

    const rol = [causa.libro, causa.rit, anio].filter(Boolean).join('-');
    if (!completo)    banner(`Rol ${rol} listo para buscar`, true);
    else if (abierta) banner(`Abriendo rol ${rol}`, true);
    else              banner(`El rol ${rol} no apareció en la OJV`, false);
  }

  function banner(msg, ok) {
    const old = document.getElementById('procupro-banner'); if (old) old.remove();
    const b = document.createElement('div'); b.id = 'procupro-banner';
    // Mismo aviso que el de content.js (colores y texto de la marca actual).
    const strong = document.createElement('strong');
    strong.textContent = 'ProcuPro';
    b.append(ok ? '⚡ ' : '⚠️ ', strong, ' — ' + msg);
    Object.assign(b.style, { position: 'fixed', top: '14px', right: '14px', background: ok ? '#1a5fb4' : '#c0392b', color: '#fff', fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '500', padding: '11px 18px', borderRadius: '9px', boxShadow: '0 4px 24px rgba(0,0,0,.25)', zIndex: '2147483647', transition: 'opacity .5s' });
    document.body.appendChild(b);
    setTimeout(() => { b.style.opacity = '0'; }, 4500); setTimeout(() => b.remove(), 5100);
  }
  run();
}

// ══════════════════════════════════════════════════════════════════════════════
// AUTOCOMPLETAR TDLC
// ══════════════════════════════════════════════════════════════════════════════
// La consulta pública del TDLC entrega la cookie de sesión en /search?proc=N,
// que a los 1s redirige a /do_search?proc=N con el formulario. Entrar directo
// a /do_search sin esa cookie manda al login, así que siempre se pasa por ahí.
function handleAutocompletarTDLC(causa, completo) {
  const tipo = TDLC_TIPOS.find(t => t[0] === causa.libro) || TDLC_TIPOS[0];
  const url  = `${TDLC_ORIGEN}/search?proc=${tipo[2]}`;

  const alCargar = tabId => {
    const onUpd = (id, info, tab) => {
      if (id !== tabId || info.status !== 'complete' || !(tab.url || '').includes('/do_search')) return;
      chrome.tabs.onUpdated.removeListener(onUpd);
      chrome.scripting.executeScript({ target: { tabId }, func: tdlcAutocompletar, args: [causa, tipo, completo] });
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    setTimeout(() => chrome.tabs.onUpdated.removeListener(onUpd), 30000);
  };

  chrome.tabs.query({ url: TDLC_ORIGEN + '/*' }, tabs => {
    if (tabs.length > 0) {
      alCargar(tabs[0].id);
      chrome.tabs.update(tabs[0].id, { url, active: true });
    } else {
      chrome.tabs.create({ url }, tab => alCargar(tab.id));
    }
    toast(`Abriendo el TDLC: Rol ${tipo[0]}-${causa.rit}-${causa.año}…`);
  });
}

// Corre dentro de consultas.tdlc.cl. El formulario es de Knockout: basta con
// elegir la opción y disparar "change" para que tome el valor.
async function tdlcAutocompletar(causa, tipo, completo) {
  const [ini, nombre, idProc] = tipo;
  const rol  = String(causa.rit || '').replace(/\D/g, '');
  const anio = String(causa.año || causa.anio || '');
  const delay = ms => new Promise(r => setTimeout(r, ms));
  const fire  = el => { el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const elegir = (sel, texto) => {
    const i = Array.from(sel.options).findIndex(o => o.text.trim() === texto);
    if (i < 0) return false;
    sel.selectedIndex = i; fire(sel); return true;
  };
  function banner(msg, ok) {
    const old = document.getElementById('procupro-banner'); if (old) old.remove();
    const b = document.createElement('div'); b.id = 'procupro-banner';
    // Mismo aviso que el de content.js (colores y texto de la marca actual).
    const strong = document.createElement('strong');
    strong.textContent = 'ProcuPro';
    b.append(ok ? '⚡ ' : '⚠️ ', strong, ' — ' + msg);
    Object.assign(b.style, { position: 'fixed', top: '14px', right: '14px', background: ok ? '#1a5fb4' : '#c0392b', color: '#fff', fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '500', padding: '11px 18px', borderRadius: '9px', boxShadow: '0 4px 24px rgba(0,0,0,.25)', zIndex: '2147483647', transition: 'opacity .5s' });
    document.body.appendChild(b);
    setTimeout(() => { b.style.opacity = '0'; }, 4500); setTimeout(() => b.remove(), 5100);
  }

  let sTipo = null;
  for (let i = 0; i < 50; i++) {
    sTipo = document.getElementById('tipo');
    if (sTipo && sTipo.options.length > 1) break;
    await delay(200);
  }
  if (!sTipo || sTipo.options.length <= 1) { banner('No se encontró el buscador del TDLC', false); return; }

  const sBusqueda = document.getElementById('procedimiento');
  if (sBusqueda) { sBusqueda.selectedIndex = 0; fire(sBusqueda); }   // "Rol"
  elegir(sTipo, nombre);
  const iRol = document.getElementById('rol');
  if (iRol) { iRol.value = rol; fire(iRol); }
  const sEra = document.getElementById('era');
  if (sEra && anio) elegir(sEra, anio);

  const rotulo = `${ini}-${rol}-${anio}`;
  if (!completo) { banner('Rol ' + rotulo, true); return; }

  // Buscar con la misma API que usa la página y abrir la causa directamente
  try {
    const resp = await fetch('/rest/causa/search', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buscar: '1', idProcedimiento: idProc, rol, era: anio || undefined }),
    });
    const lista = await resp.json();
    const hit = (lista || []).find(c => (c.rolCausa || '').toLowerCase() === rotulo.toLowerCase());
    if (hit) {
      banner('Abriendo ' + hit.rolCausa, true);
      location.href = `/do_search?proc=${idProc}&idCausa=${hit.id}`;
      return;
    }
  } catch (_) { /* cae al botón Buscar */ }

  // El botón de buscar es sólo un ícono, sin texto
  const btnBuscar = document.querySelector('form button[type="submit"], form input[type="submit"]');
  if (btnBuscar) btnBuscar.click();
  banner(`${rotulo} no aparece en la consulta pública del TDLC`, false);
}

// ══════════════════════════════════════════════════════════════════════════════
// EDITAR / ELIMINAR / GUARDAR
// ══════════════════════════════════════════════════════════════════════════════
// Deja en el <select> el valor guardado de la causa. Si no está entre las
// opciones tal cual (la OJV escribe "2º" y la lista local a veces "2°", o
// "Chillan" sin tilde), se busca ignorando tildes y ordinales; y si tampoco,
// se agrega como opción. Asignar un value inexistente deja el select en "" y
// al guardar se perdía el dato.
function fijarSelect(sel, valor) {
  if (!sel) return;
  if (!valor) { sel.value = ''; return; }
  const n = s => String(s || '').trim().toLowerCase().replace(/[º°]/g, 'º')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
  const ops = Array.from(sel.options);
  const op = ops.find(o => o.value === valor) || ops.find(o => o.value && n(o.value) === n(valor));
  if (op) { sel.value = op.value; return; }
  const nueva = document.createElement('option');
  nueva.value = valor; nueva.textContent = valor;
  sel.appendChild(nueva);
  sel.disabled = false;
  sel.value = valor;
}

function handleEditar(causa) {
  editingId = causa.id;
  $('f-caratula').value    = causa.caratula    || '';
  $('f-rit').value         = causa.rit;
  $('f-año').value         = causa.año;
  $('f-cliente').value     = causa.cliente     || '';
  $('f-abogado').value     = causa.abogado     || '';
  formTags = Array.isArray(causa.tags) ? [...causa.tags] : (causa.carpeta ? [causa.carpeta] : []);
  renderFormTags();
  $('f-notas').value       = causa.notas       || '';
  setPrioridad(causa.prioridad || 'Normal');
  $('btnGuardar').textContent = 'Actualizar Causa';
  // La pestaña pide tribunales.js y encola su repintado de tribunales; el
  // relleno se encola DETRÁS, así corre con la lista ya cargada y nada lo pisa.
  document.querySelector('[data-tab="agregar"]').click();
  cargarTribunalesJS(() => {
    if (editingId !== causa.id) return;   // se canceló o se abrió otra mientras cargaba
    $('f-competencia').value = causa.competencia || '';
    fijarSelect($('f-corte'), causa.corte || '');
    $('f-competencia').dispatchEvent(new Event('change'));   // repinta tipo, libro y tribunales
    if (!$('grupo-tribunal').classList.contains('campo-oculto')) fijarSelect($('f-tribunal'), causa.tribunal || '');
    fijarSelect($('f-tipoBusqueda'), causa.tipoBusqueda || '');
    if ($('f-libro-select').style.display !== 'none') {
      if (causa.libro) fijarSelect($('f-libro-select'), causa.libro);
    } else {
      $('f-libro-text').value = causa.libro || '';
    }
  });
}

function handleEliminar(id) {
  deleteTargetId = id;
  $('deleteModalTitle').textContent = 'Eliminar causa';
  $('deleteModalTxt').textContent = '¿Seguro que deseas eliminar esta causa? Esta acción no se puede deshacer.';
  $('deleteModal').classList.add('open');
}
$('btnCancelDelete').addEventListener('click', () => { $('deleteModal').classList.remove('open'); deleteTargetId = null; });
$('btnCancelDeleteX').addEventListener('click', () => { $('deleteModal').classList.remove('open'); deleteTargetId = null; });
$('btnConfirmDelete').addEventListener('click', () => {
  if (!deleteTargetId) return;
  // deleteTargetId es un id, o un Set con los ids de la selección múltiple.
  const ids = deleteTargetId instanceof Set ? deleteTargetId : new Set([deleteTargetId]);
  causas = causas.filter(c => !ids.has(c.id));
  ids.forEach(id => seleccion.delete(id));
  const n = ids.size;
  persistAndSync(() => {
    renderList();
    toast(n === 1 ? 'Causa eliminada' : `${n} causas eliminadas`);
    $('deleteModal').classList.remove('open'); deleteTargetId = null;
  });
});

$('btnGuardar').addEventListener('click', async () => {
  const rit = $('f-rit').value.trim();
  const año = $('f-año').value.trim();
  if (!rit)            { toast('El Rol es obligatorio', 'error'); return; }
  if (!año || isNaN(año)) { toast('Ingresa un año válido', 'error'); return; }

  // Etiquetas del formulario: agregar las nuevas a la lista maestra
  const tags = [...formTags];
  let carpetasCambiaron = false;
  tags.forEach(t => { if (!carpetas.includes(t)) { carpetas.push(t); carpetasCambiaron = true; } });

  const data = {
    caratula:     $('f-caratula').value.trim(),
    rit, año,
    cliente:      $('f-cliente').value.trim(),
    abogado:      $('f-abogado').value.trim(),
    tags,
    carpeta:      tags[0] || '',   // legacy: primera etiqueta como "carpeta"
    estado:       'activa',        // sin clasificación archivada/activa (se usa la etiqueta "Archivada")
    prioridad:    prioridadActual,
    competencia:  $('f-competencia').value.trim(),
    corte:        $('f-corte').value.trim(),
    tribunal:     $('f-tribunal').value.trim(),
    tipoBusqueda: $('f-tipoBusqueda').value.trim(),
    libro:        ($('f-libro-select').style.display !== 'none' ? $('f-libro-select').value : $('f-libro-text').value).trim(),
    notas:        $('f-notas').value.trim(),
  };
  // Si hay datos importados pendientes, usarlos; si no, preservar los existentes al editar
  const hadImport      = window._importPendingResolucion !== null && window._importPendingResolucion !== undefined;
  const pendingRes     = window._importPendingResolucion;
  const pendingCuad    = window._importPendingCuadernos;
  const pendingEstado  = window._importPendingEstado;
  window._importPendingResolucion = null;
  window._importPendingCuadernos  = null;
  window._importPendingEstado     = null;

  if (editingId) {
    const idx = causas.findIndex(c => c.id === editingId);
    if (idx > -1) {
      data.ultimaResolucion      = hadImport ? pendingRes : (causas[idx].ultimaResolucion || null);
      data.resolucionesCuadernos = hadImport ? (pendingCuad || (pendingRes ? [pendingRes] : null)) : (causas[idx].resolucionesCuadernos || null);
      data.estadoProc            = hadImport ? pendingEstado : (causas[idx].estadoProc || '');
      data.resolucionUpdatedAt   = hadImport ? Date.now() : (causas[idx].resolucionUpdatedAt || null);
      causas[idx] = { ...causas[idx], ...data };
    }
    editingId = null;
    $('btnGuardar').textContent = 'Guardar Causa';
  } else {
    causas.push({ id: generateId(), createdAt: Date.now(), ...data,
      ultimaResolucion:      pendingRes  || null,
      resolucionesCuadernos: pendingCuad || (pendingRes ? [pendingRes] : null),
      estadoProc:            pendingEstado || '',
      resolucionUpdatedAt:   pendingRes ? Date.now() : null,
    });
  }

  persistAndSync(() => {
    resetForm();
    renderCarpetas();
    document.querySelector('[data-tab="lista"]').click();
    toast('Causa guardada ✓');
  });
});

$('btnCancelar').addEventListener('click', () => {
  editingId = null;
  $('btnGuardar').textContent = 'Guardar Causa';
  resetForm();
  document.querySelector('[data-tab="lista"]').click();
});

function resetForm() {
  ['f-caratula', 'f-rit', 'f-cliente', 'f-abogado', 'f-notas'].forEach(id => $(id).value = '');
  $('f-libro-text').value = ''; $('f-libro-select').value = '';
  $('f-año').value = new Date().getFullYear();
  $('f-competencia').value = ''; $('f-corte').value = '';
  formTags = []; renderFormTags();
  $('f-tipoBusqueda').innerHTML = '<option value="">— No aplica —</option>';
  actualizarTribunales();
  setPrioridad('Normal');
  ['grupo-corte', 'grupo-tribunal', 'grupo-libro'].forEach(id => $(id).classList.remove('campo-oculto'));
  window._importPendingResolucion = null;
  window._importPendingCuadernos  = null;
  window._importPendingEstado     = null;
}

// ══════════════════════════════════════════════════════════════════════════════
// PERSISTENCIA
// ══════════════════════════════════════════════════════════════════════════════
function persistAndSync(cb) {
  // El callback corre igual si falla el guardado: los datos ya están en memoria
  // y un error de IndexedDB no debe dejar la UI a medias. Pero el aviso de
  // error va DESPUÉS del callback, para que reemplace su "guardado ✓".
  saveCausas(causas, carpetas).then(
    () => { if (cb) cb(); },
    e => {
      console.error('[ProcuPro] no se pudo guardar:', e);
      try { if (cb) cb(); } finally {
        toast('No se pudo guardar en este navegador: ' + ((e && e.message) || e), 'error');
      }
    });
}

// ══════════════════════════════════════════════════════════════════════════════
// EXPORTAR / IMPORTAR
// ══════════════════════════════════════════════════════════════════════════════
$('btnExportar').addEventListener('click', () => {
  if (causas.length === 0) { toast('No hay causas para exportar', 'error'); return; }
  const blob = new Blob([JSON.stringify({ causas, carpetas }, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = `procupro-causas-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  URL.revokeObjectURL(url);
  toast(`${causas.length} causas exportadas ✓`);
});

// Al importar, una causa del archivo "ya existe" si tiene el mismo id o, si no,
// la misma identidad judicial (competencia, tribunal, libro, rol y año): así
// también calzan las causas exportadas desde otro navegador o desde CobroPro,
// que traen otro id.
function normImport(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[º°ª]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}
function claveCausa(c) {
  return [c.competencia, c.tribunal, c.libro, c.rit, c.año].map(normImport).join('|');
}

/** ¿Lo revisado que trae `imp` es más nuevo que lo que ya tiene `loc`? */
function importTraeAlgoMasNuevo(loc, imp) {
  const a = ultimoMovNum(loc), b = ultimoMovNum(imp);
  if (b !== a) return b > a;
  if (!b) return false;
  const ta = loc.resolucionUpdatedAt || loc.revisadaEn || 0;
  const tb = imp.resolucionUpdatedAt || imp.revisadaEn || 0;
  return tb > ta && JSON.stringify(imp.escritosPorResolver || []) !== JSON.stringify(loc.escritosPorResolver || []);
}

// Actualiza una causa con lo que trae el archivo. Lo tuyo manda: carátula,
// cliente, abogado, notas, prioridad y demás datos sólo se completan si están
// vacíos, y las etiquetas se suman. Lo revisado en la OJV (resoluciones,
// cuadernos, escritos por resolver) se toma sólo si el archivo trae algo más
// reciente, y pasa por la misma comparación que una revisión: si hay algo
// nuevo, la causa queda con «novedad». Devuelve { causa, cambio, novedad }.
function actualizarDesdeImport(loc, imp, rid) {
  let out = { ...loc };
  let cambio = false;
  for (const k of ['caratula', 'cliente', 'abogado', 'notas', 'corte', 'tipoBusqueda', 'libro']) {
    if (!String(out[k] || '').trim() && String(imp[k] || '').trim()) { out[k] = imp[k]; cambio = true; }
  }
  const tagsImp = Array.isArray(imp.tags) ? imp.tags : (imp.carpeta ? [imp.carpeta] : []);
  const tags = [...new Set([...(out.tags || []), ...tagsImp])];
  if (tags.length !== (out.tags || []).length) { out.tags = tags; out.carpeta = tags[0] || ''; cambio = true; }

  let novedad = false;
  if (importTraeAlgoMasNuevo(loc, imp)) {
    const en = imp.resolucionUpdatedAt || imp.revisadaEn || Date.now();
    const det = {
      cuadernos: Array.isArray(imp.cuadernos) ? imp.cuadernos : [],
      ultimaResolucion: imp.ultimaResolucion || null,
      resolucionesCuadernos: imp.resolucionesCuadernos || [],
      escritosPorResolver: imp.escritosPorResolver || [],
      estadoProc: imp.estadoProc || '',
      caratula: imp.caratula || '',
    };
    out = aplicarRevision(out, { rid, en, estado: 'ok', det });
    novedad = out.novedadRid === rid;
    cambio = true;
  }
  // El historial del archivo se suma al propio (sin repetir).
  if (Array.isArray(imp.movimientos) && imp.movimientos.length) {
    const antes = (out.movimientos || []).length;
    const sumados = acumularMovimientos(out, imp.movimientos.map(m => { const { detectadoEn, ...r } = m; return r; }), imp.resolucionUpdatedAt || Date.now());
    if (sumados.length !== antes) { out.movimientos = sumados; cambio = true; }
  }
  return { causa: out, cambio, novedad };
}

let _importPendiente = null;   // { nuevas, existentes:[{i, imp}], importCarpetas, sinRol }

$('inputImportar').addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const data = JSON.parse(ev.target.result);
      const importCausas   = Array.isArray(data) ? data : (data.causas   || []);
      const importCarpetas = Array.isArray(data) ? []   : (data.carpetas || []);
      const porId    = new Map(causas.map((c, i) => [c.id, i]));
      const porClave = new Map(causas.map((c, i) => [claveCausa(c), i]));
      const nuevas = [], existentes = [];
      let sinRol = 0;
      const tocadas = new Set();
      for (const imp of importCausas) {
        if (!imp || !imp.rit) { sinRol++; continue; }
        let i = imp.id && porId.has(imp.id) ? porId.get(imp.id) : porClave.get(claveCausa(imp));
        if (i === undefined) {
          if (!imp.id) { imp.id = generateId(); imp.createdAt = imp.createdAt || Date.now(); }
          if (porId.has(imp.id)) continue;
          nuevas.push(imp); porId.set(imp.id, -1); porClave.set(claveCausa(imp), -1);
        } else if (i >= 0 && !tocadas.has(i)) {
          tocadas.add(i); existentes.push({ i, imp });
        }
      }
      migrarTags(nuevas); // siembra tags[] desde carpeta si el JSON no las trae
      _importPendiente = { nuevas, existentes, importCarpetas, sinRol };
      if (!existentes.length) { aplicarImport(false); }
      else {
        $('importResumen').textContent =
          `El archivo trae ${nuevas.length} causa${nuevas.length === 1 ? '' : 's'} nueva${nuevas.length === 1 ? '' : 's'} y `
          + `${existentes.length} que ya está${existentes.length === 1 ? '' : 'n'} en tu lista.`;
        $('importModal').classList.add('open');
      }
    } catch(err) { toast('Error al leer el archivo', 'error'); }
    e.target.value = '';
  };
  reader.readAsText(file);
});

function aplicarImport(actualizar) {
  const p = _importPendiente; _importPendiente = null;
  $('importModal').classList.remove('open');
  if (!p) return;
  let actualizadas = 0, conNovedad = 0;
  if (actualizar) {
    const rid = 'import:' + Date.now();
    for (const { i, imp } of p.existentes) {
      const r = actualizarDesdeImport(causas[i], imp, rid);
      if (r.cambio) { causas[i] = r.causa; actualizadas++; }
      if (r.novedad) conNovedad++;
    }
  }
  causas = [...causas, ...p.nuevas];
  p.importCarpetas.forEach(c => { if (!carpetas.includes(c)) carpetas.push(c); });
  // Registrar como etiquetas maestras todas las etiquetas de las causas tocadas
  causas.forEach(c => (c.tags || []).forEach(t => { if (!carpetas.includes(t)) carpetas.push(t); }));
  persistAndSync(() => {
    renderCarpetas(); renderList();
    const partes = [`${p.nuevas.length} causa${p.nuevas.length === 1 ? '' : 's'} nueva${p.nuevas.length === 1 ? '' : 's'}`];
    if (actualizar) {
      partes.push(`${actualizadas} actualizada${actualizadas === 1 ? '' : 's'}`
        + (conNovedad ? ` (${conNovedad} con novedad)` : ''));
      const iguales = p.existentes.length - actualizadas;
      if (iguales > 0) partes.push(`${iguales} sin cambios`);
    } else if (p.existentes.length) {
      partes.push(`${p.existentes.length} ya existían`);
    }
    if (p.sinRol) partes.push(`${p.sinRol} sin rol, omitida${p.sinRol === 1 ? '' : 's'}`);
    toast('Importado: ' + partes.join(' · ') + ' ✓');
  });
}
$('btnImportSoloNuevas').addEventListener('click', () => aplicarImport(false));
$('btnImportActualizar').addEventListener('click', () => aplicarImport(true));
const cancelarImport = () => { _importPendiente = null; $('importModal').classList.remove('open'); };
$('btnCancelImport').addEventListener('click', cancelarImport);
$('btnCancelImportX').addEventListener('click', cancelarImport);

// ══════════════════════════════════════════════════════════════════════════════
// PERFIL
// ══════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// DARK MODE
// ══════════════════════════════════════════════════════════════════════════════
function applyTheme() {
  const isDark = localStorage.getItem('procupro-theme') === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  const label = $('themeLabel');
  if (label) label.textContent = isDark ? 'Modo claro' : 'Modo oscuro';
}

$('btnToggleTheme') && $('btnToggleTheme').addEventListener('click', e => {
  e.stopPropagation();
  const isDark = localStorage.getItem('procupro-theme') === 'dark';
  localStorage.setItem('procupro-theme', isDark ? 'light' : 'dark');
  applyTheme();
});

applyTheme();

// ══════════════════════════════════════════════════════════════════════════════
// CAUSAS AGREGADAS DESDE EL WIDGET DE LA OJV (cola pendiente)
// ══════════════════════════════════════════════════════════════════════════════
let _procesandoPendientes = false;
async function procesarPendientesOJV() {
  if (_procesandoPendientes) return;
  _procesandoPendientes = true;
  try {
    const st = await new Promise(r => chrome.storage.local.get(['procupro_pending_add'], r));
    const cola = st.procupro_pending_add || [];
    if (!cola.length) return;
    // Vaciar la cola de inmediato para no re-procesar
    await new Promise(r => chrome.storage.local.set({ procupro_pending_add: [] }, r));

    let agregadas = 0, dupes = 0;
    for (const p of cola) {
      const existe = causas.some(c => String(c.rit) === String(p.rit) && String(c.año) === String(p.año)
        && (c.competencia || '') === (p.competencia || '') && (c.tribunal || '') === (p.tribunal || ''));
      if (existe) { dupes++; continue; }
      causas.push({
        id: generateId(), createdAt: Date.now(),
        caratula: p.caratula || '', rit: p.rit, año: p.año,
        cliente: '', abogado: '', carpeta: '', tags: [], estado: 'activa', prioridad: 'Normal',
        competencia: p.competencia || '', corte: p.corte || '', tribunal: p.tribunal || '',
        tipoBusqueda: p.tipoBusqueda || '', libro: p.libro || '', notas: '',
        ultimaResolucion:      p.ultimaResolucion || null,
        resolucionesCuadernos: p.resolucionesCuadernos || null,
        estadoProc:            p.estadoProc || '',
        resolucionUpdatedAt:   p.resolucionUpdatedAt || null,
      });
      agregadas++;
    }
    if (agregadas > 0) {
      persistAndSync(() => { renderCarpetas(); renderList(); });
      toast(`${agregadas} causa${agregadas > 1 ? 's' : ''} agregada${agregadas > 1 ? 's' : ''} desde la OJV ✓`);
    } else if (dupes) {
      toast('La causa de la OJV ya estaba en ProcuPro');
    }
  } finally {
    _procesandoPendientes = false;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// LO QUE ANOTÓ EL REPRODUCTOR (cola de resoluciones)
// ══════════════════════════════════════════════════════════════════════════════
// Mientras la lista de reproducción abre cada causa, el content script lee la
// carpeta que quedó a la vista y deja acá lo que encontró. El panel lo pega en
// la causa: última resolución, cuadernos, escritos por resolver e historial.
const TOPE_MOVIMIENTOS = 100;

/** Identidad de un movimiento, para no anotar dos veces el mismo. */
function firmaMovimiento(m) {
  return [m.cuaderno || '', m.folio || '', m.fecha || '', (m.descripcion || '').slice(0, 60)].join('|');
}

let _procesandoResoluciones = false;
async function procesarPendientesResolucion() {
  if (_procesandoResoluciones) return;
  _procesandoResoluciones = true;
  try {
    const st = await new Promise(r => chrome.storage.local.get(['procupro_pending_resolucion'], r));
    const cola = st.procupro_pending_resolucion || [];
    if (!cola.length) return;
    await new Promise(r => chrome.storage.local.set({ procupro_pending_resolucion: [] }, r));

    let anotadas = 0, conNovedad = 0;
    for (const p of cola) {
      const idx = causas.findIndex(c => c.id === p.id);
      if (idx < 0) continue;                       // la causa se borró mientras corría la lista
      const c = causas[idx];

      const antes = (c.ultimaResolucion || {}).fecha || '';
      const nuevos = (p.resolucionesCuadernos || []).filter(Boolean);

      // Historial: se acumula lo que no estuviera anotado, de lo más nuevo a lo
      // más viejo, con tope para no inflar la base del navegador.
      const previos = Array.isArray(c.movimientos) ? c.movimientos : [];
      const vistos = new Set(previos.map(firmaMovimiento));
      const suma = previos.slice();
      nuevos.forEach(m => {
        const mov = { ...m, detectadoEn: p.capturadoEn || Date.now() };
        if (vistos.has(firmaMovimiento(mov))) return;
        vistos.add(firmaMovimiento(mov));
        suma.push(mov);
      });
      const val = f => { const x = String(f || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return x ? (+x[3]) * 10000 + (+x[2]) * 100 + (+x[1]) : 0; };
      suma.sort((a, b) => val(b.fecha) - val(a.fecha) || (b.detectadoEn || 0) - (a.detectadoEn || 0));

      causas[idx] = {
        ...c,
        caratula: c.caratula || p.caratula || '',
        estadoProc: p.estadoProc || c.estadoProc || '',
        ultimaResolucion: p.ultimaResolucion || c.ultimaResolucion || null,
        resolucionesCuadernos: nuevos.length ? nuevos : (c.resolucionesCuadernos || null),
        escritosPorResolver: p.escritosPorResolver || [],
        movimientos: suma.slice(0, TOPE_MOVIMIENTOS),
        resolucionUpdatedAt: p.capturadoEn || Date.now(),
      };
      anotadas++;
      const ahora = (p.ultimaResolucion || {}).fecha || '';
      if (ahora && ahora !== antes) conNovedad++;
    }

    if (anotadas > 0) {
      persistAndSync(() => renderList());
      toast(`${anotadas} causa${anotadas > 1 ? 's' : ''} al día`
        + (conNovedad ? ` · ${conNovedad} con resolución nueva` : ''));
    }
  } finally {
    _procesandoResoluciones = false;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// BOOTSTRAP
// ── Procesar pendientes del widget con el popup abierto ───────────────────────
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.procupro_pending_add && (changes.procupro_pending_add.newValue || []).length) {
    procesarPendientesOJV();
  }
  if (changes.procupro_pending_resolucion && (changes.procupro_pending_resolucion.newValue || []).length) {
    procesarPendientesResolucion();
  }
});

// ══════════════════════════════════════════════════════════════════════════════
initMainScreen();

// ── Orden de una lista guardada ───────────────────────────────────────────────
// El orden con que se guardó la lista es el que manda al reproducir. Aquí se
// edita a mano y queda persistido en la lista, no en la causa: la misma causa
// puede ir tercera en una ronda y décima en otra.
let ordenIdx = null;     // índice de la lista que se está editando
let ordenTmp = [];       // copia de trabajo; solo se persiste al Guardar

function abrirOrden(i) {
  ordenIdx = i;
  ordenTmp = listas[i].causas.slice();
  $('ordenTitulo').textContent = `Orden de "${listas[i].nombre}"`;
  renderOrden();
  $('ordenModal').classList.add('open');
}

function mover(desde, hasta) {
  if (hasta < 0 || hasta >= ordenTmp.length) return;
  const [x] = ordenTmp.splice(desde, 1);
  ordenTmp.splice(hasta, 0, x);
  renderOrden();
}

function renderOrden() {
  const cont = $('ordenLista');
  cont.innerHTML = '';
  ordenTmp.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'orden-item';
    row.draggable = true;
    row.dataset.i = String(i);
    row.innerHTML = `
      <span class="orden-num">${i + 1}</span>
      <span class="orden-txt">
        <span class="orden-cara"></span><br>
        <span class="orden-rol"></span>
      </span>
      <span class="orden-mov">
        <button data-dir="-1" title="Subir">▲</button>
        <button data-dir="1" title="Bajar">▼</button>
      </span>`;
    row.querySelector('.orden-cara').textContent = c.caratula || '(sin carátula)';
    row.querySelector('.orden-rol').textContent =
      `${c.competencia} · Rol ${c.rit}-${c['año']}${c.tribunal ? ' · ' + c.tribunal : ''}`;
    row.querySelectorAll('.orden-mov button').forEach(b =>
      b.addEventListener('click', e => { e.stopPropagation(); mover(i, i + parseInt(b.dataset.dir, 10)); }));

    row.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', String(i));
      e.dataTransfer.effectAllowed = 'move';
      row.classList.add('arrastrando');
    });
    row.addEventListener('dragend',   () => row.classList.remove('arrastrando'));
    row.addEventListener('dragover',  e => { e.preventDefault(); row.classList.add('encima'); });
    row.addEventListener('dragleave', () => row.classList.remove('encima'));
    row.addEventListener('drop', e => {
      e.preventDefault();
      row.classList.remove('encima');
      const desde = parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (!Number.isNaN(desde) && desde !== i) mover(desde, i);
    });
    cont.appendChild(row);
  });
}

$('btnGuardarOrden').addEventListener('click', () => {
  if (ordenIdx !== null) {
    listas[ordenIdx].causas = ordenTmp.slice();
    persistListas();
    renderListas();
    toast(`Orden de "${listas[ordenIdx].nombre}" guardado`);
  }
  $('ordenModal').classList.remove('open');
  ordenIdx = null;
});
const cerrarOrden = () => { $('ordenModal').classList.remove('open'); ordenIdx = null; };
$('btnCancelOrden').addEventListener('click', cerrarOrden);
$('btnCancelOrdenX').addEventListener('click', cerrarOrden);

// ── Arrastrar causas en la lista principal ────────────────────────────────────
// El orden manual se guarda como una lista de ids de TODAS las causas, no solo
// las visibles: así, arrastrar dentro de un filtro no descoloca a las que están
// ocultas — se mueve la causa a su nueva posición relativa y el resto queda
// exactamente donde estaba.

async function cargarOrdenManual() {
  const r = await new Promise(res => chrome.storage.local.get(['procupro_orden_manual'], res));
  ordenManual = Array.isArray(r.procupro_orden_manual) ? r.procupro_orden_manual : [];
}
function persistOrdenManual() {
  chrome.storage.local.set({ procupro_orden_manual: ordenManual });
}

// Siembra el orden manual con lo que se está viendo ahora, para que activarlo
// no reordene nada de golpe: se parte de lo que el usuario ya tiene en pantalla.
function sembrarOrdenManual() {
  const vistos = filteredCausas.map(c => c.id);
  const set = new Set(vistos);                       // Set, no includes(): con 572
  const resto = [];                                  // causas el includes era O(n²)
  for (const c of causas) if (!set.has(c.id)) resto.push(c.id);
  ordenManual = [...vistos, ...resto];
}

function moverEnOrdenManual(idArrastrado, idDestino, despues) {
  if (!ordenManual.length) sembrarOrdenManual();
  const desde = ordenManual.indexOf(idArrastrado);
  if (desde !== -1) ordenManual.splice(desde, 1);
  const i = ordenManual.indexOf(idDestino);
  if (i === -1) { ordenManual.push(idArrastrado); return; }
  ordenManual.splice(despues ? i + 1 : i, 0, idArrastrado);
}

(() => {
  const lista = $('causaList');
  let idOrigen = null;

  lista.addEventListener('dragstart', e => {
    const card = e.target.closest('.causa-card');
    if (!card) return;
    if (agruparPor) {                       // agrupado: las posiciones no son lineales
      e.preventDefault();
      toast('Para reordenar, primero pon "Sin agrupar"', 'error');
      return;
    }
    idOrigen = card.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', idOrigen);
    card.classList.add('pp-arrastrando');
  });

  lista.addEventListener('dragend', () => {
    idOrigen = null;
    lista.querySelectorAll('.pp-arrastrando, .pp-encima')
         .forEach(el => el.classList.remove('pp-arrastrando', 'pp-encima'));
  });

  lista.addEventListener('dragover', e => {
    const card = e.target.closest('.causa-card');
    if (!card || !idOrigen || card.dataset.id === idOrigen) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    lista.querySelectorAll('.pp-encima').forEach(el => el.classList.remove('pp-encima'));
    card.classList.add('pp-encima');
  });

  lista.addEventListener('drop', e => {
    const card = e.target.closest('.causa-card');
    if (!card || !idOrigen) return;
    e.preventDefault();
    const idDestino = card.dataset.id;
    if (idDestino === idOrigen) return;

    // ¿Soltó en la mitad de abajo? Entonces va después del destino.
    const r = card.getBoundingClientRect();
    const despues = (e.clientY - r.top) > r.height / 2;

    if (ordenPor !== 'manual') sembrarOrdenManual();
    moverEnOrdenManual(idOrigen, idDestino, despues);
    persistOrdenManual();

    if (ordenPor !== 'manual') {
      ordenPor = 'manual';
      $('ordenPor').value = 'manual';
      toast('Orden cambiado a Manual');
    }
    idOrigen = null;
    renderList();
  });
})();

// ── Cambiar entre tarjetas y lista ────────────────────────────────────────────
const ICONO_TARJETAS = '<svg class="ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="14" width="18" height="7" rx="1.5"/></svg>';
const ICONO_LISTA    = '<svg class="ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3.5" y1="6" x2="3.5" y2="6"/><line x1="3.5" y1="12" x2="3.5" y2="12"/><line x1="3.5" y1="18" x2="3.5" y2="18"/></svg>';

async function cargarVista() {
  const r = await new Promise(res => chrome.storage.local.get(['procupro_vista_compacta'], res));
  vistaCompacta = !!r.procupro_vista_compacta;
  pintarBotonVista();
}
function pintarBotonVista() {
  const b = $('btnVista');
  if (!b) return;
  // El icono muestra la vista a la que se cambiaría, no la actual.
  b.innerHTML = vistaCompacta ? ICONO_TARJETAS : ICONO_LISTA;
  b.classList.toggle('activo', vistaCompacta);
  b.title = vistaCompacta ? 'Ver como tarjetas' : 'Ver como lista';
}
$('btnVista').addEventListener('click', () => {
  vistaCompacta = !vistaCompacta;
  chrome.storage.local.set({ procupro_vista_compacta: vistaCompacta });
  pintarBotonVista();
  renderList();
});


// ══════════════════════════════════════════════════════════════════════════════
// BUSCAR POR NOMBRE
// ══════════════════════════════════════════════════════════════════════════════
// El panel sólo arma la búsqueda y muestra lo que va llegando. La búsqueda
// misma corre en la pestaña de la OJV (content.js): es la única que tiene la
// sesión y el reCAPTCHA del sitio. Mientras corre, esa pestaña es la única que
// escribe `procupro_buscador`; el panel pide detenerla por otra clave.
const BUS_KEY   = 'procupro_buscador';
const BUS_ORDEN = 'procupro_buscador_orden';
const BUS_SEG_POR_CONSULTA = 21;   // ~20 s de la OJV + la pausa entre consultas
const BUS_PARALELO = 3;

const BUS_CORTES = [
  ['10', 'C.A. de Arica'], ['11', 'C.A. de Iquique'], ['15', 'C.A. de Antofagasta'],
  ['20', 'C.A. de Copiapó'], ['25', 'C.A. de La Serena'], ['30', 'C.A. de Valparaíso'],
  ['35', 'C.A. de Rancagua'], ['40', 'C.A. de Talca'], ['45', 'C.A. de Chillán'],
  ['46', 'C.A. de Concepción'], ['50', 'C.A. de Temuco'], ['55', 'C.A. de Valdivia'],
  ['56', 'C.A. de Puerto Montt'], ['60', 'C.A. de Coyhaique'], ['61', 'C.A. de Punta Arenas'],
  ['90', 'C.A. de Santiago'], ['91', 'C.A. de San Miguel'],
];
const BUS_NOMBRE_COMP = { 3: 'Civil', 4: 'Laboral', 5: 'Penal', 6: 'Cobranza' };
const BUS_ORDEN_COMP = ['Civil', 'Laboral', 'Cobranza', 'Penal', 'Corte Apelaciones', 'Corte Suprema'];

let busTipo = 'N';
let busEstado = null;
const busSel = new Set();          // claves (_k) de los resultados marcados
let busFiltro = '';

function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

const busNorm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

function busCompsElegidas() {
  return [...document.querySelectorAll('#bus-comps .bus-chip.active')].map(b => parseInt(b.dataset.comp, 10));
}
function busCortesElegidas() {
  return [...document.querySelectorAll('#bus-cortes .bus-chip.active')].map(b => b.dataset.cod);
}

// Cuántas consultas implica la búsqueda: una por tribunal (el catálogo local
// de tribunales.js), una por corte en Apelaciones y una en la Suprema.
function busContarConsultas(comps, cortes) {
  let n = 0;
  const nombres = BUS_CORTES.filter(([c]) => cortes.includes(c)).map(([, g]) => g);
  for (const comp of comps) {
    if (comp === 1) { n += 1; continue; }
    if (comp === 2) { n += nombres.length; continue; }
    const porCorte = (typeof TRIBUNALES !== 'undefined' && TRIBUNALES[BUS_NOMBRE_COMP[comp]]) || {};
    for (const g of nombres) n += (porCorte[g] || []).filter(t => t !== 'Todos').length;
  }
  return n;
}
function busDuracion(consultas) {
  const min = Math.ceil(consultas * BUS_SEG_POR_CONSULTA / BUS_PARALELO / 60);
  if (min < 2) return 'un par de minutos';
  if (min < 60) return `unos ${min} minutos`;
  const h = Math.floor(min / 60), m = min % 60;
  return `cerca de ${h} h${m >= 10 ? ` ${m} min` : ''}`;
}
function busEstimar() {
  const comps = busCompsElegidas(), cortes = busCortesElegidas();
  const el = $('bus-estimado');
  const necesitaCortes = comps.some(c => c !== 1);
  if (!comps.length) { el.innerHTML = 'Elige al menos una competencia.'; return; }
  if (necesitaCortes && !cortes.length) { el.innerHTML = 'Elige al menos una corte (o deja sólo Suprema).'; return; }
  const n = busContarConsultas(comps, cortes);
  el.innerHTML = `<strong>≈ ${n} consulta${n === 1 ? '' : 's'}</strong> · ${busDuracion(n)}. La pestaña de la OJV tiene que quedar abierta mientras tanto.`;
}

// ── Formulario ────────────────────────────────────────────────────────────────
$('bus-cortes').innerHTML = BUS_CORTES
  .map(([cod, gls]) => `<button class="bus-chip" data-cod="${cod}">${escHtml(gls.replace('C.A. de ', ''))}</button>`).join('');

document.querySelectorAll('#bus-tipo .bus-seg-btn').forEach(b => b.addEventListener('click', () => {
  busTipo = b.dataset.tipo;
  document.querySelectorAll('#bus-tipo .bus-seg-btn').forEach(x => x.classList.toggle('active', x === b));
  $('bus-natural').style.display  = busTipo === 'N' ? '' : 'none';
  $('bus-juridica').style.display = busTipo === 'J' ? '' : 'none';
}));
['bus-comps', 'bus-cortes'].forEach(id => $(id).addEventListener('click', e => {
  const b = e.target.closest('.bus-chip'); if (!b) return;
  b.classList.toggle('active'); busEstimar();
}));
$('bus-cortes-todas').addEventListener('click', () => {
  document.querySelectorAll('#bus-cortes .bus-chip').forEach(b => b.classList.add('active')); busEstimar();
});
$('bus-cortes-ninguna').addEventListener('click', () => {
  document.querySelectorAll('#bus-cortes .bus-chip').forEach(b => b.classList.remove('active')); busEstimar();
});


$('btnBuscarNombre').addEventListener('click', async () => {
  const err = $('bus-form-error'); err.textContent = '';
  const v = id => $(id).value.trim().toUpperCase();
  const persona = busTipo === 'N'
    ? { tipo: 'N', nombre: v('bus-nombre'), paterno: v('bus-paterno'), materno: v('bus-materno'), era: $('bus-anio').value.trim() }
    : { tipo: 'J', razonSocial: v('bus-razon'), era: $('bus-anio').value.trim() };

  if (persona.tipo === 'N' && [persona.nombre, persona.paterno, persona.materno].filter(Boolean).length < 2) {
    err.textContent = 'La OJV exige al menos dos de: nombres, apellido paterno, apellido materno.'; return;
  }
  if (persona.tipo === 'J' && !persona.razonSocial) { err.textContent = 'Escribe la razón social.'; return; }
  if (persona.era && !/^\d{4}$/.test(persona.era)) { err.textContent = 'El año debe tener 4 dígitos.'; return; }
  const competencias = busCompsElegidas(), cortes = busCortesElegidas();
  if (!competencias.length) { err.textContent = 'Elige al menos una competencia.'; return; }
  if (competencias.some(c => c !== 1) && !cortes.length) { err.textContent = 'Elige al menos una corte.'; return; }

  const etiqueta = persona.tipo === 'N'
    ? [persona.nombre, persona.paterno, persona.materno].filter(Boolean).join(' ')
    : persona.razonSocial;
  const estado = {
    id: generateId(), estado: 'run', persona, competencias, cortes, etiqueta,
    resultados: [], hechas: [], total: 0, consultadas: 0, errores: 0, iniciado: Date.now(),
  };
  busSel.clear(); busFiltro = ''; $('bus-filtro').value = '';
  $('bus-etiqueta').value = etiqueta.replace(/\b\p{L}+/gu, w => w[0] + w.slice(1).toLowerCase());
  await new Promise(r => chrome.storage.local.remove([BUS_ORDEN], r));
  await new Promise(r => chrome.storage.local.set({ [BUS_KEY]: estado }, r));
  busEstado = estado;
  busPintar();
  activarOJV();
});

// ── Avance y resultados ───────────────────────────────────────────────────────
$('btnBusDetener').addEventListener('click', async () => {
  if (!busEstado) return;
  await new Promise(r => chrome.storage.local.set({ [BUS_ORDEN]: { id: busEstado.id, orden: 'stop' } }, r));
  // Si ninguna pestaña de la OJV la está corriendo (se cerró), nadie va a
  // atender la orden: se da por detenida desde acá.
  const vivo = busEstado.owner && (Date.now() - (busEstado.latido || 0)) < 20000;
  if (!vivo) {
    busEstado = { ...busEstado, estado: 'stop', terminado: Date.now() };
    chrome.storage.local.set({ [BUS_KEY]: busEstado });
  }
  $('btnBusDetener').textContent = 'Deteniendo…';
  $('btnBusDetener').disabled = true;
  busPintar();
});
$('btnBusNueva').addEventListener('click', async () => {
  await new Promise(r => chrome.storage.local.remove([BUS_KEY, BUS_ORDEN], r));
  busEstado = null; busSel.clear();
  busPintar();
});
$('bus-filtro').addEventListener('input', debounce(() => { busFiltro = busNorm($('bus-filtro').value); busPintarResultados(); }, 120));
$('bus-marcar').addEventListener('click', () => {
  busVisibles().forEach(x => { if (x.causa && !x.tenida) busSel.add(x.f._k); });
  busPintarResultados();
});
$('bus-desmarcar').addEventListener('click', () => { busSel.clear(); busPintarResultados(); });
// Lupas de cada resultado: abren la causa en la OJV igual que en "Mis causas",
// sin tener que agregarla antes. Van dentro del <label> de la fila, así que se
// corta el clic para que no marque ni desmarque la casilla.
$('bus-resultados').addEventListener('click', e => {
  const btn = e.target.closest('[data-bus-ojv]'); if (!btn) return;
  e.preventDefault(); e.stopPropagation();
  const f = busEstado && busEstado.resultados.find(x => x._k === btn.dataset.k);
  const c = f && busFilaACausa(f);
  if (c) handleAutocompletar(c, btn.dataset.busOjv === 'completo');
});
$('bus-resultados').addEventListener('change', e => {
  const cb = e.target.closest('input[data-k]'); if (!cb) return;
  if (cb.checked) busSel.add(cb.dataset.k); else busSel.delete(cb.dataset.k);
  busPintarSel();
});

// Rol de la OJV → campos de ProcuPro. "C-7123-2021" → libro C, rol 7123, año
// 2021; "Protección-1234-2024" → libro Protección; "23101-2026" (Suprema) →
// sin libro. Se lee desde el final porque hay libros con guion.
function busFilaACausa(f) {
  const partes = String(f.rol || '').split('-').map(x => x.trim());
  if (partes.length < 2) return null;
  const año = partes.pop(), rit = partes.pop();
  if (!/^\d{4}$/.test(año) || !/^\d+$/.test(rit)) return null;
  const esSuprema = f.competencia === 'Corte Suprema';
  let libro = partes.join('-');
  // En Apelaciones el rol trae el libro sin espacios ("Laboral-Cobranza") y la
  // OJV lo muestra con ellos ("Laboral - Cobranza"); el autocompletado compara
  // el texto exacto, así que se usa el nombre de la lista del formulario.
  if (f.competencia === 'Corte Apelaciones') {
    const llave = x => busNorm(x).replace(/[\s-]+/g, '');
    const op = [...$('f-libro-select').options].find(o => o.value && llave(o.value) === llave(libro));
    if (op) libro = op.value;
  }
  return {
    competencia: f.competencia,
    corte: esSuprema ? '' : (f.corte || ''),
    tribunal: esSuprema || f.competencia === 'Corte Apelaciones' ? '' : (f.tribunal || ''),
    libro, rit, 'año': año,
    caratula: f.caratulado && f.caratulado !== '-/-' ? f.caratulado : '',
    tipoBusqueda: '',
    notas: f.ruc ? `RUC ${f.ruc}` : '',
  };
}
function busYaEsta(c) {
  return causas.some(x =>
    busNorm(x.competencia) === busNorm(c.competencia) &&
    String(x.rit) === c.rit && String(x['año']) === c['año'] &&
    (!x.tribunal || !c.tribunal || busNorm(x.tribunal) === busNorm(c.tribunal)) &&
    (!x.corte || !c.corte || busNorm(x.corte) === busNorm(c.corte)) &&
    (!x.libro || !c.libro || busNorm(x.libro) === busNorm(c.libro)));
}
function busVisibles() {
  const filas = (busEstado && busEstado.resultados) || [];
  return filas
    .map(f => { const causa = busFilaACausa(f); return { f, causa, tenida: !!causa && busYaEsta(causa) }; })
    .filter(({ f }) => !busFiltro || busNorm([f.caratulado, f.tribunal, f.corte, f.rol, f.ruc].join(' ')).includes(busFiltro));
}

function busPintarSel() {
  const n = busSel.size;
  $('bus-sel-n').textContent = n ? `${n} marcada${n === 1 ? '' : 's'}` : '';
  $('btnBusAgregar').textContent = n ? `Agregar ${n} a ProcuPro` : 'Marca las causas que quieras agregar';
  $('btnBusAgregar').disabled = !n;
}

function busPintarResultados() {
  const cont = $('bus-resultados');
  const filas = (busEstado && busEstado.resultados) || [];
  if (!filas.length) {
    const corriendo = busEstado && busEstado.estado === 'run';
    cont.innerHTML = `<div class="bus-actual" style="white-space:normal">${corriendo ? 'Las causas aparecerán aquí a medida que se encuentren.' : 'No se encontraron causas.'}</div>`;
    busPintarSel(); return;
  }
  const grupos = {};
  busVisibles().forEach(x => (grupos[x.f.competencia] ||= []).push(x));
  const orden = Object.keys(grupos).sort((a, b) => BUS_ORDEN_COMP.indexOf(a) - BUS_ORDEN_COMP.indexOf(b));
  cont.innerHTML = orden.map(comp => `
    <div class="bus-grupo">${escHtml(comp)} · ${grupos[comp].length}</div>
    ${grupos[comp].map(({ f, causa, tenida }) => {
      const dis = !causa || tenida;
      const nota = !causa ? ' · sin rol (reservada)' : '';
      const lugar = [f.tribunal && f.tribunal !== 'Corte Suprema' ? f.tribunal : '', f.corte].filter(Boolean).join(' · ');
      return `<label class="bus-fila${tenida ? ' tenida' : ''}${!causa ? ' sinrol' : ''}">
        <input type="checkbox" data-k="${escHtml(f._k)}"${busSel.has(f._k) && !dis ? ' checked' : ''}${dis ? ' disabled' : ''}>
        <div class="bus-fila-txt">
          <div class="bus-fila-car">${escHtml(f.caratulado || '(sin carátula)')}</div>
          <div class="bus-fila-meta">${escHtml(f.rol || '—')}${f.fechaIngreso ? ' · ' + escHtml(f.fechaIngreso) : ''}${nota}${lugar ? '<br>' + escHtml(lugar) : ''}</div>
          ${tenida ? '<div class="bus-fila-tag">✓ Ya está en ProcuPro</div>' : ''}
        </div>
        ${causa ? `<div class="bus-fila-acc">
          <button class="btn-icon ojv" data-bus-ojv="rellenar" data-k="${escHtml(f._k)}" title="Autocompletar en OJV (solo rellenar)"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lupa"/></svg></button>
          <button class="btn-icon ojv2" data-bus-ojv="completo" data-k="${escHtml(f._k)}" title="Autocompletar + Buscar + Abrir causa"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lupa-mas"/></svg></button>
        </div>` : ''}
      </label>`;
    }).join('')}`).join('') || '<div class="bus-actual">Ningún resultado coincide con el filtro.</div>';
  busPintarSel();
}

function busPintar() {
  const st = busEstado;
  $('bus-form').style.display = st ? 'none' : '';
  $('bus-run').style.display  = st ? '' : 'none';
  const tab = document.querySelector('[data-tab="buscar"]');
  if (!st) { tab.classList.remove('bus-activa'); busEstimar(); return; }

  const corriendo = st.estado === 'run';
  const hechas = (st.hechas || []).length, total = st.total || 0;
  const n = (st.resultados || []).length;
  $('bus-titulo').textContent = `«${st.etiqueta}»${st.persona && st.persona.era ? ` · año ${st.persona.era}` : ''}`;
  $('bus-sub').textContent = corriendo
    ? (total ? `${hechas} de ${total} consultas · ${n} causa${n === 1 ? '' : 's'} · faltan ${busDuracion(total - hechas)}` : (st.owner ? 'Preparando…' : 'Esperando la pestaña de la OJV…' + (Date.now() - (st.iniciado || 0) > 15000 ? ' Si no avanza, recarga esa pestaña.' : '')))
    : st.estado === 'listo' ? `Terminada · ${n} causa${n === 1 ? '' : 's'} en ${total} consultas`
    : st.estado === 'stop'  ? `Detenida · ${hechas} de ${total} consultas · ${n} causa${n === 1 ? '' : 's'}`
    : 'No se pudo completar';
  $('bus-barra').style.width = total ? `${Math.round(hechas / total * 100)}%` : '0';
  $('bus-actual').textContent = corriendo ? (st.actual || '') : '';
  const avisos = [];
  if (st.estado === 'error' && st.mensaje) avisos.push(st.mensaje);
  if (st.errores) avisos.push(`${st.errores} consulta${st.errores === 1 ? ' falló' : 's fallaron'}${st.ultimoError ? ` (última: ${st.ultimoError})` : ''}.`);
  $('bus-run-error').textContent = avisos.join(' ');

  $('btnBusDetener').style.display = corriendo ? '' : 'none';
  if (!corriendo) { $('btnBusDetener').textContent = 'Detener'; $('btnBusDetener').disabled = false; }
  $('btnBusNueva').style.display = corriendo ? 'none' : '';
  $('bus-res-tools').style.display = n ? '' : 'none';
  $('bus-agregar').style.display = n ? '' : 'none';
  tab.classList.toggle('bus-activa', corriendo);
  busPintarResultados();
}

$('btnBusAgregar').addEventListener('click', () => {
  if (!busEstado || !busSel.size) return;
  const etiqueta = $('bus-etiqueta').value.trim();
  let agregadas = 0;
  for (const f of busEstado.resultados) {
    if (!busSel.has(f._k)) continue;
    const c = busFilaACausa(f);
    if (!c || busYaEsta(c)) continue;
    const tags = etiqueta ? [etiqueta] : [];
    causas.push({
      id: generateId(), createdAt: Date.now(),
      ...c, cliente: '', abogado: '', tags, carpeta: tags[0] || '',
      estado: 'activa', prioridad: 'Normal',
    });
    agregadas++;
  }
  if (etiqueta && agregadas && !carpetas.includes(etiqueta)) carpetas.push(etiqueta);
  busSel.clear();
  busPintar();   // marca de inmediato las recién agregadas como "ya está"
  persistAndSync(() => {
    renderCarpetas(); renderList();
    toast(agregadas ? `${agregadas} causa${agregadas === 1 ? '' : 's'} agregada${agregadas === 1 ? '' : 's'} ✓` : 'Esas causas ya estaban en ProcuPro');
  });
});

// Mientras ninguna pestaña la toma no llegan cambios de storage: se repinta
// cada tanto para que aparezca el aviso de recargar la OJV.
setInterval(() => { if (busEstado && busEstado.estado === 'run' && !busEstado.owner) busPintar(); }, 5000);

async function busIniciar() {
  const r = await new Promise(res => chrome.storage.local.get([BUS_KEY], res));
  busEstado = r[BUS_KEY] || null;
  busPintar();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[BUS_KEY]) return;
  busEstado = changes[BUS_KEY].newValue || null;
  busPintar();
});


// ══════════════════════════════════════════════════════════════════════════════
// REVISAR CAUSAS EN LA OJV
// ══════════════════════════════════════════════════════════════════════════════
// Botón "Revisar" (las causas filtradas) y ⟳ en cada tarjeta. La revisión corre
// en la pestaña de la OJV (content.js) sin abrir las causas en pantalla: por
// cada una trae la última resolución de CADA cuaderno y los escritos por
// resolver. El panel lo compara con lo que ya tenía la causa y marca como
// «novedad» las que cambiaron, hasta que se abren o se marcan como vistas.
//
// La pestaña de la OJV es la única que escribe `procupro_revision`. Cada
// resultado trae un `rid`; el panel lo aplica una vez y lo anota en la causa
// (`revisionRid`), así da lo mismo cuántas veces se repinte o si el panel
// estuvo cerrado durante la revisión: al abrirse aplica lo que falte.
const REV_KEY   = 'procupro_revision';
const REV_ORDEN = 'procupro_revision_orden';
let revEstado = null;

const fechaNum = f => { const x = String(f || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return x ? (+x[3]) * 10000 + (+x[2]) * 100 + (+x[1]) : 0; };
const firmaRes = r => r ? [r.folio || '', r.fecha || '', (r.descripcion || '').slice(0, 60)].join('|') : '';
const firmaEscrito = e => [e.cuaderno || '', e.fechaIngreso || '', e.tipo || '', e.solicitante || ''].join('|');

/** ¿La resolución nueva es otra que la guardada? Primero por fecha; si empatan, por firma. */
function esNovedad(antes, ahora) {
  if (!ahora) return false;
  if (!antes) return true;
  const a = fechaNum(antes.fecha), b = fechaNum(ahora.fecha);
  if (b !== a) return b > a;
  return firmaRes(antes) !== firmaRes(ahora);
}

function acumularMovimientos(c, nuevos, cuando) {
  const previos = Array.isArray(c.movimientos) ? c.movimientos : [];
  const vistos = new Set(previos.map(firmaMovimiento));
  const suma = previos.slice();
  nuevos.forEach(m => {
    const mov = { ...m, detectadoEn: cuando };
    if (vistos.has(firmaMovimiento(mov))) return;
    vistos.add(firmaMovimiento(mov));
    suma.push(mov);
  });
  suma.sort((a, b) => fechaNum(b.fecha) - fechaNum(a.fecha) || (b.detectadoEn || 0) - (a.detectadoEn || 0));
  return suma.slice(0, TOPE_MOVIMIENTOS);
}

// Aplica a la causa lo que trajo la revisión. Devuelve la causa nueva.
function aplicarRevision(c, r) {
  const base = { ...c, revisionRid: r.rid, revisadaEn: r.en, revisionEstado: r.estado,
                  revisionError: r.estado === 'error' ? (r.mensaje || 'la OJV no respondió') : '' };
  if (r.estado !== 'ok' || !r.det) return base;
  const det = r.det;

  // ¿Hay con qué comparar? La primera revisión de una causa sólo sienta la
  // base: marcarla como novedad sería marcar todas las causas la primera vez.
  const previosCuad = Array.isArray(c.cuadernos) ? c.cuadernos : [];
  const habiaBase = previosCuad.length > 0 || !!c.ultimaResolucion;
  const detalle = [];
  if (habiaBase) {
    if (previosCuad.length) {
      const antes = Object.fromEntries(previosCuad.map(x => [x.nombre, x.ultimaResolucion]));
      for (const cu of det.cuadernos || []) {
        if (cu.fallido) continue;
        if (esNovedad(antes[cu.nombre] || null, cu.ultimaResolucion)) {
          detalle.push(`${cu.nombre}: ${[cu.ultimaResolucion.fecha, cu.ultimaResolucion.descripcion || cu.ultimaResolucion.tipo].filter(Boolean).join(' ')}`.slice(0, 120));
        }
      }
    } else if (esNovedad(c.ultimaResolucion, det.ultimaResolucion)) {
      const u = det.ultimaResolucion;
      detalle.push(`${u.cuaderno ? u.cuaderno + ': ' : ''}${[u.fecha, u.descripcion || u.tipo].filter(Boolean).join(' ')}`.slice(0, 120));
    }
    const escritosAntes = new Set((c.escritosPorResolver || []).map(firmaEscrito));
    const escritosNuevos = (det.escritosPorResolver || []).filter(e => !escritosAntes.has(firmaEscrito(e)));
    if (escritosNuevos.length) detalle.push(`${escritosNuevos.length} escrito${escritosNuevos.length > 1 ? 's' : ''} nuevo${escritosNuevos.length > 1 ? 's' : ''} por resolver`);
  }

  // Un cuaderno que esta vez no se pudo leer conserva lo anterior, para no
  // inventar una novedad la próxima vez que sí se lea.
  const antesPorNombre = Object.fromEntries(previosCuad.map(x => [x.nombre, x]));
  const cuadernos = (det.cuadernos || []).map(cu => cu.fallido && antesPorNombre[cu.nombre]
    ? antesPorNombre[cu.nombre]
    : { nombre: cu.nombre, ultimaResolucion: cu.ultimaResolucion || null });

  const nuevos = (det.resolucionesCuadernos || []).filter(Boolean);
  const out = {
    ...base,
    caratula: c.caratula || det.caratulaModal || det.caratula || '',
    estadoProc: det.estadoProc || c.estadoProc || '',
    ultimaResolucion: det.ultimaResolucion || c.ultimaResolucion || null,
    resolucionesCuadernos: nuevos.length ? nuevos : (c.resolucionesCuadernos || null),
    cuadernos,
    escritosPorResolver: det.escritosPorResolver || [],
    movimientos: acumularMovimientos(c, nuevos, r.en),
    resolucionUpdatedAt: r.en,
  };
  // Códigos con que la OJV la encontró: así no se piden los catálogos otra vez.
  if (det.codCorte && !c.codCorte) out.codCorte = det.codCorte;
  if (det.tribunalValue && (!c.tribunalValue || c.tribunalValue === '0')) out.tribunalValue = det.tribunalValue;
  if (detalle.length) {
    out.novedad = true;
    out.novedadEn = r.en;
    out.novedadRid = r.rid;
    // Si ya tenía una novedad sin ver, se suma a lo anterior.
    out.novedadDetalle = c.novedad ? [...new Set([...(c.novedadDetalle || []), ...detalle])].slice(0, 6) : detalle;
  }
  return out;
}

let _tGuardarRev = null;
function aplicarResultadosRevision() {
  if (!revEstado || !revEstado.resultados) return;
  let cambios = 0;
  for (const [id, r] of Object.entries(revEstado.resultados)) {
    const i = causas.findIndex(c => c.id === id);
    if (i < 0) continue;
    if (causas[i].revisionRid === r.rid) {
      // Ya aplicada por una versión que no guardaba el motivo del error.
      if (r.estado === 'error' && r.mensaje && !causas[i].revisionError) { causas[i] = { ...causas[i], revisionError: r.mensaje }; cambios++; }
      continue;
    }
    causas[i] = aplicarRevision(causas[i], r);
    cambios++;
  }
  if (!cambios) return;
  renderList();
  // Guardar en tanda: durante una revisión llega un resultado cada pocos segundos.
  clearTimeout(_tGuardarRev);
  _tGuardarRev = setTimeout(() => persistAndSync(), 1500);
}

function marcarVista(c) {
  if (!c.novedad) return;
  const i = causas.findIndex(x => x.id === c.id);
  if (i < 0) return;
  causas[i] = { ...causas[i], novedad: false, novedadDetalle: [] };
  renderList(); revPintar();
  persistAndSync();
}

async function revisar(lista) {
  if (revEstado && revEstado.estado === 'run') { toast('Ya hay una revisión en curso', 'error'); return; }
  const filtradas = (lista || []).filter(c => c.competencia !== 'TDLC');
  // Leer la última resolución cuesta una descarga extra a la OJV por causa, así
  // que se limita: sólo si la causa ya tenía revisión previa (o sea, lo que
  // llegue es un movimiento de verdad) o si se revisa una sola a mano. Y sólo
  // si es otra resolución que la ya leída (_docFirma).
  const unaSola = filtradas.length === 1;
  const causasRev = filtradas.map(c => ({
    ...causaParaPlaylist(c),
    _docFirma: (c.resolucionDoc && c.resolucionDoc.firma) || '',
    _docPermitido: unaSola || !!c.ultimaResolucion || (Array.isArray(c.cuadernos) && c.cuadernos.length > 0),
  }));
  if (!causasRev.length) { toast('No hay causas de la OJV para revisar', 'error'); return; }
  const estado = {
    id: generateId(), estado: 'run', causas: causasRev, idx: 0, resultados: {},
    iniciado: Date.now(), nombre: causasRev.length === 1 ? (causasRev[0].caratula || 'Rol ' + causasRev[0].rit) : '',
  };
  await new Promise(r => chrome.storage.local.remove([REV_ORDEN], r));
  await new Promise(r => chrome.storage.local.set({ [REV_KEY]: estado }, r));
  revEstado = estado;
  revPintar();
  activarOJV();
}
$('btnRevisar').addEventListener('click', () => revisar(causasParaAccion()));

function revPintar() {
  const bar = $('revBar');
  const st = revEstado;
  const conNovedad = causas.filter(c => c.novedad).length;
  // Sin novedades no hay nada que filtrar (ni botón para quitar el filtro).
  if (!conNovedad && filtroNovedad) { filtroNovedad = false; renderList(); }
  if (!st && !conNovedad) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';

  const verNov = conNovedad
    ? `<button class="rev-btn${filtroNovedad ? ' on' : ''}" data-rev="filtrar">● ${conNovedad} con novedad</button>` : '';
  // Movidas hoy: según la fecha de la resolución o escrito más reciente.
  const hoy = desdeNum(1);
  const movHoy = causas.filter(c => ultimoMovNum(c) >= hoy).length;
  const verHoy = movHoy
    ? `<button class="rev-btn${filtroMovimiento === '1' ? ' on' : ''}" data-rev="hoy">${movHoy} movida${movHoy === 1 ? '' : 's'} hoy</button>` : '';
  if (!st) {
    bar.innerHTML = `<div class="rev-fila"><span class="rev-txt">Causas con resoluciones o escritos nuevos sin ver.</span>${verNov}${verHoy}
      <button class="rev-btn" data-rev="todas-vistas">Marcar todas vistas</button></div>`;
    return;
  }
  const total = st.causas.length, hechas = st.idx || 0;
  const res = Object.values(st.resultados || {});
  const nNov = causas.filter(c => c.novedad && c.novedadRid && c.novedadRid.startsWith(st.id + ':')).length;
  const nSin = res.filter(r => r.estado === 'sin-resultado').length;
  const nErr = res.filter(r => r.estado === 'error').length;
  const extras = nSin ? `${nSin} sin resultado en la OJV` : '';
  if (!nErr && filtroRevError) { filtroRevError = false; renderList(); }
  const verErr = nErr && st.estado !== 'run'
    ? `<button class="rev-btn rev-btn-err${filtroRevError ? ' on' : ''}" data-rev="errores" title="Ver cuáles fallaron y por qué">⚠ ${nErr} con error</button>
       <button class="rev-btn" data-rev="reintentar" title="Revisar de nuevo sólo las que fallaron">Reintentar</button>` : '';
  const novTxt = nNov ? ` · <span class="rev-novedad">${nNov} con novedad</span>` : '';

  if (st.estado === 'run') {
    const espera = !st.owner;
    bar.innerHTML = `
      <div class="rev-fila">
        <span class="rev-txt"><strong>Revisando ${hechas} de ${total}</strong>${novTxt}
          <div class="rev-actual">${espera ? 'Esperando la pestaña de la OJV…' + (Date.now() - st.iniciado > 15000 ? ' Si no avanza, recarga esa pestaña.' : '') : escHtml(st.actual || '')}</div></span>
        <button class="rev-btn" data-rev="detener">Detener</button>
      </div>
      <div class="rev-barra"><div style="width:${total ? Math.round(hechas / total * 100) : 0}%"></div></div>`;
    return;
  }
  const titulo = st.estado === 'listo' ? `Revisión terminada: ${total} causa${total === 1 ? '' : 's'}`
    : st.estado === 'stop' ? `Revisión detenida: ${hechas} de ${total}`
    : (st.mensaje || 'La revisión no se pudo completar');
  bar.innerHTML = `
    <div class="rev-fila">
      <span class="rev-txt"><strong>${escHtml(titulo)}</strong>${novTxt}${extras ? `<div class="rev-actual">${escHtml(extras)}</div>` : ''}</span>
      ${verNov}${verHoy}${verErr}
      <button class="rev-btn" data-rev="cerrar" title="Ocultar este resumen (las novedades quedan marcadas)">✕</button>
    </div>`;
}

$('revBar').addEventListener('click', async e => {
  const b = e.target.closest('[data-rev]'); if (!b) return;
  const accion = b.dataset.rev;
  if (accion === 'filtrar') { filtroNovedad = !filtroNovedad; renderList(); revPintar(); }
  if (accion === 'errores') { filtroRevError = !filtroRevError; renderList(); revPintar(); }
  if (accion === 'reintentar') {
    const ids = new Set(Object.entries(revEstado.resultados || {}).filter(([, r]) => r.estado === 'error').map(([id]) => id));
    aplicarResultadosRevision();
    filtroRevError = false;
    revisar(causas.filter(c => ids.has(c.id)));
  }
  if (accion === 'hoy') {
    filtroMovimiento = filtroMovimiento === '1' ? '' : '1';
    $('filtroMovimiento').value = filtroMovimiento;
    renderList(); revPintar();
  }
  if (accion === 'todas-vistas') {
    causas = causas.map(c => c.novedad ? { ...c, novedad: false, novedadDetalle: [] } : c);
    filtroNovedad = false;
    renderList(); revPintar();
    persistAndSync();
  }
  if (accion === 'cerrar') {
    aplicarResultadosRevision();   // por si quedaba algo sin aplicar
    clearTimeout(_tGuardarRev);
    persistAndSync();
    await new Promise(r => chrome.storage.local.remove([REV_KEY, REV_ORDEN], r));
    revEstado = null; filtroRevError = false; renderList(); revPintar();
  }
  if (accion === 'detener' && revEstado) {
    await new Promise(r => chrome.storage.local.set({ [REV_ORDEN]: { id: revEstado.id, orden: 'stop' } }, r));
    // Sin pestaña viva que atienda la orden, se da por detenida desde acá.
    const vivo = revEstado.owner && (Date.now() - (revEstado.latido || 0)) < 20000;
    if (!vivo) { revEstado = { ...revEstado, estado: 'stop', terminado: Date.now() }; chrome.storage.local.set({ [REV_KEY]: revEstado }); }
    b.textContent = 'Deteniendo…'; b.disabled = true;
  }
});

async function revIniciar() {
  const r = await new Promise(res => chrome.storage.local.get([REV_KEY], res));
  revEstado = r[REV_KEY] || null;
  aplicarResultadosRevision();
  revPintar();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[REV_KEY]) return;
  revEstado = changes[REV_KEY].newValue || null;
  aplicarResultadosRevision();
  revPintar();
});
setInterval(() => { if (revEstado && revEstado.estado === 'run' && !revEstado.owner) revPintar(); }, 5000);

// ══════════════════════════════════════════════════════════════════════════════
// LECTURA Y RESUMEN DE LA ÚLTIMA RESOLUCIÓN (prototipo: Civil, Apelaciones y Suprema)
// ══════════════════════════════════════════════════════════════════════════════
// Durante la revisión, la pestaña de la OJV baja el PDF de la resolución más
// reciente (sólo si es nueva) y lo deja en `procupro_doc_<id>`. Aquí se extrae
// el texto con pdf.js —incluido en la extensión, no se carga de internet— y, si
// Chrome tiene su modelo local (Gemini Nano, Prompt API), se resume. Nada sale
// del equipo. Sin modelo, la ficha muestra igual el texto de la resolución.
//
// El resumen es una ayuda para leer rápido, no un reemplazo: la ficha siempre
// lo rotula como automático y deja el texto completo a un clic. A propósito no
// se le pide calcular plazos.
var DOC_PREFIJO = 'procupro_doc_';
var DOC_TEXTO_MAX = 12000;
const IA_OPC = {
  expectedInputs:  [{ type: 'text', languages: ['es'] }],
  expectedOutputs: [{ type: 'text', languages: ['es'] }],
};
const IA_SISTEMA = [
  'Eres asistente de un abogado chileno. Recibes el texto de una resolución de un tribunal (juzgado civil, Corte de Apelaciones o Corte Suprema).',
  'Responde en español, en una o dos frases breves, qué resuelve u ordena el tribunal',
  '(por ejemplo: tiene presente, da traslado, cita a audiencia, recibe la causa a prueba, aprueba un avenimiento, archiva).',
  'Si está claro, di a qué escrito o a qué parte se refiere.',
  'No repitas el rol, la carátula ni el tribunal: el abogado ya los ve en la ficha.',
  'No calcules plazos ni fechas de vencimiento, no des consejos y no agregues nada que no esté en el texto.',
  'Ignora los encabezados (foja, nomenclatura, juzgado, rol, caratulado), la firma y la constancia de notificación por el estado diario.',
].join(' ');

// `var` a propósito: renderList() puede pintar una ficha con resolucionDoc
// antes de que el script termine de evaluarse, y con let/const eso sería un
// error de zona muerta temporal.
var _docListo = false;
var _docCola = Promise.resolve();
var _pdfjs = null;
var _iaEstado = 'unavailable';    // unavailable | downloadable | downloading | available
var _iaSesion = null;
var _resumiendo = new Set();
var _textoAbierto = new Set();   // fichas con "Ver texto" desplegado: sobreviven al repintado

async function cargarPdfjs() {
  if (_pdfjs) return _pdfjs;
  const m = await import('./lib/pdfjs/pdf.min.mjs');
  m.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
  _pdfjs = m;
  return m;
}

async function textoDePdf(b64) {
  const pdfjs = await cargarPdfjs();
  const bin = atob(b64);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true }).promise;
  try {
    const partes = [];
    for (let p = 1; p <= Math.min(pdf.numPages, 40); p++) {
      const c = await (await pdf.getPage(p)).getTextContent();
      partes.push(c.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join(''));
    }
    return partes.join('\n')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } finally {
    pdf.destroy();
  }
}

// Las resoluciones típicas son cortas. En una sentencia larga lo que resuelve
// está al final: se manda el comienzo y el final, no sólo el comienzo.
function recortarParaIA(t) {
  if (t.length <= 6000) return t;
  return t.slice(0, 2000) + '\n[…]\n' + t.slice(-4000);
}

async function iaActualizarEstado() {
  try {
    _iaEstado = (typeof LanguageModel !== 'undefined') ? await LanguageModel.availability(IA_OPC) : 'unavailable';
  } catch (_) { _iaEstado = 'unavailable'; }
  return _iaEstado;
}

async function iaResumir(texto) {
  if (!_iaSesion) {
    _iaSesion = await LanguageModel.create({
      ...IA_OPC,
      initialPrompts: [{ role: 'system', content: IA_SISTEMA }],
      monitor(m) {
        m.addEventListener('downloadprogress', e => {
          _iaEstado = e.loaded >= 1 ? 'available' : 'downloading';
          toast(e.loaded >= 1 ? 'Modelo local listo' : `Descargando el modelo local… ${Math.round(e.loaded * 100)}%`);
        });
      },
    });
    _iaEstado = 'available';
  }
  const s = await _iaSesion.clone();   // cada resolución en limpio, sin arrastrar las anteriores
  try {
    return String(await s.prompt(`Resolución:\n"""\n${recortarParaIA(texto)}\n"""`)).trim();
  } finally {
    s.destroy();
  }
}

function actualizarResolucionDoc(id, cambios) {
  const i = causas.findIndex(c => c.id === id);
  if (i < 0) return false;
  causas[i] = { ...causas[i], resolucionDoc: { ...(causas[i].resolucionDoc || {}), ...cambios } };
  return true;
}

async function resumirCausa(id, avisar) {
  const c = causas.find(x => x.id === id);
  const rd = c && c.resolucionDoc;
  if (!rd || !rd.texto || _resumiendo.has(id)) return;
  _resumiendo.add(id);
  renderList();
  try {
    const resumen = await iaResumir(rd.texto);
    const actual = (causas.find(x => x.id === id) || {}).resolucionDoc;
    // Si mientras tanto llegó otra resolución, este resumen ya no corresponde.
    if (actual && actual.firma === rd.firma && resumen) {
      actualizarResolucionDoc(id, { resumen: resumen.slice(0, 600), resumenEn: Date.now() });
      persistAndSync();
    }
  } catch (e) {
    if (avisar) toast('No se pudo resumir: ' + (e && e.message || e), 'error');
    else console.warn('[ProcuPro] resumen:', e);
  } finally {
    _resumiendo.delete(id);
    renderList();
  }
}

async function docProcesar(clave, item) {
  const id = clave.slice(DOC_PREFIJO.length);
  const borrar = () => new Promise(r => chrome.storage.local.remove([clave], r));
  if (!item || !item.b64 || !causas.some(c => c.id === id)) { await borrar(); return; }

  let texto = '', error = '';
  try { texto = await textoDePdf(item.b64); }
  catch (e) { error = 'No se pudo leer el PDF'; console.warn('[ProcuPro] pdf:', e); }
  if (!texto && !error) error = 'El PDF no trae texto (¿escaneado?)';

  const ok = actualizarResolucionDoc(id, {
    firma: item.firma, folio: item.folio || '', fecha: item.fecha || '',
    descripcion: item.descripcion || '', cuaderno: item.cuaderno || '',
    texto: texto.slice(0, DOC_TEXTO_MAX), error, leidaEn: Date.now(),
    resumen: '', resumenEn: null,
  });
  await borrar();
  if (!ok) return;
  renderList();
  persistAndSync();
  if (texto && (await iaActualizarEstado()) === 'available') await resumirCausa(id, false);
}

function docEncolar(clave, item) {
  _docCola = _docCola.then(() => docProcesar(clave, item)).catch(e => console.warn('[ProcuPro] doc:', e));
}

async function docIniciar() {
  _docListo = true;
  iaActualizarEstado().then(() => renderList());
  const todo = await new Promise(res => chrome.storage.local.get(null, res));
  Object.keys(todo).filter(k => k.startsWith(DOC_PREFIJO)).forEach(k => docEncolar(k, todo[k]));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !_docListo) return;
  for (const [k, ch] of Object.entries(changes)) {
    if (k.startsWith(DOC_PREFIJO) && ch.newValue) docEncolar(k, ch.newValue);
  }
});

function resolucionDocHTML(c) {
  const rd = c.resolucionDoc;
  if (!rd || (!rd.texto && !rd.error)) return '';
  const safeId = escHtml(c.id);
  // Si es la misma resolución que ya muestra la línea gris de arriba, no se
  // repite fecha y descripción: basta con rotular el bloque.
  const ur = c.ultimaResolucion || {};
  const misma = ur.fecha === rd.fecha && (!ur.folio || ur.folio === rd.folio);
  const et = misma ? '' : ['Resolución', rd.folio ? 'folio ' + rd.folio : '', rd.fecha].filter(Boolean).join(' · ') + (rd.descripcion ? ' — ' + rd.descripcion : '');
  let cuerpo;
  if (_resumiendo && _resumiendo.has(c.id)) cuerpo = '<span class="causa-resumen-hint">Resumiendo…</span>';
  else if (rd.resumen)        cuerpo = `${escHtml(rd.resumen)} <span class="causa-resumen-hint" title="Generado en tu equipo por el modelo local de Chrome. Puede equivocarse: revisa el texto.">· resumen automático</span>`;
  else if (rd.error)          cuerpo = `<span class="causa-resumen-hint">${escHtml(rd.error)}</span>`;
  else if (_iaEstado !== 'unavailable')
                              cuerpo = `<button class="causa-resumen-btn" data-action="resumir" data-id="${safeId}">Resumir con IA</button>`;
  else                        cuerpo = '<span class="causa-resumen-hint">Texto disponible (este Chrome no tiene modelo local para resumir).</span>';
  return `
    <div class="causa-resumen">
      ${et ? `<div class="causa-resumen-et">${escHtml(et)}</div>` : ''}
      <div>${cuerpo}</div>
      ${rd.texto ? `<details class="causa-resumen-det" data-id="${safeId}"${(_textoAbierto && _textoAbierto.has(c.id)) ? ' open' : ''}><summary>Ver texto</summary><div class="causa-resumen-texto">${escHtml(rd.texto)}</div></details>` : ''}
    </div>`;
}

// `toggle` no burbujea: se escucha en captura.
$('causaList').addEventListener('toggle', e => {
  const d = e.target;
  if (!d.classList || !d.classList.contains('causa-resumen-det')) return;
  if (d.open) _textoAbierto.add(d.dataset.id); else _textoAbierto.delete(d.dataset.id);
}, true);


// ══ AJUSTES ══════════════════════════════════════════════════════════════════
// Reproducir quedó como opción: Revisar ya cubre lo principal. Oculto por defecto.
(function initAjustes() {
  const KEY = 'procupro_mostrar_reproducir';
  const aplicar = on => document.body.classList.toggle('sin-reproducir', !on);
  aplicar(false);
  chrome.storage.local.get([KEY], r => { aplicar(!!r[KEY]); $('optReproducir').checked = !!r[KEY]; });
  $('optReproducir').addEventListener('change', e => {
    aplicar(e.target.checked);
    chrome.storage.local.set({ [KEY]: e.target.checked });
  });
  const cerrar = () => $('ajustesModal').classList.remove('open');
  $('btnAjustes').addEventListener('click', () => {
    chrome.storage.local.get(['procupro_diag_docs'], r => {
      const d = r.procupro_diag_docs || {};
      const comps = Object.keys(d);
      $('diagDocsComp').textContent = comps.length ? 'Muestras: ' + comps.join(', ') : '';
    });
    $('ajustesModal').classList.add('open');
  });
  // Una causa por competencia (fuera de Civil), la de movimiento más reciente:
  // es la que más probablemente trae una resolución con documento.
  $('btnDiagRevisar').addEventListener('click', () => {
    const elegidas = [];
    for (const comp of ['Penal', 'Corte Apelaciones', 'Corte Suprema', 'Laboral', 'Cobranza']) {
      const c = causas.filter(x => x.competencia === comp).sort((a, b) => ultimoMovNum(b) - ultimoMovNum(a))[0];
      if (c) elegidas.push(c);
    }
    if (!elegidas.length) { toast('No hay causas fuera de Civil para revisar', 'error'); return; }
    $('ajustesModal').classList.remove('open');
    toast(`Revisando ${elegidas.length}: ${elegidas.map(c => c.competencia).join(', ')}`);
    revisar(elegidas);
  });
  $('btnCopiarDiag').addEventListener('click', () => {
    chrome.storage.local.get(['procupro_diag_docs'], async r => {
      try { await navigator.clipboard.writeText(JSON.stringify(r.procupro_diag_docs || {}, null, 1)); toast('Diagnóstico copiado'); }
      catch (e) { toast('No se pudo copiar', 'error'); }
    });
  });
  $('btnCerrarAjustesX').addEventListener('click', cerrar);
  $('ajustesModal').addEventListener('click', e => { if (e.target.id === 'ajustesModal') cerrar(); });
})();
