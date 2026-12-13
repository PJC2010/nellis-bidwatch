import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Activity, AppState, Listing, SavedSearch, Settings, Watch } from '../shared/types.js';
import { allInCost, AppError, matchesSearch, MAX_MONEY_CENTS, maxBidForCap, money, settingsPatch, stringList, textInput } from './domain.js';
import { DEMO_LOCATIONS, demoListings } from './seed.js';

export interface EmailJob {
  id: string;
  recipient: string;
  subject: string;
  body: string;
  state: 'queued' | 'sending' | 'sent' | 'failed';
  attempts: number;
  nextAttemptAt: number;
}

interface DatabaseState {
  settings: Settings;
  fundedCents: number;
  spentCents: number;
  listings: Listing[];
  watches: Watch[];
  searches: SavedSearch[];
  activity: Activity[];
  seenMatches: string[];
  leader: Record<string, boolean>;
  outbox: EmailJob[];
}

function emptyWatch(listingId: string): Watch {
  return { listingId, status: 'watching', allInCapCents: null, maxBidCents: null, reservedCents: 0, submittedAt: null };
}

export class Store {
  readonly db: DatabaseSync;
  private clock: () => number;
  private smtpReady: boolean;

  constructor(path: string, options: { now?: () => number; smtpReady?: boolean } = {}) {
    this.clock = options.now ?? Date.now;
    this.smtpReady = options.smtpReady ?? false;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)');
    const now = this.clock();
    const initial: DatabaseState = {
      settings: { pickupLocations: [], email: '', emailEnabled: false, taxRateBps: null, bidWindowSeconds: 120, paused: false },
      fundedCents: 0, spentCents: 0, listings: demoListings(now), watches: [], searches: [],
      activity: [{ id: randomUUID(), type: 'system', title: 'Your workspace is ready', detail: 'Sample auctions are available to try. No Nellis account is connected and no real bids can be placed.', createdAt: new Date(now).toISOString(), listingId: null }],
      seenMatches: [], leader: {}, outbox: [],
    };
    this.db.prepare('INSERT OR IGNORE INTO app_state (id, body) VALUES (1, ?)').run(JSON.stringify(initial));
    this.transaction(state => {
      for (const job of state.outbox.filter(job => job.state === 'sending')) {
        job.state = 'failed';
        this.event(state, 'email', 'Email delivery status unknown', 'The app restarted while an email was being delivered. It will not resend that email automatically.', null, false);
      }
    });
  }

  close() { this.db.close(); }

  private read(): DatabaseState {
    const row = this.db.prepare('SELECT body FROM app_state WHERE id = 1').get() as { body: string };
    return JSON.parse(row.body) as DatabaseState;
  }

  private reserved(state: DatabaseState): number { return state.watches.reduce((sum, watch) => sum + watch.reservedCents, 0); }

  private transaction<T>(action: (state: DatabaseState) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const state = this.read();
      const before = JSON.stringify(state);
      const result = action(state);
      const reserved = this.reserved(state);
      if (!Number.isSafeInteger(state.fundedCents) || !Number.isSafeInteger(state.spentCents) || !Number.isSafeInteger(reserved) || state.fundedCents < state.spentCents + reserved || reserved < 0 || state.spentCents < 0) {
        throw new Error('Budget invariant violated');
      }
      const after = JSON.stringify(state);
      if (before !== after) this.db.prepare('UPDATE app_state SET body = ? WHERE id = 1').run(after);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private event(state: DatabaseState, type: string, title: string, detail: string, listingId: string | null = null, notify = true) {
    const event: Activity = { id: randomUUID(), type, title, detail, listingId, createdAt: new Date(this.clock()).toISOString() };
    state.activity.unshift(event);
    state.activity = state.activity.slice(0, 500);
    if (notify && this.smtpReady && state.settings.emailEnabled && state.settings.email) {
      state.outbox.push({ id: event.id, recipient: state.settings.email, subject: `[Bidwatch simulation] ${title}`, body: `${detail}\n\nSimulation only. These are sample auctions; no real Nellis bids have been placed.`, state: 'queued', attempts: 0, nextAttemptAt: this.clock() });
      state.outbox = state.outbox.filter(job => job.state === 'queued' || job.state === 'sending' || job.nextAttemptAt > this.clock() - 7 * 86400_000);
    }
  }

  private listing(state: DatabaseState, id: string): Listing {
    const result = state.listings.find(listing => listing.id === id);
    if (!result) throw new AppError('Listing not found.', 404);
    return result;
  }

  private watch(state: DatabaseState, id: string): Watch {
    const result = state.watches.find(watch => watch.listingId === id);
    if (!result) throw new AppError('Watch this item before approving automatic bidding.', 404);
    return result;
  }

  private scanMatches(state: DatabaseState) {
    for (const search of state.searches) {
      for (const listing of state.listings) {
        const key = `${search.id}:${listing.id}`;
        if (state.seenMatches.includes(key) || !matchesSearch(listing, search, state.settings)) continue;
        state.seenMatches.push(key);
        this.event(state, 'match', 'A saved search found a match', `${listing.title} matches “${search.name}” at ${listing.pickupLocation}. Review it and approve a cap to enable simulated bidding.`, listing.id);
      }
    }
  }

  state(): AppState {
    const state = this.read();
    const reservedCents = this.reserved(state);
    return {
      mode: 'simulation',
      connection: { status: 'not_connected', message: 'No live Nellis connection. Listings, bids, and results in this workspace are simulated.' },
      emailStatus: this.smtpReady ? 'ready' : 'unconfigured',
      pool: { fundedCents: state.fundedCents, spentCents: state.spentCents, reservedCents, availableCents: state.fundedCents - state.spentCents - reservedCents },
      settings: state.settings,
      locations: [...new Set([...DEMO_LOCATIONS, ...state.settings.pickupLocations])],
      listings: state.listings, watches: state.watches, searches: state.searches, activity: state.activity,
      serverTime: new Date(this.clock()).toISOString(),
    };
  }

  replenish(value: unknown) {
    const amount = money(value, 'Replenishment');
    this.transaction(state => {
      if (state.fundedCents + amount > MAX_MONEY_CENTS) throw new AppError('The total spending pool cannot exceed $1,000,000.');
      state.fundedCents += amount;
      this.event(state, 'budget', 'Spending pool replenished', `$${(amount / 100).toFixed(2)} added to your simulated spending pool. This records a budget and does not move money.`, null, false);
    });
    return this.state();
  }

  updateSettings(input: unknown) {
    this.transaction(state => {
      const next = settingsPatch(state.settings, input);
      if (next.taxRateBps !== state.settings.taxRateBps && this.reserved(state) > 0) throw new AppError('Disarm unsubmitted items and wait for submitted auctions to finish before changing the tax rate.', 409);
      const removed = state.settings.pickupLocations.filter(location => !next.pickupLocations.includes(location));
      if (removed.length) {
        for (const watch of state.watches) {
          if (watch.status === 'armed' && removed.includes(this.listing(state, watch.listingId).pickupLocation)) {
            watch.status = 'watching'; watch.reservedCents = 0; watch.maxBidCents = null; watch.allInCapCents = null;
            this.event(state, 'bid', 'Item disarmed after location change', 'Its pickup location was removed from your preferences, so its unsubmitted budget was released.', watch.listingId, false);
          }
        }
      }
      const pauseChanged = next.paused !== state.settings.paused;
      state.settings = next;
      if (pauseChanged) this.event(state, 'system', next.paused ? 'Automatic bidding paused' : 'Automatic bidding resumed', next.paused ? 'Future submissions are paused. Any already submitted simulated proxy maximum remains active.' : 'Approved items can submit inside their bidding window.', null, false);
      this.scanMatches(state);
    });
    return this.state();
  }

  addWatch(id: unknown) {
    const listingId = textInput(id, 'Listing ID', 100);
    this.transaction(state => {
      this.listing(state, listingId);
      if (!state.watches.some(watch => watch.listingId === listingId)) state.watches.push(emptyWatch(listingId));
    });
    return this.state();
  }

  removeWatch(listingId: string) {
    this.transaction(state => {
      const watch = this.watch(state, listingId);
      if (watch.submittedAt || watch.status === 'uncertain') throw new AppError('A submitted proxy bid cannot be canceled by removing its watch.', 409);
      state.watches = state.watches.filter(item => item.listingId !== listingId);
    });
    return this.state();
  }

  arm(listingId: string, value: unknown) {
    const cap = money(value, 'Maximum total cost');
    this.transaction(state => {
      const listing = this.listing(state, listingId);
      const watch = this.watch(state, listingId);
      if (watch.status !== 'watching') throw new AppError('This item is already approved or has finished. Disarm an unsubmitted item before changing its cap.', 409);
      if (listing.status !== 'open' || new Date(listing.endsAt).getTime() <= this.clock()) throw new AppError('This auction has already ended.', 409);
      if (!state.settings.pickupLocations.includes(listing.pickupLocation)) throw new AppError('Select this pickup location in Settings before approving the item.');
      if (state.settings.taxRateBps === null) throw new AppError('Set the applicable sales tax rate in Settings before approving a budget.');
      const max = maxBidForCap(cap, state.settings.taxRateBps);
      if (max < listing.currentBidCents + 100) throw new AppError('That total cap cannot cover the next $1 bid increment, 15% premium, and sales tax.');
      if (cap > state.fundedCents - state.spentCents - this.reserved(state)) throw new AppError('There is not enough uncommitted money in the spending pool. Replenish it or disarm another item.', 409);
      watch.status = 'armed'; watch.allInCapCents = cap; watch.maxBidCents = max; watch.reservedCents = cap;
      this.event(state, 'bid', 'Item approved for simulated bidding', `${listing.title}: maximum total $${(cap / 100).toFixed(2)}, including premium and configured tax. The proxy bid ceiling is $${(max / 100).toFixed(2)}.`, listing.id, false);
    });
    this.tick();
    return this.state();
  }

  disarm(listingId: string) {
    this.transaction(state => {
      const watch = this.watch(state, listingId);
      if (watch.submittedAt || watch.status === 'uncertain') throw new AppError('This proxy maximum has already been submitted. Pausing cannot cancel accepted bids.', 409);
      if (watch.status !== 'armed') throw new AppError('This item is not armed.', 409);
      Object.assign(watch, emptyWatch(listingId));
      this.event(state, 'bid', 'Item disarmed', 'No bid had been submitted. Its full reservation was released to the spending pool.', listingId, false);
    });
    return this.state();
  }

  addSearch(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('Provide a valid saved search.');
    const body = input as Record<string, unknown>;
    const search: SavedSearch = {
      id: randomUUID(), name: textInput(body.name, 'Search name', 80), keywords: textInput(body.keywords, 'Keywords', 200, true),
      maxBidCents: body.maxBidCents === null || body.maxBidCents === undefined ? null : money(body.maxBidCents, 'Search price limit', true),
      conditions: stringList(body.conditions ?? [], 'Conditions', 10), enabled: body.enabled === undefined ? true : body.enabled as boolean,
    };
    if (typeof search.enabled !== 'boolean') throw new AppError('Search enabled must be true or false.');
    this.transaction(state => {
      if (state.searches.length >= 50) throw new AppError('You can save up to 50 searches.');
      state.searches.push(search); this.scanMatches(state);
    });
    return this.state();
  }

  removeSearch(id: string) {
    this.transaction(state => {
      if (!state.searches.some(search => search.id === id)) throw new AppError('Saved search not found.', 404);
      state.searches = state.searches.filter(search => search.id !== id);
    });
    return this.state();
  }

  private extend(listing: Listing, now: number) {
    const remaining = new Date(listing.endsAt).getTime() - now;
    if (remaining > 0 && remaining <= 30_000) listing.endsAt = new Date(new Date(listing.endsAt).getTime() + 30_000).toISOString();
  }

  private settle(state: DatabaseState, listing: Listing) {
    if (listing.status !== 'open') return;
    const watch = state.watches.find(watch => watch.listingId === listing.id);
    const won = !!watch && watch.status === 'submitted' && state.leader[listing.id] === true && watch.maxBidCents !== null && listing.currentBidCents <= watch.maxBidCents;
    listing.status = won ? 'won' : 'lost';
    if (!watch) return;
    if (watch.status === 'uncertain') {
      // Unknown submission liability must stay reserved until a confirmed outcome.
      listing.status = 'open';
      return;
    }
    if (won) {
      if (state.settings.taxRateBps === null) throw new Error('A reserved bid has no tax rate');
      const spent = allInCost(listing.currentBidCents, state.settings.taxRateBps);
      if (spent > watch.reservedCents) throw new Error('Settlement exceeds reservation');
      state.spentCents += spent;
      watch.status = 'won';
      this.event(state, 'won', 'Simulated auction won', `${listing.title} closed at $${(listing.currentBidCents / 100).toFixed(2)}. Total including premium and configured tax: $${(spent / 100).toFixed(2)}. Unused reserved funds were released.`, listing.id);
    } else {
      watch.status = watch.submittedAt ? 'lost' : 'skipped';
      this.event(state, 'lost', watch.submittedAt ? 'Simulated auction lost' : 'Auction ended without a bid', `${listing.title}: the reservation was released. Your approved maximum was never exceeded.`, listing.id);
    }
    watch.reservedCents = 0;
  }

  tick() {
    this.transaction(state => {
      const now = this.clock();
      for (const listing of state.listings.filter(listing => listing.status === 'open')) {
        if (new Date(listing.endsAt).getTime() <= now) { this.settle(state, listing); continue; }
        const watch = state.watches.find(watch => watch.listingId === listing.id);
        if (!watch || watch.status !== 'armed' || state.settings.paused) continue;
        if (new Date(listing.endsAt).getTime() - now > state.settings.bidWindowSeconds * 1000) continue;
        if (watch.maxBidCents === null || watch.maxBidCents < listing.currentBidCents + 100) {
          watch.status = 'skipped'; watch.reservedCents = 0;
          this.event(state, 'bid', 'Price exceeded the approved ceiling', `${listing.title}: no simulated bid was submitted and its reservation was released.`, listing.id);
          continue;
        }
        // One transaction persists both acceptance and its liability. This simulator has no remote side effect.
        listing.currentBidCents += 100;
        watch.status = 'submitted'; watch.submittedAt = new Date(now).toISOString(); state.leader[listing.id] = true;
        this.extend(listing, now);
        this.event(state, 'bid', 'Simulated maximum bid submitted', `${listing.title}: proxy ceiling $${(watch.maxBidCents / 100).toFixed(2)}; current bid $${(listing.currentBidCents / 100).toFixed(2)}. This is not a real Nellis bid.`, listing.id);
      }
      this.scanMatches(state);
    });
  }

  simulate(listingId: string, action: unknown) {
    if (!['closing_soon', 'competing_bid', 'close'].includes(String(action))) throw new AppError('Choose a valid simulation action.');
    this.transaction(state => {
      const listing = this.listing(state, listingId);
      if (!listing.isDemo) throw new AppError('Simulation controls only apply to sample listings.');
      if (listing.status !== 'open') throw new AppError('This sample auction has already closed.', 409);
      const now = this.clock();
      if (action === 'closing_soon') {
        listing.endsAt = new Date(now + 90_000).toISOString();
        this.event(state, 'simulation', 'Sample auction moved into its final minutes', `${listing.title} now closes in 90 seconds.`, listing.id, false);
      } else if (action === 'competing_bid') {
        if (new Date(listing.endsAt).getTime() <= now) throw new AppError('The auction has ended.', 409);
        const competitor = listing.currentBidCents + 100;
        const watch = state.watches.find(watch => watch.listingId === listingId);
        if (watch?.status === 'submitted' && watch.maxBidCents !== null && watch.maxBidCents >= competitor) {
          listing.currentBidCents = Math.min(watch.maxBidCents, competitor + 100);
          state.leader[listingId] = true;
          this.event(state, 'bid', 'Simulated proxy responded', `${listing.title}: the accepted proxy maximum kept the lead at $${(listing.currentBidCents / 100).toFixed(2)}.`, listing.id);
        } else {
          listing.currentBidCents = competitor; state.leader[listingId] = false;
          this.event(state, 'bid', 'A competing simulated bid arrived', `${listing.title} is now $${(competitor / 100).toFixed(2)}.${watch?.submittedAt ? ' Your ceiling was not increased; the reservation stays held until the auction closes.' : ''}`, listing.id);
        }
        this.extend(listing, now);
      } else {
        listing.endsAt = new Date(now).toISOString(); this.settle(state, listing);
      }
    });
    this.tick();
    return this.state();
  }

  resetSimulation() {
    this.transaction(state => {
      if (this.reserved(state) !== 0 || state.watches.some(watch => watch.status === 'submitted' || watch.status === 'uncertain')) {
        throw new AppError('Finish submitted sample auctions and disarm approved items before refreshing the sample catalog.', 409);
      }
      state.listings = demoListings(this.clock());
      state.watches = []; state.leader = {}; state.seenMatches = [];
      this.event(state, 'simulation', 'Sample catalog refreshed', 'New sample closing times are available. Your spending pool, settled purchases, settings, and saved searches were preserved.', null, false);
      this.scanMatches(state);
    });
    return this.state();
  }

  claimEmail(): EmailJob | null {
    if (!this.smtpReady) return null;
    return this.transaction(state => {
      for (const job of state.outbox.filter(job => job.state === 'queued')) {
        if (!state.settings.emailEnabled || state.settings.email !== job.recipient) { job.state = 'failed'; continue; }
        if (job.nextAttemptAt > this.clock()) continue;
        job.state = 'sending'; job.attempts += 1;
        return { ...job };
      }
      return null;
    });
  }

  finishEmail(id: string, delivered: boolean) {
    this.transaction(state => {
      const job = state.outbox.find(job => job.id === id);
      if (!job || job.state !== 'sending') return;
      job.state = delivered ? 'sent' : 'failed';
      // SMTP failure can follow remote acceptance: do not automatically resend an uncertain delivery.
      this.event(state, 'email', delivered ? 'Email accepted by your mail server' : 'Email delivery could not be confirmed', delivered ? 'Your configured mail server accepted an alert. Inbox delivery is controlled by that provider.' : 'Check your SMTP configuration. The alert remains available in Activity; this email will not be resent automatically.', null, false);
    });
  }
}
