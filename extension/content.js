// content.js — ProcuPro v6
(function () {

  // Si el contexto de la extensión fue invalidado (ej. recarga en caliente),
  // detener silenciosamente para evitar errores en consola.
  function ctxOk() {
    try { return !!chrome.runtime?.id; } catch(_) { return false; }
  }
  if (!ctxOk()) return;

  // Temporizador que se apaga solo cuando la extensión se actualiza o recarga.
  // Chrome NO recarga las pestañas abiertas: este script queda huérfano, y un
  // setInterval normal seguiría tocando chrome.storage cada pocos segundos y
  // llenando chrome://extensions de "Extension context invalidated".
  function cadaTanto(fn, ms) {
    const id = setInterval(() => {
      if (!ctxOk()) { clearInterval(id); return; }
      try { const r = fn(); if (r && r.catch) r.catch(() => {}); } catch (_) {}
    }, ms);
    return id;
  }

  const EN_OJV_CLASICO  = location.hostname === 'oficinajudicialvirtual.pjud.cl';
  const EN_TRAMITE_FACIL = location.hostname === 'ojv.pjud.cl';

  // ── Auto-redirigir home OJV → Consulta causas ───────────────────────────────
  if (EN_OJV_CLASICO &&
      location.pathname.includes('/home/index.php')) {

    function clickConsultaCausas(retries) {
      const all = Array.from(document.querySelectorAll('a, button, div, td, span'));
      const coincide = el => {
        const t = el.textContent.trim().toLowerCase();
        return t === 'consulta causas' || t === 'consulta de causas';
      };
      // El texto coincide también en los <div> contenedores que envuelven al
      // botón (col-sm-4, dropdown…). Hacerles click no hace nada, así que hay
      // que quedarse con el elemento que de verdad es clicable: en la OJV es
      // <button class="dropbtn" onclick="accesoConsultaCausas();">.
      const candidatos = all.filter(coincide);
      const btn = candidatos.find(el =>
        el.tagName === 'BUTTON' || el.tagName === 'A' || el.hasAttribute('onclick')
      );
      if (btn) { btn.click(); return; }
      if (retries > 0) setTimeout(() => clickConsultaCausas(retries - 1), 300);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => clickConsultaCausas(20));
    } else {
      clickConsultaCausas(20);
    }
  }

  // ── Escuchar mensajes desde el popup ────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    // El panel pregunta si esta pestaña tiene un content script vivo (ver
    // activarOJV en popup.js). Uno huérfano, de antes de actualizar la
    // extensión, ya no recibe mensajes y el panel recarga la pestaña.
    if (msg.action === 'ping') { sendResponse({ ok: true }); return; }
    if (msg.action === 'cargarTribunales') {
      cargarTribunales(msg.competencia, msg.corte)
        .then(opts => sendResponse({ ok: true, opciones: opts }))
        .catch(e  => sendResponse({ ok: false, error: e.message }));
      return true; // respuesta asíncrona
    }
    if (msg.action === 'autocompletar') {
      autocompletar(msg.causa)
        .then(() => sendResponse({ ok: true }))
        .catch(e  => sendResponse({ ok: false, error: e.message }));
      return true;
    }
  });

  // ── Autocompletar desde pending (cuando se abre la OJV nueva) ───────────────
  function waitForForm(cb, retries = 40) {
    const sel = document.querySelector('select');
    if (sel && sel.options.length > 1) { cb(); return; }
    if (retries <= 0) return;
    setTimeout(() => waitForForm(cb, retries - 1), 250);
  }

  waitForForm(() => {
    chrome.storage.local.get(['procupro_pending'], res => {
      const causa = res.procupro_pending;
      if (!causa) return;
      chrome.storage.local.remove(['procupro_pending']);
      setTimeout(() => autocompletar(causa), 600);
    });
  });

  // ── Utilidades ───────────────────────────────────────────────────────────────
  function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

  // Espera a que un desplegable quede poblado, en vez de dormir un tiempo fijo.
  // La OJV puebla Corte y Tribunal por AJAX: si responde en 150ms, dormir 1s
  // regala 850ms por causa — con una lista larga eso son minutos tirados.
  async function esperarPoblado(getSel, maxMs = 1500) {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const sel = getSel();
      if (sel && !sel.disabled && sel.options.length > 1) return sel;
      await delay(60);
    }
    return getSel();
  }

  function getSelects() {
    return Array.from(document.querySelectorAll('select'))
      .filter(s => s.offsetParent !== null && !s.disabled);
  }

  // Compara nombres de corte y tribunal contra los que devuelve la OJV.
  // Unifica el ordinal (la OJV escribe "2º" y nuestras listas a veces "2°") y
  // quita los acentos, porque la OJV no es consistente con ellos: dice
  // "C.A. de Chillan" sin tilde pero "Gar. de Chañaral" con eñe. Sin esto el
  // match falla y la búsqueda sale sin filtro de corte ni tribunal.
  function norm(s) {
    return s.trim().toLowerCase()
      .replace(/[º°]/g, "º")
      .normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  function selectOpt(sel, value) {
    if (!sel || !value) return false;
    const val = norm(value);
    for (let o of sel.options) {
      if (norm(o.text) === val) { sel.value = o.value; fire(sel); return true; }
    }
    for (let o of sel.options) {
      if (norm(o.text).includes(val)) { sel.value = o.value; fire(sel); return true; }
    }
    return false;
  }

  function fire(el) {
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('input',  { bubbles: true }));
  }

  function fillInput(el, val) {
    if (!el) return;
    el.focus();
    try {
      const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      d.set.call(el, String(val));
    } catch(e) { el.value = String(val); }
    fire(el); el.blur();
  }

  async function waitForSelect(idx, minOpts = 2, tries = 30) {
    for (let i = 0; i < tries; i++) {
      const ss = getSelects();
      if (ss[idx] && ss[idx].options.length >= minOpts) return ss[idx];
      await delay(300);
    }
    return getSelects()[idx] || null;
  }

  // ── Cargar tribunales: API directa con fallback a DOM ───────────────────────
  async function cargarTribunales(competencia, corte) {
    try {
      const map = resolverCompetencia(competencia);
      const codCompetencia = map ? map.cod : '0';

      // 1. Obtener código de corte
      let codCorte = '0';
      if (corte && !competencia.toLowerCase().includes('suprema')) {
        const respCortes = await fetch('/combosJSON/leeCorte.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
          credentials: 'include',
          body: 'tipoBusqueda=1',
        });
        const cortes = await respCortes.json();
        if (Array.isArray(cortes)) {
          // Mismo criterio que resolverCodigos: comparar con norm(), no con
          // toLowerCase() pelado, o "C.A. de Chillán" no encuentra a la
          // "C.A. de Chillan" de la OJV y el código de corte queda en 0.
          const corteNorm = norm(corte);
          const match = cortes.find(c => norm(c.GLS_CORTE || '') === corteNorm)
            || cortes.find(c => {
              const g = norm(c.GLS_CORTE || '');
              return g && (g.includes(corteNorm) || corteNorm.includes(g));
            });
          if (match) codCorte = String(match.COD_CORTE);
        }
      }

      // 2. Obtener tribunales
      const respTribs = await fetch('/combosJSON/leeTrib.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: `codCompetencia=${encodeURIComponent(codCompetencia)}&codCorte=${encodeURIComponent(codCorte)}&tipoBusqueda=1`,
      });
      const tribunales = await respTribs.json();
      if (!Array.isArray(tribunales) || tribunales.length === 0) throw new Error('Sin tribunales');

      return tribunales.map(t => ({
        value: String(t.COD_TRIBUNAL ?? t.cod ?? t.value ?? ''),
        text:  (t.GLS_TRIBUNAL ?? t.gls ?? t.text ?? '').trim(),
      })).filter(t => t.value && t.text && t.value !== 'undefined' && t.text !== 'undefined');

    } catch (e) {
      // Fallback: simula selección en DOM
      return cargarTribunalesDOM(competencia, corte);
    }
  }

  async function cargarTribunalesDOM(competencia, corte) {
    const sComp = await waitForSelect(0, 2);
    if (!sComp) throw new Error('No se encontró el campo Competencia en la OJV');
    if (!selectOpt(sComp, competencia)) throw new Error('Competencia no encontrada: ' + competencia);
    await delay(1000);

    const esSuprema = competencia.toLowerCase().includes('suprema');
    if (!esSuprema && corte) {
      const sCorte = await waitForSelect(1, 2);
      if (sCorte) { selectOpt(sCorte, corte); await delay(1000); }
    }

    const idxTrib = esSuprema ? 1 : 2;
    const sTrib = await waitForSelect(idxTrib, 2, 20);
    if (!sTrib) throw new Error('No cargaron los tribunales');

    return Array.from(sTrib.options)
      .filter(o => o.value && o.text.trim() && !o.text.toLowerCase().includes('seleccione'))
      .map(o => ({ value: o.value, text: o.text.trim() }));
  }

  // ── Autocompletar formulario ─────────────────────────────────────────────────
  async function autocompletar(causa) {
    const esSuprema     = (causa.competencia || '').toLowerCase().includes('suprema');
    const esApelaciones = (causa.competencia || '').toLowerCase().includes('apelacion');

    // ── CORTE DE APELACIONES — flujo específico OJV ──────────────────────────
    if (esApelaciones) {
      // 1. Competencia
      const sComp = await waitForSelect(0, 2);
      if (!sComp) { banner('No se encontró Competencia', false); return; }
      if (!selectOpt(sComp, causa.competencia)) { banner('Opción no encontrada: ' + causa.competencia, false); return; }
      await delay(1000);

      // 2. Tipo de búsqueda (aparece inmediatamente al seleccionar Apelaciones)
      if (causa.tipoBusqueda) {
        const sTipo = document.getElementById('conTipoBusApe');
        if (sTipo) { selectOpt(sTipo, causa.tipoBusqueda); fire(sTipo); await delay(400); }
      }

      // 3. Corte — cargar via leeCorte.php y seleccionar
      if (causa.corte) {
        try {
          const resp  = await fetch('/combosJSON/leeCorte.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
            credentials: 'include',
            body: 'tipoBusqueda=1'
          });
          const cortes = await resp.json();
          const sCorte = document.getElementById('conCorte');
          if (sCorte && Array.isArray(cortes)) {
            sCorte.innerHTML = '<option value="0">Todos</option>';
            cortes.forEach(c => {
              const o = document.createElement('option');
              o.value = c.COD_CORTE;
              o.textContent = c.GLS_CORTE;
              sCorte.appendChild(o);
            });
            sCorte.removeAttribute('disabled');
            selectOpt(sCorte, causa.corte);
            if (window.jQuery) window.jQuery(sCorte).trigger('change');
            else fire(sCorte);
            await delay(600);
          }
        } catch(e) { /* silencioso */ }
      }

      // 4. ROL
      const iRol = document.getElementById('conRolCausa');
      if (iRol) fillInput(iRol, causa.rit);
      await delay(300);

      // 5. Año — el blur dispara cmbTipos.php en la OJV que carga el libro
      const iAnio = document.getElementById('conEraCausa');
      if (iAnio) fillInput(iAnio, causa.año); // fillInput ya llama blur()
      await delay(1200); // esperar que cmbTipos.php responda y pueble el libro

      // 6. Libro — seleccionar del select ya poblado por el blur del año
      if (causa.libro) {
        let sLibro = document.getElementById('conTipoCausa');
        // Si el OJV no lo pobló aún, llamar cmbTipos.php directamente
        if (!sLibro || sLibro.options.length <= 1) {
          try {
            const codComp  = document.getElementById('competencia')?.value || '2';
            const codCorte = document.getElementById('conCorte')?.value    || '0';
            const codAnho  = String(causa.año || new Date().getFullYear());
            const r = await fetch('/ADIR_871/json/cmbTipos.php', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
              credentials: 'include',
              body: `codCompetencia=${encodeURIComponent(codComp)}&codCorte=${encodeURIComponent(codCorte)}&codAnho=${encodeURIComponent(codAnho)}`
            });
            const html = await r.text();
            sLibro = document.getElementById('conTipoCausa');
            if (sLibro && html.includes('option')) {
              sLibro.removeAttribute('disabled');
              const doc = new DOMParser().parseFromString(html, 'text/html');
              sLibro.innerHTML = '';
              doc.querySelectorAll('option').forEach(opt => {
                const o = document.createElement('option');
                o.value = opt.value;
                o.textContent = opt.textContent;
                sLibro.appendChild(o);
              });
            }
          } catch(e) { /* silencioso */ }
        }
        if (sLibro) {
          sLibro.removeAttribute('disabled');
          const libroNorm = norm(causa.libro);
          Array.from(sLibro.options).forEach(o => {
            if (norm(o.text) === libroNorm) sLibro.value = o.value;
          });
          if (window.jQuery) window.jQuery(sLibro).trigger('change');
          await delay(400);
        }
      }

      // 7. Tribunal — NO se selecciona para Apelaciones
      // 8. Buscar
      const btnBuscar = Array.from(document.querySelectorAll('button'))
        .find(b => /buscar/i.test(b.textContent));
      if (btnBuscar) {
        await delay(300);
        btnBuscar.click();
        for (let i = 0; i < 30; i++) {
          await delay(300);
          const lupa = document.querySelector('a.toggle-modal');
          if (lupa) { lupa.click(); break; }
        }
      }
      return; // fin flujo Apelaciones
    }

    // ── OTRAS COMPETENCIAS (Civil, Laboral, Suprema, etc.) ───────────────────
    // 1. Competencia
    const sComp = await waitForSelect(0, 2);
    if (!sComp) { banner('No se encontró Competencia', false); return; }
    if (!selectOpt(sComp, causa.competencia)) { banner('Opción no encontrada: ' + causa.competencia, false); return; }
    await esperarPoblado(() => getSelects()[1]);

    // 2. Corte
    if (!esSuprema && causa.corte) {
      const sCorte = await waitForSelect(1, 2);
      if (sCorte) { selectOpt(sCorte, causa.corte); await esperarPoblado(() => getSelects()[2]); }
    } else { await delay(200); }

    // 3. Tribunal
    const idxTrib = esSuprema ? 1 : 2;
    const sTrib = await waitForSelect(idxTrib, 2);
    if (sTrib && causa.tribunalValue) {
      sTrib.value = causa.tribunalValue; fire(sTrib); await delay(150);
    } else if (sTrib && causa.tribunal) {
      selectOpt(sTrib, causa.tribunal); await delay(150);
    }

    // 4. Tipo búsqueda (Suprema)
    if (esSuprema && causa.tipoBusqueda) {
      const sTipo = document.getElementById('conTipoBus');
      if (sTipo) { selectOpt(sTipo, causa.tipoBusqueda); fire(sTipo); await delay(500); }
    }

    // 5. Año primero — su blur dispara cmbTipos.php en la OJV (carga el libro)
    const iAnio = document.getElementById('conEraCausa');
    if (iAnio) fillInput(iAnio, causa.año);
    await delay(120);

    // 6. Rol
    const iRol = document.getElementById('conRolCausa');
    if (iRol) fillInput(iRol, causa.rit);

    // 7. Libro/Tipo (Civil, Laboral, Penal, Cobranza, Familia)
    if (!esSuprema && causa.libro) {
      // Esperar hasta 1.5s a que cmbTipos.php pueble el select
      let sLibro = null;
      for (let i = 0; i < 8; i++) {
        sLibro = document.getElementById('conTipoCausa');
        if (sLibro && !sLibro.disabled && sLibro.options.length > 1) break;
        await delay(200);
      }
      if (sLibro && sLibro.options.length > 1) {
        selectOpt(sLibro, causa.libro);
        if (window.jQuery) window.jQuery(sLibro).trigger('change');
        else fire(sLibro);
        await delay(200);
      }
    }
    await delay(60);

    // 8. Clic en botón Buscar
    const btnBuscar = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"]'))
      .find(b => /buscar/i.test(b.textContent || b.value));
    if (btnBuscar) {
      await delay(120);
      btnBuscar.click();
      // Esperar resultado y abrir primera lupa
      // Sondeo más fino: la lupa suele aparecer mucho antes de 300ms y esa
      // espera se pagaba entera en cada causa.
      for (let i = 0; i < 90; i++) {
        await delay(100);
        const lupa = document.querySelector('a.toggle-modal');
        if (lupa) { lupa.click(); break; }
      }
    }

    banner(`Rol ${causa.rit} / ${causa.año}`, true);
  }

  function banner(msg, ok) {
    const old = document.getElementById('procupro-banner'); if (old) old.remove();
    const b = document.createElement('div'); b.id = 'procupro-banner';
    const strong = document.createElement('strong');
    strong.textContent = 'ProcuPro';
    b.appendChild(document.createTextNode(ok ? '⚡ ' : '⚠️ '));
    b.appendChild(strong);
    b.appendChild(document.createTextNode(' — ' + msg));
    Object.assign(b.style, {
      position: 'fixed', top: '14px', right: '14px',
      background: ok ? '#1a5fb4' : '#c0392b', color: '#fff',
      fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '500',
      padding: '11px 18px', borderRadius: '9px',
      boxShadow: '0 4px 24px rgba(0,0,0,.25)',
      zIndex: '2147483647', transition: 'opacity .5s'
    });
    document.body.appendChild(b);
    setTimeout(() => { b.style.opacity = '0'; }, 4500);
    setTimeout(() => b.remove(), 5100);
  }

  // ── Consulta de causas en la OJV (la usa el widget "Agregar a ProcuPro") ─────

  const COMPETENCIA_MAP = {
    'Corte Suprema':     { cod: '1', endpoint: 'suprema/consultaRitSuprema.php',        modal: 'suprema/modal/causaSuprema.php' },
    'Corte Apelaciones': { cod: '2', endpoint: 'apelaciones/consultaRitApelaciones.php', modal: 'apelaciones/modal/causaApelaciones.php' },
    'Civil':             { cod: '3', endpoint: 'civil/consultaRitCivil.php',              modal: 'civil/modal/causaCivil.php' },
    'Laboral':           { cod: '4', endpoint: 'laboral/consultaRitLaboral.php',          modal: 'laboral/modal/causaLaboral.php' },
    'Penal':             { cod: '5', endpoint: 'penal/consultaRitPenal.php',              modal: 'unificado/modal/causaUnificado.php', modalCaptcha: true },
    'Cobranza':          { cod: '6', endpoint: 'cobranza/consultaRitCobranza.php',        modal: 'cobranza/modal/causaCobranza.php' },
    'Familia':           { cod: '7', endpoint: 'familia/consultaRitFamilia.php',          modal: 'familia/modal/causaFamilia.php' },
  };
  const STATIC_TOKEN = '7f6b805cd28c9322a103971b9ab2de14';

  // Intenta extraer el token CSRF del DOM de la OJV en tiempo de ejecución.
  // Si no lo encuentra, usa el token estático como fallback.
  function getToken() {
    try {
      // Opción 1: input oculto con name="token"
      const inp = document.querySelector('input[name="token"][type="hidden"]');
      if (inp?.value && inp.value.length >= 16) return inp.value;
      // Opción 2: meta csrf-token
      const meta = document.querySelector('meta[name="csrf-token"]');
      if (meta?.content && meta.content.length >= 16) return meta.content;
      // Opción 3: buscar en scripts inline el patrón token = 'hex32'
      for (const s of Array.from(document.scripts)) {
        const m = s.textContent.match(/\btoken\s*[=:]\s*['"]([a-f0-9]{24,})['"]/i);
        if (m) return m[1];
      }
    } catch(_) {}
    return STATIC_TOKEN;
  }

  // ── Puente reCAPTCHA (mundo principal) ──────────────────────────────────────
  // Corte de Apelaciones (y Suprema) exigen un token de reCAPTCHA v3, que solo
  // se puede generar desde el mundo principal de la página. inject.js vive ahí
  // y nos pasa el token vía postMessage.
  let _bridgeInjected = false;
  function injectBridge() {
    if (_bridgeInjected) return;
    _bridgeInjected = true;
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('inject.js');
      s.onload = () => s.remove();
      (document.head || document.documentElement).appendChild(s);
    } catch(e) { _bridgeInjected = false; }
  }

  function getCaptchaToken(action = 'validate_captcha_rit', timeoutMs = 8000) {
    return new Promise((resolve) => {
      injectBridge();
      const id = 'cap_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      let done = false;
      const onMsg = (ev) => {
        if (ev.source !== window) return;
        const d = ev.data;
        if (!d || d.source !== 'procupro-page' || d.type !== 'CAPTCHA_TOKEN' || d.id !== id) return;
        finish(d.token || '');
      };
      const finish = (tok) => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMsg);
        resolve(tok);
      };
      window.addEventListener('message', onMsg);
      const post = () => window.postMessage({ source: 'procupro-cs', type: 'GET_CAPTCHA', id, action }, '*');
      post();
      setTimeout(() => { if (!done) post(); }, 600); // reintento por si el puente no estaba listo
      setTimeout(() => finish(''), timeoutMs);
    });
  }

  function resolverCompetencia(competencia) {
    if (!competencia) return null;
    const c = competencia.trim();
    if (COMPETENCIA_MAP[c]) return COMPETENCIA_MAP[c];
    // Coincidencia parcial para variantes ("Corte de Apelaciones", etc.)
    for (const key of Object.keys(COMPETENCIA_MAP)) {
      if (c.toLowerCase().includes(key.toLowerCase()) || key.toLowerCase().includes(c.toLowerCase())) {
        return COMPETENCIA_MAP[key];
      }
    }
    return null;
  }

  function parsearFilaResultado(html, cod) {
    const doc = new DOMParser().parseFromString(`<table><tbody>${html}</tbody></table>`, 'text/html');
    const cells = doc.querySelectorAll('td');
    if (cells.length < 4) return null;

    // Extraer JWT de cualquier onclick de la fila — patrones conocidos de la OJV:
    // detalleCausaCivil('JWT')  |  verDetalle('JWT')  |  onclick="fn('JWT')"
    let jwt = null;
    for (const el of doc.querySelectorAll('[onclick]')) {
      // Acepta cualquier carácter excepto comilla simple (cubre JWT, base64, etc.)
      const m = el.getAttribute('onclick').match(/\('([^']{20,})'\)/);
      if (m) { jwt = m[1]; break; }
    }

    const texts = Array.from(cells).map(c => c.textContent.trim());

    // Penal tiene un layout propio: [lupa, RIT, tribunal, RUC, caratula, fecha, estado]
    if (cod === '5') {
      return {
        rol:        texts[1] || '',
        tribunal:   texts[2] || '',
        ruc:        texts[3] || '',
        caratula:   (texts[4] && texts[4] !== '-/-') ? texts[4] : '',
        fecha:      texts[5] || '',
        estadoRow:  texts[6] || '',   // estado que viene en la fila (ej. "Suspendida.")
        jwt,
      };
    }

    // Identificar índice de fecha por patrón DD/MM/AAAA
    let fechaIdx = -1;
    for (let i = 0; i < texts.length; i++) {
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(texts[i])) { fechaIdx = i; break; }
    }

    // Si encontramos la fecha, los demás campos se ubican relativamente
    if (fechaIdx >= 1) {
      return {
        rol:      texts[fechaIdx - 1] || '',
        fecha:    texts[fechaIdx]     || '',
        caratula: texts[fechaIdx + 1] || '',
        tribunal: texts[fechaIdx + 2] || '',
        jwt,
      };
    }

    // Fallback: asumir layout clásico [lupa | rol | fecha | caratula | tribunal]
    return {
      rol:      texts[1] || '',
      fecha:    texts[2] || '',
      caratula: texts[3] || '',
      tribunal: texts[4] || '',
      jwt,
    };
  }

  // Parsea el HTML del modal de detalle de la OJV y extrae campos clave
  function parsearModalCausa(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const allText = doc.body?.textContent || '';

    // ── Info general ─────────────────────────────────────────────────────────
    // Estrategia 1: buscar celdas th/td etiquetadas por texto
    function labeledVal(label) {
      for (const th of doc.querySelectorAll('th, td, dt, label, strong, b')) {
        if (th.textContent.trim().toLowerCase().includes(label.toLowerCase())) {
          const sibling = th.nextElementSibling || th.parentElement?.nextElementSibling;
          if (sibling) return sibling.textContent.trim();
        }
      }
      return '';
    }

    // Estrategia 2: regex sobre todo el texto plano del modal
    const fechaIng   = allText.match(/F(?:echa)?\.?\s*(?:Ing(?:reso)?)?\.?:?\s*(\d{2}\/\d{2}\/\d{4})/i)?.[1]
                    || labeledVal('Ingreso')
                    || '';
    // Etiqueta de estado varía por competencia: "Estado Proc." (civil/laboral),
    // "Estado Recurso" (Apelaciones/Suprema), "Estado Actual" (Penal).
    const estadoProc = allText.match(/Estado\s*(?:Proc(?:esal|eso)?|Recurso|Actual)\.?:?\s*([^\n|]{2,60})/i)?.[1]?.trim()
                    || labeledVal('Estado')
                    || '';
    const etapa      = allText.match(/Etapa\s*:?\s*([^\n|]{2,60})/i)?.[1]?.trim()
                    || labeledVal('Etapa')
                    || '';

    // Caratulado — puede venir en tabla de cabecera o en un párrafo.
    // Se descarta lo que claramente NO es una carátula: en el modal unificado
    // (Penal) el selector por clase engancha un CONTENEDOR y arrastra varias
    // etiquetas ("Est. Adm.: Procedimiento: Ubicación:"), sobre todo en causas
    // reservadas que vienen sin datos. Una carátula real trae a lo más un ":".
    const caratulaPlausible = (t) => {
      const s = (t || '').trim().replace(/\s+/g, ' ');
      return (s && s.length <= 160 && (s.match(/:/g) || []).length <= 1) ? s : '';
    };
    let caratula = '';
    // Estrategia 1: etiqueta explícita "Caratulado"/"Caratula" en th/td/label
    // (la más precisa; cubre la mayoría de los modales sin importar competencia)
    caratula = caratulaPlausible(labeledVal('caratulado') || labeledVal('caratula'));
    // Estrategia 2: elemento con clase de carátula, validado para no tomar un contenedor
    if (!caratula) {
      const caratulaEl = doc.querySelector('.caratulado, .caratula, [class*="caratula"]');
      caratula = caratulaPlausible(caratulaEl && caratulaEl.textContent);
    }
    if (!caratula) {
      // Estrategia 3: buscar en la primera tabla, después de F. Ing.
      const infoTable = doc.querySelector('table');
      const rows = infoTable ? Array.from(infoTable.rows) : [];
      for (const row of rows) {
        const t = row.textContent;
        const m = t.match(/F\.?\s*Ing\.?:?\s*\d{2}\/\d{2}\/\d{4}\s+(.+)/i);
        if (m) { caratula = m[1].trim(); break; }
      }
    }

    // ── Última resolución — buscar tabla de historial ─────────────────────────
    // La tabla tiene encabezados que incluyen "Resolución", "Folio" o "Fecha"
    let ultimaResolucion = null;
    let docResolucion = null;   // { folio, fecha, descripcion, action, params } — no se guarda en la causa
    const tables = doc.querySelectorAll('table');
    for (const tbl of tables) {
      const headers = Array.from(tbl.querySelectorAll('th')).map(h => h.textContent.trim().toLowerCase());
      // Debe tener encabezados de historial. "observaci" cubre la tabla de
      // Penal (Tipo/Observación/Fecha), que no usa Folio/Trámite.
      const esTablaDocs = headers.some(h => /resoluci|documento|folio|escrito|observaci/i.test(h));
      if (!esTablaDocs) continue;

      const dataRows = Array.from(tbl.querySelectorAll('tr')).slice(1).filter(r => r.cells.length >= 3);
      if (dataRows.length === 0) continue;

      // Mapear columnas por nombre de encabezado (robusto a cambios de orden)
      const col = (re) => headers.findIndex(h => re.test(h));
      const idxFolio  = col(/folio/i);
      // "Trámite" exacto primero: en Suprema "Fecha Trámite" va antes y calzaba.
      const idxTipo   = headers.findIndex(h => /^tr[aá]mite$/i.test(h)) >= 0
        ? headers.findIndex(h => /^tr[aá]mite$/i.test(h))
        : headers.findIndex(h => /tr[aá]mite|tipo|clase|documento/i.test(h) && !/fec|des/i.test(h));
      const idxDesc   = col(/desc|observ/i);   // "observ" cubre la Observación de Penal
      const idxFecha  = col(/fec/i);

      // Elegir la fila más reciente con UN solo criterio por tabla (no mezclar
      // escalas): por FOLIO si la tabla tiene columna de folio; por FECHA si no.
      // (Mezclar daba folios ~351 contra fechas ~20221028 → ganaba la fecha.)
      const usarFolio = idxFolio >= 0;
      const valorDe = (r) => {
        if (usarFolio) {
          const n = parseInt((r.cells[idxFolio]?.textContent || '').trim(), 10);
          return isNaN(n) ? -1 : n;
        }
        const cs = Array.from(r.cells).map(c => c.textContent.trim());
        let f = idxFecha >= 0 ? (cs[idxFecha]?.match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0] : '';
        if (!f) for (const c of cs) { const m = c.match(/\d{2}\/\d{2}\/\d{4}/); if (m) { f = m[0]; break; } }
        return fechaVal(f);
      };
      let row = dataRows[0];
      let maxVal = valorDe(row);
      for (const r of dataRows) {
        const v = valorDe(r);
        if (v > maxVal) { maxVal = v; row = r; }
      }
      const celdas = Array.from(row.cells).map(c => c.textContent.trim());

      // Fecha: preferir columna con encabezado de fecha; si no, celda que sea SOLO fecha
      let fechaRes = '';
      if (idxFecha >= 0 && celdas[idxFecha]) {
        fechaRes = (celdas[idxFecha].match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0];
      }
      if (!fechaRes) {
        for (const c of celdas) {
          if (/^\d{2}\/\d{2}\/\d{4}$/.test(c.trim())) { fechaRes = c.trim(); break; }
        }
      }
      if (!fechaRes) {
        for (const c of celdas) {
          const m = c.match(/\d{2}\/\d{2}\/\d{4}/);
          if (m) { fechaRes = m[0]; break; }
        }
      }

      // Descripción: limpiar el sufijo "Diligencia:DD/MM/AAAA HH:MM" que la OJV pega
      const limpiar = (s) => (s || '').replace(/\s*Diligencia:\s*\d{2}\/\d{2}\/\d{4}.*$/i, '').trim();
      const descRaw = idxDesc >= 0 ? celdas[idxDesc] : (celdas[Math.min(5, celdas.length-1)] || '');
      const tipoRaw = idxTipo >= 0 ? celdas[idxTipo] : '';

      ultimaResolucion = {
        folio:       idxFolio >= 0 ? celdas[idxFolio] : (celdas[0] || ''),
        // Si el "tipo" salió numérico (= folio mal mapeado), descartarlo
        tipo:        /^\d+$/.test(tipoRaw) ? '' : tipoRaw,
        descripcion: limpiar(descRaw),
        fecha:       fechaRes || '',
      };

      // Documento de la resolución más reciente (Civil, Apelaciones, Suprema). En la
      // columna "Doc." cada folio trae un <form> POST: `docuS.php` son las
      // resoluciones del tribunal y `docuN.php` los escritos de las partes. Se
      // busca la fila de folio más alto que tenga un docuS — puede no ser la
      // última fila si lo último que entró fue un escrito.
      // Apelaciones (docCausaApelaciones.php) y Suprema (docCausaSuprema.php)
      // traen un solo formulario por folio, sea resolución o escrito: ahí se
      // descartan las filas cuyo trámite dice escrito o presentación.
      if (usarFolio) {
        let mejor = null, mejorFolio = -1;
        for (const r of dataRows) {
          const f = r.querySelector('form[action*="docuS.php"], form[action*="docCausaApelaciones.php"], form[action*="docCausaSuprema.php"]');
          if (!f) continue;
          if (!/docuS\.php/.test(f.getAttribute('action') || '')) {
            const tram = idxTipo >= 0 ? (r.cells[idxTipo]?.textContent || '') : '';
            if (/escrito|presentaci/i.test(tram)) continue;
          }
          const v = valorDe(r);
          if (v <= mejorFolio) continue;
          const cs = Array.from(r.cells).map(c => c.textContent.trim());
          mejorFolio = v;
          mejor = {
            folio: cs[idxFolio] || '',
            fecha: idxFecha >= 0 ? ((cs[idxFecha] || '').match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0] : '',
            descripcion: limpiar(idxDesc >= 0 ? cs[idxDesc] : ''),
            action: f.getAttribute('action') || '',
            method: (f.getAttribute('method') || 'post').toLowerCase(),
            params: Object.fromEntries(Array.from(f.querySelectorAll('input[name]')).map(i => [i.name, i.value])),
          };
        }
        docResolucion = mejor;
      }
      break;
    }

    // ── Cuadernos disponibles ────────────────────────────────────────────────
    // Cada opción del select de cuadernos trae su propio JWT en el value.
    // Permite pedir la historia de cada cuaderno por separado.
    const cuadernos = [];
    const selCuad = doc.querySelector('#selCuaderno') ||
                    Array.from(doc.querySelectorAll('select')).find(s =>
                      Array.from(s.options).some(o => /principal|cuaderno|incidente/i.test(o.textContent)));
    if (selCuad) {
      Array.from(selCuad.options).forEach(o => {
        if (o.value) cuadernos.push({
          jwt: o.value,
          nombre: o.textContent.trim(),
          selected: o.selected || o.hasAttribute('selected'),
        });
      });
    }

    console.log('[ProcuPro] parsearModalCausa → caratula:', caratula.slice(0,40),
                '| estadoProc:', estadoProc, '| cuadernos:', cuadernos.length,
                '| ultimaResolucion:', ultimaResolucion);

    return { caratula, fechaIng, estadoProc, etapa, ultimaResolucion, cuadernos, docResolucion };
  }

  // Tabla "Escritos por Resolver" del modal: lo que está ingresado y el tribunal
  // todavía no provee. Encabezados: Doc. | Anexo | Fecha de Ingreso | Tipo
  // Escrito | Solicitante. Cuando no hay nada pendiente la tabla viene sólo con
  // su encabezado, así que una lista vacía es un resultado válido.
  function parsearEscritos(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tabla = Array.from(doc.querySelectorAll('table')).find(t =>
      Array.from(t.querySelectorAll('th')).some(h => /tipo\s*escrito/i.test(h.textContent)));
    if (!tabla) return [];
    const heads = Array.from(tabla.querySelectorAll('th')).map(h => h.textContent.trim().toLowerCase());
    const col = re => heads.findIndex(h => re.test(h));
    const iFecha = col(/fecha/), iTipo = col(/tipo/), iSolic = col(/solicit/), iDoc = col(/doc/);
    const out = [];
    for (const tr of Array.from(tabla.querySelectorAll('tr')).slice(1)) {
      const c = Array.from(tr.cells).map(td => td.textContent.replace(/\s+/g, ' ').trim());
      if (!c.length || c.every(x => !x)) continue;
      const escrito = {
        doc:          iDoc   >= 0 ? c[iDoc]   : '',
        fechaIngreso: (((iFecha >= 0 ? c[iFecha] : '') || c.join(' ')).match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0],
        tipo:         iTipo  >= 0 ? c[iTipo]  : '',
        solicitante:  iSolic >= 0 ? c[iSolic] : '',
      };
      if (escrito.tipo || escrito.fechaIngreso) out.push(escrito);
    }
    return out;
  }

  // Convierte "DD/MM/AAAA" en un número comparable (AAAAMMDD) para ordenar fechas
  function fechaVal(f) {
    const m = (f || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
    return m ? (+m[3]) * 10000 + (+m[2]) * 100 + (+m[1]) : 0;
  }

  // fetch con timeout para que un request colgado no detenga todo el scan
  function fetchT(url, opts, ms = 15000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(t));
  }

  // La OJV, cuando la sesión expiró, responde con un redirect corto:
  // <script> parent.window.open('../../index.php','_self'); </script>
  function esSesionExpirada(html) {
    return !!html && html.length < 400 && /parent\.window\.open\([^)]*index\.php/i.test(html);
  }
  // Señal para distinguir "sesión expirada" de "no encontrada" en la cadena de llamadas
  const SESION_EXPIRADA = { sesionExpirada: true };

  // Pide el HTML del modal para un JWT dado (causa o cuaderno).
  // El modal unificado (Penal) requiere un token reCAPTCHA bajo tokenCaptcha;
  // los demás usan el token CSRF.
  async function fetchModalHtml(modalPath, jwt, conCaptcha) {
    try {
      const params = { dtaCausa: jwt };
      if (conCaptcha) params.tokenCaptcha = await getCaptchaToken('validate_captcha_rit');
      else            params.token = getToken();
      const body = new URLSearchParams(params);
      const resp = await fetchT(`/ADIR_871/${modalPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: body.toString(),
      });
      if (!resp.ok) return null;
      const html = await resp.text();
      if (!html || esSesionExpirada(html) || (html.includes('swal(') && html.length < 1000)) return null;
      return html;
    } catch(e) { return null; }
  }

  // Búsqueda + detalle en una sola llamada. Recorre TODOS los cuadernos de la
  // causa (Principal, incidentes, excepciones...) y devuelve la resolución más
  // reciente entre todos, etiquetada con el nombre del cuaderno.
  async function buscarConDetalle(causa) {
    const resultado = await buscarCausaResuelta(causa);
    if (resultado?.sesionExpirada) return { sesionExpirada: true };
    console.log('[ProcuPro] buscarConDetalle → resultado:', resultado ? { rol: resultado.rol, libro: resultado._libro, jwt: resultado.jwt ? resultado.jwt.slice(0,30)+'…' : null } : null);
    if (!resultado) return null;

    const map = resolverCompetencia(causa.competencia);
    if (!resultado.jwt || !map?.modal) return resultado;

    // Al agregar una causa lo único que puede faltar de la fila de búsqueda es
    // el caratulado, así que el modal se pide SOLO cuando aporta algo:
    //   · la fila no trajo carátula (Penal la muestra como "-/-"), o
    //   · Apelaciones/Suprema, donde esa columna puede venir con otro campo
    //     (tipo de recurso, estado…) en vez del caratulado.
    // En el resto (Civil, Laboral, Cobranza y Penal con caratulado) se ahorra
    // el modal por completo — y con él, en Penal, un reCAPTCHA.
    const aportaCaratula = !resultado.caratula || map.cod === '1' || map.cod === '2';
    if (!aportaCaratula) return resultado;

    try {
      const html = await fetchModalHtml(map.modal, resultado.jwt, !!map.modalCaptcha);
      if (!html) return resultado;
      const det = parsearModalCausa(html);
      return { ...resultado, caratula: det.caratula || resultado.caratula };
    } catch(e) {
      console.error('[ProcuPro] buscarConDetalle EXCEPTION:', e.message, e.stack?.slice(0,200));
      return resultado;
    }
  }

  // ── Resolución de códigos de corte/tribunal desde sus nombres ──────────────
  // El mismo Rol se repite en muchos tribunales; para encontrar la causa correcta
  // (sobre todo exhortos) hay que enviar el código de corte Y tribunal exactos.
  let _cortesCache = null;
  const _tribsCache = {};

  // Los catálogos de la OJV se guardan SÓLO si la respuesta fue buena. Antes un
  // corte de red dejaba la caché vacía hasta recargar la pestaña: la revisión
  // seguía buscando sin corte ni tribunal (y podía anotarle a una causa la
  // resolución de otra con el mismo rol) y el buscador se saltaba cortes.
  // Si fallan dos veces devuelven null; quien los usa decide cómo cortar.
  let _ultimoFalloJSON = '';
  async function pedirJSON(url, body) {
    for (let i = 1; i <= 2; i++) {
      try {
        const r = await fetchT(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
          credentials: 'include', body,
        });
        if (r.ok) {
          const txt = await r.text();
          let j = null; try { j = JSON.parse(txt); } catch (_) {}
          if (Array.isArray(j)) return j;
          _ultimoFalloJSON = /<html|<!doctype/i.test(txt) ? 'la OJV rechazó la consulta' : 'respuesta no válida';
        } else _ultimoFalloJSON = 'HTTP ' + r.status;
      } catch (e) { _ultimoFalloJSON = (e && e.message) || 'sin conexión'; }
      if (i < 2) await delay(1500);
    }
    return null;
  }

  // Catálogos de cortes y tribunales: casi nunca cambian, así que además de la
  // caché en memoria (se pierde al recargar la pestaña) se guardan en
  // chrome.storage por 30 días. Si la OJV no los entrega en un momento dado,
  // se usa la última copia buena en vez de dar la causa por fallida.
  const CAT_KEY = 'procupro_catalogos_ojv';
  const CAT_VIGENCIA = 30 * 24 * 3600 * 1000;
  async function catLeer(k, aunVencida) {
    try {
      const r = await new Promise(res => chrome.storage.local.get([CAT_KEY], res));
      const e = (r[CAT_KEY] || {})[k];
      if (e && Array.isArray(e.lista) && (aunVencida || Date.now() - e.en < CAT_VIGENCIA)) return e.lista;
    } catch (_) {}
    return null;
  }
  async function catGuardar(k, lista) {
    try {
      const r = await new Promise(res => chrome.storage.local.get([CAT_KEY], res));
      const todo = r[CAT_KEY] || {};
      todo[k] = { en: Date.now(), lista };
      await new Promise(res => chrome.storage.local.set({ [CAT_KEY]: todo }, res));
    } catch (_) {}
  }

  async function getCortes() {
    if (_cortesCache) return _cortesCache;
    const guardada = await catLeer('cortes');
    if (guardada && guardada.length) return (_cortesCache = guardada);
    const j = await pedirJSON('/combosJSON/leeCorte.php', 'tipoBusqueda=1');
    if (j && j.length) { _cortesCache = j; catGuardar('cortes', j); return j; }
    const vieja = await catLeer('cortes', true);
    return vieja && vieja.length ? (_cortesCache = vieja) : null;
  }

  async function getTribs(codComp, codCorte) {
    const key = `${codComp}|${codCorte}`;
    if (_tribsCache[key]) return _tribsCache[key];
    const guardada = await catLeer('tribs|' + key);
    if (guardada && guardada.length) return (_tribsCache[key] = guardada);
    const j = await pedirJSON('/combosJSON/leeTrib.php',
      `codCompetencia=${encodeURIComponent(codComp)}&codCorte=${encodeURIComponent(codCorte)}&tipoBusqueda=1`);
    if (j) {   // una lista vacía bien respondida sí vale (pero no se guarda)
      _tribsCache[key] = j;
      if (j.length) catGuardar('tribs|' + key, j);
      return j;
    }
    const vieja = await catLeer('tribs|' + key, true);
    return vieja && vieja.length ? (_tribsCache[key] = vieja) : null;
  }

  async function resolverCodigos(causa, codComp) {
    let codCorte = causa.codCorte || '0';
    let codTribunal = causa.tribunalValue || '0';

    if ((!causa.codCorte || codCorte === '0') && causa.corte) {
      const cortes = await getCortes();
      if (!cortes) throw new Error(_ultimoFalloJSON === 'la OJV rechazó la consulta' ? 'la OJV rechazó la consulta (bloqueo temporal)' : 'la OJV no entregó la lista de cortes (' + _ultimoFalloJSON + ')');
      const cn = norm(causa.corte);
      const m = cortes.find(c => norm(c.GLS_CORTE || '') === cn)
             || cortes.find(c => { const g = norm(c.GLS_CORTE || ''); return g.includes(cn) || cn.includes(g); });
      if (m) codCorte = String(m.COD_CORTE);
    }

    if ((!causa.tribunalValue || codTribunal === '0') && causa.tribunal &&
        causa.tribunal !== 'Todos' && codCorte !== '0') {
      const tribs = await getTribs(codComp, codCorte);
      if (!tribs) throw new Error(_ultimoFalloJSON === 'la OJV rechazó la consulta' ? 'la OJV rechazó la consulta (bloqueo temporal)' : 'la OJV no entregó la lista de tribunales (' + _ultimoFalloJSON + ')');
      const tn = norm(causa.tribunal);
      const m = tribs.find(t => norm(t.GLS_TRIBUNAL || '') === tn)
             || tribs.find(t => { const g = norm(t.GLS_TRIBUNAL || ''); return g.includes(tn) || tn.includes(g); });
      if (m) codTribunal = String(m.COD_TRIBUNAL);
    }

    return { codCorte, codTribunal };
  }

  // ── Libro de Apelaciones: palabra ("Penal") → código numérico ("31") ────────
  // En Apelaciones el conTipoCausa es un código numérico que entrega cmbTipos.php.
  const _librosApeCache = {};
  async function getLibrosApelaciones(codCorte, anio) {
    const key = `${codCorte}|${anio}`;
    if (_librosApeCache[key]) return _librosApeCache[key];
    for (let i = 1; i <= 2; i++) {
      try {
        const r = await fetchT('/ADIR_871/json/cmbTipos.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
          credentials: 'include',
          body: `codCompetencia=2&codCorte=${encodeURIComponent(codCorte)}&codAnho=${encodeURIComponent(anio)}`,
        });
        if (r.ok) {
          const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
          const libros = Array.from(doc.querySelectorAll('option')).map(o => ({ value: o.value, text: o.textContent.trim() }));
          // Sólo se guarda una lista de verdad (no una respuesta vacía o de error).
          if (libros.length) { _librosApeCache[key] = libros; return libros; }
        }
      } catch (_) {}
      if (i < 2) await delay(1500);
    }
    return null;
  }

  async function resolverLibroApelaciones(causa, codCorte) {
    if (!causa.libro) return '0'; // Todos
    // Si ya es numérico, usarlo tal cual
    if (/^\d+$/.test(String(causa.libro).trim())) return String(causa.libro).trim();
    const libros = await getLibrosApelaciones(codCorte, String(causa.año));
    if (!libros) throw new Error('la OJV no entregó la lista de libros');
    const ln = norm(causa.libro);
    const m = libros.find(l => norm(l.text) === ln)
           || libros.find(l => { const g = norm(l.text); return g.includes(ln) || ln.includes(g); });
    return m ? String(m.value) : '0';
  }

  // "Recurso Corte Apelaciones" → 0 | "Expediente de 1ª Instancia" → 1
  function resolverTipoBusApe(causa) {
    const t = norm(causa.tipoBusqueda || '');
    if (t.includes('expediente') || t.includes('instancia')) return '1';
    return '0';
  }

  // Corte Suprema (conTipoBus): Recurso CS=0 | Recurso CA=1 | Expediente 1ª=2 | Caratulado CS=3
  function resolverTipoBusSuprema(causa) {
    const t = norm(causa.tipoBusqueda || '');
    if (t.includes('caratulado')) return '3';
    if (t.includes('expediente') || t.includes('instancia')) return '2';
    if (t.includes('apelacion')) return '1';
    return '0';
  }

  // Penal (conTipoCausa): Ordinaria=1 | Exhorto=2 | Administrativa=3 | Extradición=4 | Militar=5
  function resolverTipoCausaPenal(causa) {
    const l = norm(causa.libro || '');
    if (/^\d+$/.test(l)) return l;
    if (l.includes('exhorto')) return '2';
    if (l.includes('administrativ')) return '3';
    if (l.includes('extradic')) return '4';
    if (l.includes('militar')) return '5';
    return '1'; // Ordinaria (caso casi universal)
  }

  // Busca resolviendo códigos y probando varios libros (el guardado + alternativas).
  async function buscarCausaResuelta(causa) {
    const map = resolverCompetencia(causa.competencia);
    if (!map) return null;

    // ── Corte Suprema: reCAPTCHA, sin corte ni libro (usa conTipoBus) ─────────
    if (map.cod === '1') {
      const r = await buscarCausaAPI(causa, undefined, null);
      if (r?.sesionExpirada) return r;
      if (r && r.rol) return r;
      return null;
    }

    const codigos = await resolverCodigos(causa, map.cod);

    // ── Penal: reCAPTCHA + modo RIT + corte/tribunal + tipo penal ─────────────
    if (map.cod === '5') {
      const r = await buscarCausaAPI(causa, undefined, codigos);
      if (r?.sesionExpirada) return r;
      if (r && r.rol) { r._codigos = codigos; return r; }
      return null;
    }

    // ── Corte de Apelaciones: flujo con reCAPTCHA + libro numérico ────────────
    if (map.cod === '2') {
      const libroCod = await resolverLibroApelaciones(causa, codigos.codCorte);
      const r = await buscarCausaAPI(causa, libroCod, codigos);
      if (r?.sesionExpirada) return r;
      if (r && r.rol) { r._libro = libroCod; r._codigos = codigos; return r; }
      // Reintento con "Todos" por si el libro guardado no calza
      if (libroCod !== '0') {
        const r2 = await buscarCausaAPI(causa, '0', codigos);
        if (r2?.sesionExpirada) return r2;
        if (r2 && r2.rol) { r2._libro = '0'; return r2; }
      }
      return null;
    }

    // Libros candidatos: el guardado primero, luego alternativas conocidas por competencia
    const candidatos = [];
    if (causa.libro) candidatos.push(causa.libro);
    const porComp = { '3': ['C', 'E', 'V'] }; // Civil: Civil, Exhorto, Voluntario
    (porComp[map.cod] || []).forEach(l => { if (!candidatos.includes(l)) candidatos.push(l); });
    if (!candidatos.length) candidatos.push('C');

    for (const lib of candidatos) {
      const r = await buscarCausaAPI(causa, lib, codigos);
      if (r?.sesionExpirada) return r;
      if (r && r.rol) { r._libro = lib; return r; }
    }
    return null;
  }

  async function buscarCausaAPI(causa, libroOverride, codigos) {
    const map = resolverCompetencia(causa.competencia);
    if (!map || !causa.rit || !causa.año) return null;

    const libro = libroOverride !== undefined ? libroOverride : (causa.libro || 'C');
    let body;

    if (map.cod === '1') {
      // ── Corte Suprema: reCAPTCHA + conTipoBus (sin corte ni libro) ──────────
      const captcha = await getCaptchaToken('validate_captcha_rit');
      if (!captcha) {
        console.log('[ProcuPro] Suprema: no se pudo generar el token reCAPTCHA');
        return null;
      }
      body = new URLSearchParams({
        competencia:                map.cod,
        conTipoBus:                 resolverTipoBusSuprema(causa),
        conRolCausa:                String(causa.rit),
        conEraCausa:                String(causa.año),
        'radio-group':              '1',
        'g-recaptcha-response-rit': captcha,
        action:                     'validate_captcha_rit',
        token:                      getToken(),
      });
    } else if (map.cod === '5') {
      // ── Penal: reCAPTCHA + modo RIT (radio-groupPenal=1) + tipo penal ───────
      const captcha = await getCaptchaToken('validate_captcha_rit');
      if (!captcha) {
        console.log('[ProcuPro] Penal: no se pudo generar el token reCAPTCHA');
        return null;
      }
      body = new URLSearchParams({
        competencia:                map.cod,
        conCorte:                   codigos?.codCorte    || causa.codCorte      || '0',
        conTribunal:                codigos?.codTribunal || causa.tribunalValue || '0',
        conTipoCausa:               resolverTipoCausaPenal(causa),
        conRolCausa:                String(causa.rit),
        conEraCausa:                String(causa.año),
        'radio-groupPenal':         '1',   // modo RIT (no RUC)
        'radio-group':              '1',
        'g-recaptcha-response-rit': captcha,
        action:                     'validate_captcha_rit',
        token:                      getToken(),
      });
    } else if (map.cod === '2') {
      // ── Corte de Apelaciones: requiere token reCAPTCHA + params específicos ──
      const captcha = await getCaptchaToken('validate_captcha_rit');
      if (!captcha) {
        console.log('[ProcuPro] Apelaciones: no se pudo generar el token reCAPTCHA');
        return null;
      }
      body = new URLSearchParams({
        competencia:                map.cod,
        conCorte:                   codigos?.codCorte || causa.codCorte || '0',
        conTipoBusApe:              resolverTipoBusApe(causa),
        conTipoCausa:               libro,            // código numérico (ej. 31 = Penal)
        conRolCausa:                String(causa.rit),
        conEraCausa:                String(causa.año),
        'radio-group':              '1',              // modo búsqueda por RIT
        'g-recaptcha-response-rit': captcha,
        action:                     'validate_captcha_rit',
        token:                      getToken(),
      });
    } else {
      // ── Resto de competencias (Civil, Laboral, Penal, Cobranza, Familia) ────
      // Si el formulario de la OJV está a la vista, trae su propio token; si no
      // (la revisión corre por detrás, en cualquier página de la OJV), se pide.
      const captchaToken = document.getElementById('g-recaptcha-response-rit')?.value
        || await getCaptchaToken('validate_captcha_rit');
      body = new URLSearchParams({
        competencia:   map.cod,
        conCorte:      codigos?.codCorte    || causa.codCorte      || '0',
        conTribunal:   codigos?.codTribunal || causa.tribunalValue || '0',
        conTipoCausa:  libro,
        conRolCausa:   String(causa.rit),
        conEraCausa:   String(causa.año),
        tokenCaptcha:  captchaToken,
        token:         getToken(),
      });
    }

    const resp = await fetchT(`/ADIR_871/${map.endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'include',
      body: body.toString(),
    });

    if (!resp.ok) {
      console.log('[ProcuPro] buscarCausaAPI HTTP', resp.status, resp.statusText, '(se ignora)');
      return null;
    }
    const html = await resp.text();
    if (esSesionExpirada(html)) {
      console.log('[ProcuPro] buscarCausaAPI: sesión OJV expirada');
      return SESION_EXPIRADA;
    }
    if (html.includes('swal(') && html.length < 1000) {
      // Respuesta de error de la OJV: causa no encontrada con ese libro, o reservada
      console.log('[ProcuPro] buscarCausaAPI: sin resultado para este libro (se prueba el siguiente)');
      return null;
    }
    return parsearFilaResultado(html, map.cod);
  }


  // ── Widget flotante ──────────────────────────────────────────────────────────
  function initWidget() {
    if (document.getElementById('procupro-widget-host')) return;

    // Shadow DOM para aislar estilos del widget de los de la OJV
    const host = document.createElement('div');
    host.id = 'procupro-widget-host';
    Object.assign(host.style, { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483646' });
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        #fab {
          height: 34px; border-radius: 17px;
          background: #1a5fb4; border: none; cursor: pointer;
          box-shadow: 0 4px 16px rgba(26,95,180,.45);
          display: flex; align-items: center; gap: 6px; padding: 0 14px;
          transition: transform .15s, box-shadow .15s; white-space: nowrap;
        }
        #fab:hover { transform: scale(1.04); box-shadow: 0 6px 22px rgba(26,95,180,.55); }
        #fab svg { width: 16px; height: 16px; fill: #fff; flex-shrink: 0; }
        #fab-label { color: #fff; font-family: 'DM Sans', sans-serif; font-size: 12px; font-weight: 600; }
        #panel {
          display: none; position: absolute; top: 42px; left: 50%; transform: translateX(-50%);
          width: 320px; max-height: 420px;
          background: #0f1117; border: 1px solid #1e2535; border-radius: 12px;
          box-shadow: 0 8px 32px rgba(0,0,0,.5);
          font-family: 'DM Sans', sans-serif; font-size: 13px; color: #e2e8f0;
          overflow: hidden; flex-direction: column;
        }
        #panel.open { display: flex; }
        .pp-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 12px 14px; border-bottom: 1px solid #1e2535;
          font-family: 'JetBrains Mono', monospace; font-size: 12px;
          font-weight: 600; color: #93b8e8; letter-spacing: .03em;
        }
        .pp-close {
          background: none; border: none; color: #64748b; cursor: pointer;
          font-size: 14px; line-height: 1; padding: 2px 4px; border-radius: 4px;
        }
        .pp-close:hover { color: #e2e8f0; background: #1e2535; }
        .pp-list { overflow-y: auto; max-height: 340px; padding: 6px; }
        .pp-empty { padding: 24px 16px; text-align: center; color: #64748b; font-size: 12px; }
        .pp-item {
          display: flex; align-items: center; justify-content: space-between;
          padding: 8px 10px; border-radius: 8px; cursor: pointer;
          transition: background .1s; gap: 8px;
        }
        .pp-item:hover { background: #1e2535; }
        .pp-info { min-width: 0; flex: 1; }
        .pp-rit {
          font-family: 'JetBrains Mono', monospace; font-size: 12px;
          font-weight: 600; color: #93b8e8; white-space: nowrap;
          overflow: hidden; text-overflow: ellipsis;
        }
        .pp-tribunal {
          font-size: 11px; color: #64748b; margin-top: 2px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .pp-btn {
          flex-shrink: 0; background: #1a5fb4; color: #fff; border: none;
          border-radius: 6px; padding: 4px 10px; font-size: 11px;
          cursor: pointer; font-weight: 500; white-space: nowrap;
        }
        .pp-btn:hover { background: #1e6fd4; }
        .pp-scan-btn {
          background: #1e2535; color: #93b8e8; border: 1px solid #2a3550;
          border-radius: 6px; padding: 3px 8px; font-size: 11px;
          cursor: pointer; font-weight: 500; white-space: nowrap;
        }
        .pp-scan-btn:hover { background: #2a3550; }
        .pp-scan-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #1e2535; border-radius: 2px; }
        .pp-body { padding: 14px; }
        .pp-hint { color: #64748b; font-size: 12px; line-height: 1.5; }
        .pp-label { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: #64748b; margin-bottom: 6px; }
        .pp-causa { background: #0b1623; border: 1px solid #1e2535; border-radius: 8px; padding: 10px; margin-bottom: 10px; }
        .pp-meta { font-size: 11px; color: #94a3b8; margin-top: 3px; line-height: 1.5; }
        .pp-add { width: 100%; background: #1a5fb4; color: #fff; border: none; border-radius: 8px; padding: 9px; font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; }
        .pp-add:hover { background: #1e6fd4; }
        .pp-add:disabled { opacity: .6; cursor: not-allowed; }
        .pp-status { margin-top: 10px; font-size: 12px; line-height: 1.5; }
        .pp-status.ok { color: #34d399; }
        .pp-status.err { color: #f87171; }
        @keyframes ppspin { to { transform: rotate(360deg); } }
        .pp-spin { animation: ppspin 1s linear infinite; }
      </style>
      <div id="panel">
        <div class="pp-header">
          <span>⚡ ProcuPro</span>
          <button class="pp-close" id="btnClose">✕</button>
        </div>
        <div class="pp-body" id="ppBody"></div>
      </div>
      <button id="fab" title="ProcuPro — Acceso rápido">
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z"/>
          <polyline points="14 2 14 8 20 8" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="1.5"/>
          <line x1="9" y1="13" x2="15" y2="13" stroke="rgba(255,255,255,0.5)" stroke-width="1.5"/>
          <line x1="9" y1="17" x2="13" y2="17" stroke="rgba(255,255,255,0.5)" stroke-width="1.5"/>
        </svg>
        <span id="fab-label">⚡ ProcuPro</span>
      </button>
    `;

    const fab      = shadow.getElementById('fab');
    const panel    = shadow.getElementById('panel');
    const btnClose = shadow.getElementById('btnClose');
    const body     = shadow.getElementById('ppBody');

    // Lee la causa desde el formulario de búsqueda de la OJV
    function leerCausaDelFormulario() {
      const txt = el => el ? (el.tagName === 'SELECT' ? (el.options[el.selectedIndex]?.text || '').trim() : (el.value || '').trim()) : '';
      const rol         = txt(document.getElementById('conRolCausa'));
      const anio        = txt(document.getElementById('conEraCausa'));
      const competencia = txt(document.getElementById('competencia'));
      if (!rol || !anio || !competencia) return null;
      const limpio = s => (/seleccione|^todos$|^$/i.test(s) ? '' : s);
      return {
        competencia, rit: rol, 'año': anio,
        corte:         limpio(txt(document.getElementById('conCorte'))),
        tribunal:      limpio(txt(document.getElementById('conTribunal'))),
        codCorte:      '', tribunalValue: '0',
        libro:         limpio(txt(document.getElementById('conTipoCausa'))),
        tipoBusqueda:  '',
      };
    }

    function setStatus(msg, cls) {
      const prev = body.querySelector('.pp-status'); if (prev) prev.remove();
      const d = document.createElement('div');
      d.className = 'pp-status ' + (cls || '');
      d.textContent = msg;
      body.appendChild(d);
    }

    function renderPanel() {
      const causa = leerCausaDelFormulario();
      if (!causa) {
        body.innerHTML = `<div class="pp-hint">Busca una causa en la OJV (competencia, corte, rol y año) y vuelve a abrir esto para agregarla a ProcuPro.</div>`;
        return;
      }
      const meta = [causa.corte, causa.tribunal].filter(Boolean).join(' · ');
      body.innerHTML = `
        <div class="pp-label">Causa detectada en la OJV</div>
        <div class="pp-causa">
          <div class="pp-rit">${causa.competencia} · Rol ${causa.rit}-${causa['año']}</div>
          <div class="pp-meta">${meta || 'Sin corte/tribunal — selecciónalos en la OJV para mayor precisión'}</div>
        </div>
        <button class="pp-add" id="ppAdd">＋ Agregar a ProcuPro</button>`;
      shadow.getElementById('ppAdd').addEventListener('click', () => agregarCausa(causa));
    }

    async function agregarCausa(causa) {
      const btn = shadow.getElementById('ppAdd');
      btn.disabled = true;
      btn.innerHTML = '<svg class="pp-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> Buscando…';
      const restore = () => { btn.disabled = false; btn.textContent = '＋ Agregar a ProcuPro'; };

      // Chequeo suave de duplicado
      const st = await new Promise(res => chrome.storage.local.get(['procupro_causas_quick'], res));
      const quick = st.procupro_causas_quick || [];
      const dupe = quick.some(c => String(c.rit) === String(causa.rit) && String(c['año']) === String(causa['año'])
        && (c.competencia || '') === causa.competencia && (c.tribunal || '') === (causa.tribunal || ''));
      if (dupe) { restore(); setStatus('Esta causa ya está en ProcuPro.', 'err'); return; }

      let detalle = null;
      try { detalle = await buscarConDetalle(causa); }
      catch (e) { restore(); setStatus('No se pudo consultar: ' + (e.message || e) + '. Intenta de nuevo.', 'err'); return; }
      restore();
      if (detalle?.sesionExpirada) { setStatus('Tu sesión de la OJV expiró. Inicia sesión e intenta de nuevo.', 'err'); return; }
      if (!detalle || !detalle.rol) { setStatus('No se encontró la causa. Revisa corte / tribunal / libro.', 'err'); return; }

      const nueva = {
        competencia: causa.competencia, rit: causa.rit, 'año': causa['año'],
        corte: causa.corte, tribunal: causa.tribunal, libro: causa.libro, tipoBusqueda: causa.tipoBusqueda || '',
        caratula: detalle.caratula || '',
        ultimaResolucion: detalle.ultimaResolucion || null,
        resolucionesCuadernos: detalle.resolucionesCuadernos || (detalle.ultimaResolucion ? [detalle.ultimaResolucion] : null),
        estadoProc: detalle.estadoProc || '',
        resolucionUpdatedAt: detalle.ultimaResolucion ? Date.now() : null,
      };
      // Encolar para que el popup lo guarde (IndexedDB de la extensión + Supabase)
      const r2 = await new Promise(res => chrome.storage.local.get(['procupro_pending_add'], res));
      const cola = r2.procupro_pending_add || [];
      cola.push(nueva);
      await new Promise(res => chrome.storage.local.set({ procupro_pending_add: cola }, res));

      btn.style.display = 'none';
      setStatus('✓ ' + (nueva.caratula || ('Rol ' + nueva.rit)) + ' — agregada. Ábrela en ProcuPro.', 'ok');
    }

    fab.addEventListener('click', () => {
      if (!ctxOk()) return;
      const isOpen = panel.classList.toggle('open');
      if (isOpen) renderPanel();
    });

    btnClose.addEventListener('click', () => panel.classList.remove('open'));

    // Cerrar al click fuera del widget
    document.addEventListener('click', e => {
      if (!host.contains(e.target)) panel.classList.remove('open');
    });

    document.body.appendChild(host);
  }

  // Iniciar widget cuando el DOM esté listo
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWidget);
  } else {
    initWidget();
  }

  // Inyectar el puente reCAPTCHA cuanto antes (lo necesita la búsqueda de
  // Corte de Apelaciones / Suprema). Es idempotente.
  if (EN_OJV_CLASICO) injectBridge();

  // ── Autocompletar en Trámite Fácil (ojv.pjud.cl) ────────────────────────────
  if (EN_TRAMITE_FACIL) {
    function waitForTramiteFacil(cb, retries = 40) {
      // Trámite Fácil es una SPA — esperar a que haya inputs de formulario
      const inputs = document.querySelectorAll('input[type="text"], select');
      if (inputs.length >= 2) { cb(); return; }
      if (retries > 0) setTimeout(() => waitForTramiteFacil(cb, retries - 1), 300);
    }

    waitForTramiteFacil(() => {
      chrome.storage.local.get(['procupro_pending'], res => {
        const causa = res.procupro_pending;
        if (!causa) return;
        chrome.storage.local.remove(['procupro_pending']);
        setTimeout(() => autocompletar(causa), 800);
      });
    });
  }


  // ══════════════════════════════════════════════════════════════════════════
  // LISTAS DE REPRODUCCIÓN
  // ══════════════════════════════════════════════════════════════════════════
  //
  // Recorre una lista de causas abriendo cada una en la OJV: rellena el
  // formulario, busca y abre la carpeta, espera a que la mires, y sigue.
  //
  // Vive aquí y no en el popup porque el popup se cierra al ejecutar cualquier
  // acción. Esta página es el único contexto que sobrevive todo el recorrido,
  // y además es donde el usuario está mirando cuando quiere pausar.
  //
  // El estado se refleja en chrome.storage para que aguante una recarga de la
  // página y para que el popup pueda arrancar el recorrido.

  const PL_KEY   = 'procupro_playlist';
  const PL_OWNER = Math.random().toString(36).slice(2);  // identifica esta pestaña

  let plLoop = false;   // hay un bucle corriendo en esta pestaña
  let plUI   = null;    // referencias del widget

  async function plLeer() {
    const r = await new Promise(res => chrome.storage.local.get([PL_KEY], res));
    return r[PL_KEY] || null;
  }
  // Latido de la pestaña dueña de la lista. Sin esto, si la pestaña se recarga o
  // se cierra a mitad de una tanda, el `owner` queda apuntando a un contexto
  // muerto y ninguna otra pestaña vuelve a tomar la lista: la barra queda
  // pintada y no avanza nunca. Con el latido, otra pestaña puede adoptarla.
  const PL_LATIDO_MS = 15000;

  function plOwnerVivo(st) {
    if (!st || !st.owner) return false;
    if (st.owner === PL_OWNER) return true;
    return (Date.now() - (st.latido || 0)) < PL_LATIDO_MS;
  }

  async function plLatir() {
    const st = await plLeer();
    if (st && st.owner === PL_OWNER) await plPatch({ latido: Date.now() });
  }

  async function plPatch(patch) {
    const st = await plLeer();
    if (!st) return null;
    const next = { ...st, ...patch };
    await new Promise(res => chrome.storage.local.set({ [PL_KEY]: next }, res));
    return next;
  }

  // ── Cerrar el modal de la causa antes de pasar a la siguiente ──────────────
  // La OJV usa modales de Bootstrap, pero la versión y el markup varían entre
  // competencias, así que se intenta por varias vías en vez de asumir una.
  async function plCerrarModal() {
    const abierto = () => document.querySelector('.modal.show, .modal.in, .modal[style*="display: block"]');
    if (!abierto()) return;

    try {
      if (window.jQuery && window.jQuery.fn && window.jQuery.fn.modal) {
        window.jQuery('.modal').modal('hide');
        await delay(400);
      }
    } catch (_) {}

    if (abierto()) {
      const cerrar = document.querySelector(
        '.modal.show [data-dismiss="modal"], .modal.in [data-dismiss="modal"],' +
        '.modal.show [data-bs-dismiss="modal"], .modal.in [data-bs-dismiss="modal"],' +
        '.modal.show .close, .modal.in .close'
      );
      if (cerrar) { cerrar.click(); await delay(400); }
    }

    if (abierto()) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      await delay(400);
    }

    // Último recurso: el backdrop y la clase modal-open a veces quedan pegados
    // aunque el modal ya se haya ocultado, y bloquean los clics del formulario.
    document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
    document.body.classList.remove('modal-open');
    document.body.style.removeProperty('padding-right');
    document.body.style.removeProperty('overflow');
  }

  // ¿Está a la vista el formulario de consulta? (competencia/rol/año)
  function hayFormularioOJV() {
    if (document.getElementById('conRolCausa')) return true;
    return getSelects().length >= 1 && !!document.getElementById('conEraCausa');
  }

  // ── ¿Quedó abierta la carpeta de la causa? ─────────────────────────────────
  // autocompletar() clickea la lupa, pero el modal tarda en montarse, y si la
  // búsqueda no arrojó resultados no hay lupa que clickear. El tiempo por causa
  // debe medir lo que la carpeta está ABIERTA, así que se espera a verla antes
  // de arrancar la cuenta.
  async function plEsperarCarpeta(ms = 2500) {
    const abierto = () => document.querySelector('.modal.show, .modal.in, .modal[style*="display: block"]');
    for (let t = 0; t < ms; t += 200) {
      if (abierto()) return true;
      await delay(200);
    }
    return false;
  }

  // ── Espera troceada: permite pausar/saltar sin esperar el dwell completo ───
  // Devuelve 'fin' si transcurrió entero, o el motivo por el que se cortó.
  async function plEsperar(ms, idxActual) {
    const paso = 200;
    let restante = ms;
    while (restante > 0) {
      await delay(Math.min(paso, restante));
      restante -= paso;
      const st = await plLeer();
      if (!st || st.estado === 'stop')  return 'stop';
      if (st.estado === 'pause')        return 'pause';
      if (st.idx !== idxActual)         return 'salto';
      // Con velocidades largas (1 min por causa) hay que seguir latiendo, o la
      // propia lista se daría por huérfana.
      if (restante % 5000 < paso) await plLatir();
      plPintarCuenta(Math.max(0, Math.ceil(restante / 1000)));
    }
    return 'fin';
  }

  async function plEsperarReanudar(idxActual) {
    while (true) {
      await delay(250);
      const st = await plLeer();
      if (!st || st.estado === 'stop') return 'stop';
      if (st.idx !== idxActual)        return 'salto';
      if (st.estado === 'play')        return 'play';
    }
  }

  // ── Bucle principal ────────────────────────────────────────────────────────
  // ── Anotar lo que el reproductor tiene a la vista ──────────────────────────
  // La carpeta ya está abierta y su HTML está en el DOM: leerlo no cuesta una
  // sola petición extra a la OJV. Lo capturado se deja en chrome.storage porque
  // el content script y el panel tienen IndexedDB distintos (orígenes distintos);
  // el panel vacía esta cola al abrirse, igual que hace con las causas nuevas.
  const CAP_KEY = 'procupro_pending_resolucion';
  const CAP_MAX_CUADERNOS = 8;

  // La OJV deja en el DOM un modal por competencia y a veces alguno queda con la
  // clase `in` de una consulta anterior. Quedarse con "el primero visible" hace
  // que se anote la causa equivocada, así que se exige que el modal parezca una
  // carpeta de causa Y que lleve el Rol que se está mirando.
  function plModalesVisibles() {
    return Array.from(document.querySelectorAll('.modal.show, .modal.in, .modal[style*="display: block"]'));
  }

  function plEsCarpeta(m) {
    if (!m) return false;
    if (m.querySelector('#selCuaderno')) return true;
    return Array.from(m.querySelectorAll('th')).some(h => /folio|tr[aá]mite|resoluci|escrito/i.test(h.textContent));
  }

  function plModalDeLaCausa(causa) {
    const candidatos = plModalesVisibles().filter(plEsCarpeta);
    if (!candidatos.length) return null;
    if (!causa) return candidatos[candidatos.length - 1];
    // "34154-2019", "C-34154-2019", "RIT: 34154 - 2019" — todas calzan.
    const rol = String(causa.rit).replace(/[^0-9A-Za-z]/g, '');
    const re = new RegExp(`\\b${rol}\\s*[-–/ ]\\s*${causa['año']}\\b`);
    const conRol = candidatos.filter(m => re.test((m.textContent || '').replace(/\s+/g, ' ')));
    return conRol.length ? conRol[conRol.length - 1] : null;
  }

  function plModalAbierto() {
    return plModalesVisibles()[0];
  }

  /**
   * Espera a que esté abierta la carpeta DE ESTA causa. El reproductor ya
   * esperó su parte, pero la OJV a veces monta el modal un segundo tarde y en
   * el intertanto lo que hay a la vista es el de la causa anterior.
   */
  async function plEsperarCarpetaDe(causa, ms = 4000) {
    for (let t = 0; t < ms; t += 200) {
      const m = plModalDeLaCausa(causa);
      if (m) return m;
      await delay(200);
    }
    return null;
  }

  async function plCapturar(causa, todosLosCuadernos) {
    try {
      const modal = await plEsperarCarpetaDe(causa);
      if (!modal) {
        // Mejor no anotar nada que anotarle a una causa la resolución de otra.
        console.log('[ProcuPro] no se anota: la carpeta a la vista no es la del Rol',
          causa.rit + '-' + causa['año']);
        return;
      }
      const html = modal.outerHTML;
      const det = parsearModalCausa(html);

      const lista = det.cuadernos || [];
      const actual = lista.find(c => c.selected);
      const cuadernos = [{
        nombre: actual ? actual.nombre : (lista[0] ? lista[0].nombre : 'Principal'),
        ultimaResolucion: det.ultimaResolucion || null,
        escritos: parsearEscritos(html),
      }];

      // Los demás cuadernos sólo si el usuario lo pidió: una causa puede estar
      // quieta en el principal y moviéndose en un apremio.
      //
      // Se piden por su JWT en vez de mover el select de la OJV: cambiar el
      // select dispara un AJAX y hay que adivinar cuándo terminó — probándolo,
      // varios cuadernos quedaban con la fecha del anterior. Pedir el modal de
      // cada uno cuesta una petición, pero lo que se anota es exacto.
      const map = resolverCompetencia(causa.competencia);
      if (todosLosCuadernos && lista.length > 1 && map && map.modal) {
        for (const cu of lista.slice(0, CAP_MAX_CUADERNOS)) {
          if (!cu.jwt || cuadernos.some(c => c.nombre === cu.nombre)) continue;
          const h = await fetchModalHtml(map.modal, cu.jwt, !!map.modalCaptcha);
          if (!h) continue;
          const d = parsearModalCausa(h);
          cuadernos.push({
            nombre: cu.nombre,
            ultimaResolucion: d.ultimaResolucion || null,
            escritos: parsearEscritos(h),
          });
        }
      }

      const resoluciones = cuadernos.filter(c => c.ultimaResolucion)
        .map(c => ({ ...c.ultimaResolucion, cuaderno: c.nombre }))
        .sort((a, b) => fechaVal(b.fecha) - fechaVal(a.fecha));
      const escritos = [];
      cuadernos.forEach(c => (c.escritos || []).forEach(e => escritos.push({ ...e, cuaderno: c.nombre })));

      const captura = {
        id: causa.id,
        rit: causa.rit, 'año': causa['año'], competencia: causa.competencia,
        caratula: det.caratula || causa.caratula || '',
        estadoProc: det.estadoProc || '',
        ultimaResolucion: resoluciones[0] || null,
        resolucionesCuadernos: resoluciones,
        escritosPorResolver: escritos,
        capturadoEn: Date.now(),
      };

      const st = await new Promise(res => chrome.storage.local.get([CAP_KEY], res));
      const cola = Array.isArray(st[CAP_KEY]) ? st[CAP_KEY] : [];
      // Si la misma causa se reproduce dos veces, gana la última lectura.
      const sinRepetir = cola.filter(x => x.id !== captura.id);
      sinRepetir.push(captura);
      await new Promise(res => chrome.storage.local.set({ [CAP_KEY]: sinRepetir }, res));
    } catch (e) {
      // Anotar es un extra: si el modal viene con otra forma, la reproducción
      // sigue igual. Nunca debe cortar la pasada.
      console.warn('[ProcuPro] no se pudo anotar la causa:', e.message);
    }
  }

  async function plCorrer() {
    if (plLoop) return;
    plLoop = true;
    try {
      while (true) {
        let st = await plLeer();
        if (!st || st.estado === 'stop' || st.owner !== PL_OWNER) break;

        if (st.idx >= st.causas.length) {
          await plPatch({ estado: 'stop', resumen: `${st.causas.length} de ${st.causas.length} revisadas` });
          plPintar();
          banner(`Lista "${st.nombre || 'sin nombre'}" terminada — ${st.causas.length} causas revisadas`, true);
          break;
        }

        if (st.estado === 'pause') {
          plPintar();
          const r = await plEsperarReanudar(st.idx);
          if (r === 'stop') break;
          continue;
        }

        const causa = st.causas[st.idx];
        await plLatir();
        plPintar();

        // Sin el formulario de "Consulta causas" no hay nada que rellenar: pasa
        // si la pestaña está en la portada de la OJV o en la pantalla de login.
        // Avisar es mejor que dar vueltas en silencio contra una página vacía.
        if (!hayFormularioOJV()) {
          await plPatch({ estado: 'pause', error: 'Sin formulario' });
          plPintar();
          // El chip vive en una ranura angosta; la instrucción completa va al
          // banner, que sí tiene espacio.
          banner('Abre "Consulta causas" en la OJV y pulsa reanudar', false);
          continue;
        }

        await plCerrarModal();
        try {
          await autocompletar(causa);
        } catch (e) {
          await plPatch({ estado: 'pause', error: `No se pudo abrir Rol ${causa.rit}-${causa['año']}` });
          plPintar();
          continue;
        }

        // Detener a mitad del rellenado no puede abortar autocompletar (no es
        // interrumpible), pero al menos no dejamos la carpeta abierta encima.
        const trasFill = await plLeer();
        if (!trasFill || trasFill.estado === 'stop') { await plCerrarModal(); break; }

        // Si la sesión de la OJV expiró no tiene sentido seguir: pausar y avisar.
        if (document.body && /iniciar sesi[oó]n/i.test(document.body.innerText || '') &&
            !document.getElementById('conRolCausa')) {
          await plPatch({ estado: 'pause', error: 'Tu sesión de la OJV expiró. Inicia sesión y reanuda.' });
          plPintar();
          continue;
        }

        // El tiempo por causa cuenta desde que la carpeta está abierta, no desde
        // que se lanzó la búsqueda. Si nunca se abre (Rol inexistente, sesión
        // caída, competencia sin resultados) no hay nada que mirar: se avisa y
        // se sigue, en vez de quemar el tiempo frente a una pantalla vacía.
        const hayCarpeta = await plEsperarCarpeta();
        if (!hayCarpeta) {
          await plPatch({ error: 'Sin resultados' });
          plPintar();
          const m0 = await plEsperar(2500, st.idx);
          if (m0 === 'stop') break;
          if (m0 !== 'fin')  continue;
          const post = await plLeer();
          if (post && post.estado === 'play' && post.idx === st.idx) await plPatch({ idx: st.idx + 1, error: null });
          continue;
        }
        if (st.error) { await plPatch({ error: null }); plPintar(); }

        // La carpeta está abierta: aprovechar de anotar lo que muestra.
        await plCapturar(causa, !!st.todosLosCuadernos);

        const motivo = await plEsperar(st.dwellMs, st.idx);
        if (motivo === 'stop')  break;
        if (motivo !== 'fin')   continue;   // pausa o salto manual

        const actual = await plLeer();
        if (actual && actual.estado === 'play' && actual.idx === st.idx) {
          await plPatch({ idx: st.idx + 1, error: null });
        }
      }
    } finally {
      plLoop = false;
      plPintar();
    }
  }

  // ── Controles (barra flotante abajo) ───────────────────────────────────────
  const PL_VELOCIDADES = [
    { ms: 2000,  label: '2s'  },
    { ms: 3000,  label: '3s'  },
    { ms: 5000,  label: '5s'  },
    { ms: 8000,  label: '8s'  },
    { ms: 15000, label: '15s' },
    { ms: 30000, label: '30s' },
    { ms: 60000, label: '1m'  },
  ];

  function plInitUI() {
    if (plUI) return plUI;

    const host = document.createElement('div');
    host.id = 'procupro-player-host';
    Object.assign(host.style, {
      position: 'fixed', bottom: '18px', left: '50%', transform: 'translateX(-50%)',
      zIndex: '2147483647', display: 'none'
    });
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        /* Ancho fijo a propósito: la barra no debe cambiar de tamaño según el
           largo de la carátula ni según si hay chip de estado, porque los
           controles se moverían bajo el cursor entre una causa y otra. */
        #wrap { width: 760px; max-width: 94vw; }
        #bar {
          display: flex; align-items: center; gap: 12px; width: 100%;
          background: #0f1117; border: 1px solid #1e2535; border-radius: 13px;
          box-shadow: 0 10px 38px rgba(0,0,0,.55);
          padding: 10px 14px;
          font-family: 'DM Sans', sans-serif; color: #e2e8f0;
        }
        .btn {
          background: #1e2535; border: none; border-radius: 8px; cursor: pointer;
          width: 30px; height: 30px; display: flex; align-items: center; justify-content: center;
          color: #cbd5e1; flex-shrink: 0; transition: background .15s, color .15s;
        }
        .btn:hover { background: #2a3347; color: #fff; }
        .btn.main { background: #1a5fb4; color: #fff; width: 34px; height: 34px; }
        .btn.main:hover { background: #2a72cf; }
        .btn.activo { background: #1a5fb4; color: #fff; }
        .btn svg { width: 14px; height: 14px; fill: currentColor; }
        .info { flex: 1; min-width: 0; }
        .rit {
          font-family: 'JetBrains Mono', monospace; font-size: 11px;
          color: #93b8e8; letter-spacing: .03em; margin-bottom: 2px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .cara {
          font-size: 12.5px; font-weight: 500; color: #e2e8f0;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .prog {
          font-family: 'JetBrains Mono', monospace; font-size: 11px;
          color: #64748b; flex-shrink: 0; white-space: nowrap;
          width: 86px; text-align: right;
        }
        /* Ranura de ancho fijo: el chip se oculta con visibility, no con
           display, para que su hueco siga ocupando el mismo espacio. */
        .slot { width: 104px; flex-shrink: 0; display: flex; justify-content: flex-end; }
        .cuenta { color: #93b8e8; }
        .vel {
          background: #1e2535; border: 1px solid #2a3347; border-radius: 7px;
          color: #cbd5e1; font-family: 'DM Sans', sans-serif; font-size: 11px;
          padding: 5px 7px; cursor: pointer; flex-shrink: 0;
        }
        .estado {
          font-size: 11px; padding: 3px 8px; border-radius: 999px;
          max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .estado.pause { background: #4a3a13; color: #fbbf24; }
        .estado.err   { background: #4a1d1d; color: #fca5a5; }
        .barra { height: 2px; background: #1e2535; border-radius: 2px; margin-top: 7px; overflow: hidden; }
        .barra i { display: block; height: 100%; background: #1a5fb4; transition: width .25s; }
        #wrap { display: flex; flex-direction: column; }
        .cara { }
      </style>
      <div id="wrap">
        <div id="bar">
          <button class="btn" id="prev" title="Causa anterior"><svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg></button>
          <button class="btn main" id="play" title="Pausar / reanudar"></button>
          <button class="btn" id="next" title="Siguiente causa"><svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg></button>
          <div class="info">
            <div class="rit" id="rit"></div>
            <div class="cara" id="cara"></div>
          </div>
          <div class="slot"><span class="estado" id="estado" style="visibility:hidden"></span></div>
          <span class="prog" id="prog"></span>
          <select class="vel" id="vel" title="Cuánto se queda en cada causa"></select>
          <button class="btn" id="cuad" title="Revisar todos los cuadernos de cada causa (más lento)"><svg viewBox="0 0 24 24"><path d="M4 5h11v2H4zm0 4h11v2H4zm0 4h7v2H4zm13-8h3v14h-3z"/></svg></button>
          <button class="btn" id="stop" title="Detener la lista"><svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg></button>
        </div>
        <div class="barra"><i id="fill" style="width:0%"></i></div>
      </div>`;

    const sel = shadow.getElementById('vel');
    PL_VELOCIDADES.forEach(v => {
      const o = document.createElement('option');
      o.value = String(v.ms);
      o.textContent = v.label;
      sel.appendChild(o);
    });

    shadow.getElementById('play').addEventListener('click', async () => {
      const st = await plLeer(); if (!st) return;
      await plPatch({ estado: st.estado === 'play' ? 'pause' : 'play', error: null });
      plPintar();
      if (!plLoop) plCorrer();
    });
    shadow.getElementById('next').addEventListener('click', () => plSaltar(1));
    shadow.getElementById('prev').addEventListener('click', () => plSaltar(-1));
    shadow.getElementById('stop').addEventListener('click', async () => {
      await plPatch({ estado: 'stop' });
      plPintar();
    });
    sel.addEventListener('change', async () => {
      await plPatch({ dwellMs: parseInt(sel.value, 10) });
      chrome.storage.local.set({ procupro_playlist_vel: parseInt(sel.value, 10) });
    });

    // Anotar todos los cuadernos obliga a cambiar el select de la OJV y esperar
    // su AJAX en cada uno: se anota más, pero cada causa demora más en pantalla.
    shadow.getElementById('cuad').addEventListener('click', async () => {
      const st = await plLeer(); if (!st) return;
      const valor = !st.todosLosCuadernos;
      await plPatch({ todosLosCuadernos: valor });
      chrome.storage.local.set({ procupro_playlist_cuadernos: valor });
      plPintar();
      banner(valor ? 'Se anotarán todos los cuadernos de cada causa' : 'Se anotará sólo el cuaderno a la vista', true);
    });

    document.body.appendChild(host);
    plUI = { host, shadow };
    return plUI;
  }

  async function plSaltar(delta) {
    const st = await plLeer(); if (!st) return;
    const idx = Math.max(0, Math.min(st.causas.length, st.idx + delta));
    await plPatch({ idx, estado: 'play', error: null });
    plPintar();
    if (!plLoop) plCorrer();
  }

  function plPintarCuenta(seg) {
    if (!plUI) return;
    const el = plUI.shadow.getElementById('prog');
    const c = el && el.querySelector('.cuenta');
    if (c) c.textContent = ` · ${seg}s`;
  }

  async function plPintar() {
    const st = await plLeer();
    const ui = plInitUI();
    const $$ = id => ui.shadow.getElementById(id);

    if (!st || st.estado === 'stop' || !st.causas.length) {
      ui.host.style.display = 'none';
      return;
    }
    ui.host.style.display = 'block';

    const causa = st.causas[Math.min(st.idx, st.causas.length - 1)] || {};
    $$('rit').textContent  = [causa.competencia, `Rol ${causa.rit}-${causa['año']}`, causa.tribunal]
                               .filter(Boolean).join(' · ');
    $$('cara').textContent = causa.caratula || '(sin carátula)';
    $$('prog').innerHTML   = `${Math.min(st.idx + 1, st.causas.length)} / ${st.causas.length}<span class="cuenta"></span>`;
    $$('fill').style.width = `${Math.round((st.idx / st.causas.length) * 100)}%`;
    $$('vel').value        = String(st.dwellMs);
    $$('cuad').classList.toggle('activo', !!st.todosLosCuadernos);

    const playing = st.estado === 'play';
    $$('play').innerHTML = playing
      ? '<svg viewBox="0 0 24 24"><rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';

    const est = $$('estado');
    const mostrar = (cls, txt) => {
      est.style.visibility = 'visible'; est.className = 'estado ' + cls;
      est.textContent = txt; est.title = txt;
    };
    if (st.error)      mostrar('err', st.error);
    else if (!playing) mostrar('pause', 'En pausa');
    else               est.style.visibility = 'hidden';
  }

  // ── Arranque: reclamar la lista y ponerse a reproducir ─────────────────────
  // Si hay varias pestañas de la OJV abiertas, solo reproduce la primera que
  // reclama el turno (owner); las demás se quedan mirando.
  async function plArrancar() {
    const st = await plLeer();
    if (!st || st.estado === 'stop' || !st.causas.length) { plPintar(); return; }
    // Se toma la lista si nadie la tiene o si su dueño dejó de latir.
    if (!plOwnerVivo(st)) await plPatch({ owner: PL_OWNER, latido: Date.now() });
    const actual = await plLeer();
    if (actual.owner !== PL_OWNER) { plPintar(); return; }
    plPintar();
    if (actual.estado === 'play' && !plLoop) plCorrer();
  }

  if (EN_OJV_CLASICO) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[PL_KEY]) return;
      const nueva = changes[PL_KEY].newValue;
      // Lista nueva lanzada desde el popup: reclamarla.
      if (nueva && nueva.estado !== 'stop' && !plOwnerVivo(nueva)) { plArrancar(); return; }
      plPintar();
      if (nueva && nueva.owner === PL_OWNER && nueva.estado === 'play' && !plLoop) plCorrer();
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', plArrancar);
    } else {
      plArrancar();
    }

    // Vigilante: si la pestaña dueña de la lista se recargó o se cerró a mitad
    // de una tanda, su latido se detiene y esta pestaña la adopta. Sin esto la
    // lista queda colgada para siempre —la barra pintada, el contador quieto—
    // y la única salida es detenerla y volver a lanzarla.
    cadaTanto(async () => {
      if (plLoop) return;
      const st = await plLeer();
      if (st && st.estado === 'play' && st.causas.length && !plOwnerVivo(st)) plArrancar();
    }, 5000);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // BUSCADOR POR NOMBRE
  // ══════════════════════════════════════════════════════════════════════════
  // La OJV sólo deja buscar por nombre de a un tribunal a la vez. El panel arma
  // la búsqueda (persona, competencias, cortes) y la deja en storage; esta
  // pestaña la toma y recorre tribunal por tribunal con los mismos endpoints
  // que usa el formulario "Búsqueda por nombre" de la OJV, con el token de
  // reCAPTCHA v3 que genera la propia página (inject.js).
  //
  // Igual que el reproductor: una sola pestaña dueña (owner + latido), y si se
  // recarga a mitad de camino otra la adopta y sigue con lo que faltaba
  // (`hechas` guarda las consultas ya completadas).
  //
  // Esta pestaña es la ÚNICA que escribe `procupro_buscador` mientras corre (los
  // 3 trabajadores en paralelo comparten el estado en memoria). El panel nunca
  // lo toca durante la búsqueda: para detenerla escribe en otra clave,
  // `procupro_buscador_orden`, así no hay escrituras que se pisen.
  const BUS_KEY   = 'procupro_buscador';
  const BUS_ORDEN = 'procupro_buscador_orden';
  const BUS_PARALELO = 3;
  const BUS_PAUSA_MS = 1000;

  const BUS_ENDPOINTS = {
    1: 'suprema/consultaNombreSuprema.php',
    2: 'apelaciones/consultaNombreApelaciones.php',
    3: 'civil/consultaNombreCivil.php',
    4: 'laboral/consultaNombreLaboral.php',
    5: 'penal/consultaNombrePenal.php',
    6: 'cobranza/consultaNombreCobranza.php',
    // 7 = Familia: reservadas por ley, la OJV no las entrega por nombre.
  };
  const BUS_COMPETENCIAS = {
    1: 'Corte Suprema', 2: 'Corte Apelaciones', 3: 'Civil', 4: 'Laboral', 5: 'Penal', 6: 'Cobranza',
  };
  // Orden de las columnas de cada respuesta (la primera, la lupa, se descarta).
  const BUS_COLUMNAS = {
    1: ['rol', 'tipoRecurso', 'caratulado', 'fechaIngreso', 'estado', 'corte'],
    2: ['rol', 'corte', 'caratulado', 'fechaIngreso', 'estado', 'fechaUbicacion', 'ubicacion'],
    3: ['rol', 'fechaIngreso', 'caratulado', 'tribunal'],
    4: ['rit', 'tribunal', 'caratulado', 'fechaIngreso', 'estado'],
    5: ['rit', 'tribunal', 'ruc', 'caratulado', 'fechaIngreso', 'estado'],
    6: ['rit', 'ruc', 'tribunal', 'caratulado', 'fechaIngreso', 'estado'],
  };

  let busEstado = null;   // copia en memoria (sólo en la pestaña dueña)
  let busCorriendo = false;
  let busDetener = false;
  let busCorte = null;     // AbortController de la búsqueda en curso: corta las consultas al detener

  // ── Prioridad al usuario ─────────────────────────────────────────────────
  // La OJV atiende mal varias consultas a la vez de una misma sesión: con el
  // barrido (3 consultas de ~20 s siempre en vuelo) o la revisión corriendo,
  // lo que hace el usuario a mano —la lupa, cargar cortes, buscar— queda en
  // cola y el autocompletado se rinde. Por eso, cuando el usuario usa una
  // lupa del panel o hace clic en la página, el barrido y la revisión se
  // apartan: cortan lo que tenían en vuelo y esperan hasta 30 s sin actividad.
  const MANUAL_PAUSA_MS = 30000;
  let manualHasta = 0;
  function marcarManual() {
    const yaEnPausa = Date.now() < manualHasta;
    manualHasta = Date.now() + MANUAL_PAUSA_MS;
    if (yaEnPausa) return;
    if (busCorte) { busCorte.abort(); busCorte = new AbortController(); }
    if (busEstado && busEstado.estado === 'run') busPintar();
    if (revEstado && revEstado.estado === 'run') revPintar();
  }
  const enPausaManual = () => Date.now() < manualHasta;
  // Espera mientras el usuario esté usando la OJV (o hasta que se detenga).
  async function esperarUsuario(detenido) {
    while (!detenido() && enPausaManual()) await delay(500);
  }
  if (EN_OJV_CLASICO) {
    // Clics y teclas de verdad (isTrusted) sobre la página, no sobre los
    // avisos de ProcuPro: el autocompletado dispara eventos sintéticos y ésos
    // no cuentan (ya pausó el panel al lanzar la lupa).
    const propio = el => el && el.closest && el.closest('#procupro-widget-host, #procupro-buscador, #procupro-revision, #procupro-banner');
    ['mousedown', 'keydown'].forEach(tipo => document.addEventListener(tipo, e => {
      if (!e.isTrusted || propio(e.target)) return;
      if ((busEstado && busEstado.estado === 'run' && busCorriendo) || (revEstado && revEstado.estado === 'run' && revCorriendo)) marcarManual();
    }, true));
  }

  // Pausa que se interrumpe en cuanto se pide detener.
  async function busDormir(ms) {
    const fin = Date.now() + ms;
    while (!busDetener && Date.now() < fin) await delay(Math.min(200, fin - Date.now()));
  }
  // Detener al tiro: se cortan las consultas en vuelo (la OJV tarda ~20 s cada
  // una y hay 3 en paralelo) y la búsqueda queda detenida en el panel de
  // inmediato, sin esperar a que terminen.
  function busParar() {
    busDetener = true;
    if (busCorte) busCorte.abort();
    if (busEstado && busEstado.estado === 'run') {
      busEstado.estado = 'stop'; busEstado.actual = ''; busEstado.terminado = Date.now();
      busGuardar(); busPintar();
    }
  }
  let busUI = null;

  async function busLeer() {
    const r = await new Promise(res => chrome.storage.local.get([BUS_KEY], res));
    return r[BUS_KEY] || null;
  }
  async function busGuardar() {
    if (!busEstado || !ctxOk()) return;
    // Si en storage ya hay OTRA búsqueda (se lanzó una nueva mientras ésta
    // terminaba de detenerse), no se la pisa.
    const actual = await busLeer();
    if (actual && actual.id !== busEstado.id) return;
    busEstado.latido = Date.now();
    await new Promise(res => chrome.storage.local.set({ [BUS_KEY]: busEstado }, res));
  }
  function busOwnerVivo(st) {
    if (!st || !st.owner) return false;
    if (st.owner === PL_OWNER) return true;
    return (Date.now() - (st.latido || 0)) < PL_LATIDO_MS;
  }

  // Abre (o reabre) la sesión pública de "Consulta causas". Es lo mismo que
  // hace el botón de la home de la OJV.
  async function busSesionInvitado() {
    try {
      await fetchT('/includes/sesion-invitado.php', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'nombreAcceso=CC',
      });
    } catch (_) {}
  }

  // Una consulta por nombre en un tribunal. → { ok, filas, mensaje, sesionCaida }
  async function busConsultar(paso, persona) {
    const token = await getCaptchaToken('validate_captcha_nombre', 15000);
    if (!token) return { ok: false, filas: [], mensaje: 'no se pudo generar el reCAPTCHA' };

    const body = new URLSearchParams({
      'g-recaptcha-response-nombre': token,
      action: 'validate_captcha_nombre',
      'radio-group': persona.tipo,
      nomNombre: persona.nombre || '',
      nomApePaterno: persona.paterno || '',
      nomApeMaterno: persona.materno || '',
      nomEra: persona.tipo === 'N' ? (persona.era || '') : '',
      nomNombreJur: persona.razonSocial || '',
      nomEraJur: persona.tipo === 'J' ? (persona.era || '') : '',
      nomCompetencia: String(paso.comp),
      nomTribunal: String(paso.tribunal),
      corteNom: String(paso.corte),
    });

    let html;
    try {
      // El buscador de la OJV tarda ~20 s por consulta: es el servidor. La
      // consulta se corta por tiempo (90 s) o porque se pidió detener.
      const ctrl = new AbortController();
      const plazo = setTimeout(() => ctrl.abort(), 90000);
      if (busCorte) busCorte.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
      const r = await fetch(`/ADIR_871/${BUS_ENDPOINTS[paso.comp]}`, {
        method: 'POST', credentials: 'include', signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      }).finally(() => clearTimeout(plazo));
      html = await r.text();
    } catch (e) {
      if (busDetener) return { ok: false, filas: [], mensaje: 'detenida' };
      if (enPausaManual()) return { ok: false, pausada: true, filas: [], mensaje: 'en pausa' };
      return { ok: false, filas: [], mensaje: e.name === 'AbortError' ? 'la OJV no respondió a tiempo' : 'error de red' };
    }

    if (esSesionExpirada(html) || (/window\.open\(|index\.php'/.test(html) && html.length < 200)) {
      return { ok: false, sesionCaida: true, filas: [], mensaje: 'la OJV cerró la sesión' };
    }
    if (/swal\(/.test(html)) {
      const m = html.match(/swal\("",\s*"([^"]*)"/);
      let msg = m ? m[1] : 'respuesta rechazada por la OJV';
      try { msg = JSON.parse('"' + msg + '"'); } catch (_) {}
      return { ok: false, filas: [], mensaje: msg };
    }
    if (/No se han encontrado resultados/i.test(html)) return { ok: true, filas: [] };

    const cols = BUS_COLUMNAS[paso.comp];
    const doc = new DOMParser().parseFromString(`<table><tbody>${html}</tbody></table>`, 'text/html');
    const filas = Array.from(doc.querySelectorAll('tr')).map(tr => {
      const tds = Array.from(tr.querySelectorAll('td'));
      if (tds.length < 2) return null;
      const celdas = tds.slice(1).map(td => td.textContent.replace(/\s+/g, ' ').trim());
      const f = {};
      cols.forEach((c, i) => { f[c] = celdas[i] !== undefined ? celdas[i] : ''; });
      return f;
    }).filter(Boolean);
    return { ok: true, filas };
  }

  async function busConsultarConReintentos(paso, persona) {
    let ultimo = null;
    for (let i = 1; i <= 3; i++) {
      await esperarUsuario(() => busDetener);
      if (busDetener) return ultimo || { ok: false, filas: [], mensaje: 'detenida' };
      const res = await busConsultar(paso, persona);
      if (res.ok) return res;
      if (res.pausada && !busDetener) { i--; continue; }   // cortada para dejar pasar al usuario: se repite
      ultimo = res;
      // Errores de entrada: reintentar no sirve.
      if (/m[ií]nimo 2 campos|seleccione un Tribunal|no modifique/i.test(res.mensaje)) return res;
      if (res.sesionCaida) await busSesionInvitado();
      if (i < 3) await busDormir(3000 * i);
    }
    return ultimo;
  }

  // Lista de consultas a hacer: una por tribunal (o por corte en Apelaciones,
  // una sola en Suprema).
  async function busPlanificar(st) {
    const cortesVivas = await getCortes();
    if (!cortesVivas) return [];   // busCorrer avisa que la OJV no entregó la lista
    const cortes = st.cortes && st.cortes.length
      ? cortesVivas.filter(c => st.cortes.includes(String(c.COD_CORTE)))
      : cortesVivas;
    const plan = [];
    for (const comp of st.competencias) {
      if (comp === 1) { plan.push({ comp, corte: '0', tribunal: '0', glsCorte: '', glsTrib: 'Corte Suprema' }); continue; }
      if (comp === 2) {
        cortes.forEach(c => plan.push({ comp, corte: String(c.COD_CORTE), tribunal: '0', glsCorte: c.GLS_CORTE, glsTrib: '' }));
        continue;
      }
      for (const c of cortes) {
        const tribs = await getTribs(comp, c.COD_CORTE);
        // Saltarse la corte en silencio daba una búsqueda "terminada" a la que
        // le faltaban tribunales enteros: mejor cortar y avisar.
        if (!tribs) throw new Error(`la OJV no entregó los tribunales de ${c.GLS_CORTE} (${BUS_COMPETENCIAS[comp]}). Intenta de nuevo`);
        for (const t of tribs) {
          plan.push({ comp, corte: String(c.COD_CORTE), tribunal: String(t.COD_TRIBUNAL), glsCorte: c.GLS_CORTE, glsTrib: t.GLS_TRIBUNAL });
        }
      }
    }
    return plan;
  }
  const busClave = p => `${p.comp}|${p.corte}|${p.tribunal}`;

  async function busCorrer() {
    if (busCorriendo) return;
    busCorriendo = true;
    busDetener = false;
    busCorte = new AbortController();
    try {
      busEstado.estado = 'run';
      busEstado.actual = 'Preparando la búsqueda…';
      await busGuardar(); busPintar();

      // Sesión: una consulta de prueba en la Suprema con un nombre que no existe.
      // Si la OJV la rechaza por sesión, se abre la de invitado y se reintenta.
      const prueba = { comp: 1, corte: '0', tribunal: '0' };
      const quien = { tipo: 'N', nombre: 'ZZZQ', paterno: 'ZZZQ', materno: '', era: '' };
      let r = await busConsultar(prueba, quien);
      if (!r.ok && r.sesionCaida) { await busSesionInvitado(); r = await busConsultar(prueba, quien); }
      if (!r.ok) {
        busEstado.estado = 'error';
        busEstado.mensaje = r.sesionCaida
          ? 'La OJV está rechazando la consulta pública (suele pasar en sus mantenciones, de madrugada). Intenta más tarde.'
          : 'La OJV no respondió la consulta de prueba: ' + r.mensaje;
        busEstado.terminado = Date.now();
        await busGuardar(); busPintar();
        return;
      }

      const plan = await busPlanificar(busEstado);
      if (!plan.length) {
        busEstado.estado = 'error';
        busEstado.mensaje = 'La OJV no entregó la lista de cortes y tribunales. Recarga la pestaña de la OJV e intenta de nuevo.';
        busEstado.terminado = Date.now();
        await busGuardar(); busPintar();
        return;
      }
      const hechas = new Set(busEstado.hechas || []);
      const pendientes = plan.filter(p => !hechas.has(busClave(p)));
      busEstado.total = plan.length;
      busEstado.hechas = [...hechas];
      const vistas = new Set((busEstado.resultados || []).map(f => f._k));
      await busGuardar(); busPintar();

      let sig = 0;
      const trabajador = async () => {
        for (;;) {
          if (busDetener) return;
          const p = pendientes[sig++];
          if (!p) return;
          const comp = BUS_COMPETENCIAS[p.comp];
          const donde = p.comp === 1 ? 'Corte Suprema' : (p.glsTrib || p.glsCorte);
          busEstado.actual = `${comp} · ${donde}`;
          busPintar();

          const res = await busConsultarConReintentos(p, busEstado.persona);
          if (busDetener && !(res && res.ok)) return;

          if (res && res.ok) {
            for (const f of res.filas) {
              const fila = {
                competencia: comp,
                corte: p.comp === 1 ? '' : (f.corte || p.glsCorte),
                tribunal: p.comp === 1 ? 'Corte Suprema' : (f.tribunal || p.glsTrib),
                rol: f.rol || f.rit || '', ruc: f.ruc || '',
                caratulado: f.caratulado || '', fechaIngreso: f.fechaIngreso || '',
                estado: f.estado || '', tipoRecurso: f.tipoRecurso || '', ubicacion: f.ubicacion || '',
              };
              fila._k = [fila.competencia, fila.rol, fila.ruc, fila.tribunal, fila.corte, fila.caratulado].join('|');
              if (vistas.has(fila._k)) continue;
              vistas.add(fila._k);
              busEstado.resultados.push(fila);
            }
            busEstado.hechas.push(busClave(p));
          } else {
            // Las fallidas no se marcan como hechas: si se reanuda, se reintentan.
            busEstado.errores = (busEstado.errores || 0) + 1;
            busEstado.ultimoError = `${comp} · ${donde}: ${res ? res.mensaje : 'sin respuesta'}`;
          }
          busEstado.consultadas = (busEstado.consultadas || 0) + 1;
          await busGuardar(); busPintar();
          await busDormir(BUS_PAUSA_MS);
        }
      };
      await Promise.all(Array.from({ length: BUS_PARALELO }, trabajador));

      busEstado.estado = busDetener ? 'stop' : 'listo';
      busEstado.actual = '';
      busEstado.terminado = Date.now();
      await busGuardar(); busPintar();
      if (!busDetener) {
        const n = busEstado.resultados.length;
        banner(`Búsqueda terminada — ${n} causa${n === 1 ? '' : 's'}. Revísalas en el panel.`, true);
      }
    } catch (e) {
      if (busEstado) {
        busEstado.estado = 'error';
        busEstado.mensaje = 'La búsqueda se interrumpió: ' + (e.message || e);
        await busGuardar().catch(() => {});
        busPintar();
      }
    } finally {
      busCorriendo = false;
    }
  }

  // ── Aviso en la página: que no cierren esta pestaña ────────────────────────
  function busPintar() {
    const st = busEstado;
    const activa = st && st.estado === 'run' && st.owner === PL_OWNER;
    if (!activa) { if (busUI) { busUI.remove(); busUI = null; } return; }
    if (!busUI) {
      busUI = document.createElement('div');
      busUI.id = 'procupro-buscador';
      Object.assign(busUI.style, {
        position: 'fixed', left: '14px', bottom: '14px', zIndex: '2147483646',
        background: '#1a5fb4', color: '#fff', borderRadius: '10px',
        padding: '9px 13px', font: '12px/1.45 system-ui, sans-serif',
        boxShadow: '0 4px 24px rgba(0,0,0,.25)', maxWidth: '340px',
      });
      document.body.appendChild(busUI);
    }
    const quien = st.etiqueta || '';
    const total = st.total || 0;
    const hechas = (st.hechas || []).length;
    busUI.textContent = '';
    const t = document.createElement('strong');
    t.textContent = `ProcuPro · buscando «${quien}»`;
    const l1 = document.createElement('div');
    l1.textContent = total ? `${hechas} de ${total} consultas · ${st.resultados.length} causas` : 'Preparando…';
    const l2 = document.createElement('div');
    l2.style.opacity = '.75';
    l2.textContent = enPausaManual()
      ? 'En pausa mientras usas la OJV: sigue sola en unos segundos.'
      : 'No cierres ni recargues esta pestaña.';
    busUI.append(t, l1, l2);
  }

  async function busArrancar() {
    const st = await busLeer();
    if (!st || st.estado !== 'run') return;
    if (st.owner && st.owner !== PL_OWNER && busOwnerVivo(st)) return;
    // Si hay varias pestañas de la OJV abiertas, todas ven la búsqueda nueva a
    // la vez. Cada una espera un poco al azar, escribe su marca y relee: sólo
    // corre la que sigue figurando como dueña.
    await delay(Math.random() * 400);
    const otra = await busLeer();
    if (!otra || otra.estado !== 'run' || (otra.owner && otra.owner !== PL_OWNER && busOwnerVivo(otra))) return;
    await new Promise(res => chrome.storage.local.set({ [BUS_KEY]: { ...otra, owner: PL_OWNER, latido: Date.now() } }, res));
    await delay(500);
    const mia = await busLeer();
    if (!mia || mia.owner !== PL_OWNER) return;
    busEstado = { ...mia, resultados: mia.resultados || [], hechas: mia.hechas || [] };
    busCorrer();
  }

  if (EN_OJV_CLASICO) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.procupro_ojv_manual) marcarManual();
      if (changes[BUS_ORDEN]) {
        const o = changes[BUS_ORDEN].newValue;
        if (o && o.orden === 'stop' && busEstado && o.id === busEstado.id) busParar();
      }
      if (changes[BUS_KEY]) {
        const nueva = changes[BUS_KEY].newValue;
        // Búsqueda nueva lanzada desde el panel (sin dueño): tomarla.
        if (nueva && nueva.estado === 'run' && !nueva.owner && !busCorriendo) busArrancar();
      }
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', busArrancar);
    else busArrancar();
    // Adoptar una búsqueda cuya pestaña dueña se cerró o recargó.
    cadaTanto(async () => {
      if (busCorriendo) return;
      const st = await busLeer();
      if (st && st.estado === 'run' && !busOwnerVivo(st)) busArrancar();
    }, 5000);
    cadaTanto(() => { if (busCorriendo) busGuardar(); }, 5000);   // latido
  }

  // ══════════════════════════════════════════════════════════════════════════
  // REVISIÓN DE CAUSAS (sin abrirlas en pantalla)
  // ══════════════════════════════════════════════════════════════════════════
  // Lo mismo que hace el Revisor de causas (ojv-scraper), pero dentro de la
  // pestaña de la OJV: por cada causa se busca el rol, se pide el detalle y se
  // recorren TODOS los cuadernos, leyendo su última resolución y sus escritos
  // por resolver. El panel compara contra lo que había y marca las novedades.
  //
  // Mismo esquema que el buscador por nombre: el panel deja la lista en
  // `procupro_revision`; la toma una sola pestaña (owner + latido), que es la
  // única que escribe esa clave mientras corre; el panel pide detenerla por
  // `procupro_revision_orden`. Va de a UNA causa: con dos en paralelo la OJV
  // rechazaba el detalle en ~12% de las causas (aprendido en el revisor).
  const REV_KEY   = 'procupro_revision';
  const REV_ORDEN = 'procupro_revision_orden';
  const REV_PAUSA_MS = 800;
  const REV_MAX_CUADERNOS = 15;

  let revEstado = null;
  let revCorriendo = false;
  let revDetener = false;

  async function revDormir(ms) {
    const fin = Date.now() + ms;
    while (!revDetener && Date.now() < fin) await delay(Math.min(200, fin - Date.now()));
  }
  // Detener al tiro: la revisión queda detenida en el panel de inmediato. La
  // causa que se estaba leyendo termina por detrás y su resultado se descarta.
  function revParar() {
    revDetener = true;
    if (revEstado && revEstado.estado === 'run') {
      revEstado.estado = 'stop'; revEstado.actual = ''; revEstado.terminado = Date.now();
      revGuardar(); revPintar();
    }
  }
  let revUI = null;

  async function revisarCausa(causa) {
    const fila = await buscarCausaResuelta(causa);
    if (fila && fila.sesionExpirada) return { sesionExpirada: true };
    if (!fila || !fila.rol) return null;

    const map = resolverCompetencia(causa.competencia);
    const base = {
      rol: fila.rol, caratula: fila.caratula || '', fechaIngreso: fila.fecha || '',
      libro: fila._libro || causa.libro || '', estadoProc: fila.estadoRow || '',
      // Códigos de corte y tribunal con que se encontró: el panel los guarda en
      // la causa y la próxima vez no hace falta pedir los catálogos a la OJV.
      codCorte: (fila._codigos && fila._codigos.codCorte !== '0') ? fila._codigos.codCorte : '',
      tribunalValue: (fila._codigos && fila._codigos.codTribunal !== '0') ? fila._codigos.codTribunal : '',
      ultimaResolucion: null, cuadernos: [], escritosPorResolver: [],
    };
    if (!fila.jwt || !map || !map.modal) return base;

    // La OJV rechaza el detalle cada tanto y lo vuelve a servir unos segundos
    // después: tres intentos con espera creciente.
    const pedirModal = async (jwt) => {
      for (let i = 1; i <= 3; i++) {
        const h = await fetchModalHtml(map.modal, jwt, !!map.modalCaptcha);
        if (h) return h;
        if (i < 3) await delay(i * 1800);
      }
      return null;
    };

    const html = await pedirModal(fila.jwt);
    if (!html) return { ...base, modalFallido: true };
    const det = parsearModalCausa(html);
    if (map.cod !== '3') diagDocs(html, causa.competencia);

    const lista = det.cuadernos || [];
    const actual = lista.find(c => c.selected);
    const cuadernos = [{
      nombre: actual ? actual.nombre : (lista[0] ? lista[0].nombre : 'Principal'),
      ultimaResolucion: det.ultimaResolucion || null,
      escritos: parsearEscritos(html),
      doc: det.docResolucion || null,
    }];
    for (const cu of lista.slice(0, REV_MAX_CUADERNOS)) {
      if (revDetener) break;
      if (cu.selected || (actual && cu.jwt === actual.jwt) || cuadernos.some(c => c.nombre === cu.nombre)) continue;
      const h = await pedirModal(cu.jwt);
      if (!h) { cuadernos.push({ nombre: cu.nombre, ultimaResolucion: null, escritos: [], fallido: true }); continue; }
      const d = parsearModalCausa(h);
      cuadernos.push({ nombre: cu.nombre, ultimaResolucion: d.ultimaResolucion || null, escritos: parsearEscritos(h), doc: d.docResolucion || null });
    }

    // Resolución más reciente con documento, entre todos los cuadernos. Sólo se
    // descarga si el panel lo permite para esta causa (_docPermitido) y si no
    // es la misma que ya se leyó la vez anterior (_docFirma).
    let docPendiente = '';
    if (['1', '2', '3'].includes(map.cod) && causa._docPermitido && !revDetener) {
      const docs = cuadernos.filter(c => c.doc && c.doc.action)
        .map(c => ({ ...c.doc, cuaderno: c.nombre }))
        .sort((a, b) => fechaVal(b.fecha) - fechaVal(a.fecha) || (+b.folio || 0) - (+a.folio || 0));
      const d = docs[0];
      const firma = d ? [d.cuaderno, d.folio, d.fecha].join('|') : '';
      if (d && firma !== (causa._docFirma || '')) {
        const ok = await revBajarDoc(causa.id, d, firma);
        if (ok) docPendiente = firma;
      }
    }

    const conFecha = cuadernos.filter(c => c.ultimaResolucion)
      .map(c => ({ ...c.ultimaResolucion, cuaderno: c.nombre }))
      .sort((a, b) => fechaVal(b.fecha) - fechaVal(a.fecha));
    const escritos = [];
    cuadernos.forEach(c => c.escritos.forEach(e => escritos.push({ ...e, cuaderno: c.nombre })));
    escritos.sort((a, b) => fechaVal(a.fechaIngreso) - fechaVal(b.fechaIngreso));

    return {
      ...base,
      caratulaModal: det.caratula || '',
      estadoProc: det.estadoProc || base.estadoProc,
      ultimaResolucion: conFecha[0] || null,
      resolucionesCuadernos: conFecha,
      cuadernos: cuadernos.map(c => ({ nombre: c.nombre, ultimaResolucion: c.ultimaResolucion, fallido: !!c.fallido })),
      escritosPorResolver: escritos,
      docPendiente,
    };
  }

  // ── Diagnóstico: cómo vienen los documentos fuera de Civil ───────────────
  // Para extender los resúmenes a Penal, Apelaciones y Suprema hace falta ver
  // la columna de documentos de esas fichas (todas piden reCAPTCHA: no se
  // pueden mirar a mano desde fuera). Guarda SÓLO la estructura —encabezados,
  // nombres de archivos .php, nombres de campos y atributos— nunca valores,
  // carátulas ni nombres. Una muestra por competencia, se sobrescribe.
  function diagDocs(html, competencia) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const recortar = v => String(v || '').replace(/[A-Za-z0-9_\-\.]{25,}/g, '…').slice(0, 160);
      const tablas = [];
      for (const tbl of doc.querySelectorAll('table')) {
        const headers = Array.from(tbl.querySelectorAll('th')).map(h => h.textContent.trim().replace(/\s+/g, ' ')).slice(0, 12);
        const filas = Array.from(tbl.querySelectorAll('tr')).slice(1).filter(r => r.cells.length >= 3);
        if (!filas.length) continue;
        const muestras = [];
        for (const r of filas.slice(0, 6)) {
          const cel = Array.from(r.cells).map((c, i) => {
            const els = Array.from(c.querySelectorAll('form, a, button, img, i, span[onclick], input'));
            if (!els.length) return null;
            return { col: i, els: els.slice(0, 6).map(e => ({
              tag: e.tagName.toLowerCase(),
              action: e.getAttribute('action') ? recortar(e.getAttribute('action')) : undefined,
              method: e.getAttribute('method') || undefined,
              href: e.getAttribute('href') ? recortar(e.getAttribute('href')) : undefined,
              onclick: e.getAttribute('onclick') ? recortar(e.getAttribute('onclick')) : undefined,
              name: e.getAttribute('name') || undefined,
              type: e.getAttribute('type') || undefined,
              cls: e.getAttribute('class') || undefined,
              title: e.getAttribute('title') || undefined,
              campos: e.tagName === 'FORM' ? Array.from(e.querySelectorAll('input[name]')).map(i => i.name) : undefined,
            })) };
          }).filter(Boolean);
          if (cel.length) muestras.push({ celdas: r.cells.length, cel });
        }
        tablas.push({ headers, filas: filas.length, muestras });
      }
      const scripts = Array.from(doc.querySelectorAll('script')).map(sc => sc.textContent)
        .join('\n').match(/[\w\/]*documentos[\w\/]*\.php|function\s+\w*(doc|Doc|pdf|Pdf)\w*/g) || [];
      chrome.storage.local.get(['procupro_diag_docs'], r => {
        const todo = r.procupro_diag_docs || {};
        todo[competencia] = { en: new Date().toISOString(), tablas, scripts: [...new Set(scripts)].slice(0, 20) };
        chrome.storage.local.set({ procupro_diag_docs: todo });
      });
    } catch (e) { console.warn('[ProcuPro] diag:', e); }
  }

  // ── Documento de la última resolución ────────────────────────────────────
  // Se baja el PDF con la misma sesión de la OJV y se deja en storage bajo una
  // clave propia por causa (`procupro_doc_<id>`). El panel lo toma, extrae el
  // texto (pdf.js), lo resume si hay modelo local, y borra la clave. No va
  // dentro de `procupro_revision` para no inflar esa clave con PDFs.
  const DOC_PREFIJO = 'procupro_doc_';
  const DOC_MAX_BYTES = 1.5 * 1024 * 1024;
  const DOC_MAX_POR_REVISION = 40;
  // PDFs bajados que el panel todavía no procesó (con el panel cerrado nadie
  // los borra). Sin tope se acumulan revisión tras revisión en storage.
  const DOC_MAX_PENDIENTES = 15;

  async function docsPendientes() {
    try {
      if (typeof chrome.storage.local.getKeys === 'function') {
        const ks = await chrome.storage.local.getKeys();
        return ks.filter(k => k.startsWith(DOC_PREFIJO)).length;
      }
    } catch (_) {}
    return 0;   // sin getKeys (Chrome < 130, app de escritorio) no se puede contar barato
  }

  async function revBajarDoc(causaId, d, firma) {
    if (!ctxOk()) return false;
    if (revEstado) {
      revEstado.docs = revEstado.docs || 0;
      if (revEstado.docs >= DOC_MAX_POR_REVISION) return false;
    }
    if ((await docsPendientes()) >= DOC_MAX_PENDIENTES) return false;
    try {
      const action = '/' + String(d.action).replace(/^\/+/, '');
      if (!/^\/ADIR_871\/[a-z]+\/documentos\/(docuS|docCausaApelaciones|docCausaSuprema)\.php$/i.test(action)) return false;
      const qs = new URLSearchParams(d.params || {}).toString();
      // Civil acepta POST (así se probó); Apelaciones y Suprema son GET.
      const resp = d.method === 'get'
        ? await fetchT(action + '?' + qs, { credentials: 'include' }, 30000)
        : await fetchT(action, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            credentials: 'include',
            body: qs,
          }, 30000);
      if (!resp.ok || !/pdf/i.test(resp.headers.get('content-type') || '')) return false;
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (!buf.length || buf.length > DOC_MAX_BYTES) return false;
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      // Si la escritura falla (cuota llena), no se da por bajada: así la
      // próxima revisión vuelve a intentarlo en vez de saltársela.
      const guardado = await new Promise(res => chrome.storage.local.set({
        [DOC_PREFIJO + causaId]: {
          firma, folio: d.folio, fecha: d.fecha, descripcion: d.descripcion || '',
          cuaderno: d.cuaderno || '', b64: btoa(bin), en: Date.now(),
        },
      }, () => res(!chrome.runtime.lastError)));
      if (!guardado) return false;
      if (revEstado) revEstado.docs++;
      return true;
    } catch (e) {
      console.warn('[ProcuPro] no se pudo bajar la resolución:', e && e.message);
      return false;
    }
  }

  async function revLeer() {
    const r = await new Promise(res => chrome.storage.local.get([REV_KEY], res));
    return r[REV_KEY] || null;
  }
  async function revGuardar() {
    if (!revEstado || !ctxOk()) return;
    const actual = await revLeer();
    if (actual && actual.id !== revEstado.id) return;   // ya se lanzó otra revisión
    revEstado.latido = Date.now();
    await new Promise(res => chrome.storage.local.set({ [REV_KEY]: revEstado }, res));
  }
  function revOwnerVivo(st) {
    if (!st || !st.owner) return false;
    if (st.owner === PL_OWNER) return true;
    return (Date.now() - (st.latido || 0)) < PL_LATIDO_MS;
  }

  async function revCorrer() {
    if (revCorriendo) return;
    revCorriendo = true;
    revDetener = false;
    try {
      const st = revEstado;
      st.resultados = st.resultados || {};
      let bloqueos = 0;   // causas seguidas rechazadas por la OJV
      while (!revDetener && st.idx < st.causas.length) {
        if (enPausaManual()) { revPintar(); await esperarUsuario(() => revDetener); if (revDetener) break; }
        const causa = st.causas[st.idx];
        st.actual = `${causa.caratula || ('Rol ' + causa.rit + '-' + causa['año'])}`;
        revPintar();

        let det = null, error = '';
        for (let intento = 1; intento <= 2; intento++) {
          error = '';
          try { det = await revisarCausa(causa); }
          catch (e) { error = String(e.message || e).split('\n')[0]; }
          if (!error && !(det && det.sesionExpirada)) break;
          if (intento === 2) break;
          if (det && det.sesionExpirada) await busSesionInvitado();
          else await delay(2000);
        }
        if (det && det.sesionExpirada) { det = null; error = 'la OJV cerró la sesión pública'; }
        if (revDetener) break;

        let estado;
        if (error) estado = 'error';
        else if (!det || !det.rol) estado = 'sin-resultado';
        else if (det.modalFallido) { estado = 'error'; error = 'la OJV no entregó el detalle'; }
        else estado = 'ok';
        // `rid` identifica este resultado: el panel lo aplica una sola vez.
        st.resultados[causa.id] = { rid: `${st.id}:${causa.id}`, estado, mensaje: error, det: estado === 'ok' ? det : null, en: Date.now() };
        st.idx++;
        // Si la OJV rechaza varias seguidas, insistir sólo empeora el bloqueo:
        // se detiene y se avisa. No se intenta esquivar el rechazo.
        bloqueos = /rechazó la consulta/.test(error) ? bloqueos + 1 : 0;
        if (bloqueos >= 3) {
          st.estado = 'error';
          st.mensaje = 'La OJV está rechazando las consultas automáticas. Revisión detenida: inténtalo de nuevo en unas horas.';
          st.actual = '';
          await revGuardar(); revPintar();
          banner(st.mensaje, false);
          return;
        }
        await revGuardar(); revPintar();
        await revDormir(REV_PAUSA_MS);
      }
      st.estado = revDetener ? 'stop' : 'listo';
      st.actual = '';
      st.terminado = Date.now();
      await revGuardar(); revPintar();
      if (!revDetener) banner(`Revisión terminada — ${st.causas.length} causa${st.causas.length === 1 ? '' : 's'}. Mira las novedades en el panel.`, true);
    } catch (e) {
      if (revEstado) {
        revEstado.estado = 'error';
        revEstado.mensaje = 'La revisión se interrumpió: ' + (e.message || e);
        await revGuardar().catch(() => {});
        revPintar();
      }
    } finally {
      revCorriendo = false;
    }
  }

  function revPintar() {
    const st = revEstado;
    const activa = st && st.estado === 'run' && st.owner === PL_OWNER;
    if (!activa) { if (revUI) { revUI.remove(); revUI = null; } return; }
    if (!revUI) {
      revUI = document.createElement('div');
      revUI.id = 'procupro-revision';
      Object.assign(revUI.style, {
        position: 'fixed', left: '14px', bottom: busUI ? '96px' : '14px', zIndex: '2147483646',
        background: '#1a5fb4', color: '#fff', borderRadius: '10px',
        padding: '9px 13px', font: '12px/1.45 system-ui, sans-serif',
        boxShadow: '0 4px 24px rgba(0,0,0,.25)', maxWidth: '340px',
      });
      document.body.appendChild(revUI);
    }
    revUI.textContent = '';
    const t = document.createElement('strong');
    t.textContent = `ProcuPro · revisando ${st.idx} de ${st.causas.length}`;
    const l1 = document.createElement('div');
    l1.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    l1.textContent = st.actual || '';
    const l2 = document.createElement('div');
    l2.style.opacity = '.75';
    l2.textContent = enPausaManual()
      ? 'En pausa mientras usas la OJV: sigue sola en unos segundos.'
      : 'No cierres ni recargues esta pestaña.';
    revUI.append(t, l1, l2);
  }

  async function revArrancar() {
    const st = await revLeer();
    if (!st || st.estado !== 'run') return;
    if (st.owner && st.owner !== PL_OWNER && revOwnerVivo(st)) return;
    // Varias pestañas de la OJV: cada una espera un poco al azar, se anota y
    // relee; sólo corre la que sigue figurando como dueña.
    await delay(Math.random() * 400);
    const otra = await revLeer();
    if (!otra || otra.estado !== 'run' || (otra.owner && otra.owner !== PL_OWNER && revOwnerVivo(otra))) return;
    await new Promise(res => chrome.storage.local.set({ [REV_KEY]: { ...otra, owner: PL_OWNER, latido: Date.now() } }, res));
    await delay(500);
    const mia = await revLeer();
    if (!mia || mia.owner !== PL_OWNER) return;
    revEstado = { ...mia, resultados: mia.resultados || {} };
    revCorrer();
  }

  if (EN_OJV_CLASICO) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[REV_ORDEN]) {
        const o = changes[REV_ORDEN].newValue;
        if (o && o.orden === 'stop' && revEstado && o.id === revEstado.id) revParar();
      }
      if (changes[REV_KEY]) {
        const nueva = changes[REV_KEY].newValue;
        if (nueva && nueva.estado === 'run' && !nueva.owner && !revCorriendo) revArrancar();
      }
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', revArrancar);
    else revArrancar();
    cadaTanto(async () => {
      if (revCorriendo) return;
      const st = await revLeer();
      if (st && st.estado === 'run' && !revOwnerVivo(st)) revArrancar();
    }, 5000);
    cadaTanto(() => { if (revCorriendo) revGuardar(); }, 5000);   // latido
  }

})();
