// inject.js — ProcuPro
// Corre en el MUNDO PRINCIPAL de la página (no en el mundo aislado del content
// script), porque ahí vive `grecaptcha`. El content script no puede llamar a
// grecaptcha directamente, así que le pide a este puente que genere el token.
(function () {
  'use strict';

  const FALLBACK_SITE = '6LelLWkUAAAAANPDMkBxllo_QJe5RQVpg6V2pIDt';

  // Lee la site key de reCAPTCHA dinámicamente (más estable que hardcodearla);
  // cae al valor conocido si no la encuentra.
  function getSiteKey() {
    try {
      for (const s of document.scripts) {
        const m = s.src && s.src.match(/[?&]render=([\w-]{30,})/);
        if (m) return m[1];
      }
      const el = document.querySelector('[data-sitekey]');
      if (el && el.getAttribute('data-sitekey')) return el.getAttribute('data-sitekey');
    } catch (_) {}
    return FALLBACK_SITE;
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== 'procupro-cs' || d.type !== 'GET_CAPTCHA') return;

    const reply = (token) => window.postMessage(
      { source: 'procupro-page', type: 'CAPTCHA_TOKEN', id: d.id, token: token || '' }, '*'
    );

    const ejecutar = function () {
      try {
        grecaptcha.ready(function () {
          grecaptcha.execute(getSiteKey(), { action: d.action || 'validate_captcha_rit' })
            .then(reply)
            .catch(function () { reply(''); });
        });
      } catch (_) { reply(''); }
    };

    // Basta con `ready`: mientras la librería termina de bajar, `grecaptcha`
    // sólo trae `ready`, que encola la llamada; `execute` aparece después.
    if (typeof grecaptcha !== 'undefined' && typeof grecaptcha.ready === 'function') { ejecutar(); return; }
    // Hay páginas de la OJV que no cargan reCAPTCHA (la home, por ejemplo). Se
    // carga la misma librería con la clave pública del sitio, como lo haría el
    // formulario de consulta. Si tampoco así está disponible, token vacío.
    cargarRecaptcha(function (ok) { if (ok) ejecutar(); else reply(''); });
  });

  let _cargando = null;
  function cargarRecaptcha(cb) {
    if (!_cargando) {
      _cargando = new Promise(function (resolve) {
        const s = document.createElement('script');
        s.src = 'https://www.google.com/recaptcha/api.js?render=' + getSiteKey();
        // Al cargar api.js sólo existe grecaptcha.ready (el resto llega en un
        // segundo script). Exigir `execute` aquí daba token vacío siempre.
        s.onload = function () { resolve(typeof grecaptcha !== 'undefined' && typeof grecaptcha.ready === 'function'); };
        s.onerror = function () { _cargando = null; resolve(false); };
        (document.head || document.documentElement).appendChild(s);
      });
    }
    _cargando.then(cb);
  }

  // Avisar al content script que el puente quedó listo
  window.postMessage({ source: 'procupro-page', type: 'BRIDGE_READY' }, '*');
})();
