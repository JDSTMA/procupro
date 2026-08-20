// background.js — service worker mínimo.
//
// Existe por una sola razón: decirle a Chrome que el clic en el icono de la
// barra abra el panel lateral. `setPanelBehavior` no se puede llamar desde el
// panel mismo (sería un círculo: haría falta abrirlo para poder abrirlo), así
// que necesita un contexto de fondo. No hace red, no guarda nada y no escucha
// mensajes: se despierta, fija la preferencia —que Chrome persiste— y muere.

function abrirPanelAlHacerClic() {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => { /* Chrome < 114: sin panel lateral, no hay nada que hacer */ });
}

chrome.runtime.onInstalled.addListener(abrirPanelAlHacerClic);
chrome.runtime.onStartup.addListener(abrirPanelAlHacerClic);
