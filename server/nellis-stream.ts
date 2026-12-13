/**
 * Parser for the React Router 7 "turbo-stream" flat serialization used by
 * nellisauction.com's server-rendered pages.
 *
 * The page enqueues one JSON string via `window.__reactRouterContext.streamController.enqueue("…")`.
 * The parsed value is a flat array. Objects are encoded as {"_<K>": V} where the key
 * name is the string stored at flat[K] and the value is at flat[V] (a negative V is a
 * sentinel: undefined/null). Arrays of non-negative integers are lists of references.
 * ["D", epochMs] encodes a Date. This parser resolves those references so the auction
 * facts on a product page can be read without executing page JavaScript.
 */

export interface NellisBidEntry {
  timeMs: number | null;
  bidder: string | null;
  amountCents: number | null;
  isWinning: boolean;
  isYourBid: boolean;
}

export interface NellisProduct {
  productId: string;
  title: string;
  inventoryNumber: string | null;
  currentPriceCents: number;
  closeTimeMs: number;
  initialCloseTimeMs: number | null;
  openTimeMs: number | null;
  isClosed: boolean;
  marketStatus: string;
  bidCount: number;
  retailPriceCents: number | null;
  buyerPremiumPct: number | null;
  extensionSeconds: number | null;
  locationName: string | null;
  locationCity: string | null;
  locationState: string | null;
  conditionType: string | null;
  photoUrl: string | null;
  bidHistory: NellisBidEntry[];
}

type Flat = unknown[];

function decodeValue(flat: Flat, value: unknown, depth: number): unknown {
  if (depth > 24) return undefined;
  if (Array.isArray(value)) {
    if (value.length === 2 && value[0] === 'D' && typeof value[1] === 'number') return new Date(value[1] as number);
    if (value.every(item => typeof item === 'number' && Number.isInteger(item))) {
      return value.map(ref => (ref >= 0 ? decodeValue(flat, flat[ref], depth + 1) : undefined));
    }
    return value.map(item => decodeValue(flat, item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, ref] of Object.entries(value as Record<string, unknown>)) {
      if (!key.startsWith('_')) continue;
      const keyIndex = Number(key.slice(1));
      const keyName = flat[keyIndex];
      if (typeof keyName !== 'string') continue;
      out[keyName] = typeof ref === 'number' && ref >= 0 ? decodeValue(flat, flat[ref], depth + 1) : undefined;
    }
    return out;
  }
  return value;
}

export function decodeStream(flat: Flat): unknown[] {
  // Negative entries are sentinels (undefined/null placeholders) and never literal values.
  return flat.map(value => (typeof value === 'number' && value < 0 ? undefined : decodeValue(flat, value, 0))) as unknown[];
}

/** Extracts the concatenated stream payloads from a server-rendered page. */
export function extractStreamPayload(html: string): string | null {
  const payloads: string[] = [];
  const pattern = /streamController\.enqueue\(("(?:[^"\\]|\\.)*")\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    try { payloads.push(JSON.parse(match[1]) as string); } catch { /* Skip an undecodable chunk. */ }
  }
  if (!payloads.length) return null;
  return payloads.join('');
}

/** Parses a flat turbo-stream array, returning every element with references resolved. */
export function parseStream(streamJson: string): unknown[] | null {
  let flat: Flat;
  try { flat = JSON.parse(streamJson) as Flat; } catch { return null; }
  if (!Array.isArray(flat)) return null;
  return decodeStream(flat);
}

/** Converts a Nellis display amount such as "$1,207" or "12.07" into integer cents. */
export function displayAmountToCents(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value !== 'string') return null;
  const match = value.replace(/[$,\s]/g, '').match(/^-?\d+(?:\.\d{1,2})?$/);
  if (!match) return null;
  return Math.round(Number(match[0]) * 100);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function looksLikeProduct(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
    && typeof (value as Record<string, unknown>).currentPrice === 'number'
    && typeof (value as Record<string, unknown>).closeTime === 'object'
    && asString((value as Record<string, unknown>).title) !== null;
}

function parseBidHistory(value: unknown): NellisBidEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: NellisBidEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const time = record.time;
    entries.push({
      timeMs: time instanceof Date ? time.getTime() : null,
      bidder: asString(record.name),
      amountCents: displayAmountToCents(record.amount),
      isWinning: record.isWinning === true,
      isYourBid: record.isYourBid === true,
    });
  }
  return entries;
}

function parsePhotoUrl(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (const photo of value) {
    if (photo && typeof photo === 'object' && typeof (photo as Record<string, unknown>).url === 'string' && /^https?:/.test((photo as Record<string, unknown>).url as string)) {
      return (photo as Record<string, unknown>).url as string;
    }
  }
  return null;
}

/** Nellis nests the human-readable condition under grade.conditionType.description. */
function parseConditionType(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  if (!value || typeof value !== 'object') return null;
  const grade = (value as Record<string, unknown>).grade;
  if (!grade || typeof grade !== 'object') return null;
  const conditionType = (grade as Record<string, unknown>).conditionType;
  if (typeof conditionType === 'string' && conditionType) return conditionType;
  if (conditionType && typeof conditionType === 'object') {
    const description = (conditionType as Record<string, unknown>).description;
    if (typeof description === 'string' && description) return description;
  }
  return null;
}

function parseLocation(value: unknown): { name: string | null; city: string | null; state: string | null } {
  if (!value || typeof value !== 'object') return { name: null, city: null, state: null };
  const record = value as Record<string, unknown>;
  return { name: asString(record.name), city: asString(record.city), state: asString(record.state) };
}

/**
 * Finds the product object inside a decoded stream and extracts the auction facts
 * Bidwatch needs. Returns null when the page does not contain a product payload
 * (for example a 403 page, a login redirect, or an error boundary).
 */
export function extractProduct(decoded: unknown[] | null): NellisProduct | null {
  if (!decoded) return null;
  const matches: { value: Record<string, unknown>; routeData: Record<string, unknown> | null }[] = [];
  for (const element of decoded) {
    // The route data nests the product alongside its bid history; the bare product
    // object also appears on its own. Prefer whichever carries the bid history.
    const wrapper = element && typeof element === 'object' && !Array.isArray(element)
      && looksLikeProduct((element as Record<string, unknown>).product)
      ? (element as Record<string, unknown>) : null;
    const value = wrapper
      ? (wrapper.product as Record<string, unknown>)
      : element && typeof element === 'object' && !Array.isArray(element) ? element as Record<string, unknown> : null;
    if (!value || !looksLikeProduct(value)) continue;
    const closeTime = value.closeTime;
    const closeMs = closeTime instanceof Date ? closeTime.getTime() : typeof closeTime === 'number' ? closeTime : NaN;
    if (!Number.isFinite(closeMs)) continue;
    matches.push({ value, routeData: wrapper ?? (Array.isArray((value as Record<string, unknown>).bidHistory) ? value : null) });
  }
  const match = matches.find(candidate => Array.isArray(candidate.routeData?.bidHistory)) ?? matches[0];
  if (match) {
    const value = match.value;
    const closeTime = value.closeTime;
    const closeMs = closeTime instanceof Date ? closeTime.getTime() : (closeTime as number);
    const initialClose = value.initialCloseTime;
    const location = parseLocation(value.location);
    const routeData = match.routeData;
    return {
      productId: asString(value.id) ?? String(value.id ?? ''),
      title: asString(value.title) ?? '',
      inventoryNumber: asString(value.inventoryNumber),
      // Nellis currentPrice is whole dollars (bids move in $1 increments).
      currentPriceCents: Math.round((value.currentPrice as number) * 100),
      closeTimeMs: closeMs,
      initialCloseTimeMs: initialClose instanceof Date ? initialClose.getTime() : null,
      openTimeMs: value.openTime instanceof Date ? value.openTime.getTime() : null,
      isClosed: value.isClosed === true,
      marketStatus: asString(value.marketStatus) ?? 'unknown',
      bidCount: typeof value.bidCount === 'number' ? value.bidCount : 0,
      retailPriceCents: displayAmountToCents(value.retailPrice),
      buyerPremiumPct: asNumber(value.buyerPremium),
      extensionSeconds: asNumber(value.extensionInterval),
      locationName: location.name,
      locationCity: location.city,
      locationState: location.state,
      conditionType: parseConditionType(value) ?? asString(value.conditionType),
      photoUrl: parsePhotoUrl(value.photos),
      bidHistory: parseBidHistory(routeData?.bidHistory ?? value.bidHistory),
    };
  }
  return null;
}