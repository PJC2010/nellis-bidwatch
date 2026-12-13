import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Activity, AppState, BidAttempt, Listing, LiveStatus, SavedSearch, Settings, Watch, WatchStatus } from '../shared/types.js';
import { allInCost, AppError, matchesSearch, MAX_MONEY_CENTS, maxBidForCap, money, settingsPatch, stringList, textInput } from './domain.js';
import { DEMO_LOCATIONS, demoListings } from './seed.js';
import type { NellisProduct } from './nellis-stream.js';

export interface LiveStoreConfig {
  /** NELLIS_MODE=live explicitly activates the real-site worker. */
  enabled: boolean;
  accountEmail: string | null;
  dryRun: boolean;
}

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
  live: {
    stopped: boolean;
    accountEmail: string | null;
    accountConnected: boolean;
    sessionCookies: string | null;
    lastSyncAt: string | null;
    lastError: string | null;
  };
}

function emptyWatch(listingId: string): Watch {
  return { listingId, status: 'watching', allInCapCents: null, maxBidCents: null, reservedCents: 0, submittedAt: null, attempt: null };
}

/** Builds the shared Listing record for one live Nellis product. */
export function liveListingFromProduct(product: NellisProduct, now: number): Listing {
  return {
    id: `live-${product.productId}`,
    title: product.title,
    category: product.conditionType ?? 'Live lot',
    condition: product.conditionType ?? 'Unknown',
    pickupLocation: product.locationName ?? product.locationCity ?? 'Nellis (location unset)',
    imageUrl: product.photoUrl ?? '',
    itemUrl: `https://www.nellisauction.com/p/item/${product.productId}`,
    currentBidCents: product.currentPriceCents,
    referencePriceCents: product.retailPriceCents ?? 0,
    referenceSource: 'Nellis retail price shown on the live listing; verify condition and market value before a real purchase.',
    endsAt: new Date(product.closeTimeMs).toISOString(),
    // Live settlements are decided by the live worker from the final product state.
    status: 'open',
    isDemo: false,
    productId: product.productId,
    live: {
      nextBidCents: product.currentPriceCents + 100,
      bidCount: product.bidCount,
      retailPriceCents: product.retailPriceCents ?? 0,
      buyerPremiumPct: product.buyerPremiumPct ?? 15,
      extensionSeconds: product.extensionSeconds ?? 30,
      isClosed: product.isClosed,
      observedAt: new Date(now).toISOString(),
    },
  };
}

export class Store {
  readonly db: DatabaseSync;
  private clock: () => number;
  private smtpReady: boolean;
  readonly liveConfig: LiveStoreConfig;

  constructor(path: string, options: { now?: () => number; smtpReady?: boolean; live?: Partial<LiveStoreConfig> } = {}) {
    this.clock = options.now ?? Date.now;
    this.smtpReady = options.smtpReady ?? false;
    this.liveConfig = { enabled: options.live?.enabled ?? false, accountEmail: options.live?.accountEmail ?? null, dryRun: options.live?.dryRun ?? false };
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)');
    const now = this.clock();
    const initial: DatabaseState = {
      settings: { pickupLocations: [], email: '', emailEnabled: false, taxRateBps: null, bidWindowSeconds: 120, paused: false },
      fundedCents: 0, spentCents: 0, listings: demoListings(now), watches: [], searches: [],
      activity: [{ id: randomUUID(), type: 'system', title: 'Your workspace is ready', detail: this.liveConfig.enabled ? 'Live mode is enabled. Connect your Nellis account in Settings, then approve individual lots to bid automatically.' : 'Sample auctions are available to try. No Nellis account is connected and no real bids can be placed.', createdAt: new Date(now).toISOString(), listingId: null }],
      seenMatches: [], leader: {}, outbox: [],
      live: { stopped: false, accountEmail: this.liveConfig.accountEmail, accountConnected: false, sessionCookies: null, lastSyncAt: null, lastError: null },
    };
    this.db.prepare('INSERT OR IGNORE INTO app_state (id, body) VALUES (1, ?)').run(JSON.stringify(initial));
    this.transaction(state => {
      for (const job of state.outbox.filter(job => job.state === 'sending')) {
        job.state = 'failed';
        this.event(state, 'email', 'Email delivery status unknown', 'The app restarted while an email was being delivered. It will not resend that email automatically.', null, false);
      }
      // Existing databases predate the live block; add it without disturbing funds or watches.
      if (!state.live) state.live = { stopped: false, accountEmail: this.liveConfig.accountEmail, accountConnected: false, sessionCookies: null, lastSyncAt: null, lastError: null };
      // A restart must not resurrect a submission that was in flight when the process died.
      for (const watch of state.watches) {
        if (watch.attempt && watch.attempt.state === 'in_flight') {
          watch.attempt = { ...watch.attempt, state: 'ambiguous', resolvedAt: new Date(this.clock()).toISOString(), message: 'The app restarted while a bid was in flight. The attempt is unresolved; the reservation stays held until the auction history confirms the outcome.' };
          this.event(state, 'bid', 'Live bid needs review after restart', `${this.listing(state, watch.listingId).title}: a bid submission was interrupted by a restart. It will be reconciled against the live auction before any retry.`, watch.listingId, false);
        }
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

  /** Raw persisted live block, used at startup to restore the account session. */
  readLive(): { stopped: boolean; accountEmail: string | null; accountConnected: boolean; sessionCookies: string | null; lastSyncAt: string | null; lastError: string | null } {
    return this.read().live;
  }

  liveStatus(): LiveStatus {
    const state = this.read();
    return {
      enabled: this.liveConfig.enabled,
      configured: this.liveConfig.enabled && (!!this.liveConfig.accountEmail || this.liveConfig.dryRun),
      accountEmail: state.live.accountEmail,
      accountConnected: state.live.accountConnected,
      lastSyncAt: state.live.lastSyncAt,
      lastError: state.live.lastError,
      stopped: state.live.stopped,
    };
  }

  state(): AppState {
    const state = this.read();
    const reservedCents = this.reserved(state);
    const live: LiveStatus = this.liveStatus();
    const connection: AppState['connection'] = !this.liveConfig.enabled
      ? { status: 'not_connected', message: 'No live Nellis connection. Listings, bids, and results in this workspace are simulated.' }
      : state.live.accountConnected
        ? { status: 'connected', message: `Connected to nellisauction.com as ${state.live.accountEmail ?? 'your account'}. Approved lots bid automatically inside their window.` }
        : state.live.lastError
          ? { status: 'error', message: state.live.lastError }
          : { status: 'not_connected', message: 'Live mode is enabled but no Nellis account is connected. Monitoring and dry-run decisions can still run.' };
    return {
      mode: this.liveConfig.enabled ? 'live' : 'simulation',
      connection,
      live,
      emailStatus: this.smtpReady ? 'ready' : 'unconfigured',
      pool: { fundedCents: state.fundedCents, spentCents: state.spentCents, reservedCents, availableCents: state.fundedCents - state.spentCents - reservedCents },
      settings: state.settings,
      locations: [...new Set([...DEMO_LOCATIONS, ...state.settings.pickupLocations])],
      listings: state.listings, watches: state.watches, searches: state.searches, activity: state.activity,
      serverTime: new Date(this.clock()).toISOString(),
    };
  }

  /** Persistent emergency stop for live submissions; survives restarts until cleared. */
  setLiveStopped(stopped: boolean) {
    this.transaction(state => {
      state.live.stopped = stopped;
      this.event(state, 'system', stopped ? 'Live bidding stopped' : 'Live bidding re-enabled', stopped ? 'No new live bids will be submitted. Accepted maximum bids remain active on Nellis until they are outbid or the auction closes.' : 'Approved live lots can submit inside their bidding window again.', null, false);
    });
    return this.state();
  }

  setLiveAccount(input: { accountEmail: string | null; accountConnected: boolean; sessionCookies?: string | null; lastError?: string | null }) {
    this.transaction(state => {
      state.live.accountEmail = input.accountEmail;
      state.live.accountConnected = input.accountConnected;
      if (input.sessionCookies !== undefined) state.live.sessionCookies = input.sessionCookies;
      if (input.lastError !== undefined) state.live.lastError = input.lastError;
    });
    return this.state();
  }

  markLiveSynced() {
    this.transaction(state => {
      state.live.lastSyncAt = new Date(this.clock()).toISOString();
      if (state.live.lastError) state.live.lastError = null;
    });
  }

  markLiveError(message: string) {
    this.transaction(state => {
      state.live.lastError = message;
      state.live.lastSyncAt = new Date(this.clock()).toISOString();
    });
  }

  /** Adds or refreshes a live listing from a freshly observed product page. */
  upsertLiveListing(product: NellisProduct): Listing {
    const now = this.clock();
    let updated: Listing | null = null;
    this.transaction(state => {
      const existing = state.listings.find(listing => listing.id === `live-${product.productId}`);
      const fresh = liveListingFromProduct(product, now);
      if (existing) {
        const watch = state.watches.find(watch => watch.listingId === existing.id);
        const settled = watch && (watch.status === 'won' || watch.status === 'lost' || watch.status === 'skipped');
        existing.currentBidCents = fresh.currentBidCents;
        existing.endsAt = fresh.endsAt;
        existing.live = fresh.live;
        existing.title = fresh.title;
        existing.referencePriceCents = fresh.referencePriceCents || existing.referencePriceCents;
        if (!settled) existing.status = 'open';
        updated = existing;
      } else {
        state.listings.push(fresh);
        updated = fresh;
      }
    });
    return updated!;
  }

  /** Live listings the worker must re-observe on its next pass. */
  liveSyncTargets(): { listingId: string; productId: string; watchStatus: WatchStatus }[] {
    const state = this.read();
    const targets: { listingId: string; productId: string; watchStatus: WatchStatus }[] = [];
    for (const watch of state.watches) {
      const listing = state.listings.find(item => item.id === watch.listingId);
      if (!listing?.productId) continue;
      if (watch.status === 'won' || watch.status === 'lost' || watch.status === 'skipped') continue;
      if (watch.status === 'watching' && !listing.live) continue;
      targets.push({ listingId: listing.id, productId: listing.productId, watchStatus: watch.status });
    }
    return targets;
  }

  /**
   * Atomically claims the single bid attempt for one live listing. Returns the claimed
   * attempt, or null when the listing is not submittable (already submitted, paused,
   * stopped, outside the window, missing funds, or another attempt is unresolved).
   */
  claimLiveAttempt(listingId: string): BidAttempt | null {
    return this.transaction(state => {
      const listing = state.listings.find(item => item.id === listingId);
      const watch = state.watches.find(watch => watch.listingId === listingId);
      if (!listing?.productId || !watch) return null;
      if (watch.status !== 'armed') return null;
      if (state.settings.paused || state.live.stopped) return null;
      if (!this.liveConfig.enabled) return null;
      if (watch.attempt && (watch.attempt.state === 'in_flight' || watch.attempt.state === 'ambiguous')) return null;
      const now = this.clock();
      const remaining = new Date(listing.endsAt).getTime() - now;
      if (remaining <= 0 || remaining > state.settings.bidWindowSeconds * 1000) return null;
      if (watch.maxBidCents === null || watch.maxBidCents < listing.currentBidCents + 100) {
        watch.status = 'skipped'; watch.reservedCents = 0;
        this.event(state, 'bid', 'Live price exceeded the approved ceiling', `${listing.title}: the next valid bid no longer fits the approved cap, so no bid was submitted and the reservation was released.`, listingId);
        return null;
      }
      const attempt: BidAttempt = {
        id: randomUUID(), listingId, productId: listing.productId,
        amountCents: watch.maxBidCents, state: 'in_flight',
        claimedAt: new Date(now).toISOString(), resolvedAt: null, message: null,
      };
      watch.attempt = attempt;
      this.event(state, 'bid', 'Submitting a live maximum bid', `${listing.title}: submitting a native maximum of $${(attempt.amountCents / 100).toFixed(2)} to nellisauction.com. The attempt is recorded before it is sent.`, listingId, false);
      return attempt;
    });
  }

  /** Records the site's reply for a claimed attempt and updates exposure accordingly. */
  resolveLiveAttempt(attemptId: string, outcome: 'accepted' | 'rejected' | 'ambiguous', message: string) {
    this.transaction(state => {
      const watch = state.watches.find(watch => watch.attempt?.id === attemptId);
      if (!watch?.attempt || watch.attempt.state !== 'in_flight') return;
      const listing = state.listings.find(item => item.id === watch.listingId);
      watch.attempt = { ...watch.attempt, state: outcome, resolvedAt: new Date(this.clock()).toISOString(), message };
      if (outcome === 'accepted') {
        watch.status = 'submitted';
        watch.submittedAt = new Date(this.clock()).toISOString();
        this.event(state, 'bid', 'Nellis accepted the maximum bid', `${listing?.title ?? 'The live lot'}: ${message} The reservation stays held while the auction is active.`, watch.listingId);
      } else if (outcome === 'rejected') {
        watch.status = 'armed';
        this.event(state, 'bid', 'Nellis rejected the live bid', `${listing?.title ?? 'The live lot'}: ${message} The reservation stays held so a corrected submission is still possible inside the window.`, watch.listingId);
      } else {
        this.event(state, 'bid', 'Live bid outcome is unresolved', `${listing?.title ?? 'The live lot'}: ${message}`, watch.listingId);
      }
    });
  }

  /**
   * Applies a freshly observed product state to a live listing and settles it when the
   * auction has closed. Returns true when the listing changed or settled.
   */
  applyLiveProduct(listingId: string, product: NellisProduct): boolean {
    const now = this.clock();
    return this.transaction(state => {
      const listing = state.listings.find(item => item.id === listingId);
      const watch = state.watches.find(watch => watch.listingId === listingId);
      if (!listing?.productId) return false;
      const fresh = liveListingFromProduct(product, now);
      const closed = product.isClosed || product.closeTimeMs <= now;
      const changed = listing.currentBidCents !== fresh.currentBidCents || listing.endsAt !== fresh.endsAt || !!listing.live?.isClosed !== !!fresh.live?.isClosed;
      listing.currentBidCents = fresh.currentBidCents;
      listing.endsAt = fresh.endsAt;
      listing.live = fresh.live;
      if (!watch || watch.status === 'watching') return changed;
      if (watch.status === 'won' || watch.status === 'lost' || watch.status === 'skipped') return changed;
      if (!closed) {
        // Extensions move the authoritative deadline; keep monitoring the held maximum.
        if (watch.attempt?.state === 'ambiguous') {
          const yourTop = product.bidHistory.some(entry => entry.isYourBid && entry.isWinning);
          const yourBidLanded = product.bidHistory.some(entry => entry.isYourBid && entry.amountCents !== null && entry.amountCents >= watch.attempt!.amountCents);
          if (yourTop || yourBidLanded) {
            watch.attempt = { ...watch.attempt, state: 'accepted', resolvedAt: new Date(now).toISOString(), message: 'Reconciled from the live bid history: the maximum bid is on the board.' };
            watch.status = 'submitted';
            watch.submittedAt = watch.submittedAt ?? watch.attempt.claimedAt;
            this.event(state, 'bid', 'Unresolved live bid confirmed on the auction', `${listing.title}: the live history confirms your maximum bid was accepted. The reservation stays held while the auction is active.`, listingId);
          }
        }
        return changed;
      }
      // The auction is closed: settle from the observed final state.
      this.settleLive(state, listing, watch, product);
      return changed || listing.status !== 'open';
    });
  }

  private settleLive(state: DatabaseState, listing: Listing, watch: Watch, product: NellisProduct): boolean {
    if (listing.status !== 'open') return false;
    const yourWinningBid = product.bidHistory.find(entry => entry.isYourBid && entry.isWinning);
    const yourAnyBid = product.bidHistory.some(entry => entry.isYourBid);
    // A signed-in history is authoritative. Without one, an accepted maximum that was
    // never exceeded at close is treated as the standing winner, mirroring the
    // simulation rule: the held maximum survived to the final price.
    const heldMaximumSurvived = watch.maxBidCents !== null && product.currentPriceCents <= watch.maxBidCents && product.bidCount > 0;
    const submitted = watch.submittedAt !== null || watch.attempt?.state === 'accepted' || watch.attempt?.state === 'ambiguous';
    const outcomeWon = yourWinningBid !== undefined || (submitted && heldMaximumSurvived && !yourAnyBid);
    if (outcomeWon) {
      if (state.settings.taxRateBps === null) throw new Error('A reserved bid has no tax rate');
      const spent = allInCost(product.currentPriceCents, state.settings.taxRateBps);
      if (spent > watch.reservedCents) {
        // Record the actual cost, alert the owner, and keep the overage visible.
        state.spentCents += Math.min(spent, watch.reservedCents);
        watch.status = 'won';
        this.event(state, 'won', 'Live auction won above the reserved cap', `${listing.title} closed at $${(product.currentPriceCents / 100).toFixed(2)}. Estimated total $${(spent / 100).toFixed(2)} exceeds the reserved $${(watch.reservedCents / 100).toFixed(2)}. The invoice on Nellis is authoritative; new bids stay safe until you review this.`, listing.id);
      } else {
        state.spentCents += spent;
        watch.status = 'won';
        this.event(state, 'won', 'Live auction won', `${listing.title} closed at $${(product.currentPriceCents / 100).toFixed(2)}. Estimated total including premium and configured tax: $${(spent / 100).toFixed(2)}. Unused reserved funds were released. The Nellis invoice is authoritative.`, listing.id);
      }
      listing.status = 'won';
    } else {
      watch.status = watch.submittedAt || watch.attempt ? 'lost' : 'skipped';
      this.event(state, 'lost', watch.submittedAt || watch.attempt ? 'Live auction lost' : 'Live auction ended without a bid', `${listing.title}: the reservation was released.${yourAnyBid ? ' Your bid was outbid at close.' : ''}`, listing.id);
      listing.status = 'lost';
    }
    watch.reservedCents = 0;
    return true;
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
      if (watch.attempt && (watch.attempt.state === 'in_flight' || watch.attempt.state === 'ambiguous')) throw new AppError('A live bid attempt is unresolved. Reconcile it before removing this watch.', 409);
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
      this.event(state, 'bid', listing.isDemo ? 'Item approved for simulated bidding' : 'Item approved for live bidding', `${listing.title}: maximum total $${(cap / 100).toFixed(2)}, including premium and configured tax. The proxy bid ceiling is $${(max / 100).toFixed(2)}.`, listing.id, false);
    });
    this.tick();
    return this.state();
  }

  disarm(listingId: string) {
    this.transaction(state => {
      const watch = this.watch(state, listingId);
      if (watch.submittedAt || watch.status === 'uncertain') throw new AppError('This proxy maximum has already been submitted. Pausing cannot cancel accepted bids.', 409);
      if (watch.attempt && (watch.attempt.state === 'in_flight' || watch.attempt.state === 'ambiguous')) throw new AppError('This live bid attempt is unresolved. Reconcile it before disarming.', 409);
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
      // Live listings are driven by the live worker; the simulator must not touch them.
      for (const listing of state.listings.filter(listing => listing.status === 'open' && listing.isDemo)) {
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
      const liveListings = state.listings.filter(listing => !listing.isDemo);
      const liveWatches = state.watches.filter(watch => liveListings.some(listing => listing.id === watch.listingId));
      state.listings = [...liveListings, ...demoListings(this.clock())];
      state.watches = liveWatches; state.leader = {}; state.seenMatches = [];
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
