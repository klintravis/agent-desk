// VS Code glue the Desk view, the editor tab and the Settings tab share: file watchers and the webview page.
// `vscode` is passed in (as in extension-settings.js), so this requires only desk.js.
const { page, nonce } = require('./desk');

function watch(vscode, base, pattern, onChange) {
  const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, pattern));
  w.onDidChange(onChange);
  w.onDidCreate(onChange);
  w.onDidDelete(onChange);
  return w;
}

// The one writer of the safe webview options: set before the html, so the page never loads under looser ones.
// A resolved view keeps its page while hidden; VS Code resolves it again only after it was disposed: each time a fresh nonce and listener.
function openPage(vscode, webview, { root, script, receive }) {
  const uri = (file) => webview.asWebviewUri(vscode.Uri.joinPath(root, file));
  webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [root] };
  webview.html = page({ nonce: nonce(), cspSource: webview.cspSource, domUri: uri('webview-dom.js'), scriptUri: uri(script), styleUri: uri('webview.css') });
  return webview.onDidReceiveMessage(receive);
}

module.exports = { watch, openPage };
