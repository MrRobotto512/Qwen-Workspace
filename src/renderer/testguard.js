'use strict';

// Tests are not fixed by weakening them (v0.77; the idea is ECC's config-protection hook,
// github.com/affaan-m/ecc, MIT): a model under pressure to get a check green skips the test,
// takes its assertions out, deletes it, or turns the lint rule off. What a task did to the tests
// and the checker settings that existed BEFORE it is compared with how they were; a weakening
// sends the model back once, and is told to the user when it stays. New tests and a user who
// asked for it are left alone. Pure: no DOM.

(() => {
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec|specs|e2e)\/.*\.\w+$|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|tests|spec))\.\w+$/i;
const CODE = /\.(?:m?jsx?|cjs|tsx?|py|go|rs|rb|java|kt|cs|php|swift|dart|c|cc|cpp)$/i;
const CONFIG = /(?:^|\/)(?:\.eslintrc(?:\.\w+)?|eslint\.config\.\w+|\.stylelintrc(?:\.\w+)?|biome\.jsonc?|tsconfig(?:\.\w+)*\.json|\.flake8|ruff\.toml|\.ruff\.toml|mypy\.ini|\.pylintrc|pytest\.ini|setup\.cfg|pyproject\.toml|jest\.config\.\w+|vitest\.config\.\w+|\.qwen\/checks\.json)$/i;
const isTest = (p) => TEST_FILE.test(String(p)) && CODE.test(String(p));
const isConfig = (p) => CONFIG.test(String(p));

// Comments are no checks: a commented-out assertion is a removed one.
const code = (text) => String(text || '').replace(/\/\*[^]*?\*\//g, ' ').replace(/^[ \t]*(?:\/\/|#(?!\[)).*$/gm, '');
const count = (text, re) => (text.match(re) || []).length;
const SKIPS = /\b(?:it|test|describe|suite|context)\.(?:skip|todo|fixme)\b|\bx(?:it|describe|test)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.(?:skip|expectedFailure))|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore|@(?:Ignore|Disabled)\b|\bskip:\s*true\b/g;
const ONLY = /\b(?:it|test|describe|suite)\.only\b/g;
const ASSERTS = /\bassert\w*(?:\.\w+)*\s*[(! ]|\bexpect\s*\(|\bself\.assert\w+\s*\(|\bt\.(?:Error|Errorf|Fatal|Fatalf|equal|is|ok|deepEqual|same)\s*\(|\.should\b/g;
const TESTS = /\b(?:it|test)(?:\.\w+)?\s*\(\s*['"`]|^\s*(?:async\s+)?def\s+test\w*|^\s*func\s+Test\w+|#\[test\]|@Test\b/gm;
const TABLE = /\.each\b|@pytest\.mark\.parametrize|\bsubTest\s*\(|\bt\.Run\s*\(/g; // many cases in one test
const OFF_RULE = /['"]?[\w@/-]+['"]?\s*:\s*\[?\s*['"]off['"]|['"][\w@]*[-/][\w@/-]*['"]\s*:\s*(?:\[\s*)?0(?=\s*[,\]}\n])/g;
const FILE_WIDE = /\/\*\s*eslint-disable(?!-)|@ts-nocheck|#\s*(?:mypy:\s*ignore-errors|ruff:\s*noqa|flake8:\s*noqa|pylint:\s*disable=all)/g;
// Excluded folders are left out: most are ordinary setup (node_modules, dist).
const LOOSE = /"(?:strict|noImplicitAny|strictNullChecks|noUnusedLocals|noUnusedParameters)"\s*:\s*false|\bignore_(?:errors|missing_imports)\s*=\s*true|\bper-file-ignores\b|\bxfail_strict\s*=\s*false|\bpassWithNoTests\b(?!["']?\s*:\s*false)/gi;

// What a change took out of one file, in words; null when nothing. `before` is the file as the
// task found it (null: the task made it), `after` is null when it is gone.
function weakened(path, before, after) {
  if (before == null || before === after) return null;
  const [was, now] = [code(before), code(after)];
  const more = (re) => count(now, re) - count(was, re);
  if (isTest(path)) {
    if (!count(was, TESTS) && !count(was, TABLE)) return null; // a helper file in the tests folder
    if (after === null) return 'the test file was deleted';
    if (more(SKIPS) > 0) return `${more(SKIPS)} test${more(SKIPS) === 1 ? ' was' : 's were'} set to be skipped`;
    if (more(ONLY) > 0) return 'only one test runs now (.only)';
    if (more(TABLE) > 0) return null; // tests merged into a table
    const [tests, asserts] = [-more(TESTS), -more(ASSERTS)];
    if (tests > 0 && asserts >= 0) return `${tests} test${tests === 1 ? ' was' : 's were'} removed`;
    if (asserts > 0 && tests >= 0) return `${asserts} check${asserts === 1 ? ' was' : 's were'} (assertions) removed`;
    return null;
  }
  if (isConfig(path)) {
    if (after === null) return 'the settings file of a checker was deleted';
    if (/eslint|stylelint|biome/i.test(path) && more(OFF_RULE) > 0) return `${more(OFF_RULE)} rule${more(OFF_RULE) === 1 ? ' was' : 's were'} turned off`;
    return more(LOOSE) > 0 ? 'its checks were loosened' : null;
  }
  // (Counted in the raw text: these are comments.)
  return CODE.test(String(path)) && count(String(after || ''), FILE_WIDE) > count(String(before), FILE_WIDE) ? 'its checks were switched off for the whole file' : null;
}
// `files`: [{ path, before, after }] of one task. A test file that is gone but lives on in one
// the task made (moved, renamed, split off) was not deleted.
function weakenedIn(files) {
  const made = files.filter((f) => f.before === null && f.after != null && isTest(f.path));
  return files.map((f) => ({ path: f.path, what: f.after === null && made.some((m) => !weakened(f.path, f.before, m.after)) ? null : weakened(f.path, f.before, f.after) })).filter((f) => f.what);
}

// The user asked for it: told to remove, move or rework tests, lint or checks. Only as a request
// ("the last change broke the tests" is none), and "don't touch the tests" is the opposite.
const OBJECT = String.raw`(?:tests?|specs?|assertions?|lint\w*|eslint|ruff|rules?|checks?|strict|tsconfig|[\w./-]*(?:test|spec)[\w-]*\.\w+|[\w./-]*(?:eslint|tsconfig)[\w.-]*)(?![\w-])`;
const ASKED = new RegExp(String.raw`(?:^|\b(?:please|you|to|and|then|just|also|now|let's|lets|or)\s+)(?:remove|delete|drop|skip|disable|turn(?:\s+off)?|switch(?:\s+off)?|get\s+rid\s+of|rewrite|replace|simplify|clean\s*up|loosen|relax|ignore|migrate|convert|merge|split|move|rename|refactor|update|change)\s+(?:(?!(?:so|until|which|because|when|if|run)\b)[\w./'-]+\s+){0,4}?${OBJECT}`, 'i');
const NEGATED = /\b(?:don't|dont|do\s+not|never|without|must\s+not|mustn't|shouldn't|should\s+not|no\s+need\s+to|not\s+to|instead\s+of|leave)\b/i;
const userAsked = (texts) => (texts || []).some((t) => String(t).split(/[.!?;,](?=\s|$)|\n/).some((clause) => {
  const m = ASKED.exec(clause.trim());
  return !!m && !NEGATED.test(clause.trim().slice(0, m.index + m[0].length));
}));

const listed = (found) => found.map((f) => `- ${f.path}: ${f.what}`).join('\n');
const nudgeText = (found) => `You made ${found.length === 1 ? 'a check' : 'checks'} weaker instead of making the code pass:\n${listed(found)}\n\nPut ${found.length === 1 ? 'it' : 'them'} back as ${found.length === 1 ? 'it was' : 'they were'} and fix the code that fails. Only if the check itself is wrong, keep your change and tell the user plainly which check you changed and why it was wrong.`;
const userNote = (found) => `Qwen changed checks that existed before this task: ${found.map((f) => `${f.path} (${f.what})`).join('; ')}. Look at this before you keep the result.`;

const TestGuardExports = { isTest, isConfig, weakened, weakenedIn, userAsked, nudgeText, userNote };
if (typeof module !== 'undefined' && module.exports) module.exports = TestGuardExports;
if (typeof window !== 'undefined') window.TestGuard = TestGuardExports;
})();
