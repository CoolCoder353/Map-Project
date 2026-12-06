import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LngLat, destination } from '@wayfinder/shared';
import * as places from '../../src/services/places.js';
import * as stops from '../../src/services/stops.js';
import { MetricsAggregator } from '../../src/lib/metrics.js';
import type { GraphHopperClient, RouteParams } from '../../src/lib/graphhopper.js';
import { type TestDb, createTestDb } from '../helpers/db.js';
import { straightPath } from '../helpers/fakes.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

// A drive 10 km east, slowly enough that a short way off it shows in minutes.
const from: LngLat = [153.05, -27.45];
const to = destination(from, 90, 10_000);
const SPEED = 2;
const noon = new Date('2026-12-07T02:30:00Z'); // 12:30 pm in Brisbane

const calls: RouteParams[] = [];
const gh = {
  async route(p: RouteParams) {
    calls.push(p);
    return [straightPath(p.points, SPEED)];
  },
} as unknown as GraphHopperClient;
const deps = (graphhopper = gh) => ({ db: t.db, graphhopper, metrics: new MetricsAggregator(async () => undefined) });

/** A place [alongM] along the drive and [offM] north of it. */
const at = (id: string, name: string, alongM: number, offM: number, extra: Partial<places.PlaceInput> = {}): places.PlaceInput => {
  const [lon, lat] = destination(destination(from, 90, alongM), 0, offM);
  return { id, name, kind: 'poi', category: null, description: '', lon, lat, importance: 0.05, poiType: 'amenity=fuel', suburb: 'Hawthorne', state: 'QLD', ...extra };
};

describe('places to stop at along a drive', () => {
  beforeAll(async () => {
    await places.upsertPlaces(t.db, [
      at('f1', 'Shell Hawthorne', 2000, 600),
      at('f2', 'Ampol Bulimba', 5000, 30),
      // Too far off the route, behind the car, too close to stop at, or shut.
      at('f3', 'BP Far Away', 4000, 3000),
      at('f4', 'Caltex Behind', -600, 0),
      at('f5', 'Puma Too Close', 100, 0),
      at('f6', '7-Eleven Shut', 3000, 10, { openingHours: 'Mo-Su 05:00-07:00' }),
      // Another kind.
      at('c1', 'Corner Cafe', 3000, 10, { poiType: 'amenity=cafe' }),
    ]);
  });

  it('lists those near the rest of the route, least time added first', async () => {
    calls.length = 0;
    const found = await stops.stopsAlongRoute(deps(), { from, to, via: [], kind: 'fuel' }, noon);
    expect(found.map((s) => s.place.name)).toEqual(['Ampol Bulimba', 'Shell Hawthorne']);
    expect(found[0]).toMatchObject({ addedS: expect.any(Number), aheadM: expect.closeTo(5000, -2) });
    expect(found[0]!.addedS).toBeLessThan(30);
    // 600 m off at 2 km: about 110 m more driving, nearly a minute at 2 m/s.
    expect(found[1]!.addedS).toBeGreaterThan(45);
    expect(found[1]!.place).toMatchObject({ id: 'f1', typeLabel: 'Petrol station' });
    // The way there, then by each of the two.
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.profile === 'car')).toBe(true);

    const coffee = await stops.stopsAlongRoute(deps(), { from, to, via: [], kind: 'coffee' }, noon);
    expect(coffee.map((s) => s.place.name)).toEqual(['Corner Cafe']);
  });

  it('puts the stop in its place among the trip’s other via points, and keeps the heading', async () => {
    calls.length = 0;
    const via = destination(from, 90, 4000);
    await stops.stopsAlongRoute(deps(), { from, to, via: [via], kind: 'fuel', heading: 90 }, noon);
    expect(calls[0]).toMatchObject({ points: [from, via, to], heading: 90 });
    const byShell = calls.find((c) => c.points.length === 4 && c.points[1]![0] < via[0])!;
    expect(byShell.points[2]).toEqual(via); // Shell at 2 km comes before the via at 4 km
    const byAmpol = calls.find((c) => c.points.length === 4 && c.points[1] === via)!;
    expect(byAmpol.points[2]![0]).toBeGreaterThan(via[0]); // Ampol at 5 km after it
  });

  it('routes only the likeliest, and offers at most six', async () => {
    await places.upsertPlaces(t.db, Array.from({ length: 12 }, (_, i) => at(`m${i}`, `Servo ${i}`, 1000 + i * 600, 50 + i * 20)));
    calls.length = 0;
    const found = await stops.stopsAlongRoute(deps(), { from, to, via: [], kind: 'fuel' }, noon);
    expect(calls).toHaveLength(1 + stops.STOP_ROUTED);
    expect(found).toHaveLength(stops.STOP_OFFERED);
  });

  it('leaves out a place it couldn’t find a way by', async () => {
    let n = 0;
    const flaky = {
      async route(p: RouteParams) {
        n++;
        if (n > 1 && p.points.length > 2) throw new Error('unreachable');
        return [straightPath(p.points, SPEED)];
      },
    } as unknown as GraphHopperClient;
    expect(await stops.stopsAlongRoute(deps(flaky), { from, to, via: [], kind: 'coffee' }, noon)).toEqual([]);
  });

  it('says so when there is no way to the destination at all', async () => {
    const none = { route: async () => [] } as unknown as GraphHopperClient;
    await expect(stops.stopsAlongRoute(deps(none), { from, to, via: [], kind: 'fuel' }, noon)).rejects.toMatchObject({ statusCode: 422, code: 'no_route' });
  });
});
