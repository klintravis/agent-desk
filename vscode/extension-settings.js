// VS Code glue for the Settings tab: one panel, its reads, its watchers. onSettingsMessage (desk.js) is the trust boundary; this only answers.
// No `vscode` require: extension.js passes it, so every piece of state lives in this closure.
const { basename, dirname, join } = require('node:path');
const { singleFlight, page, nonce, parseSettings, onSettingsMessage } = require('./desk');

function activateSettings({ vscode, context, getDesk, run, settle }) {
  let panel = null, held = [], watchers = [], timer, userWatched = false, settings = null, desk = null, state = null;
  const post = (msg) => void panel?.webview.postMessage(msg);

  const changed = () => { clearTimeout(timer); timer = setTimeout(() => void read(), settle); };
  function watch(base, pattern) {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, pattern));
    w.onDidChange(changed);
    w.onDidCreate(changed);
    w.onDidDelete(changed);
    watchers.push(w);
  }

  // One read at a time; a request meanwhile makes one more run, so an older object is never posted over a newer one.
  const read = singleFlight(async () => {
    const p = panel;
    if (!p) return;
    try {
      const s = parseSettings(await run(desk, ['settings', '--json']));
      if (panel !== p) return;
      settings = s;
      post({ type: 'settings', settings: s, sync: state.pendingSync });
      if (s.userFile && !userWatched) { userWatched = true; watch(dirname(s.userFile), basename(s.userFile)); }
    } catch (e) {
      if (panel !== p) return;
      settings = null;
      post({ type: 'error', text: e.message });
    }
  });

  const confirm = async (file) => (await vscode.window.showWarningMessage(`Agent Desk: write ${file}? It is committed and shared with the team.`, { modal: true }, 'Write')) === 'Write';

  async function receive(msg) {
    const p = panel;
    try {
      const r = await onSettingsMessage(msg, { keys: settings?.keys, cache: settings?.cache, desk, run, state, confirm });
      if (panel !== p || !r) return;
      if (r.error) return post({ type: 'error', text: r.error });
      if (r.did !== 'ready') post({ type: 'done', ...r });
      void read();
    } catch (e) {
      if (panel === p) post({ type: 'error', text: e.message });
    }
  }

  function close() {
    clearTimeout(timer);
    for (const d of [...watchers, ...held]) d.dispose();
    watchers = [];
    held = [];
    panel = null;
    settings = null;
  }

  function open() {
    if (panel) return panel.reveal();
    desk = getDesk();
    if (!desk) return;
    const p = vscode.window.createWebviewPanel('agentDesk.settings', 'Desk Settings', vscode.ViewColumn.Active, { enableScripts: true, enableCommandUris: false, localResourceRoots: [context.extensionUri] });
    panel = p;
    state = { writing: false, pendingSync: false, teamConfirmed: false };
    userWatched = false;
    const uri = (file) => p.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, file));
    p.webview.html = page({ nonce: nonce(), cspSource: p.webview.cspSource, scriptUri: uri('webview-settings.js'), styleUri: uri('webview.css') });
    held = [p.webview.onDidReceiveMessage(receive), p.onDidDispose(close)];
    watch(desk, 'desk.config.json');
    watch(join(desk, '.claude'), 'settings.json');
  }

  const dispose = () => { const p = panel; close(); p?.dispose(); };
  context.subscriptions.push(
    { dispose },
    vscode.commands.registerCommand('agentDesk.openSettings', open),
    vscode.workspace.onDidChangeWorkspaceFolders(dispose),
  );
}

module.exports = { activateSettings };
