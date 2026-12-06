/**
 * Queensland's mobile speed camera sites ("Active mobile speed camera sites", Queensland Police
 * Service on data.qld.gov.au, CC BY 4.0, updated quarterly), with its road safety camera trailer
 * sites. Each site is a road and a suburb, "Gympie Rd, Kedron", with no position: a camera van may
 * park somewhere on that road in that suburb. Each refresh matches them to OSM ways by name, inside
 * the suburb or along its edge, and routes show "Mobile camera site" where they turn onto one.
 *
 * An outside download agreed for this purpose (2026-12-06), like G-NAF: it happens only while map
 * data is built (the `cameras` step of a refresh), never while anyone uses the app.
 */
import { type LngLat, bearingDeg, destination } from '@wayfinder/shared';
import type { BoundaryIndex } from './boundaries.js';
import { parseCsv } from './speed-signs.js';

/** The dataset's description, which lists its CSV files. */
export const QLD_CAMERAS_DATASET = 'https://www.data.qld.gov.au/api/3/action/package_show?id=active-mobile-speed-camera-sites';

export interface CameraSite {
  id: string;
  /** As listed, for the log: "Lamb St (Bunya Hwy), Murgon". */
  descriptor: string;
  /** The road's names, spelled out as the map has them: "Lamb Street", "Bunya Highway". */
  roads: string[];
  /** One suburb, or several where the road runs between them ("Ooralea/Paget"). */
  suburbs: string[];
}

/** The CSV files the dataset's description lists. */
export function cameraFiles(description: unknown): Array<{ name: string; url: string }> {
  const resources = (description as { result?: { resources?: Array<{ name?: string; url?: string; format?: string }> } })?.result?.resources ?? [];
  const files = resources
    .filter((r) => (r.format ?? '').toUpperCase() === 'CSV' && typeof r.url === 'string' && r.url.startsWith('https://'))
    .map((r) => ({ name: r.name ?? r.url!, url: r.url! }));
  if (files.length === 0) throw new Error('The camera sites dataset lists no CSV files');
  return files;
}

/** The kinds of road as the list shortens them, and as the map spells them. */
const ROAD_TYPES: Record<string, string> = {
  AV: 'Avenue', AVE: 'Avenue', BVD: 'Boulevard', BLVD: 'Boulevard', CCT: 'Circuit', CL: 'Close', CT: 'Court',
  CRES: 'Crescent', DR: 'Drive', ESP: 'Esplanade', FWY: 'Freeway', GR: 'Grove', HWY: 'Highway', LA: 'Lane',
  LN: 'Lane', MWY: 'Motorway', PDE: 'Parade', PKWY: 'Parkway', PL: 'Place', RD: 'Road', ST: 'Street',
  TCE: 'Terrace', TRK: 'Track', WY: 'Way',
};
const DIRECTIONS: Record<string, string> = { N: 'North', S: 'South', E: 'East', W: 'West' };

/** "Gympie Rd" as "Gympie Road", "Mt Cotton Rd E" as "Mount Cotton Road East". */
export function spellOutRoad(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const last = words.length - 1;
  if (last > 0 && DIRECTIONS[words[last]!.toUpperCase()]) words[last] = DIRECTIONS[words[last]!.toUpperCase()]!;
  // The kind of road is the last word, or the one before a direction. "St" elsewhere is a saint.
  const typeAt = last > 0 && Object.values(DIRECTIONS).includes(words[last]!) ? last - 1 : last;
  if (typeAt > 0) words[typeAt] = ROAD_TYPES[words[typeAt]!.toUpperCase().replace(/\.$/, '')] ?? words[typeAt]!;
  return words.map((w) => (/^mt\.?$/i.test(w) ? 'Mount' : w)).join(' ');
}

/** A site from its listing, or null for one that isn't a road and a suburb. */
export function siteFromListing(id: string, descriptor: string): CameraSite | null {
  // "[NB]", "[School Zone]" and a trailing "*" say when or which way, not where.
  const clean = descriptor.replace(/\[[^\]]*\]/g, '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  const comma = clean.lastIndexOf(',');
  if (!id.trim() || comma < 0) return null;
  const roadPart = clean.slice(0, comma);
  const suburbs = clean.slice(comma + 1).split('/').map((s) => s.trim()).filter(Boolean);
  // "Lamb St (Bunya Hwy)": the street, and the highway it carries.
  const also = [...roadPart.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!);
  const roads = [roadPart.replace(/\([^)]*\)/g, ''), ...also].map(spellOutRoad).filter(Boolean);
  if (roads.length === 0 || suburbs.length === 0) return null;
  return { id: id.trim(), descriptor: descriptor.trim(), roads: [...new Set(roads)], suburbs };
}

/** The active sites in one of the dataset's CSV files: the mobile camera list or the trailer list. */
export function sitesFromCsv(text: string): CameraSite[] {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!header) return [];
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h.trim().toUpperCase()));
  const id = col('SITE NUMBER', 'SITE CODE');
  const status = col('SITE STATUS', 'STATUS DESCRIPTION');
  const where = col('PRIMARY DESCRIPTOR', 'LOCATION NAME');
  if (id < 0 || status < 0 || where < 0) throw new Error(`A camera sites file has columns this doesn't know: ${header.join(', ')}`);
  return rows.flatMap((r) => {
    // "Parked" sites aren't in use.
    if ((r[status] ?? '').trim().toUpperCase() !== 'ACTIVE') return [];
    const site = siteFromListing(r[id] ?? '', r[where] ?? '');
    return site ? [site] : [];
  });
}

/**
 * A road name to compare: case, spacing and dashes don't count. The list writes "Gladstone-Mount
 * Larcom Rd" where the map has "Gladstone Mount Larcom Road" as often as with a dash.
 */
export const compareName = (s: string) =>
  s.toLowerCase().replace(/[-\u2013\u2014]/g, ' ').replace(/\s+/g, ' ').trim();

/** A road runs along a suburb's edge more often than through it: look this far to each side. */
const SIDE_M = 30;

/** osmium matches tag values exactly: this many names to one expression keeps each argument short. */
const NAMES_PER_FILTER = 200;

/** The sites to match, by road name. */
export class CameraSites {
  private readonly byName = new Map<string, Array<{ id: string; suburbs: Set<string> }>>();

  constructor(readonly sites: readonly CameraSite[]) {
    for (const s of sites) {
      const suburbs = new Set(s.suburbs.map((x) => x.toLowerCase()));
      for (const road of s.roads) {
        const key = compareName(road);
        const list = this.byName.get(key);
        if (list) list.push({ id: s.id, suburbs });
        else this.byName.set(key, [{ id: s.id, suburbs }]);
      }
    }
  }

  /** What osmium should keep for these sites: ways with one of their road names. */
  osmiumFilters(): string[] {
    const names = new Set<string>();
    for (const s of this.sites) {
      for (const road of s.roads) {
        // osmium separates values with commas, and the map writes a dash in a name several ways.
        if (road.includes(',')) continue;
        names.add(road);
        if (road.includes('-')) {
          names.add(road.replace(/\s*-\s*/g, ' - '));
          names.add(road.replace(/\s*-\s*/g, '-'));
          names.add(road.replace(/\s*-\s*/g, '\u2013'));
          names.add(road.replace(/\s*-\s*/g, ' '));
        }
      }
    }
    const all = [...names].sort();
    const filters: string[] = [];
    for (let i = 0; i < all.length; i += NAMES_PER_FILTER) filters.push(`w/name=${all.slice(i, i + NAMES_PER_FILTER).join(',')}`);
    return filters;
  }

  /** The sites a road with these names and this line is one of. */
  matchWay(names: ReadonlyArray<string | undefined>, line: readonly LngLat[], boundaries: BoundaryIndex): string[] {
    const candidates = names.flatMap((n) => (n ? (this.byName.get(compareName(n)) ?? []) : []));
    if (candidates.length === 0 || line.length === 0) return [];
    const suburbs = new Set<string>();
    const add = (p: LngLat) => {
      const s = boundaries.suburb(p);
      if (s) suburbs.add(s.toLowerCase());
    };
    line.forEach(add);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const mid: LngLat = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const across = bearingDeg(a, b) + 90;
      add(destination(mid, across, SIDE_M));
      add(destination(mid, across + 180, SIDE_M));
    }
    return [...new Set(candidates.filter((c) => [...c.suburbs].some((s) => suburbs.has(s))).map((c) => c.id))];
  }
}
