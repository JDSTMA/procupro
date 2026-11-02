// popup.js — ProcuPro — UI del popup. Sin cuentas ni servidor:
// todas las causas viven en este navegador.

// ── Estado global ─────────────────────────────────────────────────────────────
let causas = [], carpetas = [], filteredCausas = [];
let editingId = null, deleteTargetId = null;
// Filtros combinables (multi-dimensión)
let filtroTags = [], filtroPrioridad = '', filtroAbogado = '';
let filtroCompetencia = '', filtroCorte = '', filtroAño = '';
let agruparPor = '';                 // '' | tag | competencia | corte | tribunal | abogado | cliente | año | prioridad
let ordenPor   = 'prioridad';        // prioridad | reciente | antigua | caratula | manual
let ordenManual = [];                // ids de causa en el orden fijado a mano
let vistaCompacta = false;           // false = tarjetas, true = lista tipo carpeta
let gruposColapsados = new Set();     // nombres de grupos colapsados
let vistas = [];                     // vistas guardadas [{name, filtros, agruparPor, ordenPor}]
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
const toast = (msg, type = 'ok') => {
  const t = $('toast');
  t.textContent = msg;
  t.className = type === 'error' ? 'show error' : 'show';
  setTimeout(() => { t.className = ''; }, 2500);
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
      'año': filtroAño, q: $('searchInput').value,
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
  agruparPor        = v.agruparPor  || '';
  ordenPor          = v.ordenPor    || 'prioridad';
  // Reflejar en los controles
  $('searchInput').value      = f.q || '';
  $('filtroAbogado').value    = filtroAbogado;
  $('filtroPrioridad').value  = filtroPrioridad;
  $('filtroCompetencia').value= filtroCompetencia;
  $('filtroCorte').value      = filtroCorte;
  $('filtroAño').value        = filtroAño;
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
    corte: c.corte, tribunal: c.tribunal, tribunalValue: c.tribunalValue,
    libro: c.libro, tipoBusqueda: c.tipoBusqueda || '', caratula: c.caratula || '',
  };
}

function actualizarPlayCount() {
  const n = (typeof filteredCausas !== 'undefined' && filteredCausas) ? filteredCausas.length : 0;
  const el = $('playCount'); if (el) el.textContent = String(n);
  const btn = $('btnReproducir'); if (btn) btn.disabled = n === 0;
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

  chrome.storage.local.set({ procupro_playlist: playlist }, () => {
    chrome.tabs.query({ url: '*://oficinajudicialvirtual.pjud.cl/*' }, tabs => {
      if (tabs.length > 0) {
        chrome.tabs.update(tabs[0].id, { active: true });
      } else {
        chrome.tabs.create({ url: 'https://oficinajudicialvirtual.pjud.cl/indexN.php' });
      }
      });
  });
}

$('btnReproducir').addEventListener('click', () => reproducir(filteredCausas, 'Filtro actual'));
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
    if (q) {
      const haystack = [c.caratula, c.rit, c.tribunal, c.cliente, c.abogado, c.notas, (c.tags || []).join(' ')].join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  ordenarCausas(filteredCausas);
  actualizarPlayCount();

  const total = causas.length;
  if($('causaCount')) $('causaCount').textContent = `${total} causa${total !== 1 ? 's' : ''}`;

  const list = $('causaList');
  if (filteredCausas.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-linecap="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg></div>
      <p>${(q || filtroTags.length || filtroAbogado || filtroPrioridad || filtroCompetencia || filtroCorte || filtroAño) ? 'Sin resultados para estos filtros.' : 'Aún no tienes causas guardadas.<br>Usa "+ Agregar" para comenzar.'}</p></div>`;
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

// Línea de estado que dejó el reproductor: última resolución y escritos que
// esperan providencia. Si la causa nunca se ha reproducido, no muestra nada.
function estadoRevisionHTML(c) {
  const ur = c.ultimaResolucion;
  const escritos = Array.isArray(c.escritosPorResolver) ? c.escritosPorResolver : [];
  if (!ur && !escritos.length) return '';
  const cuad = (c.resolucionesCuadernos || []).length;
  const detalle = [ur && ur.tipo, ur && ur.descripcion].filter(Boolean).join(' — ');
  return `
    ${ur ? `<div class="causa-res"><span class="causa-res-fecha">${escHtml(ur.fecha || '')}</span> ${escHtml(detalle)}
      ${ur.cuaderno && cuad > 1 ? `<span class="causa-res-cuad">${escHtml(ur.cuaderno)}</span>` : ''}</div>` : ''}
    ${escritos.length ? `<div class="causa-escritos">⏳ ${escritos.length} escrito${escritos.length > 1 ? 's' : ''} por resolver</div>` : ''}`;
}

function causaCardHTML(c) {
  const PRIOS_VALIDAS = ['alta', 'normal', 'baja'];
  const prioRaw = (c.prioridad || '').toLowerCase();
  const prioSafe = PRIOS_VALIDAS.includes(prioRaw) ? prioRaw : 'normal';
  const prioClass = `prioridad-${prioSafe}`;
  const safeId = escHtml(c.id);

  // Chips de etiquetas (clicables → filtran) + badges de prioridad
  const chips = [];
  (Array.isArray(c.tags) ? c.tags : []).forEach(t =>
    chips.push(`<span class="tag tag-etiqueta" data-action="filtrar-tag" data-tag="${escHtml(t)}"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-etiqueta"/></svg> ${escHtml(t)}</span>`));
  if (c.prioridad === 'Alta') chips.push(`<span class="tag tag-alta"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-estrella"/></svg> Alta</span>`);
  if (c.prioridad === 'Baja') chips.push(`<span class="tag tag-baja"><svg class="ic" width="10" height="10" viewBox="0 0 24 24"><use href="#i-circulo"/></svg> Baja</span>`);

  return `
    <div class="causa-card ${prioClass}" data-id="${safeId}" draggable="true">
      <div class="causa-header">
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
          <button class="btn-icon" data-action="editar" data-id="${safeId}" title="Editar"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-lapiz"/></svg></button>
          <button class="btn-icon danger" data-action="eliminar" data-id="${safeId}" title="Eliminar"><svg class="ic" width="13" height="13" viewBox="0 0 24 24"><use href="#i-tacho"/></svg></button>
        </div>
      </div>
      ${estadoRevisionHTML(c)}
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
    <div class="causa-card causa-row prioridad-${prioSafe}" data-id="${safeId}" draggable="true">
      <span class="row-prio" title="Prioridad ${escHtml(c.prioridad || 'Normal')}"></span>
      <span class="row-txt">
        <span class="row-cara">${escHtml(c.caratula || '(sin carátula)')}</span>
        ${meta ? `<span class="row-meta">${escHtml(meta)}</span>` : ''}
      </span>
      ${(c.ultimaResolucion || {}).fecha ? `<span class="row-fecha" title="${escHtml([(c.ultimaResolucion.tipo || ''), (c.ultimaResolucion.descripcion || '')].filter(Boolean).join(' — '))}">${escHtml(c.ultimaResolucion.fecha)}</span>` : ''}
      ${(c.escritosPorResolver || []).length ? `<span class="row-esc" title="${(c.escritosPorResolver || []).length} escrito(s) por resolver">⏳</span>` : ''}
      <span class="row-rol">${escHtml(prefijoRol(c))}${escHtml(c.rit)}-${escHtml(String(c.año || ''))}</span>
      <span class="row-acciones">
        ${btn('autocompletar-completo', 'Autocompletar + Buscar + Abrir causa', lupa2, 'ojv2')}
        ${btn('autocompletar', 'Solo rellenar en la OJV', lupa, 'ojv')}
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
$('agruparPor').addEventListener('change', () => { agruparPor = $('agruparPor').value; gruposColapsados.clear(); renderList(); });
$('ordenPor').addEventListener('change', () => { ordenPor = $('ordenPor').value; renderList(); });

// ── Tabs ──────────────────────────────────────────────────────────────────────
let _tribunalesCargado = false;
function cargarTribunalesJS(cb) {
  if (_tribunalesCargado) { if (cb) cb(); return; }
  const s = document.createElement('script');
  s.src = 'tribunales.js';
  s.onload = () => { _tribunalesCargado = true; if (cb) cb(); };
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
  const causa = causas.find(c => c.id === id);
  if (!causa) return;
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
    if (!sComp) { banner('No se encontro Competencia', false); return; }
    if (!selectOpt(sComp, causa.competencia)) { banner('Opcion no encontrada: ' + causa.competencia, false); return; }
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
          if (lupa) { lupa.click(); break; }
        }
      }
    }

    banner('Rol ' + causa.rit + ' / ' + anio, true);
  }

  function banner(msg, ok) {
    const old = document.getElementById('procupro-banner'); if (old) old.remove();
    const b = document.createElement('div'); b.id = 'procupro-banner';
    b.innerHTML = ok ? '\u26a1 <strong>ProcuPro</strong> \u2014 ' + msg : '\u26a0\ufe0f <strong>ProcuPro</strong> \u2014 ' + msg;
    Object.assign(b.style, { position: 'fixed', top: '14px', right: '14px', background: ok ? '#c9a84c' : '#c0392b', color: ok ? '#0f1117' : '#fff', fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '500', padding: '11px 18px', borderRadius: '9px', boxShadow: '0 4px 24px rgba(0,0,0,.25)', zIndex: '2147483647', transition: 'opacity .5s' });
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
    b.innerHTML = (ok ? '⚡' : '⚠️') + ' <strong>ProcuPro</strong> — ';
    b.appendChild(document.createTextNode(msg));
    Object.assign(b.style, { position: 'fixed', top: '14px', right: '14px', background: ok ? '#c9a84c' : '#c0392b', color: ok ? '#0f1117' : '#fff', fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '500', padding: '11px 18px', borderRadius: '9px', boxShadow: '0 4px 24px rgba(0,0,0,.25)', zIndex: '2147483647', transition: 'opacity .5s' });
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
function handleEditar(causa) {
  editingId = causa.id;
  $('f-caratula').value    = causa.caratula    || '';
  $('f-rit').value         = causa.rit;
  $('f-año').value         = causa.año;
  $('f-cliente').value     = causa.cliente     || '';
  $('f-abogado').value     = causa.abogado     || '';
  formTags = Array.isArray(causa.tags) ? [...causa.tags] : (causa.carpeta ? [causa.carpeta] : []);
  renderFormTags();
  $('f-competencia').value = causa.competencia || '';
  $('f-corte').value       = causa.corte       || '';
  $('f-notas').value       = causa.notas       || '';
  setPrioridad(causa.prioridad || 'Normal');
  $('f-competencia').dispatchEvent(new Event('change'));
  $('f-corte').dispatchEvent(new Event('change'));
  setTimeout(() => {
    $('f-tribunal').value     = causa.tribunal     || '';
    $('f-tipoBusqueda').value = causa.tipoBusqueda || '';
    // Cargar libro DESPUÉS del change de competencia para que el select correcto esté visible
    if ($('f-libro-select').style.display !== 'none') {
      const sel = $('f-libro-select');
      // Solo asignar si el valor existe entre las opciones; si no, dejar el default
      if (causa.libro && Array.from(sel.options).some(o => o.value === causa.libro)) {
        sel.value = causa.libro;
      }
    } else {
      $('f-libro-text').value = causa.libro || '';
    }
  }, 100);
  document.querySelector('[data-tab="agregar"]').click();
  $('btnGuardar').textContent = 'Actualizar Causa';
}

function handleEliminar(id) { deleteTargetId = id; $('deleteModal').classList.add('open'); }
$('btnCancelDelete').addEventListener('click', () => { $('deleteModal').classList.remove('open'); deleteTargetId = null; });
$('btnCancelDeleteX').addEventListener('click', () => { $('deleteModal').classList.remove('open'); deleteTargetId = null; });
$('btnConfirmDelete').addEventListener('click', () => {
  if (!deleteTargetId) return;
  causas = causas.filter(c => c.id !== deleteTargetId);
  persistAndSync(() => { renderList(); toast('Causa eliminada'); $('deleteModal').classList.remove('open'); deleteTargetId = null; });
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
  // y un error de IndexedDB no debe dejar la UI a medias.
  saveCausas(causas, carpetas).finally(() => { if (cb) cb(); });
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

$('inputImportar').addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const data = JSON.parse(ev.target.result);
      const importCausas   = Array.isArray(data) ? data : (data.causas   || []);
      const importCarpetas = Array.isArray(data) ? []   : (data.carpetas || []);
      const idsActuales = new Set(causas.map(c => c.id));
      const nuevas     = importCausas.filter(c => c.id && c.rit && !idsActuales.has(c.id));
      const duplicadas = importCausas.length - nuevas.length;
      migrarTags(nuevas); // siembra tags[] desde carpeta si el JSON no las trae
      causas = [...causas, ...nuevas];
      importCarpetas.forEach(c => { if (!carpetas.includes(c)) carpetas.push(c); });
      // Registrar como etiquetas maestras todas las etiquetas de las causas importadas
      nuevas.forEach(c => (c.tags || []).forEach(t => { if (!carpetas.includes(t)) carpetas.push(t); }));
      persistAndSync(() => {
        renderCarpetas(); renderList();
        let msg = `${nuevas.length} causas importadas ✓`;
        if (duplicadas > 0) msg += ` (${duplicadas} ya existían)`;
        toast(msg);
      });
    } catch(err) { toast('Error al leer el archivo', 'error'); }
    e.target.value = '';
  };
  reader.readAsText(file);
});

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
