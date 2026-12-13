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
}
export interface Watch {
  listingId: string;
  status: WatchStatus;
  allInCapCents: number | null;
  maxBidCents: number | null;
  reservedCents: number;
  submittedAt: string | null;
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
export interface AppState {
  mode: 'simulation';
  connection: { status: 'not_connected'; message: string };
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
