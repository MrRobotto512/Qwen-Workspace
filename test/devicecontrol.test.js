'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/renderer/devicecontrol.js');
const S = require('../src/monitorshare.js');

test('a project has a name and nothing else', () => {
  for (const [a, b] of [['My Game', 'My Game'], ['  a   b ', 'a b'], ['Über-App_2', 'Über-App_2'], ['x...', 'x']]) assert.strictEqual(C.folderName(a), b);
  for (const bad of ['', '.', '..', '../x', 'a/b', 'a\\b', 'C:x', 'con', 'NUL.txt', 'COM¹', 'lpt².a', 'a\nb/c', '-rf', '$(x)', 'a"b', 'x'.repeat(61), null, {}]) assert.strictEqual(C.folderName(bad), '', String(bad));
});
test('recent projects without their paths', () => {
  const p = C.projectsOf(['C:\\Users\\me\\Games\\City', '/home/me/app'], '/home/me/app', (x) => `#${x.length}`);
  assert.deepStrictEqual(p, [{ id: '#22', name: 'City', in: 'Games', open: false }, { id: '#12', name: 'app', in: 'me', open: true }]);
});
test('the addresses at home and away', () => {
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  const a = S.ownAddresses({ Ethernet: [v4('192.168.1.20'), { family: 'IPv6', address: 'fe80::1' }], Tailscale: [v4('100.88.91.13')], 'vEthernet (WSL)': [v4('172.20.0.1')], docker0: [v4('172.17.0.1')], lo: [v4('127.0.0.1', true)], Public: [v4('8.8.8.8')] });
  assert.deepStrictEqual(a, { home: ['192.168.1.20'], away: '100.88.91.13' });
  assert.deepStrictEqual(S.ownAddresses({}), { home: [], away: '' });
});
