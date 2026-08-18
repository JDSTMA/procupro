// content.js — ProcuPro v6
(function () {

  // Si el contexto de la extensión fue invalidado (ej. recarga en caliente),
  // detener silenciosamente para evitar errores en consola.
  function ctxOk() {
    try { return !!chrome.runtime?.id; } catch(_) { return false; }
  }
  if (!ctxOk()) return;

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

  function getSelects() {
    return Array.from(document.querySelectorAll('select'))
      .filter(s => s.offsetParent !== null && !s.disabled);
  }

  function norm(s) { return s.trim().toLowerCase().replace(/[º°]/g, "º"); }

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
          const corteNorm = corte.trim().toLowerCase();
          const match = cortes.find(c =>
            c.GLS_CORTE?.trim().toLowerCase() === corteNorm ||
            c.GLS_CORTE?.trim().toLowerCase().includes(corteNorm) ||
            corteNorm.includes(c.GLS_CORTE?.trim().toLowerCase())
          );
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
    await delay(1000);

    // 2. Corte
    if (!esSuprema && causa.corte) {
      const sCorte = await waitForSelect(1, 2);
      if (sCorte) { selectOpt(sCorte, causa.corte); await delay(1000); }
    } else { await delay(300); }

    // 3. Tribunal
    const idxTrib = esSuprema ? 1 : 2;
    const sTrib = await waitForSelect(idxTrib, 2);
    if (sTrib && causa.tribunalValue) {
      sTrib.value = causa.tribunalValue; fire(sTrib); await delay(400);
    } else if (sTrib && causa.tribunal) {
      selectOpt(sTrib, causa.tribunal); await delay(400);
    }

    // 4. Tipo búsqueda (Suprema)
    if (esSuprema && causa.tipoBusqueda) {
      const sTipo = document.getElementById('conTipoBus');
      if (sTipo) { selectOpt(sTipo, causa.tipoBusqueda); fire(sTipo); await delay(500); }
    }

    // 5. Año primero — su blur dispara cmbTipos.php en la OJV (carga el libro)
    const iAnio = document.getElementById('conEraCausa');
    if (iAnio) fillInput(iAnio, causa.año);
    await delay(300);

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
    await delay(100);

    // 8. Clic en botón Buscar
    const btnBuscar = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"]'))
      .find(b => /buscar/i.test(b.textContent || b.value));
    if (btnBuscar) {
      await delay(300);
      btnBuscar.click();
      // Esperar resultado y abrir primera lupa
      for (let i = 0; i < 30; i++) {
        await delay(300);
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
      const idxTipo   = col(/tr[aá]mite|tipo|clase|documento/i);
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

    return { caratula, fechaIng, estadoProc, etapa, ultimaResolucion, cuadernos };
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

  async function getCortes() {
    if (_cortesCache) return _cortesCache;
    try {
      const r = await fetchT('/combosJSON/leeCorte.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include', body: 'tipoBusqueda=1',
      });
      _cortesCache = await r.json();
    } catch(e) { _cortesCache = []; }
    return _cortesCache;
  }

  async function getTribs(codComp, codCorte) {
    const key = `${codComp}|${codCorte}`;
    if (_tribsCache[key]) return _tribsCache[key];
    try {
      const r = await fetchT('/combosJSON/leeTrib.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include', body: `codCompetencia=${codComp}&codCorte=${codCorte}&tipoBusqueda=1`,
      });
      const j = await r.json();
      _tribsCache[key] = Array.isArray(j) ? j : [];
    } catch(e) { _tribsCache[key] = []; }
    return _tribsCache[key];
  }

  async function resolverCodigos(causa, codComp) {
    let codCorte = causa.codCorte || '0';
    let codTribunal = causa.tribunalValue || '0';

    if ((!causa.codCorte || codCorte === '0') && causa.corte) {
      const cortes = await getCortes();
      const cn = norm(causa.corte);
      const m = cortes.find(c => norm(c.GLS_CORTE || '') === cn)
             || cortes.find(c => { const g = norm(c.GLS_CORTE || ''); return g.includes(cn) || cn.includes(g); });
      if (m) codCorte = String(m.COD_CORTE);
    }

    if ((!causa.tribunalValue || codTribunal === '0') && causa.tribunal &&
        causa.tribunal !== 'Todos' && codCorte !== '0') {
      const tribs = await getTribs(codComp, codCorte);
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
    let libros = [];
    try {
      const r = await fetchT('/ADIR_871/json/cmbTipos.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: `codCompetencia=2&codCorte=${encodeURIComponent(codCorte)}&codAnho=${encodeURIComponent(anio)}`,
      });
      const html = await r.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      libros = Array.from(doc.querySelectorAll('option')).map(o => ({ value: o.value, text: o.textContent.trim() }));
    } catch(e) {}
    _librosApeCache[key] = libros;
    return libros;
  }

  async function resolverLibroApelaciones(causa, codCorte) {
    if (!causa.libro) return '0'; // Todos
    // Si ya es numérico, usarlo tal cual
    if (/^\d+$/.test(String(causa.libro).trim())) return String(causa.libro).trim();
    const libros = await getLibrosApelaciones(codCorte, String(causa.año));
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
      return (r && r.rol) ? r : null;
    }

    // ── Corte de Apelaciones: flujo con reCAPTCHA + libro numérico ────────────
    if (map.cod === '2') {
      const libroCod = await resolverLibroApelaciones(causa, codigos.codCorte);
      const r = await buscarCausaAPI(causa, libroCod, codigos);
      if (r?.sesionExpirada) return r;
      if (r && r.rol) { r._libro = libroCod; return r; }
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
      const captchaToken = document.getElementById('g-recaptcha-response-rit')?.value || '';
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
      try { detalle = await buscarConDetalle(causa); } catch(e) {}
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

})();
