'use strict';

// What a command prints, on its way to the terminal (v0.81). A field report: a command that
// listed a whole drive sent millions of lines to the window, which froze at 8.5 GB of memory.
// The pieces are gathered and sent ten times a second, the newest part only when there is more
// than anyone could read; what Qwen gets is not touched by this.

const EVERY_MS = 100;
const PER_SEND = 12_000; // characters
const FLOOD = 50 * 1024 * 1024; // a command that prints this much is stopped

function outflow(send, { later = setTimeout } = {}) {
  let held = '';
  let skipped = 0;
  let waiting = false;
  const flush = () => {
    waiting = false;
    if (!held) return;
    const t = (skipped ? `\n[... ${skipped.toLocaleString('en-US')} characters not shown ...]\n` : '') + held;
    held = '';
    skipped = 0;
    send(t);
  };
  return {
    add(text) {
      held += text;
      if (held.length > PER_SEND * 2) {
        skipped += held.length - PER_SEND;
        held = held.slice(-PER_SEND);
      }
      if (!waiting) { waiting = true; later(flush, EVERY_MS); }
    },
    flush
  };
}

module.exports = { outflow, FLOOD, PER_SEND };
