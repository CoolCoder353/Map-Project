import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { HazardKind, SignalKind } from '@wayfinder/shared';
import { type Db, withTransaction } from '@wayfinder/core';
import type { BoundaryIndex } from './boundaries.js';
import { type GeoJsonFeature, representativePoint } from './osm-places.js';
import type { CameraSites } from './qld-cameras.js';

/**
 * What osmium keeps for road facts: traffic lights, ways with limits a graph can't hold, lanes, and
 * what to warn drivers of (crossings, humps, fords, floodways, bridges, advised curves, cameras).
 */
export const OSMIUM_ROAD_FILTERS = [
  'n/highway=traffic_signals',
  'n/crossing=traffic_signals',
  'w/maxspeed:conditional',
  'w/maxspeed:variable',
  'w/maxspeed=signals',
  'w/turn:lanes',
  'w/turn:lanes:forward',
  'w/turn:lanes:backward',
  'n/railway=level_crossing',
  'n/traffic_calming',
  'n/ford',
  'w/ford',
  'n/hazard=flooding',
  'w/flood_prone',
  'w/bridge',
  'w/maxspeed:advisory',
  'n/highway=speed_camera',
  'n/enforcement',
];

export interface SignalRecord {
  id: number;
  lon: number;
  lat: number;
  kind: SignalKind;
}

export interface WayRuleRecord {
  wayId: number;
  conditional: string | null;
  variable: boolean;
  /** Where the way is, for its state's time zone. */
  point: [number, number] | null;
}

export interface WayLanesRecord {
  wayId: number;
  /** turn:lanes in the way's direction and against it, as tagged. */
  forward: string | null;
  backward: string | null;
  coords: Array<[number, number]>;
}

export interface HazardPointRecord {
  /** The OSM node, e.g. "n123". */
  id: string;
  lon: number;
  lat: number;
  kind: HazardKind;
  /** Which way a camera faces traffic, degrees clockwise from north, where tagged. */
  bearing: number | null;
}

export interface WayHazardRecord {
  wayId: number;
  kind: HazardKind;
  /** A curve's advised speed. */
  kmh: number | null;
}

const str = (tags: GeoJsonFeature['properties'], k: string) => (typeof tags[k] === 'string' ? (tags[k] as string) : undefined);

/** Exported with `--add-unique-id=type_id`, so ids look like "n123" / "w456". */
function osmId(f: GeoJsonFeature, type: 'n' | 'w'): number | null {
  const m = new RegExp(`^${type}(\\d+)$`).exec(String(f.id ?? ''));
  return m ? Number(m[1]) : null;
}

/**
 * A traffic light from an exported node, or null for lights that don't stop traffic in the usual
 * way: flashing amber (`blinker`), and lights only used by fire engines (`emergency`).
 */
export function featureToSignal(f: GeoJsonFeature): SignalRecord | null {
  const id = osmId(f, 'n');
  if (id === null || f.geometry?.type !== 'Point') return null;
  const [lon, lat] = f.geometry.coordinates as [number, number];
  const t = f.properties;
  const signals = str(t, 'traffic_signals');
  if (signals === 'blinker' || signals === 'emergency') return null;
  let kind: SignalKind;
  if (signals === 'ramp_meter') kind = 'ramp_meter';
  else if (str(t, 'highway') === 'traffic_signals' && signals !== 'crossing_only') kind = 'signals';
  else if (str(t, 'crossing') === 'traffic_signals' || signals === 'crossing_only') kind = 'crossing';
  else return null;
  return { id, lon, lat, kind };
}

/** A way's speed-limit rules, or null when it has none the routes use. */
export function featureToWayRule(f: GeoJsonFeature): WayRuleRecord | null {
  const wayId = osmId(f, 'w');
  if (wayId === null) return null;
  const t = f.properties;
  const conditional = str(t, 'maxspeed:conditional')?.trim() || null;
  const variable = (str(t, 'maxspeed:variable') ?? 'no') !== 'no' || str(t, 'maxspeed') === 'signals';
  if (!conditional && !variable) return null;
  return { wayId, conditional, variable, point: representativePoint(f.geometry) };
}

/** Ways that only go one way: tagged so, or one-way by kind (motorways, roundabouts). */
function oneWay(t: GeoJsonFeature['properties']): 'forward' | 'backward' | null {
  const oneway = str(t, 'oneway');
  if (oneway === '-1') return 'backward';
  if (oneway === 'yes' || oneway === 'true' || oneway === '1') return 'forward';
  if (oneway === 'no') return null;
  if (str(t, 'highway') === 'motorway' || str(t, 'junction') === 'roundabout' || str(t, 'junction') === 'circular') return 'forward';
  return null;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * A way's lane markings for each direction, or null when it has none the routes can use. On a
 * one-way road `turn:lanes` is for the way it goes; on a two-way road only `:forward` and
 * `:backward` say which side they're for.
 */
export function featureToWayLanes(f: GeoJsonFeature): WayLanesRecord | null {
  const wayId = osmId(f, 'w');
  if (wayId === null || f.geometry?.type !== 'LineString') return null;
  const t = f.properties;
  const one = oneWay(t);
  const plain = str(t, 'turn:lanes')?.trim() || null;
  let forward = str(t, 'turn:lanes:forward')?.trim() || null;
  let backward = str(t, 'turn:lanes:backward')?.trim() || null;
  if (one === 'forward') forward ??= plain;
  if (one === 'backward') backward ??= plain;
  if (one === 'forward') backward = null;
  if (one === 'backward') forward = null;
  if (!forward && !backward) return null;
  const coords = (f.geometry.coordinates as number[][]).map(([lon, lat]) => [round6(lon!), round6(lat!)] as [number, number]);
  if (coords.length < 2) return null;
  return { wayId, forward, backward, coords };
}

/** Humps and bumps a car slows for; islands, chicanes and rumble strips it steers round or over. */
const HUMPS = new Set(['yes', 'bump', 'hump', 'table', 'cushion']);
const COMPASS: Record<string, number> = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

/** A node's `direction` as degrees, or null when untagged or along a way ("forward"), which a lone point can't say. */
function bearingOf(direction: string | undefined): number | null {
  if (!direction) return null;
  const d = direction.trim().toUpperCase();
  if (d in COMPASS) return COMPASS[d]!;
  const n = Number(d);
  return d !== '' && Number.isFinite(n) ? ((n % 360) + 360) % 360 : null;
}

const enforces = (t: GeoJsonFeature['properties'], what: string) => (str(t, 'enforcement') ?? '').split(';').map((v) => v.trim()).includes(what);

/** Something to warn drivers of at a point (a crossing, hump, ford or camera), or null. */
export function featureToHazardPoint(f: GeoJsonFeature): HazardPointRecord | null {
  const id = osmId(f, 'n');
  if (id === null || f.geometry?.type !== 'Point') return null;
  const [lon, lat] = f.geometry.coordinates as [number, number];
  const t = f.properties;
  let kind: HazardKind | null = null;
  if (str(t, 'railway') === 'level_crossing') kind = 'level_crossing';
  else if (HUMPS.has(str(t, 'traffic_calming') ?? '')) kind = 'speed_bump';
  else if (str(t, 'ford') === 'yes') kind = 'ford';
  else if (str(t, 'hazard') === 'flooding') kind = 'floodway';
  else if (enforces(t, 'traffic_signals')) kind = 'red_light_camera';
  else if (str(t, 'highway') === 'speed_camera' || enforces(t, 'maxspeed')) kind = 'speed_camera';
  if (!kind) return null;
  const camera = kind === 'speed_camera' || kind === 'red_light_camera';
  return { id: `n${id}`, lon, lat, kind, bearing: camera ? bearingOf(str(t, 'direction')) : null };
}

/** Roads a car drives on, for bridges and camera sites: not paths, tracks for walkers or railways. */
const ROADS = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'service', 'track', 'living_street',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
]);

/** What to warn drivers of along a whole way: a ford or floodway, a one-lane bridge, a curve with an advised speed. */
export function featureToWayHazards(f: GeoJsonFeature): WayHazardRecord[] {
  const wayId = osmId(f, 'w');
  if (wayId === null) return [];
  const t = f.properties;
  if (!str(t, 'highway')) return [];
  const out: WayHazardRecord[] = [];
  if (str(t, 'ford') === 'yes') out.push({ wayId, kind: 'ford', kmh: null });
  if (str(t, 'flood_prone') === 'yes') out.push({ wayId, kind: 'floodway', kmh: null });
  const bridge = str(t, 'bridge');
  if (bridge && bridge !== 'no' && ROADS.has(str(t, 'highway')!) && str(t, 'lanes') === '1' && oneWay(t) === null) {
    out.push({ wayId, kind: 'one_lane_bridge', kmh: null });
  }
  const advisory = Number.parseInt(str(t, 'maxspeed:advisory') ?? '', 10);
  if (advisory > 0 && advisory <= 130) out.push({ wayId, kind: 'curve', kmh: advisory });
  return out;
}

/** The mobile camera sites a road is one of (see qld-cameras.ts). */
export function wayCameraSites(f: GeoJsonFeature, cameras: CameraSites, boundaries: BoundaryIndex): string[] {
  const t = f.properties;
  if (osmId(f, 'w') === null || !ROADS.has(str(t, 'highway') ?? '')) return [];
  const g = f.geometry;
  const lines =
    g?.type === 'LineString' ? [g.coordinates as Array<[number, number]>] : g?.type === 'MultiLineString' ? (g.coordinates as Array<Array<[number, number]>>) : [];
  const names = [str(t, 'name'), str(t, 'alt_name'), str(t, 'official_name')];
  return [...new Set(lines.flatMap((line) => cameras.matchWay(names, line, boundaries)))];
}

const BATCH = 5000;

/** The tables a road facts import replaces together; `deploy-small.sh places` copies each of them. */
export const ROAD_FACTS_TABLES = ['traffic_signals', 'way_speed_rules', 'way_lanes', 'road_hazards', 'way_hazards'] as const;
const TABLES = ROAD_FACTS_TABLES;

/**
 * Load an `osmium export -f geojsonseq` file of the road filters into staging tables, then swap them
 * in for `traffic_signals`, `way_speed_rules`, `way_lanes`, `road_hazards` and `way_hazards` together.
 * With camera sites (and the roads they name in the file), their roads go into `way_hazards` too.
 * Returns how many of each were imported.
 */
export async function importRoadFacts(
  db: Db,
  path: string,
  log: (m: string) => void = () => undefined,
  boundaries: BoundaryIndex | null = null,
  cameras: CameraSites | null = null,
): Promise<{ signals: number; rules: number; lanes: number; hazards: number; wayHazards: number; cameraRoads: number }> {
  for (const table of TABLES) {
    await db.query(`DROP TABLE IF EXISTS ${table}_staging`);
    await db.query(`CREATE TABLE ${table}_staging (LIKE ${table} INCLUDING ALL)`);
  }

  let signals: SignalRecord[] = [];
  let rules: WayRuleRecord[] = [];
  let lanes: WayLanesRecord[] = [];
  let hazards: HazardPointRecord[] = [];
  let wayHazards: WayHazardRecord[] = [];
  const counts = { signals: 0, rules: 0, lanes: 0, hazards: 0, wayHazards: 0, cameraRoads: 0 };
  const sitesFound = new Set<string>();
  const flush = async () => {
    if (signals.length) {
      await db.query(
        `INSERT INTO traffic_signals_staging (id, lon, lat, kind)
         SELECT * FROM unnest($1::bigint[], $2::float8[], $3::float8[], $4::text[]) ON CONFLICT DO NOTHING`,
        [signals.map((s) => String(s.id)), signals.map((s) => s.lon), signals.map((s) => s.lat), signals.map((s) => s.kind)],
      );
      counts.signals += signals.length;
      signals = [];
    }
    if (rules.length) {
      await db.query(
        `INSERT INTO way_speed_rules_staging (way_id, conditional, variable, state)
         SELECT * FROM unnest($1::bigint[], $2::text[], $3::boolean[], $4::text[]) ON CONFLICT DO NOTHING`,
        [
          rules.map((r) => String(r.wayId)),
          rules.map((r) => r.conditional),
          rules.map((r) => r.variable),
          rules.map((r) => (r.point && boundaries?.state(r.point)) ?? null),
        ],
      );
      counts.rules += rules.length;
      rules = [];
    }
    if (lanes.length) {
      await db.query(
        `INSERT INTO way_lanes_staging (way_id, forward, backward, coords)
         SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::jsonb[]) ON CONFLICT DO NOTHING`,
        [lanes.map((l) => String(l.wayId)), lanes.map((l) => l.forward), lanes.map((l) => l.backward), lanes.map((l) => JSON.stringify(l.coords))],
      );
      counts.lanes += lanes.length;
      lanes = [];
    }
    if (hazards.length) {
      await db.query(
        `INSERT INTO road_hazards_staging (id, lon, lat, kind, bearing)
         SELECT * FROM unnest($1::text[], $2::float8[], $3::float8[], $4::text[], $5::real[]) ON CONFLICT DO NOTHING`,
        [hazards.map((h) => h.id), hazards.map((h) => h.lon), hazards.map((h) => h.lat), hazards.map((h) => h.kind), hazards.map((h) => h.bearing)],
      );
      counts.hazards += hazards.length;
      hazards = [];
    }
    if (wayHazards.length) {
      await db.query(
        `INSERT INTO way_hazards_staging (way_id, kind, kmh)
         SELECT * FROM unnest($1::bigint[], $2::text[], $3::smallint[]) ON CONFLICT DO NOTHING`,
        [wayHazards.map((h) => String(h.wayId)), wayHazards.map((h) => h.kind), wayHazards.map((h) => h.kmh)],
      );
      counts.wayHazards += wayHazards.length;
      wayHazards = [];
    }
  };

  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
  const RECORD_SEPARATOR = String.fromCharCode(0x1e);
  for await (const rawLine of rl) {
    const line = (rawLine.startsWith(RECORD_SEPARATOR) ? rawLine.slice(1) : rawLine).trim();
    if (!line) continue;
    let f: GeoJsonFeature;
    try {
      f = JSON.parse(line) as GeoJsonFeature;
    } catch {
      continue;
    }
    const signal = featureToSignal(f);
    if (signal) signals.push(signal);
    const rule = featureToWayRule(f);
    if (rule) rules.push(rule);
    const wayLanes = featureToWayLanes(f);
    if (wayLanes) lanes.push(wayLanes);
    const hazard = featureToHazardPoint(f);
    if (hazard) hazards.push(hazard);
    wayHazards.push(...featureToWayHazards(f));
    if (cameras && boundaries) {
      const sites = wayCameraSites(f, cameras, boundaries);
      if (sites.length) {
        wayHazards.push({ wayId: osmId(f, 'w')!, kind: 'mobile_camera', kmh: null });
        counts.cameraRoads++;
        for (const id of sites) sitesFound.add(id);
      }
    }
    if (signals.length + rules.length + lanes.length + hazards.length + wayHazards.length >= BATCH) await flush();
  }
  await flush();

  await withTransaction(db, async (tx) => {
    for (const table of TABLES) {
      await tx.query(`DROP TABLE ${table}`);
      await tx.query(`ALTER TABLE ${table}_staging RENAME TO ${table}`);
      // LIKE … INCLUDING ALL names its copies after the staging table; give them the usual names.
      await tx.query(`ALTER INDEX IF EXISTS ${table}_staging_pkey RENAME TO ${table}_pkey`);
    }
    // The point indexes keep their usual names, for the lookups routes make.
    for (const table of ['traffic_signals', 'road_hazards']) {
      const point = await tx.query<{ indexname: string }>('SELECT indexname FROM pg_indexes WHERE tablename = $1 AND indexname <> $2', [table, `${table}_pkey`]);
      for (const r of point.rows) await tx.query(`ALTER INDEX ${r.indexname} RENAME TO ${table}_point_idx`);
    }
  });
  log(
    `road facts import complete: ${counts.signals} traffic lights, ${counts.rules} roads with limit rules, ${counts.lanes} roads with lanes, ` +
      `${counts.hazards} hazards at points and ${counts.wayHazards} along roads`,
  );
  if (cameras) {
    const missing = cameras.sites.filter((s) => !sitesFound.has(s.id));
    log(`mobile camera sites: ${sitesFound.size} of ${cameras.sites.length} found on the map, on ${counts.cameraRoads} roads`);
    if (missing.length) log(`not found, for example: ${missing.slice(0, 10).map((s) => s.descriptor).join('; ')}`);
  }
  return counts;
}
