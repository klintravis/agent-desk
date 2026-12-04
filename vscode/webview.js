// The Desk view's client. It draws the host's view model (viewModel in viewmodel.mjs) with createElement and
// textContent only, so desk text is never markup, and it sends only refresh, agentsOpen, decide, openPr and copySlug.
const dom = typeof module === 'object' ? require('./webview-dom.js') : webviewDom;
const TONES = ['err', 'warn', 'ok', 'info', 'mute'];
const DEFAULT_OPEN = ['decisions', 'branches', 'checks'];
const GLYPH = { err: '✕', warn: '▲', ok: '✓', info: '●', mute: '○' }; // a chip never leans on colour alone

function mount(root, api) {
  const doc = root.ownerDocument;
  let open = api.getState()?.open, model = null, error = null, stale = null, busy = false, agents; // agents: the host's last graph, undefined before the first, null when unavailable
  let fold = api.getState()?.fold; // "session:node" keys whose finished children show; kept beside open, since the view is not retained while hidden
  if (!Array.isArray(open)) open = DEFAULT_OPEN;
  else if (!api.getState().v) open = [...open, 'checks']; // v: 1 marks state saved since Checks existed; older state never chose its fold
  if (!Array.isArray(fold)) fold = [];
  const save = () => api.setState({ open, fold, v: 1 });
  let sentAgents; // the Agents bit the host last heard: it needs the changes only
  const sendAgents = () => {
    if (open.includes('agents') !== sentAgents) api.postMessage({ type: 'agentsOpen', open: sentAgents = open.includes('agents') });
  };
  // Each status redraws: half-typed rulings, the boxes opened by Other… and the focused control survive it. Kept in memory only, not in setState (a ruling may hold a secret).
  // keyed: a stable key per control (the second of a kind gets #1 and so on), so the redraw can focus its new twin.
  // unchecked: per preview decision, the row ids the owner unchecked (every row starts checked).
  const drafts = new Map(), asking = new Set(), keyed = new Map(), unchecked = new Map();
  const track = (e, base) => {
    let key = base;
    for (let n = 1; keyed.has(key); n++) key = `${base}#${n}`;
    keyed.set(key, e);
    return e;
  };

  const el = dom.el.bind(null, doc);
  const tone = (t) => (TONES.includes(t) ? ` t-${t}` : '');
  const pill = (p) => el('span', `pill${tone(p?.tone)}`, p?.text ?? '');
  const button = (text, cls, onClick, key, name) => track(dom.button(doc, text, cls, onClick, name), key);
  const decide = (id, ruling, rows) => {
    busy = true;
    api.postMessage(rows ? { type: 'decide', id, rows } : { type: 'decide', id, ruling });
    draw();
  };

  function stateNext(box, r) {
    if (r.state) box.append(el('div', 'note', `state: ${r.state}`));
    if (r.next) box.append(el('div', 'note', `next: ${r.next}`));
  }

  function decisionRow(r) {
    const box = el('div', 'row decision');
    box.append(el('div', 'title', `${r.id ?? ''} ${r.title ?? ''}`));
    if (r.context) box.append(el('div', 'context', r.context));
    const rows = rowsOf(r.preview);
    const off = unchecked.get(r.id) ?? new Set();
    const chosen = rows.filter((p) => !off.has(p.id)).map((p) => p.id);
    const opts = rowsOf(r.options);
    if (rows.length && opts.length) {
      const group = el('div', 'checklist');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `Rows for ${r.id}`);
      for (const p of rows) {
        const line = el('label', 'option');
        const cb = track(el('input'), `row:${r.id}:${p.id}`);
        cb.setAttribute('type', 'checkbox');
        cb.checked = !off.has(p.id);
        cb.disabled = busy;
        cb.addEventListener('change', () => {
          const next = new Set(unchecked.get(r.id));
          if (cb.checked) next.delete(p.id); else next.add(p.id);
          unchecked.set(r.id, next);
          draw(`row:${r.id}:${p.id}`);
        });
        line.append(cb, el('span', 'why', `${p.id} · ${p.line ?? ''}`));
        group.append(line);
      }
      box.append(group);
      const line = el('div', 'option');
      const b = button(`Confirm (${chosen.length} of ${rows.length})`, 'choice primary', () => { if (chosen.length && !busy) decide(r.id, undefined, chosen); }, `option:${r.id}:confirm`, `Confirm ${chosen.length} of ${rows.length} rows for ${r.id}`);
      b.disabled = busy || !chosen.length;
      line.append(b);
      if (opts[0].why) line.append(el('span', 'why', opts[0].why));
      box.append(line);
    }
    for (const o of rows.length ? opts.slice(1) : opts) {
      const line = el('div', 'option');
      const b = button(o.recommended ? `${o.label} ★` : o.label, o.recommended ? 'choice primary' : 'choice', () => decide(r.id, o.label), `option:${r.id}:${o.label}`, `${o.label},${o.recommended ? ' recommended,' : ''} ruling for ${r.id}`);
      b.disabled = busy;
      line.append(b);
      if (o.why) line.append(el('span', 'why', o.why));
      box.append(line);
    }
    const other = button('Other…', 'choice', () => { asking.add(r.id); draw(`input:${r.id}`); }, `other:${r.id}`, `Other ruling for ${r.id}`);
    other.disabled = busy;
    box.append(other);
    if (!asking.has(r.id)) return box;
    const line = el('div', 'other');
    const input = track(el('input', 'free'), `input:${r.id}`);
    input.setAttribute('type', 'text');
    input.setAttribute('maxlength', '2000'); // the host refuses more (MAX.ruling in desk.js)
    input.setAttribute('placeholder', 'Your ruling');
    input.setAttribute('aria-label', `Ruling for ${r.id ?? ''}`);
    input.disabled = busy;
    input.value = drafts.get(r.id) ?? '';
    input.addEventListener('input', () => drafts.set(r.id, input.value));
    const send = () => { if (input.value.trim() && !busy) decide(r.id, input.value); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    const rec = button('Record', 'record', send, `record:${r.id}`, `Record ruling for ${r.id}`);
    rec.disabled = busy;
    line.append(input, rec);
    box.append(line);
    return box;
  }

  function branchRow(r) {
    const box = el('div', 'row');
    const head = el('div', 'head');
    head.append(el('span', `dot${tone(r.tone)}`, '●'), el('span', `slug${tone(r.tone)}`, r.slug ?? ''));
    if (r.todo) head.append(el('span', 'tail', r.todo));
    for (const p of r.pills ?? []) if (p) head.append(pill(p));
    if (r.who) head.append(el('span', 'who', r.who));
    if (r.head) head.append(el('span', 'tail', r.head));
    box.append(head);
    for (const t of r.todos ?? []) {
      if (!t) continue;
      const sub = el('div', 'todo');
      sub.append(el('div', 'title', `${t.id ?? ''} ${t.about ?? ''}`));
      stateNext(sub, t);
      box.append(sub);
    }
    const actions = el('div', 'actions');
    if (r.openPr) actions.append(button('Open PR', 'open', () => api.postMessage({ type: 'openPr', slug: r.openPr }), `openPr:${r.openPr}`, `Open PR for ${r.openPr}`));
    actions.append(button('Copy', 'copy', () => api.postMessage({ type: 'copySlug', slug: r.slug }), `copy:${r.slug}`, `Copy slug ${r.slug}`));
    box.append(actions);
    return box;
  }

  const rowsOf = (list) => (Array.isArray(list) ? list.filter(Boolean) : []);
  const none = (text = 'none') => el('div', 'empty', text);
  const more = (n) => (n > 0 ? el('div', 'note', `+${n} more`) : null);

  function branches() {
    const box = el('div', 'branches');
    let n = 0;
    for (const { title, rows: list } of rowsOf(model.branches)) {
      const rows = rowsOf(list);
      n += rows.length;
      if (!rows.length) continue;
      box.append(el('div', 'group', `${title} ${rows.length}`));
      for (const r of rows) box.append(branchRow(r));
    }
    if (!n) box.append(none());
    return [n, box];
  }

  function teammates() {
    const tm = model.teammates;
    const box = el('div', 'teammates');
    const rows = rowsOf(tm.rows);
    for (const t of rows) box.append(el('div', `note${tone(t.tone)}`, t.text));
    const m = more(tm.more);
    if (m) box.append(m);
    if (!rows.length) box.append(none());
    return [rows.length + (tm.more || 0), box];
  }

  // A table with real semantics: one header row, then rows of one cell per column. Each cell carries its column name in
  // data-label, which the narrow layout shows (webview.css). A cell is a string or an array of elements.
  function grid(cols) {
    const table = el('table', 'grid'), thead = el('thead'), head = el('tr'), body = el('tbody');
    for (const c of cols) {
      const th = el('th', '', c);
      th.setAttribute('scope', 'col');
      head.append(th);
    }
    thead.append(head);
    table.append(thead, body);
    const cell = (tr, i, c) => {
      const td = el('td');
      td.setAttribute('data-label', cols[i]);
      if (typeof c === 'string') td.textContent = c; else td.append(...c);
      tr.append(td);
    };
    return {
      table,
      row(cells, cls) {
        const tr = el('tr', cls);
        cells.forEach((c, i) => cell(tr, i, c));
        body.append(tr);
      },
      // A group header or a "+N more" line spanning every column.
      span(text, cls) {
        const tr = el('tr', cls), c = el(cls === 'group' ? 'th' : 'td', '', text);
        if (cls === 'group') c.setAttribute('scope', 'rowgroup');
        c.setAttribute('colspan', String(cols.length));
        tr.append(c);
        body.append(tr);
      },
    };
  }

  function sessions() {
    const box = el('div', 'sessions');
    if (model.sessions == null) {
      box.append(none('unavailable'));
      return [null, box];
    }
    const rows = rowsOf(model.sessions.rows);
    if (rows.length) {
      const g = grid(['Session', 'Agents']);
      for (const s of rows) g.row([[el('span', '', s.title ?? s.id ?? ''), ...(s.state ? [pill({ tone: s.tone, text: s.state })] : [])], `${s.agents ?? 0}`], tone(s.tone));
      box.append(g.table);
    } else box.append(none());
    const m = more(model.sessions?.more);
    if (m) box.append(m);
    return [rows.length + (model.sessions?.more || 0), box];
  }

  const short = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));

  // Depth-first rows; the depth indents the row (a class on the tr, since the CSP forbids inline styles; capped at 4).
  // A finished node with nothing running below it hides unless its parent's toggle (fold, keyed session:id) is on.
  function agentRows(g, n, depth, session) {
    const kind = n.model ? `${n.model}${n.effort ? `/${n.effort}` : ''}` : '';
    const first = [el('span', 'title', [n.type, kind].filter(Boolean).join(' · '))];
    if (n.about) first.push(el('div', 'note', n.about));
    const kids = rowsOf(n.children), node = `${session}:${n.id}`, on = fold.includes(node);
    const hidden = kids.filter((k) => !running(k)).length;
    if (hidden) {
      const b = button(on ? 'hide finished' : `+${hidden} finished`, 'fold', () => {
        fold = on ? fold.filter((x) => x !== node) : [...fold, node];
        save();
        drawAgents(`fold:${node}`);
      }, `fold:${node}`);
      b.setAttribute('aria-expanded', String(on));
      b.setAttribute('data-node', node);
      first.push(b);
    }
    const t = n.tokens ?? {};
    g.row([first, n.state ? [pill({ tone: n.state === 'running' ? 'info' : 'mute', text: n.state })] : '', short(t.fresh), short(t.cached), short(t.out)], `agent depth-${Math.min(depth, 4)}`);
    for (const k of kids) if (on || running(k)) agentRows(g, k, depth + 1, session);
  }
  const running = (n) => (n.state === 'running' ? 1 : 0) + rowsOf(n.children).reduce((a, k) => a + running(k), 0);

  function agentsSection() {
    const box = el('div', 'agents');
    if (agents === undefined) {
      box.append(none('loading…'));
      return [null, box];
    }
    if (agents === null) {
      box.append(none('unavailable'));
      return [null, box];
    }
    const list = rowsOf(agents).filter((s) => s.root);
    let n = 0;
    if (list.length) {
      const g = grid(['Agent', 'State', 'Fresh', 'Cached', 'Out']);
      for (const s of list) {
        n += running(s.root);
        g.span(s.title || s.session || '', 'group');
        agentRows(g, s.root, 0, s.session);
      }
      box.append(g.table);
    } else box.append(none());
    return [n, box];
  }

  function todos() {
    const groups = rowsOf(model.todoGroups);
    const box = el('div', 'todos');
    if (groups.length) {
      const g = grid(['Todo', 'Title', 'Who']);
      for (const grp of groups) {
        g.span(grp.area ?? '', 'group');
        for (const t of rowsOf(grp.rows)) {
          const title = el('div', 'title', t.about ?? '');
          stateNext(title, t);
          g.row([t.id ?? '', [title], t.label ?? '']);
        }
        if (grp.more > 0) g.span(`+${grp.more} more`, 'note');
      }
      box.append(g.table);
    } else box.append(none('No open todos'));
    return [model.todoCount ?? '?', box];
  }

  function meters() {
    const m = model.meters ?? {};
    const box = el('div', 'meters');
    if (m.counts) {
      const g = grid(['Fresh', 'Cached', 'Out', 'Calls']);
      g.row([short(m.counts.fresh), short(m.counts.cached), short(m.counts.out), String(m.counts.calls)]);
      box.append(g.table);
    } else if (m.tokens) box.append(el('div', 'note', m.tokens));
    if (m.overlaps === null) box.append(el('div', 'note', 'Overlaps: unavailable'));
    else for (const o of rowsOf(m.overlaps)) box.append(el('div', 'note', `${o.file} · ${o.n} branches`));
    for (const l of rowsOf(m.roots)) box.append(el('div', 'note', l));
    return [null, box];
  }

  // Shown only while a slot is held; open at first, and a collapse is kept like any section's.
  function checks() {
    const box = el('div', 'checks');
    for (const c of rowsOf(model.meters?.checks?.progress)) {
      const row = el('div', 'row');
      row.append(el('div', 'slug', c.label));
      for (const t of [c.step, c.tests]) if (t) row.append(el('div', 'note', t));
      if (c.bar) {
        const p = el('progress');
        p.setAttribute('max', c.bar.max);
        p.setAttribute('value', c.bar.value);
        p.setAttribute('aria-label', c.bar.text);
        p.setAttribute('title', c.bar.text);
        row.append(p);
      }
      if (c.firstFail) row.append(el('div', 'first-fail', `first failure: ${c.firstFail}`));
      box.append(row);
    }
    return [null, box];
  }

  function decisions() {
    const rows = rowsOf(model.decisions);
    const box = el('div', 'decisions');
    for (const r of rows) box.append(decisionRow(r));
    if (!rows.length) box.append(none('No decisions waiting'));
    return [rows.length, box];
  }

  function section(id, title, make) {
    const [n, body] = make();
    const d = el('details', 'section');
    d.open = open.includes(id);
    d.append(track(el('summary', '', n == null ? title : `${title} ${n}`), `section:${id}`), body);
    d.addEventListener('toggle', () => {
      open = ORDER.filter((x) => (x === id ? d.open : open.includes(x)));
      save();
      sendAgents();
    });
    return d;
  }
  const ORDER = ['decisions', 'branches', 'checks', 'teammates', 'sessions', 'agents', 'todos', 'tokens'];

  // The attention line is one live region that stays in the page and changes in place, so a screen reader hears it change.
  const top = el('div'), live = el('div', 'attention'), rest = el('div');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  root.append(top, live, rest);
  let liveKey = null;

  function build() {
    top.textContent = '';
    rest.textContent = '';
    if (stale) { const m = el('div', 'stale', 'stale'); m.setAttribute('title', stale); top.append(m); }
    if (error) {
      const e = el('div', 'error');
      e.setAttribute('role', 'alert');
      e.append(el('span', '', error), button('Dismiss', 'dismiss', () => { error = null; draw(); }, 'dismiss'));
      top.append(e);
    }
    if (busy) top.append(el('div', 'busy'));
    if (!model) {
      live.textContent = '';
      liveKey = null;
      if (!error) top.append(el('div', 'empty', 'Loading desk status…'));
      return;
    }
    const trunk = el('div', 'trunk');
    for (const t of rowsOf(model.trunk)) {
      const line = el('div', 'line');
      line.append(el('span', 'slug', [t.id, t.branch, t.sha && `@${t.sha}`].filter(Boolean).join(' ')));
      if (t.ci) line.append(pill({ tone: t.ci.tone, text: `CI ${t.ci.word}` }));
      trunk.append(line);
    }
    if (model.kit) {
      const line = el('div', 'line');
      line.append(el('span', 'who', model.kit));
      trunk.append(line);
    }
    top.append(trunk);
    for (const w of model.warnings ?? []) top.append(el('div', 'warning t-warn', w));
    const items = rowsOf(model.attention?.items);
    // Rebuilt only when the words change, so a screen reader does not re-announce an unchanged line.
    const key = items.map((i) => `${i.tone}:${i.label}`).join('|');
    if (key !== liveKey) {
      liveKey = key;
      live.textContent = '';
      live.className = model.attention?.clear ? 'attention t-ok' : 'attention';
      if (items.length) {
        live.append(el('span', 'label', 'Needs you'));
        for (const i of items) live.append(pill({ tone: i.tone, text: `${GLYPH[i.tone] ?? ''} ${i.label}`.trim() }));
      } else live.append(el('span', 'label', 'All clear'));
    }
    fillAgents();
    rest.append(
      section('decisions', 'Decisions', decisions),
      section('branches', 'Branches', branches),
      ...(rowsOf(model.meters?.checks?.progress).length ? [section('checks', 'Checks', checks)] : []),
      ...(model.teammates ? [section('teammates', 'Teammate PRs', teammates)] : []),
      section('sessions', 'Sessions', sessions),
      agentsSlot,
      section('todos', 'Todos', todos),
      section('tokens', 'Tokens', meters),
    );
    if (model.asOf) rest.append(el('div', 'asof', model.asOf));
  }

  // The Agents section changes about every 2 s while an agent works: it alone is rebuilt, so the rest of the page keeps its state.
  const agentsSlot = el('div');
  const agentKey = (k) => k === 'section:agents' || k.startsWith('fold:');
  function fillAgents() {
    for (const k of keyed.keys()) if (agentKey(k)) keyed.delete(k);
    agentsSlot.textContent = '';
    agentsSlot.append(section('agents', 'Agents', agentsSection));
  }
  function drawAgents(want) {
    const was = [...keyed].find(([k, e]) => agentKey(k) && e === doc.activeElement)?.[0];
    fillAgents();
    keyed.get(want ?? was)?.focus();
  }

  function draw(want) {
    const was = [...keyed].find(([, e]) => e === doc.activeElement);
    const { selectionStart: from, selectionEnd: to } = was?.[1] ?? {};
    // build() empties the page, which clamps the document scroll to the top; put it back.
    const page = doc.scrollingElement, top0 = page?.scrollTop;
    keyed.clear();
    build();
    if (page) page.scrollTop = top0;
    const now = keyed.get(want ?? was?.[0]);
    if (!now) return;
    now.focus({ preventScroll: !want }); // a requested target scrolls into view; a refresh keeps the scroll
    if (!want && from != null) now.setSelectionRange(from, to);
  }

  draw();
  sendAgents();
  api.postMessage({ type: 'refresh' });
  return {
    // From the host: { type: 'status', model }, { type: 'agents', sessions }, { type: 'error', text } or { type: 'section', id }.
    receive(msg) {
      if (!msg || typeof msg !== 'object') return;
      let want;
      if (msg.type === 'status') { model = msg.model && typeof msg.model === 'object' ? msg.model : null; error = stale = null; busy = false; if (!model) agents = undefined; }
      else if (msg.type === 'agents') {
        agents = Array.isArray(msg.sessions) ? msg.sessions : null;
        if (model) return drawAgents();
      }
      else if (msg.type === 'error') { const t = String(msg.text ?? ''); if (msg.stale && model) { stale = t; error = null; } else { error = t; stale = null; } busy = false; }
      else if (msg.type === 'section' && ORDER.includes(msg.id)) { open = ORDER.filter((x) => x === msg.id || open.includes(x)); save(); sendAgents(); want = `section:${msg.id}`; }
      else return;
      draw(want);
    },
  };
}

if (typeof module === 'object') module.exports = { mount };
else dom.boot(mount);
