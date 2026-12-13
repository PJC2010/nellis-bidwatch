import type { Listing, SavedSearch, Settings } from '../shared/types.js';

export class AppError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const MAX_MONEY_CENTS = 100_000_000;
export function money(value: unknown, label = 'Amount', allowZero = false): number {
  if (!Number.isSafeInteger(value) || Number(value) < (allowZero ? 0 : 1) || Number(value) > MAX_MONEY_CENTS) {
    throw new AppError(`${label} must be a whole number of cents between ${allowZero ? '$0' : '$0.01'} and $1,000,000.`);
  }
  return Number(value);
}

/** Conservative cent rounding: never under-reserve the premium or tax. */
export function allInCost(bidCents: number, taxRateBps: number): number {
  const premium = Math.ceil(bidCents * 15 / 100);
  const subtotal = bidCents + premium;
  return subtotal + Math.ceil(subtotal * taxRateBps / 10_000);
}

/** Nellis's published $1 increment. The max is always rounded down. */
export function maxBidForCap(capCents: number, taxRateBps: number): number {
  let low = 0;
  let high = Math.floor(capCents / 100);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (allInCost(middle * 100, taxRateBps) <= capCents) low = middle;
    else high = middle - 1;
  }
  return low * 100;
}

export function textInput(value: unknown, label: string, maxLength = 200, allowEmpty = false): string {
  if (typeof value !== 'string') throw new AppError(`${label} must be text.`);
  const result = value.trim();
  if ((!allowEmpty && !result) || result.length > maxLength) throw new AppError(`${label} must be ${allowEmpty ? 'at most' : 'between 1 and'} ${maxLength} characters.`);
  return result;
}

export function stringList(value: unknown, label: string, limit = 30): string[] {
  if (!Array.isArray(value) || value.length > limit) throw new AppError(`${label} must be a list with at most ${limit} entries.`);
  return [...new Set(value.map(item => textInput(item, label, 100)))];
}

export function settingsPatch(current: Settings, input: unknown): Settings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('Provide valid settings.');
  const body = input as Record<string, unknown>;
  const allowed = ['pickupLocations', 'email', 'emailEnabled', 'taxRateBps', 'bidWindowSeconds', 'paused'];
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new AppError('Unknown settings field.');
  const next = { ...current };
  if ('pickupLocations' in body) next.pickupLocations = stringList(body.pickupLocations, 'Pickup locations');
  if ('email' in body) {
    next.email = textInput(body.email, 'Email', 254, true);
    if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) throw new AppError('Enter a valid email address.');
  }
  for (const key of ['emailEnabled', 'paused'] as const) {
    if (key in body) {
      if (typeof body[key] !== 'boolean') throw new AppError(`${key} must be true or false.`);
      next[key] = body[key];
    }
  }
  if ('taxRateBps' in body) {
    if (body.taxRateBps !== null && (!Number.isInteger(body.taxRateBps) || Number(body.taxRateBps) < 0 || Number(body.taxRateBps) > 3000)) {
      throw new AppError('Tax rate must be between 0% and 30%.');
    }
    next.taxRateBps = body.taxRateBps as number | null;
  }
  if ('bidWindowSeconds' in body) {
    if (!Number.isInteger(body.bidWindowSeconds) || Number(body.bidWindowSeconds) < 30 || Number(body.bidWindowSeconds) > 600) {
      throw new AppError('The bidding window must be between 30 and 600 seconds.');
    }
    next.bidWindowSeconds = Number(body.bidWindowSeconds);
  }
  if (next.emailEnabled && !next.email) throw new AppError('Add an email address before enabling email alerts.');
  return next;
}

export function matchesSearch(listing: Listing, search: SavedSearch, settings: Settings): boolean {
  if (!search.enabled || listing.status !== 'open') return false;
  if (!settings.pickupLocations.includes(listing.pickupLocation)) return false;
  const haystack = `${listing.title} ${listing.category}`.toLowerCase();
  const words = search.keywords.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every(word => haystack.includes(word)) &&
    (search.maxBidCents === null || listing.currentBidCents <= search.maxBidCents) &&
    (!search.conditions.length || search.conditions.includes(listing.condition));
}
