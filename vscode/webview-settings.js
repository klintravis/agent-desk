// The Settings tab's client. It draws the `desk settings --json` object with createElement and textContent only, so
// desk text is never markup, and it sends only ready, set, reset, resetTask, sync, check ({type:'check'}: Run check), copyFix ({type:'copyFix', id}: the id of a
// Setup row) and the bare notifyUrl, notifyClear and notifyTest (the host validates each: onSettingsMessage in desk.js). The Setup rows are drawn as given: the CLI and the kit's setupRows decide them.
const dom = typeof module === 'object' ? require('./webview-dom.js') : webviewDom;
const TONE = { personal: 'info', team: 'warn' }; // kit and unset stay muted
const STATE_TONE = { ok: 'ok', warn: 'warn', fail: 'err' }; // skipped and any other word stay muted
const NO_USER = 'AGENT_DESK_SETTINGS is empty: no personal file';
const SHARED = 'Team writes desk.config.json and .claude/settings.json. Both are committed and shared with everyone on the repo.';

const OTHER = 'other';
const TASK_COLS = ['Task', 'Model', 'Effort', 'Source', 'Reset'];
const KEY_COLS = ['Setting', 'Value', 'Source', 'Reset'];

const fact = (v) => (Array.isArray(v) ? v.join(', ') : v && typeof v === 'object' ? Object.entries(v).map(([a, b]) => `${a}: ${b}`).join('; ') : String(v));

const pairs = (v) => (Array.isArray(v) ? v : []).filter((s) => Array.isArray(s));
const changedTask = (t) => [t.model, t.effort].some((k) => k && k.source !== 'kit');
// The held ctl key is a key name (a value control) or a task id (a Reset): either way it names the task whose row keeps focus.
const heldTaskOf = (settings, heldKey) => settings.keys?.[heldKey]?.task ?? heldKey;

// The page's model: [{ id, title, boxes: [{ id, title, all, tasks }], rows: [[key, k]] }], already filtered by changedOnly.
// A task key holds stage, task and dim (the CLI says which task and dimension); any other key is a row.
function groups(settings, { changedOnly, heldKey } = {}) {
  const secs = new Map([...pairs(settings.sections), ['', 'Other']].map(([id, title]) => [id, { id: id || OTHER, title, tasks: new Map(), rows: [] }]));
  for (const [key, k] of Object.entries(settings.keys ?? {})) {
    if (!k || typeof k !== 'object') continue;
    const s = secs.get(k.section) ?? secs.get('');
    if (![k.stage, k.task, k.dim].every((f) => typeof f === 'string')) { s.rows.push([key, k]); continue; }
    if (!s.tasks.has(k.task)) s.tasks.set(k.task, { id: k.task, stage: k.stage, help: k.help });
    s.tasks.get(k.task)[k.dim] = k;
  }
  const heldTask = heldTaskOf(settings, heldKey);
  const isSet = settings.notifyUrl === 'set';
  const titles = new Map([...pairs(settings.stages), [OTHER, 'Other']]);
  const shown = (t) => !changedOnly || changedTask(t) || t.id === heldTask;
  const shownKey = ([key, k]) => !changedOnly || (k.source !== 'kit' && k.source !== 'unset') || key === heldKey;
  return [...secs.values()].map((s) => {
    const byStage = new Map([...titles.keys()].map((id) => [id, []]));
    for (const t of s.tasks.values()) (byStage.get(t.stage) ?? byStage.get(OTHER)).push(t);
    const boxes = [...byStage].map(([id, all]) => ({ id, title: titles.get(id), all, tasks: all.filter(shown) })).filter((g) => g.tasks.length);
    const url = s.id === 'notify' && (!changedOnly || isSet); // the URL entry only where the kit lists the section
    return { id: s.id, title: s.title, boxes, rows: s.rows.filter(shownKey), url };
  }).filter((s) => s.boxes.length || s.rows.length || s.url);
}

function mount(root, api) {
  const doc = root.ownerDocument;
  let settings = null, error = null, busy = false, sync = false;
  let notice = null; // the text of the last notify test, one status line until the next press or error
  let checking = false, copied = null; // Run check posted and no online settings or error since; the id of the last copied Setup row
  const st = { ...api.getState() }; // the one saved state: { scope, open: {stage: bool}, changedOnly }; a key is written only when set
  const save = () => api.setState({ ...st });
  let pending = null; // {key, value} of the write in flight, shown until the next settings or error
  let want = null; // ctl key of the control that sent: focused once the redraw enables it
  const ctl = new Map(); // a stable key per control, so the redraw can focus its new twin

  const el = dom.el.bind(null, doc), button = dom.button.bind(null, doc);
  const hasUser = () => Boolean(settings?.userFile);
  // Personal needs the user file; without it nothing is picked until the owner picks Team.
  const scope = () => (st.scope === 'team' ? 'team' : hasUser() ? 'personal' : null);
  const send = (msg, ctlKey) => {
    error = null; notice = null; busy = true; want = ctlKey;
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
    } else if (a?.text) {
      c = el('input', 'val');
      c.setAttribute('type', 'text');
      c.setAttribute('maxlength', String(a.text));
      c.value = v == null ? '' : String(v);
      c.addEventListener('change', () => { if (!busy) send({ type: 'set', key, value: c.value, team: scope() === 'team' }, `val:${key}`); else draw(); });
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

  const pill = (source, text = source) => el('span', `pill${TONE[source] ? ` t-${TONE[source]}` : ''}`, text);
  const withFloor = (key, k, off) => [control(key, k, off), k.floor != null && el('span', 'floor', k.floor)];
  const resetBtn = (id, lock, onClick) => {
    const b = button('Reset', 'choice', () => { if (!busy) onClick(); }, `Reset ${id}`);
    b.disabled = lock;
    ctl.set(`reset:${id}`, b);
    return b;
  };
  const name = (title, help) => [el('span', 'key', title), help && el('div', 'help', help)];

  function grid(cols, rows) {
    const t = el('table', 'grid'), head = el('tr'), thead = el('thead'), body = el('tbody');
    for (const c of cols) { const th = el('th', '', c); th.setAttribute('scope', 'col'); head.append(th); }
    thead.append(head);
    for (const cells of rows) {
      const tr = el('tr', 'setting');
      cols.forEach((label, i) => {
        const td = el('td');
        td.setAttribute('data-label', label);
        td.append(...[cells[i]].flat().filter(Boolean));
        tr.append(td);
      });
      body.append(tr);
    }
    t.append(thead, body);
    return t;
  }

  function keyRow(key, k, off) {
    if (k.readOnly === true) return [name(key, k.help), el('span', 'state', k.value == null ? 'not set' : fact(k.value)), pill(k.source), null];
    const mine = k.userOnly === true && scope() === 'team', teams = k.teamOnly === true && scope() === 'personal';
    const lock = off || mine || teams; // a personal-only key is never written to the team files, a team-only one never to the personal file
    const reset = resetBtn(key, lock, () => send({ type: 'reset', key, team: scope() === 'team' }, `reset:${key}`));
    return [name(key, k.help), [...withFloor(key, k, lock), (mine || teams) && !off && el('span', 'note', mine ? 'personal only' : 'team only')], pill(k.source), reset];
  }

  // The URL is never held here: the host asks for it in its own box and the page only learns `set` or not.
  function notifyRow(isSet, off) {
    const lock = off || scope() === 'team';
    const act = (label, type, id, locked) => {
      const b = button(label, 'choice', () => { if (!busy) send({ type }, `notify:${id}`); });
      b.disabled = locked;
      ctl.set(`notify:${id}`, b);
      return b;
    };
    const clear = isSet && act('Clear', 'notifyClear', 'clear', lock);
    return [name('notifyUrl', 'Where the desk posts notifications. Stored in your personal file, never shown here.'), [el('span', 'state', isSet ? 'set' : 'not set'), act('Set...', 'notifyUrl', 'set', lock), isSet && act('Send test', 'notifyTest', 'test', busy), lock && !off && el('span', 'note', 'personal only')], null, clear];
  }

  function taskRow(t, off) {
    const { id, model, effort } = t;
    const reset = resetBtn(id, off, () => send({ type: 'resetTask', task: id, team: scope() === 'team' }, `reset:${id}`));
    const same = model?.source === effort?.source;
    const sources = same ? [pill(model.source)] : [model, effort].map((k, i) => k && pill(k.source, `${i ? 'effort' : 'model'}: ${k.source}`));
    return [name(id, t.help), model && withFloor(`${id}.model`, model, off), effort && withFloor(`${id}.effort`, effort, off), sources, reset];
  }

  function scopeBar() {
    const bar = el('div', 'scope');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Where changes are written');
    const now = scope();
    for (const [id, label] of [['personal', 'Personal'], ['team', 'Team']]) {
      const b = button(label, `choice${now === id ? ' primary' : ''}`, () => { st.scope = id; save(); draw(); });
      b.setAttribute('aria-pressed', String(now === id));
      b.disabled = id === 'personal' && !hasUser();
      bar.append(b);
    }
    if (!hasUser()) bar.append(el('span', 'note', NO_USER));
    return bar;
  }

  // One stage's tasks: open when it holds the control focus returns to, else as the saved state says, else when a task is changed.
  function stageBox(g, heldTask, off) {
    const changed = g.all.filter(changedTask).length, n = g.all.length, rec = st.open?.[g.id];
    const d = el('details', 'stage'), sum = el('summary');
    d.open = g.tasks.some((t) => t.id === heldTask) || (typeof rec === 'boolean' ? rec : changed > 0);
    sum.append(el('span', 'name', g.title), el('span', '', ', '), el('span', 'count', `${n} ${n === 1 ? 'task' : 'tasks'}, ${changed} changed`));
    sum.addEventListener('click', () => { st.open = { ...st.open, [g.id]: !d.open }; save(); }); // the click runs before the browser flips `open`
    d.append(sum, grid(TASK_COLS, g.tasks.map((t) => taskRow(t, off))));
    return d;
  }

  // The `health` rows as given, in order. A row's state is a word in a pill, never colour alone; Copy only where the host marked the fix a command.
  function setupGroup(health) {
    const g = el('section', 'setup'), head = el('div', 'setup-head'), list = el('ul', 'setup-rows');
    g.setAttribute('aria-label', 'Setup');
    const run = button(checking ? 'Checking…' : 'Run check', 'choice', () => { if (checking) return; checking = true; want = 'check'; api.postMessage({ type: 'check' }); draw(); });
    run.disabled = checking;
    ctl.set('check', run);
    head.append(el('h2', 'title', 'Setup'), run);
    for (const r of health) {
      if (!r || typeof r !== 'object') continue;
      const li = el('li', 'setup-row');
      li.append(el('span', `pill t-${STATE_TONE[r.state] ?? 'mute'}`, r.state), el('span', 'text', r.text));
      if (r.fix) li.append(el('span', 'fix', `Fix: ${r.fix}`));
      if (r.copy === true && typeof r.id === 'string') {
        const b = button('Copy', 'choice', () => api.postMessage({ type: 'copyFix', id: r.id }), `Copy fix for ${r.id}`);
        ctl.set(`copy:${r.id}`, b);
        li.append(b);
      }
      list.append(li);
    }
    g.append(head, list);
    if (copied) {
      const n = el('div', 'copied', `Copied the fix for ${copied}.`);
      n.setAttribute('role', 'status');
      g.append(n);
    }
    return g;
  }

  function build(page, hold) {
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
    const bar = el('div', 'toolbar');
    const only = button('Changed only', `choice${st.changedOnly ? ' primary' : ''}`, () => { if (st.changedOnly) delete st.changedOnly; else st.changedOnly = true; save(); draw(); });
    only.setAttribute('aria-pressed', String(st.changedOnly === true));
    ctl.set('only', only);
    bar.append(scopeBar(), only);
    page.append(bar);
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
    const heldKey = hold?.replace(/^\w+:/, '');
    const heldTask = heldTaskOf(settings, heldKey);
    const shown = groups(settings, { changedOnly: st.changedOnly === true, heldKey });
    const drawn = shown.map((s) => {
      const d = el('details', 'section');
      d.open = true;
      d.setAttribute('id', `set-${s.id}`);
      d.append(el('summary', '', s.title));
      for (const g of s.boxes) d.append(stageBox(g, heldTask, off));
      const rows = [...(s.url ? [notifyRow(settings.notifyUrl === 'set', off)] : []), ...s.rows.map(([key, k]) => keyRow(key, k, off))];
      if (rows.length) d.append(grid(KEY_COLS, rows));
      if (s.url && notice != null) {
        const n = el('div', 'notice', notice);
        n.setAttribute('role', 'status');
        d.append(n);
      }
      return d;
    });
    if (Array.isArray(settings.health)) page.append(setupGroup(settings.health));
    if (drawn.length) {
      const nav = el('nav');
      nav.setAttribute('aria-label', 'Settings sections');
      for (const s of shown) { const a = el('a', '', s.title); a.setAttribute('href', `#set-${s.id}`); nav.append(a); }
      page.append(nav, ...drawn);
    } else if (st.changedOnly) page.append(el('div', 'empty', 'No changed settings'));
    const facts = el('div', 'facts');
    for (const [label, v] of [['Profile', settings.profile], ['Addons', settings.addons], ['Services', settings.services]]) if (v != null) facts.append(el('div', 'note', `${label}: ${fact(v)}`));
    page.append(facts);
  }

  const page = el('div');
  root.append(page);
  function draw() {
    const was = [...ctl].find(([, e]) => e === doc.activeElement)?.[0];
    const top = doc.scrollingElement?.scrollTop;
    build(page, want ?? was);
    if (doc.scrollingElement) doc.scrollingElement.scrollTop = top;
    const next = ctl.get(want ?? was);
    if (next && !next.disabled) next.focus({ preventScroll: true });
    if (!next || !next.disabled) want = null;
  }

  draw();
  api.postMessage({ type: 'ready' });
  return {
    // From the host: { type: 'settings', settings, sync, online? } (online: true ends a Run check), { type: 'done', did, key?, task?, team?, sync?, text?, id? } or { type: 'error', text }.
    receive(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'settings') { settings = msg.settings && typeof msg.settings === 'object' ? msg.settings : null; sync = msg.sync === true; pending = null; if (msg.online === true) checking = false; copied = null; }
      else if (msg.type === 'done' && msg.did === 'copied') copied = typeof msg.id === 'string' ? msg.id : null; // no write ran: busy and sync stay as they are
      else if (msg.type === 'done') { busy = false; error = null; sync = msg.sync === true; if (typeof msg.text === 'string') notice = msg.text; }
      else if (msg.type === 'error') { busy = false; error = String(msg.text ?? ''); pending = null; notice = null; checking = false; copied = null; }
      else return;
      draw();
    },
  };
}

if (typeof module === 'object') module.exports = { mount, groups };
else dom.boot(mount);
