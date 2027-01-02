'use strict';

// What Qwen is told about an install (v0.88): what really happened, and the next way that is
// likely to work. Pure: no DOM, no network.

(() => {
// ---------- is this command an installer? ----------
const NOT_ONE = /^(?:cmd|powershell|pwsh|robocopy|xcopy|reg|where|findstr|taskkill|tasklist|msbuild|InstallUtil|pyinstaller|pip\d*|npm|npx|python\d*|node|git|docker)$/i;
// "/S" and its relatives belong to installers; "-s" and "--quiet" to any program.
const SILENT = /(?:^|\s)(?:\/s|\/silent|\/verysilent|\/quiet|\/q[nb]|\/passive)(?=\s|$)/i;
// A name that says so: "Tool Setup 1.0", "devkitProUpdater-3.0.3", "nodesetup", "vs_buildtools".
const named = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).some((w) => /^(?:setup|install|installer|updater|bootstrapper|buildtools|redist)$|(?:setup|installer)$/i.test(w)) || /[a-z]-init$/i.test(String(name));
// The program a part of a command starts, and its arguments: `start /wait "" "a b.exe" /S` too.
function program(part) {
  let t = part.trim();
  // What only leads to the program: call, cmd /c, if exist x, for … do.
  for (let was = ''; was !== t;) { was = t; t = t.replace(/^(?:call\s+|@|\(+\s*|(?:\S*[\\/])?cmd(?:\.exe)?\s+(?:\/[dsqv]\S*\s+)*\/[ck]\s*|if\s+(?:\/i\s+)?(?:not\s+)?(?:exist\s+(?:"[^"]*"|\S+)|errorlevel\s+\d+|defined\s+\S+|\S+\s*==\s*\S+)\s+|for\s+.*?\sdo\s+)/i, '').replace(/^"(?="[^"]+")/, ''); }
  t = t.replace(/^"([^"\s]+\.(?:exe|msi)\s[^"]*)"$/i, '$1'); // cmd /c "setup.exe /S"
  if (/^start\s/i.test(t)) t = t.replace(/^start\s+/i, '').replace(/^""\s*|^"[^"]*"\s+(?=["/\w%])/, '').replace(/^(?:\/\w+\s+)*/, '').replace(/^""\s*/, '').replace(/^(?:\/\w+\s+)*/, '');
  const m = /^(?:"([^"]+)"|(\S+))\s*([^]*)$/.exec(t);
  return m ? { file: m[1] || m[2], args: m[3] } : null;
}
// The file of the installer a command runs, or '' when it runs none.
function installerIn(command) {
  for (const part of String(command || '').split(/&&|\|\||[&|\n]/)) {
    const p = program(part);
    if (!p) continue;
    const base = p.file.split(/[\\/]/).pop(), name = base.replace(/\.(?:exe|msi)$/i, '');
    if (/^msiexec$/i.test(name)) {
      const m = /(?:^|\s)[/-](?:i|package)\s*(?:"([^"]+)"|(\S+))/i.exec(p.args);
      if (m) return m[1] || m[2];
      continue;
    }
    if (/uninst/i.test(name) || /(?:^|\s)[/-]{1,2}uninstall\b/i.test(p.args) || NOT_ONE.test(name)) continue;
    if (/\.msi$/i.test(base)) return p.file;
    // cmd.exe finds setup.exe for "setup" too; bin/setup is a project's own script.
    if ((/\.exe$/i.test(base) && (named(name) || SILENT.test(p.args))) || (!/[./]/.test(p.file) && /^(?:setup|installer)$/i.test(base))) return p.file;
  }
  return '';
}

// winget's own numbers, as Windows shows them (signed) and as winget prints them.
const is = (r, hex) => (r.code >>> 0) === hex || new RegExp(`0x${hex.toString(16)}`, 'i').test(r.output || '');
const noUserScope = (r) => r.code !== 0 && (is(r, 0x8a150010) || /No applicable installer found/i.test(r.output || ''));
const WAYS = [
  '1. A Docker image that has the tool, when Docker runs here: search for it, then `docker run --rm -v "%cd%":/work -w /work <image> <command>`.',
  '2. A portable version (a .zip from its official site or GitHub releases), unpacked in the project folder and used by its full path. It needs no administrator.',
  '3. Its own installer: call install_app with installer set to the https address of the .exe or .msi. QWS opens it on the PC and the user clicks through it. Do not run it silently by guessing switches.'
].join('\n');
const useImage = (images, again = '') => `Nothing has to be installed: Docker runs on this PC and already has ${images.join(', ')}. Use it in the project folder, for example: docker run --rm -v "%cd%":/work -w /work ${images[0]} <command>.${again ? ` ${again}` : ''}`;

// winget's result in words, or null when its output says it all.
function explain(r, target, have = {}) {
  const t = r.output || '';
  if (r.code === 0 && !/No package found|Multiple packages found/i.test(t)) return null;
  if (is(r, 0x8a150061) || is(r, 0x8a15002b) || /already installed|No available upgrade found|No newer package versions/i.test(t)) return { ok: true, output: true, text: `${target} is already installed and up to date. Use it; when its command is not found, use its full path.` };
  if (/'winget' is not|winget: (?:command )?not found|winget.*not recognized/i.test(t)) return { text: `winget isn't available on this PC (it comes with "App Installer" from the Microsoft Store). Other ways, in this order:\n${WAYS}` };
  if (/Multiple packages found/i.test(t)) return { output: true, text: `winget knows several packages named "${target}". Call install_app again with the exact id from this list.` };
  if (is(r, 0x8a150014) || /No package found/i.test(t)) return { text: `winget has no package "${target}".${have.images?.length ? ` ${useImage(have.images)}` : ` Other ways, in this order:\n${WAYS}`}` };
  if (is(r, 0x8a150019) || is(r, 0x8a150109) || (r.code >>> 0) === 1602 || (r.code >>> 0) === 1223 || /cancell?ed by the user|requires administrator/i.test(t)) return { output: true, text: `${target} was not installed: Windows asked for an administrator on the PC's screen and nobody confirmed it. Do not retry by yourself. Use a portable version or a Docker image, or ask the user to be at the PC.` };
  return null;
}
// A silent installer that said "success" and left nothing. Null when it did, or when it can't be told.
function hollow(i) {
  if (!i?.added?.nothing) return null;
  return `The installer said it succeeded, but NOTHING was installed: there is no new program, PATH entry or folder. It cannot run silently, or it needs an administrator. Do not run it again like this. Call install_app with installer: ${JSON.stringify(i.file)} and a name: QWS opens its window on the PC and the user clicks through it. A Docker image or a portable version needs no installer at all.`;
}
// After an installer was opened on the PC.
function opened(r) {
  if (r.stopped) return 'The user stopped the task. The installer may still be open on the PC.';
  if (r.error) return `The installer was not opened: ${r.error}`;
  if (r.changed) return r.changed;
  if (r.declined) return 'Nothing was installed: Windows asked for permission on the PC\'s screen and it was not given (nobody was there, or the user said no). Do not retry by yourself: ask the user, or use a portable version or a Docker image.';
  if (r.open) return 'The installer is still open on the PC after 30 minutes. Ask the user whether it is finished, then check.';
  if (!r.added) return `The installer was closed${r.code === null ? '' : ` with code ${r.code}`}. What it installed can't be told: check for the program before you use it.`;
  if (r.added.nothing) return `The installer was closed${r.code === null ? '' : ` with code ${r.code}`}, but nothing new is on the PC: no program, PATH entry or folder. It was cancelled, or it only repaired what was there. Ask the user what it showed.`;
  return `The installer finished. ${r.added.text}\nPATH is refreshed automatically. When a command is not found, use its full path in the folder above.`;
}
const InstallHelpExports = { installerIn, noUserScope, explain, hollow, opened, useImage };
if (typeof module !== 'undefined' && module.exports) module.exports = InstallHelpExports;
else window.InstallHelp = InstallHelpExports;
})();
