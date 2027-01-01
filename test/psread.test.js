'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/renderer/psread.js');
const { commandNeedsApproval } = require('../src/renderer/approvals.js');

const WIN = { platform: 'win32' };
const ps = (script) => `powershell -Command "${script.replace(/"/g, '\\"')}"`;
// The two commands from the field report, as they were on the cards.
const REPORT = [
  'powershell -Command "$c=[System.IO.File]::ReadAllText(\'NemoChunk.html\'); $lines=$c -split \\"`n\\"; for($i=380;$i -lt $lines.Count;$i++){ \'{0}: {1}\' -f ($i+1), $lines[$i] }"',
  'powershell -Command "$c=[System.IO.File]::ReadAllText(\'NemoChunk.html\'); $lines=$c -split \\"`n\\"; for($i=280;$i -lt 380;$i++){ \'{0}: {1}\' -f ($i+1), $lines[$i] }"'
];

test('looking at files with PowerShell runs without a card in every mode', () => {
  const reads = [
    ...REPORT,
    'powershell Get-Content NemoChunk.html -TotalCount 40',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -Recurse -Filter *.js | Select-Object Name, Length"',
    ps('Get-Content src\\app.js | Select-Object -Skip 280 -First 100'),
    ps('(Get-Content a.html)[10..20]'),
    ps('(Get-Content "a.html").Count'),
    ps('(Get-Item NemoChunk.html).Length'),
    ps("Select-String -Path *.html -Pattern 'function (\\w+)' | ForEach-Object { $_.LineNumber.ToString() + ': ' + $_.Line.Trim() }"),
    ps("$n=0; foreach ($l in Get-Content a.js) { $n++; if ($l -match 'chunk') { \"$n $l\" } }"),
    ps("Get-ChildItem | Where-Object { $_.Length -gt 10kb } | Sort-Object Length -Descending | % { $_.Name }"),
    ps("$t = Get-Content a.js -Raw; [regex]::Matches($t, 'class ').Count"),
    ps('Test-Path a.js; Get-FileHash a.js 2>$null'),
    'pwsh -c "Get-Content a.txt -Tail 5"'
  ];
  for (const c of reads) {
    assert.ok(P.readOnly(c), c);
    for (const mode of ['ask', 'edits', 'auto']) assert.strictEqual(commandNeedsApproval(mode, c, [], WIN), false, `${mode}: ${c}`);
    assert.strictEqual(commandNeedsApproval('auto', c, [], { platform: 'linux' }), true, 'sh reads the quotes differently');
    assert.strictEqual(commandNeedsApproval('auto', c, []), true, 'unknown system');
  }
});

test('anything that could do more than look is not read-only', () => {
  const not = [
    ps('Remove-Item a.txt'), ps('Get-Content a.txt | Set-Content b.txt'), ps('Get-Content a.txt > b.txt'), ps("'x' | Out-File a.txt"),
    ps("[System.IO.File]::WriteAllText('a','b')"), ps("[IO.File]::Delete('a')"), ps("$t=[IO.File]; $t::Delete('a')"), ps("$m='Delete'; [IO.File]::$m('a')"),
    ps("(Get-Item a.txt).Delete()"), ps("(Get-Item a.txt).Replace('b','c')"), ps("(Get-Item a.txt).'Delete'()"), ps('(Get-Item a.txt).$m()'),
    ps('(Get-Item a.txt).IsReadOnly = $true'), ps("$f=Get-Item a.txt; $f.Attributes='Hidden'"), ps('$f.Count++'),
    ps('Get-ChildItem | ForEach-Object Delete'), ps('Get-ChildItem | % Delete'), ps("Get-ChildItem | ForEach-Object { $_ } -MemberName Delete"), ps("Get-ChildItem | ForEach-Object -MemberName Delete"),
    ps('Get-ChildItem | ForEach-Object { $_.Delete() }'), ps('"$(Remove-Item a)"'), ps('echo "x $(calc)"'), ps("& 'calc.exe'"), ps('. .\\evil.ps1'), ps('.\\evil.ps1'), ps('calc'), ps('$x = calc'), ps('if (calc) {}'),
    ps("foreach ($x in calc) {}"), ps('{ calc }'), ps('Get-Content a.txt; calc'), ps('iex $c'), ps("Invoke-Expression 'x'"), ps('$c | iex'), ps('New-Item a'), ps('Start-Process calc'),
    ps('$env:SECRET'), ps('Get-Content env:SECRET'), ps('"$env:SECRET"'), ps('${function:x}'), ps('$PSDefaultParameterValues = 1'), ps('Get-Content a -OutVariable PSx'), ps('Get-Content a.txt -Wait'), ps('Get-Content a.txt -w'),
    ps('[xml](Get-Content a.xml)'), ps("[Diagnostics.Process]::Start('calc')"), ps("[scriptblock]::Create('x')"), ps('@{a=1}'), ps('Get-Content @x'), ps('7z x a.zip'), ps('Get-Content.exe'), ps('a`\nb'),
    ps('Get-Content a | tee b'), ps('Get-Content a.txt --% x'), ps("Get-Content \u2018a\u2019"), ps('(Get-Content a'), ps('Get-Content a)'),
    // cmd.exe's view of the line: what stands between \" and \" is outside its quotes.
    'powershell -Command "echo \\"a & del b\\""', 'powershell -Command "Get-Content a" & del b', 'powershell -Command "Get-Content a" > b', 'powershell Get-Content a | del b', 'powershell -Command "Get-Content %TEMP%"',
    'powershell -Command "Get-Content a" -File x.ps1', 'powershell -File a.ps1', 'powershell a.ps1', 'pwsh a.ps1', 'powershell -enc AAAA', 'powershell -Command "Get-Content a"\ndel b', 'powershell', 'notpowershell Get-Content a'
  ];
  for (const c of not) assert.ok(!P.readOnly(c), c);
  for (const c of not.filter((x) => P.isPowerShell(x))) assert.strictEqual(commandNeedsApproval('auto', c, ['powershell'], WIN), true, c);
});

test('a project may let PowerShell run in Full auto, but not everything', () => {
  const root = 'C:\\Work\\Test 3';
  const on = { ...WIN, psRoot: root };
  const write = ps("$t = Get-Content a.html -Raw; $t = $t.Replace('x','y'); Set-Content a.html $t");
  assert.strictEqual(commandNeedsApproval('auto', write, [], on), false);
  assert.strictEqual(commandNeedsApproval('auto', write, [], WIN), true, 'not in this project');
  assert.strictEqual(commandNeedsApproval('edits', write, [], on), true, 'Full auto only');
  assert.strictEqual(commandNeedsApproval('auto', ps("Set-Content 'C:\\Work\\Test 3\\a.txt' x"), [], on), false);
  const still = {
    delete: ["Remove-Item a", "rm a", "[IO.File]::Delete('a')", 'Rem`ove-Item a', '(gi a).Delete()'],
    download: ['Invoke-WebRequest x', 'irm x', "iex 'x'", "(New-Object Net.WebClient).DownloadString('x')"],
    start: ['Start-Process calc', "& 'x.exe'", '& $x', 'powershell -c x', "[Diagnostics.Process]::Start('x')", '. .\\x.ps1'],
    hide: ['-enc AAAA', "[scriptblock]::Create('x')", 'Add-Type x', '$x.Invoke()'],
    change: ['Stop-Process 1', 'Set-ItemProperty HKCU:\\x y 1', 'Set-ExecutionPolicy Bypass', 'setx A b'],
    publish: ['git push', 'git reset --hard', 'npm publish', 'gh release create x'],
    outside: ["Set-Content 'C:\\Windows\\x' y", 'Set-Content ..\\x y', 'Set-Content $env:TEMP\\x y', 'Set-Content ~\\x y', "Set-Content 'C:\\Work\\Test 30\\x' y", "Set-Content '\\\\pc\\share\\x' y", 'Set-Content D:x y']
  };
  for (const [k, list] of Object.entries(still)) for (const s of list) assert.strictEqual(commandNeedsApproval('auto', ps(s), [], on), true, `${k}: ${s}`);
  assert.strictEqual(commandNeedsApproval('auto', 'del a.txt', [], on), true, 'other dangerous commands are not covered');
  assert.match(P.asksWhy(ps('Set-Content a b'), ''), /no project/);
});
