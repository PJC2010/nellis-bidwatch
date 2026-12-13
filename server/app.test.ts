import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';

test('API enforces private auth, JSON writes, and same-origin changes', async () => {
  const app = createApp({ dbPath: ':memory:', startWorker: false, auth: { username: 'owner', password: 'test-password' } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const authorization = `Basic ${Buffer.from('owner:test-password').toString('base64')}`;
  try {
    assert.equal((await fetch(`${base}/api/state`)).status, 401);
    let response = await fetch(`${base}/api/state`, { headers: { authorization } });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.mode, 'simulation');
    assert.equal(state.pool.availableCents, 0);
    response = await fetch(`${base}/api/pool/replenish`, { method: 'POST', headers: { authorization, 'content-type': 'application/json', origin: 'https://evil.invalid' }, body: '{"amountCents":10000}' });
    assert.equal(response.status, 403);
    response = await fetch(`${base}/api/pool/replenish`, { method: 'POST', headers: { authorization, 'content-type': 'text/plain' }, body: '{"amountCents":10000}' });
    assert.equal(response.status, 415);
    response = await fetch(`${base}/api/pool/replenish`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{"amountCents":10000}' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pool.availableCents, 10000);
    response = await fetch(`${base}/api/settings`, { method: 'PATCH', headers: { authorization, 'content-type': 'application/json' }, body: 'null' });
    assert.equal(response.status, 400);
    response = await fetch(`${base}/api/simulation/reset`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pool.availableCents, 10000);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    app.locals.close();
  }
});
