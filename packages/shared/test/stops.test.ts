import { describe, expect, it } from 'vitest';
import { type LngLat, destination } from '../src/geo.js';
import { StopsRequestSchema } from '../src/schemas/routing.js';
import { STOP_KINDS, STOP_KIND_LABELS, STOP_KIND_TYPES, addedTimeLabel, alongLineM, insertStop } from '../src/stops.js';

// East 2 km, then north 2 km.
const start: LngLat = [153.0, -27.5];
const corner = destination(start, 90, 2000);
const line: LngLat[] = [start, corner, destination(corner, 0, 2000)];
const beside = (m: number): LngLat => (m <= 2000 ? destination(destination(start, 90, m), 180, 50) : destination(destination(corner, 0, m - 2000), 90, 50));

describe('stops added during a trip', () => {
  it('measures how far along the route a place is', () => {
    expect(alongLineM(line, beside(500))).toBeCloseTo(500, -1);
    expect(alongLineM(line, beside(3000))).toBeCloseTo(3000, -1);
    expect(alongLineM(line, start)).toBe(0);
  });

  it('puts a new stop among the via points in the order the route meets them', () => {
    const a = beside(1000);
    const b = beside(3000);
    expect(insertStop(line, [], beside(500))).toEqual([beside(500)]);
    expect(insertStop(line, [a, b], beside(500))).toEqual([beside(500), a, b]);
    expect(insertStop(line, [a, b], beside(2000))).toEqual([a, beside(2000), b]);
    expect(insertStop(line, [a, b], beside(3500))).toEqual([a, b, beside(3500)]);
  });

  it('says the time a stop adds', () => {
    expect(addedTimeLabel(0)).toBe('No extra time');
    expect(addedTimeLabel(25)).toBe('No extra time');
    expect(addedTimeLabel(31)).toBe('+1 min');
    expect(addedTimeLabel(245)).toBe('+4 min');
  });

  it('names every kind, and knows the places each is', () => {
    for (const k of STOP_KINDS) {
      expect(STOP_KIND_LABELS[k]).toBeTruthy();
      expect(STOP_KIND_TYPES[k].length).toBeGreaterThan(0);
    }
    expect(STOP_KIND_TYPES.fuel).toEqual(['amenity=fuel']);
    expect(StopsRequestSchema.parse({ from: start, to: corner, kind: 'coffee' })).toEqual({ from: start, to: corner, kind: 'coffee', via: [] });
    expect(StopsRequestSchema.safeParse({ from: start, to: corner, kind: 'pizza' }).success).toBe(false);
    expect(StopsRequestSchema.safeParse({ from: start, to: corner, kind: 'fuel', via: [start, start, start, start, start] }).success).toBe(false);
  });
});
