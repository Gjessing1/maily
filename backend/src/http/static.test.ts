import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAppShellCsp } from './static.js';

test('app-shell CSP permits consented remote message media but permanently blocks remote fonts', () => {
  const csp = buildAppShellCsp('<script>bootstrap()</script>');
  assert.match(csp, /img-src[^;]*https:/);
  assert.match(csp, /media-src[^;]*https:/);
  assert.match(csp, /font-src 'self' data:/);
  assert.doesNotMatch(csp, /font-src[^;]*https?:/);
  assert.match(csp, /script-src 'self' 'sha256-/);
});

test('app-shell CSP frames only its own origin unless a Termate origin is given', () => {
  assert.match(buildAppShellCsp(''), /frame-src 'self';/);
  const csp = buildAppShellCsp('', ['https://termate.example.com']);
  assert.match(csp, /frame-src 'self' https:\/\/termate\.example\.com;/);
  assert.match(csp, /frame-ancestors 'none'/);
});
