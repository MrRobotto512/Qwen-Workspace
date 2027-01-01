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

const count = (text, re) => (String(text || '').match(re) || []).length;
const SKIPS = /\b(?:it|test|describe|suite|context)\.(?:skip|todo|fixme)\b|\bx(?:it|describe|test)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.(?:skip|expectedFailure))|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore|@(?:Ignore|Disabled)\b|\bskip:\s*true\b/g;
const ONLY = /\b(?:it|test|describe|suite)\.only\b/g;
const ASSERTS = /\bassert\w*(?:\.\w+)*\s*[(! ]|\bexpect\s*\(|\bself\.assert\w+\s*\(|\bt\.(?:Error|Errorf|Fatal|Fatalf|equal|is|ok|deepEqual|same)\s*\(|\.should\b/g;
const TESTS = /\b(?:it|test)(?:\.\w+)?\s*\(\s*['"`]|^\s*(?:async\s+)?def\s+test\w*|^\s*func\s+Test\w+|#\[test\]|@Test\b/gm;
const OFF_RULE = /['"]?[\w@/-]+['"]?\s*:\s*\[?\s*(?:['"]off['"]|0(?=\s*[,\]}\n]))/g;
const FILE_WIDE = /\/\*\s*eslint-disable(?!-)|@ts-nocheck|#\s*(?:type:\s*ignore-errors|mypy:\s*ignore-errors|ruff:\s*noqa|flake8:\s*noqa|pylint:\s*disable=all)/g;
const LOOSE = /"(?:strict|noImplicitAny|strictNullChecks|noUnusedLocals|noUnusedParameters)"\s*:\s*false|\bignore(?:_errors|_missing_imports|Patterns|s)?\b|\b(?:extend-)?exclude\b|\bper-file-ignores\b|\bxfail_strict\s*=\s*false|\bpassWithNoTests\b/g;

// What a change took out of one file, in words; null when nothing. `before` is the file as the
// task found it (null: the task made it), `after` is null when it is gone.
function weakened(path, before, after) {
  if (before == null || before === after) return null;
  const more = (re) => count(after, re) - count(before, re);
  if (isTest(path)) {
    if (after === null) return 'the test file was deleted';
    if (more(SKIPS) > 0) return `${more(SKIPS)} test${more(SKIPS) === 1 ? ' was' : 's were'} set to be skipped`;
    if (more(ONLY) > 0) return 'only one test runs now (.only)';
    const [tests, asserts] = [-more(TESTS), -more(ASSERTS)];
    if (tests > 0 && asserts >= 0) return `${tests} test${tests === 1 ? ' was' : 's were'} removed`;
    if (asserts > 0 && tests >= 0) return `${asserts} check${asserts === 1 ? ' was' : 's were'} (assertions) removed`;
    return null;
  }
  if (isConfig(path)) {
    if (after === null) return 'the settings file of a checker was deleted';
    if (more(OFF_RULE) > 0) return `${more(OFF_RULE)} rule${more(OFF_RULE) === 1 ? ' was' : 's were'} turned off`;
    if (more(LOOSE) > 0) return 'its checks were loosened or files were excluded from them';
    return null;
  }
  return CODE.test(String(path)) && more(FILE_WIDE) > 0 ? 'its checks were switched off for the whole file' : null;
}

// The user asked for it: a request about tests, lint or checks that removes or rewrites them.
const ASKED = /\b(?:remove|delete|drop|skip|disable|turn(?:ing)?\s+off|switch\s+off|rewrite|replace|simplify|clean\s*up|loosen|relax|ignore|migrate|refactor|update|change)\s+(?:[\w'-]+\s+){0,3}?(?:tests?|specs?|assertions?|lint\w*|eslint|ruff|rules?|checks?|strict|tsconfig|type\s*check\w*)\b/i;
const userAsked = (texts) => (texts || []).some((t) => ASKED.test(String(t)));

const listed = (found) => found.map((f) => `- ${f.path}: ${f.what}`).join('\n');
const nudgeText = (found) => `You made ${found.length === 1 ? 'a check' : 'checks'} weaker instead of making the code pass:\n${listed(found)}\n\nPut ${found.length === 1 ? 'it' : 'them'} back as ${found.length === 1 ? 'it was' : 'they were'} and fix the code that fails. Only if the check itself is wrong, keep your change and tell the user plainly which check you changed and why it was wrong.`;
const userNote = (found) => `Qwen changed checks that existed before this task: ${found.map((f) => `${f.path} (${f.what})`).join('; ')}. Look at this before you keep the result.`;

const TestGuardExports = { isTest, isConfig, weakened, userAsked, nudgeText, userNote };
if (typeof module !== 'undefined' && module.exports) module.exports = TestGuardExports;
if (typeof window !== 'undefined') window.TestGuard = TestGuardExports;
})();
