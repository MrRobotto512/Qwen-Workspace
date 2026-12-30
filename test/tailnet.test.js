'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/renderer/tailnet.js');

const peer = (HostName, DNSName, ip, more = {}) => ({ HostName, DNSName: `${DNSName}.tail1.ts.net.`, OS: 'windows', TailscaleIPs: ['fd7a::1', ip], Online: true, ...more });
const status = { BackendState: 'Running', Self: peer('Shop', 'shop', '100.64.0.1'), Peer: {
  a: peer('Zed', 'zed', '100.64.0.9', { Online: false }),
  b: peer('ALIEN', 'alien', '100.88.91.13'),
  c: peer('iPhone', 'iphone', '100.64.0.3', { OS: 'iOS' }),
  d: { ...peer('us-nyc', 'x', '100.64.0.4'), DNSName: 'us-nyc.mullvad.ts.net.' },
  e: peer('ALIEN', 'alien-1', '100.64.0.5', { OS: 'linux' })
} };
const { peers, self, state } = T.parseStatus(status);

test('the status lists computers only, online first, with their IPv4 address', () => {
  assert.strictEqual(state, 'Running');
  assert.strictEqual(self.name, 'Shop');
  assert.deepStrictEqual(peers.map((p) => [p.name, p.ip, p.online]), [['ALIEN', '100.88.91.13', true], ['alien-1', '100.64.0.5', true], ['Zed', '100.64.0.9', false]]);
  for (const x of [null, {}, 'x', { Peer: { a: null, b: {} } }]) assert.deepStrictEqual(T.parseStatus(x).peers, []);
});

test('a computer is found by any of its names or its address', () => {
  for (const n of ['alien', 'Alien', 'alien.tail1.ts.net', 'alien.tail1.ts.net.', '100.88.91.13']) assert.strictEqual(T.findPeer(n, peers)?.ip, '100.88.91.13', n);
  assert.strictEqual(T.findPeer('alien-1', peers).ip, '100.64.0.5');
  assert.strictEqual(T.findPeer('robot', peers), null);
  assert.strictEqual(T.findPeer('', peers), null);
  assert.strictEqual(T.peerOfUrl('http://100.88.91.13:11434/v1', peers).name, 'ALIEN');
  assert.strictEqual(T.peerOfUrl('not a url', peers), null);
  assert.strictEqual(T.peerOfUrl('http://alien:1', undefined), null);
});

test('what can be typed: a URL, a name, an address, with or without a port', () => {
  assert.deepStrictEqual(T.parseInput(' http://1.2.3.4:11434/ '), { url: 'http://1.2.3.4:11434' });
  assert.deepStrictEqual(T.parseInput('alien'), { host: 'alien', port: 0 });
  assert.deepStrictEqual(T.parseInput('alien:8080'), { host: 'alien', port: 8080 });
  assert.deepStrictEqual(T.parseInput('Shop PC'), { host: 'Shop-PC', port: 0 });
  for (const bad of ['', 'ftp://x', 'a/b', 'a:99999', 'a:b', 'x@y', '-x']) assert.ok(T.parseInput(bad).error, bad);
});

test('a refused connection gives the command that shares Ollama on the tailnet only', () => {
  const h = T.help({ name: 'Alien', error: 'ECONNREFUSED', peer: peers[0] });
  assert.match(h.text, /only serves its own PC/);
  assert.strictEqual(h.command, 'tailscale serve --bg --tcp 11434 tcp://127.0.0.1:11434');
  assert.strictEqual(h.undo, 'tailscale serve --tcp 11434 off');
  assert.match(T.help({ error: 'ECONNREFUSED', peer: peers[1], port: 1234 }).command, /^sudo tailscale serve --bg --tcp 1234 /);
  const lan = T.help({ name: 'nas', error: 'ECONNREFUSED' });
  assert.ok(!lan.command && /Expose Ollama to the network/.test(lan.text) && /without a password/.test(lan.text));
});

test('offline, unknown, silent and name-refusing computers each get their own advice', () => {
  assert.match(T.help({ error: 'ETIMEDOUT', peer: peers[2] }).text, /Zed is offline in Tailscale/);
  assert.match(T.help({ name: 'robot', error: 'ENOTFOUND' }).text, /No computer called robot/);
  assert.match(T.help({ name: 'x', error: 'The operation was aborted due to timeout' }).text, /does not answer/);
  assert.match(T.help({ name: 'Alien', error: 'UND_ERR_SOCKET', peer: peers[0] }).text, /Ollama is not running there: start it on Alien/);
  assert.match(T.help({ name: 'Alien', error: 'HTTP 403', peer: peers[0] }).text, /http:\/\/100\.88\.91\.13:11434/);
});

test('Windows drops such connections without a word: an online computer that is silent gets the command too', () => {
  for (const e of ['The operation was aborted due to timeout', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']) {
    const h = T.help({ name: 'Alien', error: e, peer: peers[0] });
    assert.match(h.command || '', /^tailscale serve --bg --tcp 11434/, e);
    assert.match(h.text, /firewall there or your Tailscale access rules/);
  }
});

test('the advice names the program and the port the node really uses', () => {
  const lm = T.help({ name: 'Mac', error: 'ECONNREFUSED', kind: 'lmstudio', port: 1234 });
  assert.ok(/LM Studio/.test(lm.text) && !/Ollama/.test(lm.text));
  const strata = T.help({ name: 'Alien', error: 'ECONNREFUSED', kind: 'openai', port: 8080, peer: peers[0] });
  assert.ok(!/Ollama/.test(strata.text) && /--tcp 8080 /.test(strata.command));
  const bare = T.help({ name: 'Alien', error: 'ECONNREFUSED', port: 80, noPort: true, peer: peers[0] });
  assert.ok(!bare.command && /http:\/\/100\.88\.91\.13:11434/.test(bare.text));
});

test('one server has one key, however its address was written', () => {
  const k = T.serverKey('http://100.88.91.13:11434', peers);
  for (const u of ['http://alien:11434', 'http://alien.tail1.ts.net:11434/v1', 'http://ALIEN:11434/']) assert.strictEqual(T.serverKey(u, peers), k, u);
  assert.notStrictEqual(T.serverKey('http://alien:8080', peers), k);
  assert.strictEqual(T.serverKey('http://nas', undefined), 'nas:80');
});

test('computers of people one was shared with are not listed', () => {
  assert.strictEqual(T.parseStatus({ Peer: { a: peer('Friend', 'friend', '100.1.1.1', { ShareeNode: true }) } }).peers.length, 0);
});

test('the error that counts is Ollama\'s port, or a refusal when that port is silent', () => {
  assert.strictEqual(T.mainError(['ECONNREFUSED', 'HTTP 403']), 'ECONNREFUSED');
  assert.strictEqual(T.mainError(['ETIMEDOUT', 'ECONNREFUSED']), 'ECONNREFUSED');
  assert.strictEqual(T.mainError(['ETIMEDOUT', 'HTTP 404']), 'ETIMEDOUT');
  assert.strictEqual(T.mainError(['ETIMEDOUT', 'UND_ERR_SOCKET']), 'UND_ERR_SOCKET');
  assert.strictEqual(T.mainError([]), '');
});
