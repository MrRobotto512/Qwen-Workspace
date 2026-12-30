'use strict';

// Adding a computer by name (v0.70). Tailscale already knows the user's computers: `tailscale
// status --json` lists each with its name, its fixed 100.x address and whether it is online.
// QWS shows those names and connects by the address: a name needs Tailscale's DNS switched on,
// and an Ollama that only serves its own PC refuses requests sent to a name it does not know
// (server/routes.go allowedHost) but takes its own Tailscale address.
// Pure: no DOM, no network.

(() => {
// Where the model servers QWS knows listen: Ollama, LM Studio, Strata / llama.cpp.
const PORTS = [11434, 1234, 8080];
const NOT_COMPUTERS = /^(ios|android|tvos|ipados|watchos)$/i;
const OS_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

const firstV4 = (ips) => (Array.isArray(ips) ? ips : []).find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(String(x))) || (Array.isArray(ips) ? ips[0] : '') || '';

function parsePeer(p) {
  const dns = String(p?.DNSName || '').replace(/\.$/, '');
  const host = String(p?.HostName || '');
  // The Tailscale name is unique (alien, alien-1); the computer's own spelling of it reads better.
  const short = dns.split('.')[0];
  const name = host && host.toLowerCase().replace(/[^a-z0-9]+/g, '-') === short ? host : short || host;
  return { name, short, host, dns, ip: String(firstV4(p?.TailscaleIPs)), os: String(p?.OS || ''), online: p?.Online === true };
}

// The status JSON -> { state, self, peers }: the user's computers, online ones first. Phones and
// the exit servers of a VPN add-on (Mullvad) cannot run a model server and are left out.
function parseStatus(json) {
  if (!json || typeof json !== 'object') return { state: 'unknown', self: null, peers: [] };
  const peers = Object.values(json.Peer || {}).map(parsePeer)
    .filter((p) => p.name && p.ip && !NOT_COMPUTERS.test(p.os) && !/\.mullvad\.ts\.net$/i.test(p.dns))
    .sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
  return { state: String(json.BackendState || 'unknown'), self: json.Self ? parsePeer(json.Self) : null, peers };
}

const osName = (p) => OS_NAMES[String(p?.os || '').toLowerCase()] || p?.os || '';

// What was typed: a full URL, or a computer's name or address with an optional port.
// { url } | { host, port } | { error }
function parseInput(text) {
  const t = String(text || '').trim().replace(/\/+$/, '');
  if (!t) return { error: 'Type a computer\'s name (alien) or its address.' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return /^https?:\/\/[^/\s]+/i.test(t) ? { url: t } : { error: 'Only http:// and https:// addresses work.' };
  const m = /^([^:/\s][^:/]*)(?::(\d{1,5}))?$/.exec(t);
  const host = m?.[1].trim().replace(/\s+/g, '-');
  const port = m?.[2] ? Number(m[2]) : 0;
  if (!m || !/^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/i.test(host) || port > 65535) return { error: `"${t}" is not a computer name or an address.` };
  return { host, port };
}

// The computer a typed name or address means, or null.
function findPeer(host, peers) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return null;
  const list = (peers || []).filter(Boolean);
  return list.find((p) => p.ip === h || p.dns.toLowerCase() === h || p.short.toLowerCase() === h)
    || list.find((p) => p.host.toLowerCase().replace(/\s+/g, '-') === h) || null;
}
function peerOfUrl(url, peers) {
  try {
    return findPeer(new URL(url).hostname, peers);
  } catch {
    return null;
  }
}

const refused = (e) => /ECONNREFUSED/i.test(e);
const silent = (e) => /TIMEOUT|TIMEDOUT|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN/i.test(e);

// Why a computer could not be used, and what to do about it there. `error` is the check's error
// text. { text, command?, undo?, more? }
function help({ name, error, peer, port = 11434 } = {}) {
  const e = String(error || '');
  const who = name || peer?.name || 'That computer';
  if (peer && !peer.online && !refused(e)) return { text: `${who} is offline in Tailscale. Turn it on (or wake it) and check that Tailscale is connected there, then try again.` };
  if (refused(e)) {
    const text = `${who} can be reached, but nothing there accepts the connection. Either Ollama is not running on ${who}, or it only serves its own PC, which is how Ollama comes.`;
    if (!peer) return { text: `${text} Start Ollama there. If it is running: in the Ollama app on ${who}, open Settings and turn on "Expose Ollama to the network". That lets anyone on its network use it, without a password.` };
    const cli = /^linux$/i.test(peer.os) ? 'sudo tailscale' : /^macos$/i.test(peer.os) ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : 'tailscale';
    return {
      text: `${text} Start Ollama there, then run this once on ${who}. It shares Ollama with the devices on your Tailscale network only, and stays on after a restart:`,
      command: `${cli} serve --bg --tcp ${port} tcp://127.0.0.1:${port}`,
      undo: `${cli} serve --tcp ${port} off`
    };
  }
  if (/HTTP 403/.test(e)) return { text: `${who} answers, but its Ollama refuses requests sent to this name. Use its address${peer ? ` instead: http://${peer.ip}:${port}` : ' instead of its name'}.` };
  if (/ENOTFOUND|EAI_AGAIN/i.test(e)) return { text: `No computer called ${who} was found. Check the spelling, or that Tailscale is running on both computers.` };
  if (silent(e)) return { text: `${who} does not answer. It may be asleep, or a firewall there (or your Tailscale access rules) blocks port ${port}.` };
  return { text: `${who} could not be used: ${e || 'no answer'}.` };
}

// The error that counts when no port had a model server: the first port's (Ollama's), unless it
// was silent while another was refused, which proves the computer is there.
function mainError(errors) {
  const list = (errors || []).map((e) => String(e || ''));
  return (silent(list[0] || '') && list.find(refused)) || list[0] || '';
}

const TailnetExports = { PORTS, parseStatus, osName, parseInput, findPeer, peerOfUrl, help, mainError };
if (typeof module !== 'undefined' && module.exports) module.exports = TailnetExports;
if (typeof window !== 'undefined') window.Tailnet = TailnetExports;
})();
