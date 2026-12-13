import { test, expect } from '@playwright/test';
import type { AppState } from '../shared/types';

test('persistent all-in budget survives competing approvals, proxy bidding, and settlement', async ({ request }) => {
  let state: AppState = await (await request.get('/api/state')).json();
  expect(state.mode).toBe('simulation');
  expect(state.pool.availableCents).toBe(0);
  expect(state.emailStatus).toBe('unconfigured');
  const [first, second] = state.listings;
  expect((await request.patch('/api/settings', { data: {
    pickupLocations: [...new Set([first.pickupLocation, second.pickupLocation])], taxRateBps: 825,
  } })).ok()).toBeTruthy();
  expect((await request.post('/api/pool/replenish', { data: { amountCents: 30000 } })).ok()).toBeTruthy();
  for (const listing of [first, second]) {
    expect((await request.post('/api/watches', { data: { listingId: listing.id } })).ok()).toBeTruthy();
  }
  const results = await Promise.all([first, second].map(listing => request.post(`/api/watches/${listing.id}/arm`, { data: { allInCapCents: 20000 } })));
  expect(results.filter(result => result.ok())).toHaveLength(1);
  state = await (await request.get('/api/state')).json();
  expect(state.pool.reservedCents).toBe(20000);
  expect(state.pool.availableCents).toBe(10000);
  const approved = state.watches.find(watch => watch.status === 'armed')!;
  expect((await request.post(`/api/simulation/${approved.listingId}`, { data: { action: 'closing_soon' } })).ok()).toBeTruthy();
  await expect.poll(async () => {
    const latest: AppState = await (await request.get('/api/state')).json();
    return latest.watches.find(watch => watch.listingId === approved.listingId)?.status;
  }).toBe('submitted');
  expect((await request.patch('/api/settings', { data: { paused: true } })).ok()).toBeTruthy();
  expect((await request.post(`/api/watches/${approved.listingId}/disarm`, { data: {} })).ok()).toBeFalsy();
  expect((await request.patch('/api/settings', { data: { taxRateBps: 900 } })).ok()).toBeFalsy();
  expect((await request.post(`/api/simulation/${approved.listingId}`, { data: { action: 'competing_bid' } })).ok()).toBeTruthy();
  expect((await request.post(`/api/simulation/${approved.listingId}`, { data: { action: 'close' } })).ok()).toBeTruthy();
  state = await (await request.get('/api/state')).json();
  expect(state.watches.find(watch => watch.listingId === approved.listingId)?.status).toBe('won');
  expect(state.pool.spentCents).toBeGreaterThan(0);
  expect(state.pool.spentCents).toBeLessThanOrEqual(20000);
  expect(state.pool.reservedCents).toBe(0);
  expect(state.pool.availableCents + state.pool.spentCents).toBe(state.pool.fundedCents);
  expect(state.activity.some(event => /email sent/i.test(event.title))).toBeFalsy();
  await request.patch('/api/settings', { data: { paused: false } });
});
