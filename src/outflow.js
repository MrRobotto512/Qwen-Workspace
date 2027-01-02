'use strict';

// What a command prints, on its way to the terminal (v0.81). A field report: a command that
// listed a whole drive sent millions of lines to the window, which froze at 8.5 GB of memory.
// The first part of a command's output is shown in full; after that the pieces are gathered and
// only the newest are sent, ten times a second. What Qwen gets is not touched by this.

const EVERY_MS = 100;
const FREE = 300_000; // characters of a command shown in full
const PER_SEND = 12_000;
const FLOOD = 50 * 1024 * 1024; // a command that prints this much is stopped

function outflow(send, { later = setTimeout } = {}) {
  let held = '';
  let skipped = 0;
  let sent = 0;
  let waiting = false;
  const room = () => Math.max(PER_SEND, FREE - sent);
  const flush = () => {
    waiting = false;
    if (!held) return;
    const keep = room();
    if (held.length > keep) { skipped += held.length - keep; held = held.slice(-keep); }
    const t = (skipped ? `\n[... ${skipped.toLocaleString('en-US')} characters not shown ...]\n` : '') + held;
    sent += held.length;
    held = '';
    skipped = 0;
    send(t);
  };
  return {
    add(text) {
      held += text;
      const keep = room();
      if (held.length > keep * 2) {
        skipped += held.length - keep;
        held = held.slice(-keep);
      }
      if (!waiting) { waiting = true; later(flush, EVERY_MS); }
    },
    flush
  };
}

module.exports = { outflow, FLOOD, PER_SEND, FREE };
