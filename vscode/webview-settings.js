// The Settings tab's client. It draws the `desk settings --json` object with createElement and textContent only, so
// desk text is never markup, and it sends only ready, set, reset and sync (the host validates each: onSettingsMessage in desk.js).
const SECTIONS = [['tasks', 'Tasks'], ['leads', 'Leads and merge'], ['cache', 'Cache and compaction']];
const TONE = { personal: 'info', team: 'warn' }; // kit and unset stay muted
const NO_USER = 'AGENT_DESK_SETTINGS is empty: no personal file';
const SHARED = 'Team writes desk.config.json and .claude/settings.json. Both are committed and shared with everyone on the repo.';

const sectionOf = (key, k) => (Object.hasOwn(k, 'floor') ? 'tasks' : ['leads', 'mergeWip', 'tokenFilter', 'decidePrompt'].includes(key) ? 'leads' : 'cache');
const fact = (v) => (Array.isArray(v) ? v.join(', ') : v && typeof v === 'object' ? Object.entries(v).map(([a, b]) => `${a}: ${b}`).join('; ') : String(v));

function mount(root, api) {
  const doc = root.ownerDocument;
  let settings = null, picked = api.getState()?.scope, error = null, busy = false, sync = false;
  let pending = null; // {key, value} of the write in flight, shown until the next settings or error
  let want = null; // ctl key of the control that sent: focused once the redraw enables it
  const ctl = new Map(); // a stable key per control, so the redraw can focus its new twin

  const el = (tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  };
  const button = (text, cls, onClick, name) => {
    const b = el('button', cls, text);
    b.setAttribute('type', 'button');
    if (name) b.setAttribute('aria-label', name);
    b.addEventListener('click', onClick);
    return b;
  };
  const hasUser = () => Boolean(settings?.userFile);
  // Personal needs the user file; without it nothing is picked until the owner picks Team.
  const scope = () => (picked === 'team' ? 'team' : hasUser() && picked !== 'team' ? 'personal' : null);
  const send = (msg, ctlKey) => {
    error = null; busy = true; want = ctlKey;
    pending = msg.type === 'set' ? { key: msg.key, value: msg.value } : null;
    api.postMessage(msg);
    draw();
  };

  function control(key, k, off) {
    const v = pending?.key === key ? pending.value : k.value, a = k.allowed;
    let c;
    if (Array.isArray(a)) {
      c = el('select', 'val');
      const at = a.findIndex((x) => x === v);
      if (at < 0) { const o = el('option', '', 'unset'); o.setAttribute('value', ''); c.append(o); }
      a.forEach((x, i) => { const o = el('option', '', x); o.setAttribute('value', String(i)); c.append(o); });
      c.value = at < 0 ? '' : String(at);
      c.addEventListener('change', () => { if (c.value !== '' && !busy) send({ type: 'set', key, value: a[Number(c.value)], team: scope() === 'team' }, `val:${key}`); else draw(); });
    } else {
      c = el('input', 'val');
      c.setAttribute('type', 'number');
      c.setAttribute('min', String(a?.min ?? 0));
      if (a?.max != null) c.setAttribute('max', String(a.max));
      c.value = v == null ? '' : String(v);
      c.addEventListener('change', () => { if (c.value !== '' && !busy) send({ type: 'set', key, value: Number(c.value), team: scope() === 'team' }, `val:${key}`); else draw(); });
    }
    c.setAttribute('aria-label', `${key} value`);
    c.disabled = off;
    ctl.set(`val:${key}`, c);
    return c;
  }

  function table(entries, off) {
    const cols = ['Setting', 'Value', 'Source', 'Floor', 'Reset'];
    const t = el('table', 'grid'), head = el('tr'), body = el('tbody');
    for (const c of cols) { const th = el('th', '', c); th.setAttribute('scope', 'col'); head.append(th); }
    const thead = el('thead');
    thead.append(head);
    t.append(thead, body);
    for (const [key, k] of entries) {
      const lock = off || (k.userOnly === true && scope() === 'team'); // a personal-only key is never written to the team files
      const reset = button('Reset', 'choice', () => { if (!busy) send({ type: 'reset', key, team: scope() === 'team' }, `reset:${key}`); }, `Reset ${key}`);
      reset.disabled = lock;
      ctl.set(`reset:${key}`, reset);
      const tr = el('tr', 'setting');
      const cells = [el('span', 'key', key), control(key, k, lock), el('span', `pill${TONE[k.source] ? ` t-${TONE[k.source]}` : ''}`, k.source), k.floor != null && el('span', 'floor', k.floor), reset];
      cols.forEach((name, i) => {
        const td = el('td');
        td.setAttribute('data-label', name);
        if (cells[i]) td.append(cells[i]);
        if (i === 1 && lock && !off) td.append(el('span', 'note', 'personal only'));
        tr.append(td);
      });
      body.append(tr);
    }
    return t;
  }

  function scopeBar() {
    const bar = el('div', 'scope');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Where changes are written');
    const now = scope();
    for (const [id, label] of [['personal', 'Personal'], ['team', 'Team']]) {
      const b = button(label, `choice${now === id ? ' primary' : ''}`, () => { picked = id; api.setState({ scope: id }); draw(); });
      b.setAttribute('aria-pressed', String(now === id));
      b.disabled = id === 'personal' && !hasUser();
      bar.append(b);
    }
    if (!hasUser()) bar.append(el('span', 'note', NO_USER));
    return bar;
  }

  function build(page) {
    ctl.clear();
    page.textContent = '';
    if (error) {
      const e = el('div', 'error', error);
      e.setAttribute('role', 'alert');
      page.append(e);
    }
    if (!settings) {
      if (!error) page.append(el('div', 'empty', 'Loading settings…'));
      return;
    }
    page.append(scopeBar());
    if (scope() === 'team') page.append(el('div', 'warning t-warn', SHARED));
    if (sync) {
      const b = button('Run desk sync', 'choice primary', () => { if (!busy) send({ type: 'sync' }, 'sync'); });
      b.disabled = busy;
      ctl.set('sync', b);
      page.append(b);
    }
    const warnings = Array.isArray(settings.warnings) ? settings.warnings : [];
    if (warnings.length) {
      const ul = el('ul', 'warnings');
      for (const w of warnings) ul.append(el('li', 'warning t-warn', w));
      page.append(ul);
    }
    const off = busy || scope() === null;
    const groups = { tasks: [], leads: [], cache: [] };
    for (const [key, k] of Object.entries(settings.keys ?? {})) if (k && typeof k === 'object') groups[sectionOf(key, k)].push([key, k]);
    for (const [id, title] of SECTIONS) {
      if (!groups[id].length) continue;
      const d = el('details', 'section');
      d.open = true;
      d.append(el('summary', '', title), table(groups[id], off));
      page.append(d);
    }
    const facts = el('div', 'facts');
    for (const [label, v] of [['Profile', settings.profile], ['Addons', settings.addons], ['Roles', settings.roles]]) if (v != null) facts.append(el('div', 'note', `${label}: ${fact(v)}`));
    page.append(facts);
  }

  const page = el('div');
  root.append(page);
  function draw() {
    const was = [...ctl].find(([, e]) => e === doc.activeElement)?.[0];
    const top = doc.scrollingElement?.scrollTop;
    build(page);
    if (doc.scrollingElement) doc.scrollingElement.scrollTop = top;
    const next = ctl.get(want ?? was);
    if (next && !next.disabled) next.focus({ preventScroll: true });
    if (!next || !next.disabled) want = null;
  }

  draw();
  api.postMessage({ type: 'ready' });
  return {
    // From the host: { type: 'settings', settings, sync }, { type: 'done', did, key?, team?, sync? } or { type: 'error', text }.
    receive(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'settings') { settings = msg.settings && typeof msg.settings === 'object' ? msg.settings : null; sync = msg.sync === true; pending = null; }
      else if (msg.type === 'done') { busy = false; error = null; sync = msg.sync === true; }
      else if (msg.type === 'error') { busy = false; error = String(msg.text ?? ''); pending = null; }
      else return;
      draw();
    },
  };
}

if (typeof module === 'object') module.exports = { mount };
else if (typeof acquireVsCodeApi === 'function') {
  const view = mount(document.body, acquireVsCodeApi());
  window.addEventListener('message', (e) => view.receive(e.data));
}
