'use strict';

// The same command again and again (v0.81), and what the model is told about the files a command
// changed (src/cmdfiles.js). A field report: one script, which said "ok" and did harm, ran some
// sixty times in a row; five reminders did not help. Like the reads (rereads.js): the same
// command with the same outcome is not run a fourth time unless a file changed in between.
// Pure: no DOM.

(() => {
const REFUSE = 4;
// Asking again is the point of these: waiting for something, or looking at what runs.
const WAITS = /\b(?:sleep|timeout|Start-Sleep|Wait-\w+|ping|curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Test-NetConnection|Get-NetTCPConnection|netstat|tasklist|Get-Process|Get-Service|ps|docker|kubectl|adb|gh|ssh|systemctl|nvidia-smi|ollama)\b|\bgit\s+(?:fetch|ls-remote)\b/i;
const PAUSE = /^\s*(?:sleep|timeout|ping|(?:powershell(?:\.exe)?\s+(?:-\w+\s+)*["']?)?Start-Sleep)\b/i;

const keyOf = (command) => String(command || '').replace(/\s+/g, ' ').trim();

// Which run the next one would be, with the outcome of the last unchanged.
const next = (watch, command) => (WAITS.test(command) ? 1 : (watch[keyOf(command)]?.times || 0) + 1);

// A command ran. `print`: a fingerprint of its result. `changed`: it changed files.
function note(watch, command, print, changed) {
  const key = keyOf(command);
  if (PAUSE.test(command)) worked(watch); // time has passed
  const had = watch[key];
  const times = had && had.print === print ? had.times + 1 : 1;
  // A change starts the others anew, unless this command is itself going round.
  if (changed && times < 2) worked(watch);
  watch[key] = { print, times };
  return times;
}
// What a run came out as. Only what differs from run to run by itself is masked: times, dates,
// addresses, ports. "500 left" after "1000 left" is another outcome.
function outcome(code, output) {
  return `${code}\n${String(output || '').replace(/\(node:\d+\)/g, '(node:#)').replace(/\bpid[\s:=#]*\d+/gi, 'pid #').replace(/0x[0-9a-f]{4,}/gi, '#').replace(/\d{4}-\d\d-\d\d[T ]?|\b\d{1,2}:\d\d(?::\d\d)?(?:[.,]\d+)?(?:\s*[AP]M)?|\b\d+(?:[.,]\d+)?\s*(?:ms|s|sec|seconds|µs|min)\b|(?<=localhost:|127\.0\.0\.1:)\d+/gi, '#').replace(/\s+/g, ' ').trim()}`;
}
// A file was changed by an edit, the user answered, something was installed: what ran before may come out differently now.
function worked(watch) {
  for (const k of Object.keys(watch)) delete watch[k];
}

const short = (command) => { const k = keyOf(command); return k.length > 90 ? `${k.slice(0, 87)}...` : k; };
const refusal = (command, times) => `Not run: you have run this exact command ${times - 1} times and it came out the same each time. Running it again changes nothing. ${SCRIPT_EDIT.test(command) ? 'To change a file, read the lines with read_file, then change them with edit_file. ' : ''}If its job is done, go on to the next step of the plan; if not, do something different.`;
const unstickText = (command) => `You were running the same command in circles (${short(command)}), so the repeats were taken out of this conversation. Look at what the project needs next: read the part of the file it is about with read_file, make one change with edit_file, and check it with test_app. If this step is already done, mark it completed in the plan and go on.`;

// A script that writes files: where edit_file would have checked the text.
const SCRIPT_EDIT = /writeFile|Set-Content|Out-File|WriteAll(?:Text|Lines)|\bsed\s+-i|write_text|\bopen\([^)]*['"][wa]b?['"]/i;
// Folders whose files are not watched: nothing can be said about a write there.
const UNWATCHED = /(?:^|[\s"'`/\\(])(?:node_modules|\.git|dist|build|out|target|bin|obj|coverage|\.cache|\.next|venv|\.venv)[/\\]|\.\.[/\\]|%TEMP%|\$env:TEMP|tmpdir|\/tmp\//i;
const count = (t) => (t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0);

// What to add to the result of a command: what became of the files.
function filesNote(command, change) {
  if (!change) return '';
  const { files = [], more = 0, touched = 0, complete = true } = change;
  const back = files.filter((f) => f.left !== undefined);
  const out = [];
  for (const f of back) {
    out.push(f.restored
      ? `[QWS: this command replaced ${f.path} (${count(f.before)} lines) with only ${f.left} lines, so most of the file was lost. QWS put the file back as it was; none of the command's changes to it remain. A script that cuts out a part must write the whole file again. Use edit_file instead: it replaces only the text you name. To really shorten the file, use write_file.]`
      : `[QWS: this command left only ${f.left} of the ${count(f.before)} lines of ${f.path}, and the file could not be put back. Tell the user: the old text can be restored under Changes.]`);
  }
  const rest = files.filter((f) => f.left === undefined);
  if (rest.length) {
    const say = (f) => (f.before === null ? `${f.path} (new, ${count(f.after)} lines)` : f.after === null ? `${f.path} (deleted)` : `${f.path} (${count(f.before)} → ${count(f.after)} lines)`);
    out.push(`[QWS: files changed by this command: ${rest.slice(0, 8).map(say).join(', ')}${rest.length + more > 8 ? ` and ${rest.length + more - 8} more` : ''}.]`);
  } else if (!back.length && !touched && complete && SCRIPT_EDIT.test(command) && !UNWATCHED.test(command)) out.push('[QWS: no project file was changed by this command. If it was meant to change one, the text it looked for is not there: read the lines with read_file and use edit_file.]');
  return out.length ? `\n${out.join('\n')}` : '';
}

const CmdRepeatExports = { outcome, REFUSE, keyOf, next, note, worked, refusal, unstickText, filesNote, SCRIPT_EDIT, short };
if (typeof module !== 'undefined' && module.exports) module.exports = CmdRepeatExports;
if (typeof window !== 'undefined') window.CmdRepeat = CmdRepeatExports;
})();
