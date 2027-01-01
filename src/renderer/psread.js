'use strict';

// PowerShell commands and approvals (v0.76). "powershell" alone used to make a command ask, so
// every look at a few lines of a file did. Two separate questions are answered here:
//  - readOnly: does this command provably only look? Then it runs without a card, like `type`.
//    An allow-list: every token must be one known to only read, so an unknown word, method,
//    type or sign makes it ask. Getters are fine; assignments only to plain variables.
//  - asksWhy: may a script run without a card in a project where the user said "don't ask again
//    for PowerShell" (Full auto only)? A list of things that still ask there. Unlike the first,
//    it cannot be complete: a script can hide what it does.
// Windows only: commands go through cmd.exe there, which splits a line at & | < > where IT sees
// no open quote, and it does not know \" as an escape. Pure: no DOM, no state.

(() => {
const words = (s) => new Set(s.split(/\s+/).filter(Boolean));
const CMDLETS = words(`get-content gc cat type get-childitem gci ls dir get-item gi select-string sls
  select-object select where-object where measure-object measure sort-object sort group-object group
  format-table ft format-list fl format-wide fw out-string write-output echo write write-host
  test-path resolve-path split-path join-path get-filehash compare-object compare get-date get-location
  pwd gl get-unique convertfrom-json convertto-json convertfrom-csv convertto-csv import-csv`);
const STATIC = {
  'io.file': words('readalltext readalllines readlines exists getlastwritetime'),
  'io.path': words('getfilename getextension getdirectoryname getfullpath combine getfilenamewithoutextension'),
  'io.directory': words('getfiles getdirectories exists'),
  math: words('abs min max ceiling floor round truncate pow sqrt pi'),
  regex: words('matches match ismatch escape split replace'),
  string: words('join format isnullorempty isnullorwhitespace empty'),
  'text.encoding': words('utf8 ascii unicode default'),
  environment: words('newline'),
  array: words('indexof')
};
const CASTS = words('int int32 long int64 double decimal string char bool regex datetime array void');
// No Replace: a FileInfo has one that overwrites files. (-replace does the same for text.)
const METHODS = words('split trim trimstart trimend substring indexof lastindexof contains startswith endswith tostring tolower toupper padleft padright matches match ismatch getstring equals');
const OPERATORS = words(`eq ne gt ge lt le ceq cne ieq ine like notlike clike ilike match notmatch cmatch imatch
  cnotmatch contains notcontains in notin split csplit isplit join replace creplace ireplace f and or not xor is isnot as band bor`);
// -Wait never ends; the -OutVariable family writes to a variable named by the caller.
const BAD_PARAM = /^(?:w|wa|wai|wait|[oepwi]v|(?:out|error|warning|information|pipeline)v\w*)$/i;
const PROVIDER = /^(?:env|hk\w+|cert|variable|function|alias|wsman|registry|microsoft\.[\w.]+):/i;
const VARIABLE = /^\$([A-Za-z_]\w*)(?![\w:])/;
const KEPT_VARS = /^(?:ps|executioncontext|host$|input$|profile|home$|shellid|outputencoding|myinvocation)/i;

// The script inside `powershell [-NoProfile ...] [-Command] ...`, or null when cmd.exe or the
// argument rules could make something else of the line.
function scriptOf(command) {
  const text = String(command ?? '').trim();
  if (!text || text.length > 4000 || /[\r\n\0\u2018-\u201f\u2013-\u2015]/.test(text)) return null; // PowerShell takes curly quotes and long dashes for plain ones
  if (/%[^%]+%/.test(text)) return null; // cmd.exe fills in %NAME% even inside quotes
  let open = false;
  for (const ch of text) {
    if (ch === '"') open = !open;
    else if (!open && /[&|<>^]/.test(ch)) return null;
  }
  const m = /^(powershell|pwsh)(?:\.exe)?((?:\s+-(?:NoProfile|nop|NoLogo|NonInteractive|(?:ExecutionPolicy|ep)\s+\w+))*)\s+(-(?:Command|c)\s+)?([\s\S]+)$/i.exec(text);
  if (!m || (!m[3] && /^pwsh$/i.test(m[1]))) return null; // pwsh takes a bare argument for a script file
  const rest = m[4];
  if (rest[0] !== '"') return rest.includes('"') ? null : rest;
  let out = '';
  for (let i = 1; i < rest.length; i++) {
    let slashes = 0;
    while (rest[i] === '\\') { slashes++; i++; }
    if (rest[i] !== '"') { out += '\\'.repeat(slashes) + (rest[i] ?? ''); continue; }
    out += '\\'.repeat(Math.floor(slashes / 2));
    if (slashes % 2) { out += '"'; continue; }
    return i === rest.length - 1 ? out : null; // text after the closing quote
  }
  return null;
}

const goodText = (t) => !PROVIDER.test(t);

function safeScript(s) {
  const stack = [{ type: '', cmd: null, start: true, pipe: false }];
  let prev = ''; // '' | 'var' | 'value' | 'method' | 'op'
  let i = 0;
  const take = (re) => { const m = re.exec(s.slice(i)); return m && m.index === 0 ? m : null; };
  while (i < s.length) {
    const ws = take(/^[ \t]+/);
    if (ws) { i += ws[0].length; if (i >= s.length) break; }
    const spaced = !!ws;
    const f = stack[stack.length - 1];
    const ch = s[i];
    const two = s.slice(i, i + 2);
    const attached = !spaced && (prev === 'var' || prev === 'value');
    const end = (kind, len) => { prev = kind; f.start = false; f.pipe = false; i += len; };
    if (f.cmd === 'done' && !/[;|)}]/.test(ch)) return false; // nothing after ForEach-Object's block
    if (ch === ';' || ch === '|') {
      if (two === '||') return false;
      Object.assign(f, { cmd: null, start: true, pipe: ch === '|' });
      prev = '';
      i++;
      continue;
    }
    if (ch === "'") {
      const m = take(/^'((?:[^']|'')*)'/);
      if (!m || !goodText(m[1])) return false;
      end('value', m[0].length);
      continue;
    }
    if (ch === '"') {
      const m = take(/^"((?:[^"`]|`[\s\S]|"")*)"/);
      if (!m || !goodText(m[1])) return false;
      const plain = m[1].replace(/`[\s\S]/g, '');
      for (let k = plain.indexOf('$'); k >= 0; k = plain.indexOf('$', k + 1)) {
        if (/^\$(?:[\s|)'.,\\/]|$)/.test(plain.slice(k))) continue; // a lone $, as at the end of a pattern
        if (!VARIABLE.test(plain.slice(k))) return false; // $(...) runs code, ${...} and $env:X are not plain
      }
      end('value', m[0].length);
      continue;
    }
    if (ch === '$') {
      const m = take(VARIABLE);
      if (!m || KEPT_VARS.test(m[1])) return false;
      end('var', m[0].length);
      continue;
    }
    if (ch === '[') {
      if (attached) { f.start = false; stack.push({ type: '[', cmd: null, start: false, pipe: false }); prev = 'op'; i++; continue; }
      const m = take(/^\[([A-Za-z][\w.]*)(?:\[\])?\]/);
      if (!m) return false;
      const type = m[1].toLowerCase().replace(/^system\./, '');
      const member = /^::([A-Za-z]\w*)(\()?/.exec(s.slice(i + m[0].length));
      if (member) {
        if (!STATIC[type]?.has(member[1].toLowerCase())) return false;
        end(member[2] ? 'method' : 'value', m[0].length + 2 + member[1].length);
      } else {
        if (!CASTS.has(type)) return false;
        end('op', m[0].length);
      }
      continue;
    }
    if (two === '..' && !f.cmd) { end('op', 2); continue; }
    if (ch === '.' && attached) {
      const m = take(/^\.([A-Za-z]\w*)(\()?/);
      if (!m || (m[2] && !METHODS.has(m[1].toLowerCase()))) return false;
      end(m[2] ? 'method' : 'value', 1 + m[1].length);
      continue;
    }
    if (ch === '(' || two === '@(') {
      if (ch === '(' && attached) return false;
      if (f.cmd === 'foreach') return false;
      f.start = false;
      stack.push({ type: '(', cmd: null, start: true, pipe: false });
      prev = '';
      i += ch === '(' ? 1 : 2;
      continue;
    }
    if (ch === '{') {
      stack.push({ type: '{', cmd: null, start: true, pipe: false });
      prev = '';
      i++;
      continue;
    }
    if (ch === ')' || ch === '}' || ch === ']') {
      if (f.type !== { ')': '(', '}': '{', ']': '[' }[ch]) return false;
      stack.pop();
      const up = stack[stack.length - 1];
      i++;
      prev = 'value';
      if (ch === '}') {
        prev = '';
        if (up.cmd === 'foreach') up.cmd = 'done';
        else if (!up.cmd) up.start = true;
      }
      continue;
    }
    if (f.cmd === 'foreach') return false; // only a block: `ForEach-Object Delete` calls that method
    if (ch === ',') { end('op', 1); continue; }
    const hush = take(/^2>\s*\$null(?!\w)/i);
    if (hush) { i += hush[0].length; continue; }
    if (ch === '-') {
      const m = take(/^-([A-Za-z]\w*)(?![\w-])/);
      if (m) {
        if (f.cmd ? BAD_PARAM.test(m[1]) : !OPERATORS.has(m[1].toLowerCase())) return false;
        end('op', m[0].length);
        if (f.cmd && s[i] === ':') i++;
        continue;
      }
    }
    if (f.cmd) { // a plain argument: a path, a number, a pattern
      const m = take(/^[\w.\\/:*?~+=-]+/);
      if (!m || /^--/.test(m[0]) || !goodText(m[0]) || !/^(?:[\s,;|)}]|$)/.test(s.slice(i + m[0].length))) return false;
      end('value', m[0].length);
      continue;
    }
    if (two === '++' || two === '--') {
      if (prev !== 'var' || spaced) return false;
      end('value', 2);
      continue;
    }
    if (/^(?:[-+*/%]?=)$/.test(ch === '=' ? '=' : two)) {
      if (prev !== 'var') return false; // a property: `$file.IsReadOnly = ...` changes the file
      i += ch === '=' ? 1 : 2;
      prev = '';
      f.start = true;
      continue;
    }
    if (f.start && f.pipe && (ch === '%' || ch === '?')) {
      if (ch === '%') { if (!/^%\s*\{/.test(s.slice(i))) return false; f.cmd = 'foreach'; } else f.cmd = 'where';
      end('op', 1);
      continue;
    }
    if (/[-+*/%!]/.test(ch)) { if (f.start && ch !== '-' && ch !== '!' && ch !== '+') return false; end('op', 1); continue; }
    const num = take(/^\d+(?:\.\d+)?(?:kb|mb|gb)?(?![\w\\/:])/i);
    if (num) { end('value', num[0].length); continue; }
    const word = take(/^[A-Za-z][\w-]*/);
    if (!word) return false;
    const w = word[0].toLowerCase();
    const after = s.slice(i + word[0].length);
    if (w === 'in' && prev === 'var' && spaced) { i += 2; prev = ''; f.start = true; continue; }
    if (!f.start) return false;
    if (!f.pipe && (/^(?:for|foreach|if|elseif)$/.test(w) ? /^\s*\(/.test(after) : w === 'else' ? /^\s*\{/.test(after) : /^(?:break|continue)$/.test(w) && /^\s*(?:[;}]|$)/.test(after))) {
      i += word[0].length;
      prev = '';
      continue;
    }
    if (w === 'foreach-object' || (w === 'foreach' && f.pipe)) {
      const b = /^\s*(?:-process\s*)?(?=\{)/i.exec(after);
      if (!b) return false;
      end('op', word[0].length + b[0].length);
      f.cmd = 'foreach';
      continue;
    }
    if (!CMDLETS.has(w) || !/^(?:[\s;|)}]|$)/.test(after)) return false;
    end('op', word[0].length);
    f.cmd = w;
  }
  return stack.length === 1;
}

function readOnly(command) {
  const script = scriptOf(command);
  return script !== null && !!script.trim() && safeScript(script);
}

const isPowerShell = (command) => /^\s*(?:powershell|pwsh)(?:\.exe)?\s/i.test(String(command ?? ''));

// What still asks in a project where PowerShell may run without a card.
const ASKS = [
  [/\b(?:remove-\w+|ri|rm|rmdir|rd|del|erase|clear-(?:content|item|disk|recyclebin)|clc|format-volume)\b|(?:\.|::)delete\w*\s*\(/i, 'it can delete things'],
  [/\b(?:invoke-\w+|iwr|irm|iex|icm|curl|wget|start-bitstransfer|bitsadmin|certutil|ssh|scp|ftp)\b|https?:|\b(?:net\.|webclient|httpclient|sockets?\b|downloadstring|downloadfile)/i, 'it can download or run other code'],
  [/\b(?:start-\w+|saps|start|ii|cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32|msiexec|bash|wsl|osascript|runas)\b|(?:^|[\s;({|"'=])[&.]\s*[$('"\w\\.]|process\]?::|-file\b/i, 'it can start another program'],
  [/\b(?:add-type|new-object|import-module|scriptblock|reflection|frombase64string|gcm|get-command|set-alias|new-alias)\b|\.invoke\w*\s*\(|[\s"]-e(?:c|n|nc|nco|ncod|ncode\w*)?\s|\$executioncontext/i, 'it can hide what it runs'],
  [/\b(?:set-executionpolicy|(?:stop|restart|suspend|new|set)-(?:service|computer|process)|spps|kill|shutdown|reboot|schtasks|register-\w+|reg|icacls|takeown|set-acl|setx|sc|net|netsh|diskpart|bcdedit|mkfs|sudo|winget|choco|scoop)\b|\bhk(?:lm|cu|cr|u|cc):|registry|\.kill\s*\(|setenvironmentvariable/i, 'it can change this PC'],
  [/\b(?:git\s+(?:push|reset|clean|checkout|branch\s+-d)|gh\s|npm\s+publish|send-mailmessage)/i, 'it can publish or throw away work']
];
function asksWhy(command, root) {
  const text = String(command ?? '').replace(/^\s*(?:powershell|pwsh)(?:\.exe)?\s/i, ' ');
  // ` and ^ can split a word without changing it.
  for (const t of [text, text.replace(/[`^]/g, '')]) for (const [re, why] of ASKS) if (re.test(t)) return why;
  const norm = (p) => p.replace(/\//g, '\\').replace(/\\+/g, '\\').replace(/\\$/, '').toLowerCase();
  const home = norm(String(root || ''));
  if (!home) return 'no project is open';
  const outside = (text.match(/(?<![A-Za-z])[A-Za-z]:(?:[\\/][^'"|;,)`]*)?/g) || []).some((p) => { const x = norm(p.trim()); return x !== home && !x.startsWith(`${home}\\`); });
  if (outside || /(?:^|[\s'"(=,])(?:\\\\|\/\/|~)|\.\.[\\/]|\.\.(?=['"\s)]|$)|\$(?:home|profile|env:|\{env:)|\b(?:getfolderpath|gettemppath|specialfolder|expandenvironment)/i.test(text)) return 'it uses a place outside this project';
  return '';
}

const PsReadExports = { scriptOf, readOnly, isPowerShell, asksWhy };
if (typeof module !== 'undefined' && module.exports) module.exports = PsReadExports;
if (typeof window !== 'undefined') window.PsRead = PsReadExports;
})();
