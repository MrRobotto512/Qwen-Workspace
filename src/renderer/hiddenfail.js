'use strict';

// Builds that fail and say 0 (v0.88). A field report: `docker run … make 2>&1 | tail -30` ended
// with the exit code of tail, so eight failed builds in a row were logged as "ok" and no rule for
// failures ever applied. And what the linker's message means. Pure: no DOM.

(() => {
const PIPE = /\|\s*(?:tail|head|findstr|grep|egrep|more|less|tee|sort|uniq|cut|awk|sed|cat|Select-Object|Select-String|select|sls|Out-String)\b/i;
const BUILDS = /\b(?:make|cmake|ninja|meson|gcc|g\+\+|cc|clang(?:\+\+)?|ld|cargo|rustc|go|npm|npx|yarn|pnpm|node|tsc|python3?|py|pytest|gradlew?|mvn|dotnet|msbuild|javac|docker\s+build)\b/i;
const FAILED = /^(?:.*\bmake(?:\[\d+\])?: \*\*\* |collect2: error|ninja: build stopped|npm ERR! |npm error |error: could not compile|BUILD FAILED|FAILURE: Build failed|Build FAILED|Traceback \(most recent call last\)|\S[^\n]*?:\d+(?::\d+)?: (?:fatal )?error: |\S[^\n]*\(\d+(?:,\d+)?\): (?:fatal )?error |ERROR: failed to (?:solve|build)|CMake Error|=+ .*\b\d+ failed\b.* =+)/m;
// The line that shows that a command which ended with 0 has failed, or ''.
function failure(command, code, output) {
  if (code !== 0 || !PIPE.test(command) || !BUILDS.test(command)) return '';
  return FAILED.exec(String(output || ''))?.[0].trim().slice(0, 160) || '';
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
