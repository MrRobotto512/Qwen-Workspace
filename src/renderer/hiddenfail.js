'use strict';

// Builds that fail and say 0 (v0.88). A field report: `docker run … make 2>&1 | tail -30` ended
// with the exit code of tail, so eight failed builds in a row were logged as "ok" and no rule for
// failures ever applied. And what the linker's message means. Pure: no DOM.

(() => {
const PIPE = /\|\s*(?:tail|head|findstr|grep|egrep|more|less|tee|sort|uniq|cut|awk|sed|cat|Select-Object|Select-String|select|sls|Out-String)\b/i;
const TOOLS = '(?:make|cmake|ninja|meson|gcc|g\\+\\+|cc|clang(?:\\+\\+)?|ld|cargo|rustc|go|npm|npx|yarn|pnpm|node|tsc|python3?|py|pytest|gradlew?|mvn|dotnet|msbuild|javac)';
const STARTS = new RegExp(`^(?:[\\w./\\\\:~-]*[\\\\/])?${TOOLS}(?:\\.exe|\\.bat|\\.cmd)?(?=\\s|$)`, 'i');
const INSIDE = new RegExp(`\\s${TOOLS}(?=\\s|$)`, 'i'); // docker run … make
// Does a part of it (before its last pipe) start a build tool? "type make.log" does not.
function builds(command) {
  const t = String(command || '').replace(/\d?>&\d/g, ' '), at = t.search(PIPE);
  if (at < 0) return false;
  const first = t.slice(0, t.lastIndexOf('|')), of = (re) => first.split(re).map((x) => x.trim().replace(/^(?:time|sudo|call|env|[A-Z_]+=\S*)\s+/i, ''));
  const inner = /(?:\s-l?c|\s\/c)\s+["']?([^]*)/i.exec(first)?.[1].split(/&&|\|\||[;&|\n]/).map((x) => x.trim()) || []; // bash -lc "make"
  const parts = of(/&&|\|\||[;&|\n]/);
  return [...parts, ...inner].some((x) => STARTS.test(x) || /^docker(?:\.exe)?\s+build\b/i.test(x))
    || parts.some((x) => /^docker(?:\.exe)?\s+(?:run|exec|compose)\b/i.test(x) && INSIDE.test(x));
}
const FAILED = /^(?:.*\bmake(?:\[\d+\])?: \*\*\* |collect2: error|ninja: build stopped|npm ERR! |npm error |error: could not compile|BUILD FAILED|FAILURE: Build failed|Build FAILED|\S[^\n]*?:\d+(?::\d+)?: (?:fatal )?error: |\S[^\n]*\(\d+(?:,\d+)?\): (?:fatal )?error |ERROR: failed to (?:solve|build)|CMake Error|=+ .*\b\d+ failed\b.* =+)/m;
// A Python program that ended with an exception: it is the last thing it says.
const CRASHED = /^Traceback \(most recent call last\):[^]*\n(\w[\w.]*(?:Error|Exception|Exit|Interrupt)\b[^\n]*)(?![^])/m;
// The line that shows that a command which ended with 0 has failed, or ''.
function failure(command, code, output) {
  if (code !== 0 || !builds(command)) return '';
  const t = String(output || '').trimEnd();
  return (FAILED.exec(t)?.[0] || CRASHED.exec(t)?.[1] || '').trim().slice(0, 160);
}
const note = (command, line) => `[QWS: this FAILED, although the exit code is 0: that is the exit code of the last part after "|" (${PIPE.exec(command)[0].replace(/^\|\s*/, '')}), not of the build. The output shows: ${line}]`;
// "undefined reference": the symbols, and where they usually are.
function linkHint(output) {
  const names = [...new Set([...String(output || '').matchAll(/undefined reference to [`'‘"]([^`'’"]+)['’"]/g)].map((m) => m[1]))];
  if (!names.length) return '';
  return `Tip: "undefined reference" (${names.slice(0, 4).join(', ')}) often means the ORDER of the libraries is wrong, not that one is missing. The linker reads them from left to right: a library must come AFTER everything that uses it, so the basic ones (-lnx, -lpthread, -lm) go last. Find which library has the symbol (nm -A <folder>/*.a | grep " T ${names[0]}") and let pkg-config write the list: pkg-config --static --libs <package>. Do not write empty stand-ins for functions a library has.`;
}
const HiddenFailExports = { failure, note, linkHint };
if (typeof module !== 'undefined' && module.exports) module.exports = HiddenFailExports;
else window.HiddenFail = HiddenFailExports;
})();
