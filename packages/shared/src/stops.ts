/**
 * Stops added during a trip: the kinds of place a driver can ask for along the way (petrol, food,
 * coffee…), and where a new stop goes among the route's other via points.
 */
import { type LngLat, haversineM, projectOntoSegment } from './geo.js';

export const STOP_KINDS = ['fuel', 'charging', 'food', 'coffee', 'toilets'] as const;
export type StopKind = (typeof STOP_KINDS)[number];

/** What each kind is called on the phone and the car. */
export const STOP_KIND_LABELS: Record<StopKind, string> = {
  fuel: 'Petrol',
  charging: 'EV charging',
  food: 'Food',
  coffee: 'Coffee',
  toilets: 'Toilets',
};

/** The OSM types of place each kind is. */
export const STOP_KIND_TYPES: Record<StopKind, readonly string[]> = {
  fuel: ['amenity=fuel'],
  charging: ['amenity=charging_station'],
  food: ['amenity=fast_food', 'amenity=restaurant'],
  coffee: ['amenity=cafe'],
  toilets: ['amenity=toilets'],
};

/** How far along [line] the point nearest [p] is, in metres. */
export function alongLineM(line: readonly LngLat[], p: LngLat): number {
  let best = { distanceM: Infinity, alongM: 0 };
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const proj = projectOntoSegment(p, a, b);
    const segM = haversineM(a, b);
    if (proj.distanceM < best.distanceM) best = { distanceM: proj.distanceM, alongM: walked + segM * proj.t };
    walked += segM;
  }
  return best.alongM;
}

/**
 * The via points with [stop] among them, in the order the route along [line] meets them: before
 * the first one further along than it is.
 */
export function insertStop(line: readonly LngLat[], via: readonly LngLat[], stop: LngLat): LngLat[] {
  const at = alongLineM(line, stop);
  const i = via.findIndex((v) => alongLineM(line, v) > at);
  return i < 0 ? [...via, stop] : [...via.slice(0, i), stop, ...via.slice(i)];
}

/** "+4 min", or "No extra time" for under half a minute. */
export function addedTimeLabel(addedS: number): string {
  const min = Math.round(addedS / 60);
  return min <= 0 ? 'No extra time' : `+${min} min`;
}
