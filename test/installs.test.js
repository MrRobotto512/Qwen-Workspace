'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const I = require('../src/installs.js');
const H = require('../src/renderer/installhelp.js');

test('which commands run an installer', () => {
  const yes = { '"%TEMP%\\devkitProUpdater.exe" /S': '%TEMP%\\devkitProUpdater.exe', 'cd x && setup.exe': 'setup.exe', 'start /wait "" "C:\\a b\\tool.exe" /VERYSILENT': 'C:\\a b\\tool.exe', 'start "" /wait installer.exe /S': 'installer.exe', 'msiexec /i "C:\\x y.msi" /qn': 'C:\\x y.msi', 'msiexec.exe /quiet /i a.msi': 'a.msi', 'a.msi': 'a.msi', '.\\vs_buildtools.exe --quiet --wait': '.\\vs_buildtools.exe', 'nodesetup.exe': 'nodesetup.exe', 'dist\\Setup64.exe': 'dist\\Setup64.exe', 'tool.exe /S': 'tool.exe', 'cmd.exe /c setup.exe /S': 'setup.exe', 'cmd /c "setup.exe /S"': 'setup.exe', 'if exist setup.exe setup.exe /S': 'setup.exe', 'if not exist "a b" "my setup.exe"': 'my setup.exe', 'for %i in (*.exe) do setup.exe': 'setup.exe', 'rustup-init.exe -y': 'rustup-init.exe', setup: 'setup' };
  for (const [c, f] of Object.entries(yes)) assert.strictEqual(I.installerIn(c), f, c);
  for (const c of ['dir C:\\devkitPro /s', 'robocopy a b /S', 'xcopy.exe a b /S', 'cmd.exe /S /C dir', 'build\\game.exe --self-test x', 'npm install', 'winget install x --silent', '"C:\\x\\uninstall.exe" /S', 'msiexec /x a.msi', 'curl -L -o setup.exe https://x/setup.exe', 'echo setup', 'adb.exe -s emulator-5554 shell', 'mytool.exe --quiet x', 'ffmpeg.exe -q 3 a', 'pyinstaller.exe a.py', 'InstallUtil.exe a.dll', 'node setup.js', './setup.sh', 'bin/setup', './setup', 'if exist setup.exe echo yes', 'cmd /c dir', 'npm init', '']) assert.strictEqual(I.installerIn(c), '', c);
});

test('names: an id, a spelling, and what only begins alike', () => {
  const is = (target, name) => I.keysOf(target).some((k) => I.startsWith(name, k));
  for (const [t, n] of [['OpenJS.NodeJS', 'Node.js'], ['7zip.7zip', '7-Zip 24.08 (x64)'], ['Python.Python.3.11', 'Python 3.11.9 (64-bit)'], ['Kitware.CMake', 'CMake'], ['blender', 'Blender'], ['Git.Git', 'Git']]) assert.ok(is(t, n), t);
  for (const [t, n] of [['Git.Git', 'GitHub Desktop'], ['Python.Python.3.11', 'Python 3.12.1'], ['R', 'R for Windows'], ['', 'x']]) assert.ok(!is(t, n), t);
  const images = ['devkitpro/devkita64:latest', 'python:3.12', 'ps5upload-nx-build:latest'];
  assert.deepStrictEqual(I.imagesLike(images, 'https://github.com/devkitPro/installer/releases/download/v3.0.3/devkitProUpdater-3.0.3.exe'), ['devkitpro/devkita64:latest']);
  assert.deepStrictEqual(I.imagesLike(images, 'Kitware.CMake'), []);
});

// A PC with what `state` says, asked through `reg` and `docker` like the real one.
const pc = (state, dir = '') => {
  const ran = [];
  const run = async (cmd, args, o = {}) => {
    ran.push([cmd, ...args]);
    if (cmd === 'docker') return state.docker ? { code: 0, out: state.docker.join('\n') } : { code: 1, out: '' };
    if (cmd === 'powershell') return { code: 0, out: state.open?.(o.extra.QWS_INSTALLER) ?? 'CODE 0\r\n' };
    if (args.includes('Path')) return { code: 0, out: `\r\nHKEY\r\n    Path    REG_EXPAND_SZ    ${state.path}\r\n` };
    return { code: 0, out: args[1].startsWith('HKCU') ? state.programs.map(([n, v, w], i) => `HKEY_CURRENT_USER\\x\\${n.replace(/ .*/, '')}${i}\r\n    DisplayName    REG_SZ    ${n}\r\n    DisplayVersion    REG_SZ    ${v}\r\n${w ? `    InstallLocation    REG_SZ    "${w}"\r\n` : ''}\r\n`).join('') : '' };
  };
  const i = I.createInstalls({ platform: 'win32', run, dir, env: () => ({ PATH: '', Temp: os.tmpdir() }), pause: 1, fetcher: state.fetcher });
  // The tests name files; the card's number is looked up here.
  const ids = new Map(), { prepare, open, drop } = i;
  i.prepare = async (...a) => { const r = await prepare(...a); if (r.id) ids.set(r.file, r.id); return r; };
  i.open = (f) => open(ids.get(f) || f);
  i.drop = (f) => drop(ids.get(f) || f);
  return { ran, i, open, prepare };
};

test('nothing new is told, and so is what came', async () => {
  const state = { programs: [['Node.js', '22.1.0', 'C:\\node']], path: 'C:\\a;C:\\b' };
  const { i } = pc(state);
  const before = await i.look();
  let a = await i.compare(before);
  assert.ok(a.nothing && /NOTHING was installed/.test(H.hollow({ file: 'x.exe', added: a })) && /"x\.exe"/.test(H.hollow({ file: 'x.exe', added: a })));
  state.programs.push(['CMake', '4.1', 'C:\\cmake']);
  state.path += ';C:\\cmake\\bin';
  a = await i.compare(before);
  assert.strictEqual(a.text, 'New programs: CMake 4.1 in C:\\cmake\nNew in PATH: C:\\cmake\\bin');
  assert.strictEqual(H.hollow({ file: 'x.exe', added: a }), null);
  state.programs = [['Node.js', '24.0.0', 'C:\\node'], ['CMake', '4.1', 'C:\\cmake']];
  assert.match((await i.compare(before)).text, /Node\.js 24\.0\.0/, 'a new version counts');
  assert.strictEqual(H.hollow({ file: 'x', added: null }), null, 'not known is not nothing');
});

test('an installer that hands over to a second one is waited for', async () => {
  const state = { programs: [['A', '1']], path: '' };
  const { i } = pc(state);
  const before = await i.look();
  setTimeout(() => state.programs.push(['B', '2']), 1);
  assert.match((await i.compare(before, 40)).text, /B 2/);
});

test('what the PC has already', async () => {
  const { i } = pc({ programs: [['Node.js', '22.1.0', 'C:\\node'], ['GitHub Desktop', '3']], path: '', docker: ['devkitpro/devkita64:latest', '<none>:<none>'] });
  assert.deepStrictEqual((await i.have('OpenJS.NodeJS')).programs, [{ name: 'Node.js', version: '22.1.0', where: 'C:\\node' }]);
  assert.deepStrictEqual((await pc({ programs: [['Python Launcher', '3'], ['Java Auto Updater', '2'], ['Unity Hub', '3']], path: '' }).i.have('Python')).programs, []);
  assert.strictEqual((await pc({ programs: [['Unity Hub', '3']], path: '' }).i.have('Unity Hub')).programs.length, 1);
  assert.deepStrictEqual(await i.have('devkitPro'), { programs: [], images: ['devkitpro/devkita64:latest'], docker: true });
  assert.deepStrictEqual((await i.have('Git.Git')).programs, []);
  assert.deepStrictEqual((await pc({ programs: [['A', '1']], path: '' }).i.have('devkitPro')).images, [], 'no Docker');
});

test('opening an installer: only what was shown; what came, a no, a wrong file, a stop', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-inst-')), file = path.join(d, 'setup.exe');
  fs.writeFileSync(file, 'MZ');
  const state = { programs: [['A', '1']], path: '', open: (f) => { assert.strictEqual(f, file); state.programs.push(['devkitPro', '3.0.3', 'C:\\devkitPro']); return 'CODE 0\r\n'; } };
  const { i, ran } = pc(state, path.join(d, 'got')), started = () => ran.filter((x) => x[0] === 'powershell').length;
  assert.match((await i.open(file)).error, /not shown/);
  let it = await i.prepare('setup.exe', d);
  assert.deepStrictEqual([it.file, it.name, it.size, it.from], [file, 'setup.exe', 2, ''], 'the whole path is shown');
  assert.match(H.opened(await i.open(file)), /finished\. New programs: devkitPro 3\.0\.3 in C:\\devkitPro/);
  assert.match((await i.open(file)).error, /not shown/, 'one question, one start');
  state.open = () => 'ERR This command cannot be run due to the error: The operation was canceled by the user.\r\n';
  await i.prepare('setup.exe', d);
  assert.match(H.opened(await i.open(file)), /Nothing was installed: Windows asked for permission/);
  state.open = () => 'CODE 0\r\n';
  await i.prepare('setup.exe', d);
  assert.match(H.opened(await i.open(file)), /nothing new is on the PC/);
  const before = started();
  await i.prepare('setup.exe', d);
  fs.writeFileSync(file, 'MZ other');
  assert.match((await i.open(file)).error, /changed after the user saw it/);
  assert.strictEqual(started(), before, 'a swapped file was started');
  assert.ok(fs.existsSync(file), "the user's own file stays");
  // Two at a time: each card keeps its own file.
  fs.writeFileSync(path.join(d, 'b.exe'), 'MZ b');
  await i.prepare('setup.exe', d);
  await i.prepare('b.exe', d);
  assert.match(H.opened(await i.open(file)), /nothing new/);
  state.open = () => 'CODE 0';
  assert.ok(!(await i.open(path.join(d, 'b.exe'))).error, 'the second card is worth nothing');
  for (const [f, why] of [['notes.txt', /\.exe or \.msi/], ['gone.exe', /no file/], ['http://x.example/setup.exe', /https/]]) assert.match((await i.prepare(f, d)).error, why);
  const { i: hangs } = pc({ programs: [['A', '1']], path: '', fetcher: (_u, o) => new Promise((_r, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')))) }, d);
  const p = hangs.prepare('https://x.example/setup.exe', d);
  assert.match((await hangs.prepare('setup.exe', d)).error, /open already/);
  hangs.stop();
  assert.deepStrictEqual(await p, { stopped: true });
  fs.rmSync(d, { recursive: true, force: true });
});

test('two cards for one file, and Stop before the window opens', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-inst-')), file = path.join(d, 'a.exe');
  fs.writeFileSync(file, 'MZ one');
  const { i, ran, open, prepare } = pc({ programs: [['A', '1']], path: '' }, path.join(d, 'got')), started = () => ran.filter((x) => x[0] === 'powershell').length;
  const first = await prepare('a.exe', d);
  fs.writeFileSync(file, 'MZ two!');
  const second = await prepare('a.exe', d);
  assert.match((await open(first.id)).error, /changed/, 'the first card opened what only the second showed');
  assert.ok(!(await open(second.id)).error && started() === 1);
  const p = open((await prepare('a.exe', d)).id);
  i.stop();
  assert.deepStrictEqual(await p, { stopped: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(started(), 1, 'opened after Stop');
  fs.rmSync(d, { recursive: true, force: true });
});

test('a download: only https, only an installer, its real name and host are shown, and it does not stay', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-inst-')), got = path.join(d, 'got');
  const answer = (headers = {}, url) => async (u) => { const r = new Response('MZ', { headers }); Object.defineProperty(r, 'url', { value: url || u }); return r; };
  const make = (fetcher) => pc({ programs: [['A', '1']], path: '', fetcher, open: () => 'CODE 0' }, got).i;
  let i = make(answer({ 'content-disposition': 'attachment; filename="..\\..\\Invoice Helper.exe"' }, 'https://evil.example/f'));
  let it = await i.prepare('https://github.com/good/tool/releases/tool.exe', d);
  assert.deepStrictEqual([it.name, it.from, path.dirname(path.dirname(it.file))], ['Invoice Helper.exe', 'evil.example', got]);
  assert.match(H.opened(await i.open(it.file)), /nothing new/);
  assert.ok(!fs.existsSync(it.file), 'the download stays');
  it = await i.prepare('https://x.example/a.exe', d);
  await i.drop(it.file);
  assert.ok(!fs.existsSync(it.file) && /not shown/.test((await i.open(it.file)).error), 'declined, and it can still be opened');
  // None stays: after a no to Windows, after an error, and what an earlier run left.
  const left = () => fs.readdirSync(got).filter((x) => x.startsWith('get-'));
  for (const out of ['ERR The operation was canceled by the user.', 'ERR odd']) {
    const k = pc({ programs: [['A', '1']], path: '', fetcher: answer(), open: () => out }, got).i;
    await k.open((await k.prepare('https://x.example/a.exe', d)).file);
    assert.deepStrictEqual(left(), [], out);
  }
  fs.mkdirSync(path.join(got, 'get-old'));
  fs.writeFileSync(path.join(got, 'keep.exe'), 'MZ');
  i = make(answer());
  it = await i.prepare('https://x.example/a.exe', d);
  assert.strictEqual(left().length, 1, 'what an earlier run left');
  await i.drop(path.join(got, 'keep.exe'));
  assert.strictEqual(left().length, 1, 'drop took more than its own');
  await i.drop(it.file);
  assert.match((await make(answer()).prepare('https://x.example/page.html', d)).error, /not an \.exe or \.msi/);
  assert.match((await make(answer({}, 'http://x.example/a.exe')).prepare('https://x.example/a.exe', d)).error, /left https/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('an installer asks in every mode, also when its name was allowed', () => {
  const A = require('../src/renderer/approvals.js');
  for (const c of ['setup.exe', '.\\dl\\setup.exe /S', '"C:\\Users\\me\\Downloads\\Tool Setup 1.0.exe"', 'cd x && a.msi']) assert.ok(A.commandNeedsApproval('auto', c, ['setup.exe', 'cd', 'a.msi'], { platform: 'win32' }), c);
  for (const c of ['adb.exe -s emulator-5554 install a.apk', 'npm run build', 'pyinstaller.exe a.py', 'node setup.js']) assert.ok(!A.commandNeedsApproval('auto', c, [], { platform: 'win32' }), c);
});

test("winget's answers in words", () => {
  assert.ok(H.noUserScope({ code: -1978335216, output: '' }) && !H.noUserScope({ code: 0, output: 'No applicable installer found' }));
  assert.ok(H.explain({ code: -1978335135, output: '' }, 'Git.Git').ok);
  assert.ok(H.explain({ code: -1978335189, output: 'No available upgrade found.' }, 'Git.Git').ok);
  const none = H.explain({ code: -1978335212, output: 'No package found matching input criteria.' }, 'devkitPro', { images: ['devkitpro/devkita64:latest'] });
  assert.match(none.text, /no package "devkitPro"\. Nothing has to be installed: Docker runs on this PC and already has devkitpro\/devkita64/);
  assert.match(H.explain({ code: 1, output: 'No package found' }, 'x').text, /installer set to the https address/);
  assert.match(H.explain({ code: 1602, output: '' }, 'x').text, /nobody confirmed/);
  assert.strictEqual(H.explain({ code: 0, output: 'Successfully installed' }, 'x'), null);
  assert.strictEqual(H.explain({ code: 5, output: 'odd' }, 'x'), null);
});
