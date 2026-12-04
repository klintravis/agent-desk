// VS Code glue for the Settings tab: one panel, its reads, its watchers. onSettingsMessage (desk.js) is the trust boundary; this only answers.
// No `vscode` require: extension.js passes it, so every piece of state lives in this closure.
const { basename, dirname, join } = require('node:path');
const { singleFlight, parseSettings, onSettingsMessage } = require('./desk');
const { watch, openPage } = require('./webview-host');

// setupRows (hooks/viewmodel.mjs, async here because the kit module loads with import()) adds the editor rows to the CLI's `health`.
// editorKeys() lists the settings those rows read (empty until the kit module has loaded).
function activateSettings({ vscode, context, getDesk, run, settle, setupRows, editorKeys }) {
  let panel = null, held = [], watchers = [], timer, userWatched = false, settings = null, desk = null, state = null;
  const post = (msg) => void panel?.webview.postMessage(msg);

  const changed = () => { clearTimeout(timer); timer = setTimeout(() => void read(), settle); };
  const watchFile = (base, pattern) => watchers.push(watch(vscode, base, pattern, changed));

  // One read at a time; a request meanwhile makes one more run, so an older object is never posted over a newer one. `online`
  // (Run check) asks the CLI for the network rows too; a request meanwhile with it wins.
  const read = singleFlight(async (online) => {
    const p = panel;
    if (!p) return;
    try {
      const s = parseSettings(await run(desk, ['settings', '--json', ...(online ? ['--online'] : [])]));
      if (Array.isArray(s.health)) s.health = await setupRows(s.health, (key) => vscode.workspace.getConfiguration().inspect(key));
      if (panel !== p) return;
      settings = s;
      post({ type: 'settings', settings: s, sync: state.pendingSync, ...(online && { online: true }) });
      if (s.userFile && !userWatched) { userWatched = true; watchFile(dirname(s.userFile), basename(s.userFile)); }
    } catch (e) {
      if (panel !== p) return;
      settings = null;
      post({ type: 'error', text: e.message });
    }
  }, (a, b) => a || b);

  const confirm = async (file) => (await vscode.window.showWarningMessage(`Agent Desk: write ${file}? It is committed and shared with the team.`, { modal: true }, 'Write')) === 'Write';

  // The notify URL: masked, returned to onSettingsMessage only, which hands it to the CLI's stdin.
  const ask = () => vscode.window.showInputBox({ password: true, prompt: 'Notify URL (http or https)' });

  async function receive(msg) {
    const p = panel;
    try {
      const r = await onSettingsMessage(msg, { keys: settings?.keys, cache: settings?.cache, desk, run, state, confirm, ask, health: settings?.health, clipboard: (t) => vscode.env.clipboard.writeText(t) });
      if (panel !== p || !r) return;
      if (r.error) return post({ type: 'error', text: r.error });
      if (r.did !== 'ready' && r.did !== 'check') post({ type: 'done', ...r });
      if (r.did !== 'copied') void read(r.did === 'check');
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
    const p = vscode.window.createWebviewPanel('agentDesk.settings', 'Desk Settings', vscode.ViewColumn.Active);
    panel = p;
    state = { writing: false, pendingSync: false, teamConfirmed: false };
    userWatched = false;
    held = [openPage(vscode, p.webview, { root: context.extensionUri, script: 'webview-settings.js', receive }), p.onDidDispose(close)];
    watchFile(desk, 'desk.config.json');
    watchFile(join(desk, '.claude'), 'settings.json');
  }

  const dispose = () => { const p = panel; close(); p?.dispose(); };
  context.subscriptions.push(
    { dispose },
    vscode.commands.registerCommand('agentDesk.openSettings', open),
    vscode.workspace.onDidChangeWorkspaceFolders(dispose),
    // A fixed chat.* value clears its row without Run check.
    vscode.workspace.onDidChangeConfiguration((e) => { if (panel && editorKeys().some((k) => e.affectsConfiguration(k))) changed(); }),
  );
}

module.exports = { activateSettings };
