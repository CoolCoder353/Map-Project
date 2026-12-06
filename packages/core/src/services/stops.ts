/**
 * Places to stop at during a drive: businesses of a kind near the rest of the route, each with the
 * time going by it adds, as Google Maps' "Add stop" offers them.
 */
import {
  type LngLat,
  STOP_KIND_TYPES,
  type StopOption,
  type StopsRequest,
  cumulativeM,
  insertStop,
  matchToRoute,
} from '@wayfinder/shared';
import { AppError } from '../lib/errors.js';
import type { GhPath } from '../lib/graphhopper.js';
import { placesOfTypesIn } from './places.js';
import { type RoutingDeps, profileFor } from './routing.js';

/** How far off the route a place may be: a short way down a side street, not across the suburb. */
export const STOP_REACH_M = 1000;
/** How far along the route to look: a stop is for this drive's next while, not the far end of a long one. */
export const STOP_AHEAD_MAX_M = 80_000;
/** Closer than this, there's no stopping in time. */
export const STOP_AHEAD_MIN_M = 200;
/** How many of the likeliest are routed, for the time each really adds. */
export const STOP_ROUTED = 8;
/** How many are offered: a car's list has room for six. */
export const STOP_OFFERED = 6;
/**
 * Before routing, a place is judged by how far off the route it is, twice over (there and back),
 * plus this much of how far ahead: a petrol station 10 km on is about as handy as one 500 m down
 * a side street now.
 */
const AHEAD_WEIGHT = 0.1;
/** The matching grid's cell, in degrees: about the reach, so a long route stays a small grid. */
const GRID_DEG = 0.01;

function boxAround(line: readonly LngLat[], padM: number): [number, number, number, number] {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of line) {
    w = Math.min(w, lon);
    s = Math.min(s, lat);
    e = Math.max(e, lon);
    n = Math.max(n, lat);
  }
  const dLat = padM / 111_000;
  const dLon = padM / (111_000 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

/** The rest of [line] up to [maxM] along it. */
function firstStretch(line: readonly LngLat[], maxM: number): LngLat[] {
  const cum = cumulativeM(line);
  const end = cum.findIndex((m) => m > maxM);
  return end < 0 ? [...line] : line.slice(0, end + 1);
}

export async function stopsAlongRoute(deps: RoutingDeps, req: StopsRequest, now = new Date()): Promise<StopOption[]> {
  const profile = profileFor('car');
  const heading = req.heading !== undefined ? { heading: req.heading } : {};
  const [base] = await deps.metrics.time('graphhopper.route', 'stops', () =>
    deps.graphhopper.route({ points: [req.from, ...req.via, req.to], profile, ...heading }),
  );
  if (!base) throw new AppError(422, 'no_route', 'No route found');
  const line = base.points.coordinates.map(([lon, lat]) => [lon, lat] as LngLat);
  const ahead = firstStretch(line, STOP_AHEAD_MAX_M);
  const cum = cumulativeM(ahead);

  const places = await placesOfTypesIn(deps.db, STOP_KIND_TYPES[req.kind], boxAround(ahead, STOP_REACH_M), 3000, now);
  const matches = matchToRoute(ahead, places.map((p) => ({ lon: p.location[0], lat: p.location[1] })), STOP_REACH_M, GRID_DEG);
  const near = places.flatMap((place, i) => {
    const m = matches[i];
    // Shut now, by its mapped hours: no use stopping.
    if (!m || place.hours?.openNow === false) return [];
    const aheadM = cum[m.segment]! + (cum[m.segment + 1]! - cum[m.segment]!) * m.t;
    if (aheadM < STOP_AHEAD_MIN_M) return [];
    return [{ place, aheadM, offM: m.distanceM }];
  });
  const likeliest = near.sort((a, b) => a.offM * 2 + a.aheadM * AHEAD_WEIGHT - (b.offM * 2 + b.aheadM * AHEAD_WEIGHT)).slice(0, STOP_ROUTED);

  const routed = await Promise.allSettled(
    likeliest.map((c) =>
      deps.metrics.time('graphhopper.route', 'stops', () =>
        deps.graphhopper.route({ points: [req.from, ...insertStop(line, req.via, c.place.location), req.to], profile, ...heading }),
      ),
    ),
  );
  const options = likeliest.flatMap((c, i): StopOption[] => {
    const r = routed[i]!;
    const path: GhPath | undefined = r.status === 'fulfilled' ? r.value[0] : undefined;
    if (!path) return [];
    return [{ place: c.place, addedS: Math.max(0, Math.round((path.time - base.time) / 1000)), aheadM: Math.round(c.aheadM) }];
  });
  // Least time added first; the nearer of two that add the same minute.
  return options.sort((a, b) => Math.round(a.addedS / 60) - Math.round(b.addedS / 60) || a.aheadM - b.aheadM).slice(0, STOP_OFFERED);
}
