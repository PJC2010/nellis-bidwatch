import type { Listing } from '../shared/types.js';

export const DEMO_LOCATIONS = ['North Las Vegas', 'Phoenix', 'Henderson', 'Houston'];

export function demoListings(now: number): Listing[] {
  const rows = [
    ['demo-espresso', 'Breville Barista Express Espresso Machine', 'Kitchen', 'Open box', 'North Las Vegas', 5800, 69900, 16, 'photo-1517668808822-9ebb02f2a0e6'],
    ['demo-headphones', 'Sony WH-1000XM5 Wireless Headphones', 'Electronics', 'Like new', 'North Las Vegas', 4200, 34900, 43, 'photo-1546435770-a3e426bf472b'],
    ['demo-chair', 'Mid-Century Accent Chair', 'Home', 'Open box', 'Henderson', 2400, 24900, 68, 'photo-1567538096630-e0c55bd6374c'],
    ['demo-mixer', 'KitchenAid Artisan Stand Mixer', 'Kitchen', 'Open box', 'Phoenix', 3500, 39900, 91, 'photo-1556911220-bff31c812dba'],
    ['demo-speaker', 'Sonos Era 100 Smart Speaker', 'Electronics', 'Like new', 'Houston', 1900, 24900, 122, 'photo-1608043152269-423dbba4e7e1'],
    ['demo-lamp', 'Sculptural Ceramic Table Lamp', 'Home', 'Like new', 'North Las Vegas', 1200, 12900, 151, 'photo-1507473885765-e6ed057f782c'],
  ] as const;
  return rows.map(([id, title, category, condition, pickupLocation, currentBidCents, referencePriceCents, minutes, image]) => ({
    id, title, category, condition, pickupLocation, currentBidCents, referencePriceCents,
    referenceSource: 'Illustrative sample price; verify current market value before a real purchase.',
    endsAt: new Date(now + minutes * 60_000).toISOString(),
    imageUrl: `https://images.unsplash.com/${image}?auto=format&fit=crop&w=800&q=80`,
    itemUrl: null,
    status: 'open',
    isDemo: true,
    productId: null,
    live: null,
  }));
}
