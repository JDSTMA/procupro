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

    try {
      if (typeof grecaptcha === 'undefined' || !grecaptcha.execute) { reply(''); return; }
      grecaptcha.ready(function () {
        grecaptcha.execute(getSiteKey(), { action: d.action || 'validate_captcha_rit' })
          .then(reply)
          .catch(function () { reply(''); });
      });
    } catch (_) { reply(''); }
  });

  // Avisar al content script que el puente quedó listo
  window.postMessage({ source: 'procupro-page', type: 'BRIDGE_READY' }, '*');
})();
