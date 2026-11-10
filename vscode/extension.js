// VS Code glue over desk.js and register.mjs: the Desk webview view, its refresh and its messages, harness registration.
const vscode = require('vscode');
const { singleFlight, BUNDLED, findDesk, run, parseStatus, page, nonce, onMessage } = require('./desk');
const { activateSettings } = require('./extension-settings');
const { version } = require('./package.json');

// An ES module: the extension host's CommonJS cannot require() it, so it loads here and refresh awaits it.
let viewModel;
const loaded = import('./viewmodel.mjs').then((m) => { viewModel = m.viewModel; });
loaded.catch(() => {}); // no unhandled rejection at load; refresh awaits `loaded` and reports the error

let agentGraph;
const graphLoaded = import('./agentgraph.mjs').then((m) => { agentGraph = m.agentGraph; });
graphLoaded.catch(() => {}); // refreshAgents awaits graphLoaded and reports the error as unavailable

const registerLoaded = import('./register.mjs');
registerLoaded.catch(() => {}); // register awaits it and shows the error

const EVERY = 60e3;
const SETTLE = 300; // a todo or ruling writes several files at once
const AGENT_THROTTLE = 2000; // a running agent writes its transcript every second or so

function activate(context) {
  // `latest` keeps the desk its status came from: a card's ruling must not land on the desk of a later folder change.
  let desk = null, latest = null, failure = null, watcher = null, settling, lastPlain = 0;
  let view = null, held = [], sectionOnLoad = null;
  let panel = null, panelHeld = []; // the editor tab: the same page, the same posts, one at most
  let agentWatchers = [], watchedDirs = '', agentTimer;
  const post = (msg) => { for (const t of [view, panel]) void t?.webview.postMessage(msg); };
  const anyVisible = () => !!(view?.visible || panel?.visible);
  // The item shows before the view is ever opened (a webview view's badge cannot); it is hidden until a status of a desk arrives.
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  bar.command = 'agentDesk.desk.focus';
  const badge = () => {
    const d = latest?.status.decisions.length ?? 0;
    const red = latest?.model.attention.items.filter((i) => i.tone === 'err').reduce((n, i) => n + i.count, 0) ?? 0;
    const n = d + red;
    if (view) view.badge = n ? { value: n, tooltip: `${d} owner decision(s) waiting, ${red} red` } : undefined;
    const parts = [d && `◆ ${d}`, red && `✕ ${red}`].filter(Boolean);
    const words = [d && `${d} owner decision${d === 1 ? '' : 's'} waiting`, red && `${red} red item${red === 1 ? '' : 's'}`].filter(Boolean);
    bar.text = parts.join(' · ') || 'Desk ✓';
    bar.accessibilityInformation = { label: words.join(', ') || 'Agent Desk: nothing waiting', role: 'button' };
    bar.tooltip = `Agent Desk: ${d} owner decision(s) waiting, ${red} red item(s)`;
    if (latest) bar.show(); else bar.hide();
  };
  // With a status drawn the failure is only stale news; without one it is the error.
  const postFailure = () => post({ type: 'error', text: failure, ...(latest && { stale: true }) });
  function show() {
    badge();
    if (latest) post({ type: 'status', model: latest.model });
    if (failure) postFailure();
  }

  // cached: for a local change, gh's last answers do. calls queued during a run merge with &&: one plain request makes the rerun plain.
  const refresh = singleFlight(async (cached = false) => {
    if (!desk) return;
    const home = desk;
    if (!cached) lastPlain = Date.now();
    try {
      const status = parseStatus(await vscode.window.withProgress({ location: { viewId: 'agentDesk.desk' } }, () => run(home, ['status', ...(cached ? ['--cached'] : []), '--json'])));
      if (!viewModel) await loaded; // only the first status waits; later ones stay as quick as a plain call
      if (home === desk) { latest = { desk: home, status, model: viewModel(status) }; failure = null; show(); void refreshAgents(); }
    } catch (e) {
      if (home === desk) { failure = e.message; postFailure(); } // the view keeps its last cards under it
    }
  }, (a, b) => a && b);

  // The agent graph: one `desk tokens 1 --json` run, visible view only, one at a time (a request meanwhile makes one more run).
  const refreshAgents = singleFlight(async () => {
    if (!desk || !anyVisible()) return;
    const home = desk;
    try {
      await graphLoaded;
      const rows = JSON.parse(await run(home, ['tokens', '1', '--json']));
      const sessions = agentGraph(rows);
      if (home !== desk) return;
      post({ type: 'agents', sessions });
      const shown = new Set(sessions.map((s) => s.session));
      watchAgents(rows.filter((r) => r.agent === 'main' && shown.has(r.session) && r.subagentsDir).map((r) => r.subagentsDir));
    } catch {
      if (home === desk) post({ type: 'agents', sessions: null });
    }
  });

  function watchAgents(dirs) {
    const key = dirs.join('\n');
    if (key === watchedDirs) return;
    stopAgents();
    watchedDirs = key;
    const onFile = () => { agentTimer ??= setTimeout(() => { agentTimer = undefined; void refreshAgents(); }, AGENT_THROTTLE); };
    agentWatchers = dirs.map((dir) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '*.{meta.json,jsonl}'));
      w.onDidChange(onFile);
      w.onDidCreate(onFile);
      w.onDidDelete(onFile);
      return w;
    });
  }

  function stopAgents() {
    clearTimeout(agentTimer);
    agentTimer = undefined;
    for (const w of agentWatchers) w.dispose();
    agentWatchers = [];
    watchedDirs = '';
  }

  function settled() {
    clearTimeout(settling);
    settling = setTimeout(() => void refresh(true), SETTLE);
  }

  function watchDesk() {
    watcher?.dispose();
    watcher = desk && vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(desk, '{todo,board,decisions}.jsonl'));
    if (!watcher) return;
    watcher.onDidChange(settled);
    watcher.onDidCreate(settled);
    watcher.onDidDelete(settled);
  }

  // onMessage is the trust boundary; this only answers. The view locks its buttons during a decide until it hears back.
  async function receive(msg) {
    try {
      const r = await onMessage(msg, { status: latest?.status, desk: latest?.desk, openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url)), clipboard: (text) => vscode.env.clipboard.writeText(text) });
      if (r?.error) post({ type: 'error', text: r.error });
      if (r?.did === 'copied') vscode.window.setStatusBarMessage(`Copied ${r.slug}`, 2000);
      if (r?.did === 'refresh') {
        show();
        void refreshAgents();
        if (sectionOnLoad) { post({ type: 'section', id: sectionOnLoad }); sectionOnLoad = null; }
      }
      if (r?.did === 'refresh' || r?.did === 'recorded') void refresh(true);
    } catch (e) {
      post({ type: 'error', text: e.message });
    }
  }

  async function decide() {
    if (!desk) return;
    const loaded = view?.visible; // a hidden or new view loads its page on focus and asks with refresh; a section posted before that is lost
    await vscode.commands.executeCommand('agentDesk.desk.focus');
    if (loaded) post({ type: 'section', id: 'decisions' });
    else sectionOnLoad = 'decisions';
  }

  // VS Code resolves the view again after it was disposed while hidden: each time a fresh page, nonce and listeners.
  // The view and the editor tab share this setup: options, a fresh nonce, the one message handler.
  const webviewOptions = () => ({ enableScripts: true, enableCommandUris: false, localResourceRoots: [context.extensionUri] });
  function setUpPage(w) {
    const uri = (file) => w.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, file));
    w.options = webviewOptions();
    w.html = page({ nonce: nonce(), cspSource: w.cspSource, scriptUri: uri('webview.js'), styleUri: uri('webview.css') });
    return w.onDidReceiveMessage(receive);
  }
  const refreshWhenShown = (t) => () => { if (t.visible && Date.now() - lastPlain >= EVERY) void refresh(); };

  const provider = {
    resolveWebviewView(v) {
      for (const d of held) d.dispose();
      view = v;
      held = [
        setUpPage(v.webview),
        v.onDidChangeVisibility(refreshWhenShown(v)),
        v.onDidDispose(() => { if (view === v) view = null; }),
      ];
      badge();
    },
  };

  function openInEditor() {
    if (panel) return panel.reveal();
    const p = vscode.window.createWebviewPanel('agentDesk.editor', 'Desk', vscode.ViewColumn.Active, webviewOptions());
    panel = p;
    panelHeld = [
      setUpPage(p.webview),
      p.onDidChangeViewState(refreshWhenShown(p)),
      p.onDidDispose(() => { for (const d of panelHeld) d.dispose(); panelHeld = []; if (panel === p) panel = null; }),
    ];
  }

  // One run at a time: a call during a run runs once more after it (the setting or desk may have changed), and the stored records decide what that run does.
  let registering = false, pending = false;
  async function register(force = false) {
    if (registering) { pending = true; if (force) void vscode.window.showInformationMessage('Agent Desk: a registration is already running; it will run once more.'); return; }
    registering = true;
    try {
      const { registerAll } = await registerLoaded;
      const { ran, warnings } = await registerAll({
        version, harnesses: vscode.workspace.getConfiguration('agentDesk').get('harnesses', []), kitDir: BUNDLED,
        desk, global: context.globalState, workspace: context.workspaceState, force,
      });
      for (const w of warnings) void vscode.window.showWarningMessage(`Agent Desk: ${w}`);
      if (ran.length) void vscode.window.showInformationMessage(`Agent Desk: registered ${ran.join(' and ')}.${ran.includes('claude') ? ' New Claude sessions load the plugin.' : ''}`);
      else if (force && !warnings.length) void vscode.window.showInformationMessage('Agent Desk: nothing to register. Choose harnesses in the setting agentDesk.harnesses; Copilot also needs a desk folder open.');
    } catch (e) {
      void vscode.window.showWarningMessage(`Agent Desk: ${e.message}`);
    } finally {
      registering = false;
      if (pending) { pending = false; void register(); }
    }
  }

  function findAndRefresh() {
    desk = findDesk((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath));
    latest = null;
    failure = null;
    stopAgents();
    post({ type: 'status', model: null }); // the view shows loading, not the old desk's cards
    badge();
    void vscode.commands.executeCommand('setContext', 'agentDesk.inDesk', !!desk);
    watchDesk();
    void refresh();
    void register();
  }

  // Quick picks and one input box, then `desk init` and `desk sync` as argv (the input is untrusted text; init validates it). 300 s: init runs npm install.
  async function setup() {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    if (!folders.length) return void vscode.window.showErrorMessage('Agent Desk: open a folder to set the desk up in.');
    if (findDesk(folders)) return void vscode.window.showErrorMessage('Agent Desk: this workspace already holds a desk (desk.config.json).');
    const profile = await vscode.window.showQuickPick(['developer', 'research'], { placeHolder: 'Profile' });
    if (!profile) return;
    const addons = await vscode.window.showQuickPick(['comms'], { canPickMany: true, placeHolder: 'Add-ons (optional)' });
    if (!addons) return;
    const args = ['init', '--profile', profile];
    if (addons.length) {
      args.push('--with', addons.join(','));
      const where = await vscode.window.showInputBox({ prompt: 'Comms folder, or an http(s) URL (empty: ../comms)' });
      if (where === undefined) return;
      if (where) args.push(/^https?:\/\//.test(where) ? '--comms-url' : '--comms-root', where);
    }
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Setting up the desk' }, async () => {
        await run(folders[0], args, BUNDLED, 300e3);
        await run(folders[0], ['sync'], BUNDLED);
      });
      findAndRefresh();
    } catch (e) {
      void vscode.window.showErrorMessage(`Agent Desk: ${e.message}`);
    }
  }

  // The minute round keeps gh's answers fresh while someone looks; hidden, it runs the cached status so the status bar stays current.
  const timer = setInterval(() => void refresh(!anyVisible()), EVERY);
  context.subscriptions.push(
    bar,
    { dispose: () => { clearInterval(timer); clearTimeout(settling); watcher?.dispose(); stopAgents(); for (const d of held) d.dispose(); panel?.dispose(); } },
    vscode.window.registerWebviewViewProvider('agentDesk.desk', provider),
    vscode.commands.registerCommand('agentDesk.refresh', () => refresh()),
    vscode.commands.registerCommand('agentDesk.decide', decide),
    vscode.commands.registerCommand('agentDesk.openInEditor', openInEditor),
    vscode.commands.registerCommand('agentDesk.register', () => register(true)),
    vscode.commands.registerCommand('agentDesk.setup', setup),
    vscode.workspace.onDidChangeWorkspaceFolders(findAndRefresh),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('agentDesk.harnesses')) void register(); }),
  );
  activateSettings({ vscode, context, getDesk: () => desk, run, settle: SETTLE });
  findAndRefresh();
}

module.exports = { activate };
