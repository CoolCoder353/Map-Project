/**
 * Things on the road ahead worth a warning: level crossings, speed humps, fords and floodways,
 * one-lane bridges, curves with an advised speed, speed and red-light cameras, and roads where
 * Queensland's police may set up a mobile speed camera. The server finds the ones on each route from
 * the map data; the turn-by-turn engine warns of each as it nears.
 */
import { type LngLat, bearingDeg } from './geo.js';
import { cumulativeM, matchToRoute } from './road-facts.js';

export const HAZARD_KINDS = [
  'level_crossing',
  'speed_bump',
  'ford',
  'floodway',
  'one_lane_bridge',
  'curve',
  'speed_camera',
  'red_light_camera',
  'mobile_camera',
] as const;
export type HazardKind = (typeof HAZARD_KINDS)[number];

export const isHazardKind = (kind: string): kind is HazardKind =>
  (HAZARD_KINDS as readonly string[]).includes(kind);

/**
 * Whether a hazard is said aloud as well as shown. A mobile camera site is a road where a camera van
 * may park, usually not there, and Brisbane has dozens: shown, never spoken.
 */
export const isSpokenHazard = (kind: HazardKind): boolean => kind !== 'mobile_camera';

/** A hazard mapped at a point: a crossing, hump, ford or camera. */
export interface MappedHazard {
  /** Where it comes from and its id there, e.g. "n123" for an OSM node. */
  id: string;
  lon: number;
  lat: number;
  kind: HazardKind;
  /** The way a camera faces traffic, degrees clockwise from north, where mapped: it only warns traffic going that way. */
  bearing?: number | null;
}

/**
 * A hazard along a whole road: a ford or floodway, a one-lane bridge, a curve with an advised speed,
 * a stretch of road with a mobile camera site.
 */
export interface WayHazard {
  kind: HazardKind;
  /** A curve's advised speed. */
  kmh?: number | null;
}

/** A hazard on a route: at geometry point `index`, and for a curve, its advised speed. */
export interface RouteHazard {
  index: number;
  kind: HazardKind;
  kmh?: number;
}

/** How far from the route line a crossing, hump or ford can be and still be on it: they are on the road itself. */
export const HAZARD_MATCH_M = 12;
/** Cameras stand beside the road, sometimes across a footpath. */
export const CAMERA_MATCH_M = 30;
/** A camera facing more than this far off the way the route goes is for the other side of the road. */
const CAMERA_FACING_DEG = 60;
/**
 * A hazard this close after one of the same kind is warned of with it: a street of speed humps gets
 * one warning, not one every 80 m.
 */
export const HAZARD_GROUP_M: Record<HazardKind, number> = {
  level_crossing: 50,
  speed_bump: 400,
  ford: 100,
  floodway: 300,
  one_lane_bridge: 50,
  curve: 300,
  speed_camera: 100,
  red_light_camera: 100,
  mobile_camera: 500,
};

const angleBetween = (a: number, b: number) => {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};

export interface HazardsAlongRouteInput {
  coords: readonly LngLat[];
  points: readonly MappedHazard[];
  /** The OSM way each stretch of the route is on, as `[from, to, wayId]` (GraphHopper's `osm_way_id` detail). */
  wayRuns: ReadonlyArray<readonly [number, number, number]>;
  wayHazards: (wayId: number) => readonly WayHazard[];
  /** Segments to leave point hazards beside: a bridge or tunnel passes over or under a crossing without meeting it. Cameras still count. */
  skipSegment?: (segment: number) => boolean;
  /** The limit at a geometry point, where known: a curve advised at the limit or above it isn't worth a warning. */
  limitAt?: (index: number) => number | null;
}

/** The hazards a route meets, in order, each cluster of one kind once. */
export function hazardsAlongRoute(input: HazardsAlongRouteInput): RouteHazard[] {
  const {
    coords,
    points,
    wayRuns,
    wayHazards,
    skipSegment = () => false,
    limitAt = () => null,
  } = input;
  if (coords.length < 2) return [];
  const cum = cumulativeM(coords);
  const found: Array<RouteHazard & { m: number }> = [];

  const cameras = points.filter((p) => p.kind === 'speed_camera' || p.kind === 'red_light_camera');
  const onRoad = points.filter((p) => p.kind !== 'speed_camera' && p.kind !== 'red_light_camera');
  const place = (list: readonly MappedHazard[], maxM: number, camera: boolean) => {
    const matches = matchToRoute(coords, list, maxM);
    list.forEach((h, k) => {
      const best = matches[k];
      if (!best) return;
      if (!camera && skipSegment(best.segment)) return;
      if (
        camera &&
        h.bearing != null &&
        angleBetween(h.bearing, bearingDeg(coords[best.segment]!, coords[best.segment + 1]!)) >
          CAMERA_FACING_DEG
      )
        return;
      const m = cum[best.segment]! + (cum[best.segment + 1]! - cum[best.segment]!) * best.t;
      found.push({ index: best.t > 0.5 ? best.segment + 1 : best.segment, kind: h.kind, m });
    });
  };
  place(onRoad, HAZARD_MATCH_M, false);
  place(cameras, CAMERA_MATCH_M, true);

  // Hazards along whole roads, from where the route joins the road. A road split into several ways
  // (a long bridge, a floodway) is one hazard.
  let open = new Map<string, number>();
  for (const [from, to, wayId] of wayRuns) {
    const next = new Map<string, number>();
    for (const h of wayHazards(wayId)) {
      const key = `${h.kind}:${h.kmh ?? ''}`;
      const continuing = open.get(key);
      if (continuing === from) {
        next.set(key, to);
        continue;
      }
      next.set(key, to);
      const index = Math.min(from, coords.length - 1);
      if (h.kind === 'curve') {
        const kmh = h.kmh ?? null;
        const limit = limitAt(index);
        if (kmh === null || (limit !== null && kmh >= limit)) continue;
        found.push({ index, kind: 'curve', kmh, m: cum[index]! });
      } else {
        found.push({ index, kind: h.kind, m: cum[index]! });
      }
    }
    open = next;
  }

  found.sort((a, b) => a.m - b.m);
  const lastOfKind = new Map<HazardKind, number>();
  const kept: RouteHazard[] = [];
  for (const h of found) {
    const last = lastOfKind.get(h.kind);
    lastOfKind.set(h.kind, h.m);
    if (last !== undefined && h.m - last < HAZARD_GROUP_M[h.kind]) continue;
    kept.push({ index: h.index, kind: h.kind, ...(h.kmh !== undefined ? { kmh: h.kmh } : {}) });
  }
  return kept;
}

/** What a hazard is called, said and shown: "Level crossing", "Curve, advised 45". */
export function hazardName(h: { kind: HazardKind; kmh?: number | null }): string {
  switch (h.kind) {
    case 'level_crossing':
      return 'Level crossing';
    case 'speed_bump':
      return 'Speed hump';
    case 'ford':
      return 'Ford';
    case 'floodway':
      return 'Floodway';
    case 'one_lane_bridge':
      return 'One-lane bridge';
    case 'curve':
      return h.kmh ? `Curve, advised ${h.kmh}` : 'Curve';
    case 'speed_camera':
      return 'Speed camera';
    case 'red_light_camera':
      return 'Red-light camera';
    case 'mobile_camera':
      return 'Mobile camera site';
  }
}

/** The spoken warning: "Level crossing ahead", "Curve ahead, advised 45". */
export function hazardWarning(h: { kind: HazardKind; kmh?: number | null }): string {
  if (h.kind === 'curve' && h.kmh) return `Curve ahead, advised ${h.kmh}`;
  return `${hazardName(h)} ahead`;
}
