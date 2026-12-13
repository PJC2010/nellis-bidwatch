export type WatchStatus = 'watching' | 'armed' | 'submitted' | 'won' | 'lost' | 'uncertain' | 'skipped';
export interface Settings {
  pickupLocations: string[];
  email: string;
  emailEnabled: boolean;
  taxRateBps: number | null;
  bidWindowSeconds: number;
  paused: boolean;
}
export interface Listing {
  id: string;
  title: string;
  category: string;
  condition: string;
  pickupLocation: string;
  imageUrl: string;
  itemUrl: string | null;
  currentBidCents: number;
  referencePriceCents: number;
  referenceSource: string;
  endsAt: string;
  status: 'open' | 'won' | 'lost';
  isDemo: boolean;
  /** Nellis product id for live listings; null for sample listings. */
  productId: string | null;
  /** Live auction facts observed from nellisauction.com; null for sample listings. */
  live: {
    nextBidCents: number;
    bidCount: number;
    retailPriceCents: number;
    buyerPremiumPct: number;
    extensionSeconds: number;
    isClosed: boolean;
    observedAt: string;
  } | null;
}
export interface BidAttempt {
  id: string;
  listingId: string;
  productId: string | null;
  amountCents: number;
  state: 'in_flight' | 'accepted' | 'rejected' | 'ambiguous';
  claimedAt: string;
  resolvedAt: string | null;
  message: string | null;
}
export interface Watch {
  listingId: string;
  status: WatchStatus;
  allInCapCents: number | null;
  maxBidCents: number | null;
  reservedCents: number;
  submittedAt: string | null;
  attempt: BidAttempt | null;
}
export interface SavedSearch {
  id: string;
  name: string;
  keywords: string;
  maxBidCents: number | null;
  conditions: string[];
  enabled: boolean;
}
export interface Activity {
  id: string;
  type: string;
  title: string;
  detail: string;
  createdAt: string;
  listingId: string | null;
}
export interface LiveStatus {
  /** Live mode is explicitly enabled by the operator (NELLIS_MODE=live). */
  enabled: boolean;
  /** Server-side Nellis credentials and integration settings are present. */
  configured: boolean;
  accountEmail: string | null;
  accountConnected: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Persistent emergency stop; survives restarts until explicitly cleared. */
  stopped: boolean;
}
export interface AppState {
  mode: 'simulation' | 'live';
  connection: { status: 'not_connected' | 'connected' | 'error'; message: string };
  live: LiveStatus;
  emailStatus: 'ready' | 'unconfigured';
  pool: { fundedCents: number; spentCents: number; reservedCents: number; availableCents: number };
  settings: Settings;
  locations: string[];
  listings: Listing[];
  watches: Watch[];
  searches: SavedSearch[];
  activity: Activity[];
  serverTime: string;
}