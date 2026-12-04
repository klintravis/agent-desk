// The helpers both clients share. Desk text goes in with createElement and textContent only, never as markup.
// A classic script: the IIFE keeps every name but `webviewDom` out of the page's one global scope.
(() => {
  const el = (doc, tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  };
  const button = (doc, text, cls, onClick, name) => {
    const b = el(doc, 'button', cls, text);
    b.setAttribute('type', 'button');
    if (name) b.setAttribute('aria-label', name);
    b.addEventListener('click', onClick);
    return b;
  };
  const boot = (mount) => {
    if (typeof acquireVsCodeApi !== 'function') return;
    const view = mount(document.body, acquireVsCodeApi());
    window.addEventListener('message', (e) => view.receive(e.data));
  };
  const api = { el, button, boot };
  if (typeof module === 'object') module.exports = api;
  else globalThis.webviewDom = api;
})();
