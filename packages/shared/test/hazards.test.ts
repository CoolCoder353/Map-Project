import { describe, expect, it } from 'vitest';
import { type LngLat, destination } from '../src/geo.js';
import {
  type MappedHazard,
  hazardName,
  hazardWarning,
  hazardsAlongRoute,
  isHazardKind,
  isSpokenHazard,
} from '../src/hazards.js';

// A straight road heading east, a point every 100 m for 2 km.
const start: LngLat = [153.0, -27.5];
const coords: LngLat[] = Array.from({ length: 21 }, (_, i) => destination(start, 90, i * 100));
const at = (m: number, sideM = 0): LngLat => destination(destination(start, 90, m), 0, sideM);
const point = (
  id: string,
  kind: MappedHazard['kind'],
  m: number,
  sideM = 0,
  bearing?: number,
): MappedHazard => {
  const [lon, lat] = at(m, sideM);
  return { id, lon, lat, kind, ...(bearing !== undefined ? { bearing } : {}) };
};
const none = () => [];

describe('hazards along a route', () => {
  it('finds crossings, humps and fords on the road, in order, at their nearest point', () => {
    const found = hazardsAlongRoute({
      coords,
      points: [point('n2', 'ford', 1510), point('n1', 'level_crossing', 420, 5)],
      wayRuns: [],
      wayHazards: none,
    });
    expect(found).toEqual([
      { index: 4, kind: 'level_crossing' },
      { index: 15, kind: 'ford' },
    ]);
  });

  it('leaves out what is off the road, and what a bridge or tunnel passes over or under', () => {
    const found = hazardsAlongRoute({
      coords,
      points: [point('n1', 'level_crossing', 400, 40), point('n2', 'speed_bump', 850)],
      wayRuns: [],
      wayHazards: none,
      skipSegment: (s) => s === 8,
    });
    expect(found).toEqual([]);
  });

  it('warns once for a street of humps', () => {
    const humps = [300, 380, 460, 540, 1200].map((m, i) => point(`n${i}`, 'speed_bump', m));
    expect(
      hazardsAlongRoute({ coords, points: humps, wayRuns: [], wayHazards: none }).map(
        (h) => h.index,
      ),
    ).toEqual([3, 12]);
  });

  it('takes cameras from beside the road, only those facing the way the route goes', () => {
    const found = hazardsAlongRoute({
      coords,
      points: [
        point('a', 'speed_camera', 500, 25),
        point('b', 'speed_camera', 1000, 25, 270),
        point('c', 'red_light_camera', 1500, -20, 95),
      ],
      wayRuns: [],
      wayHazards: none,
      // Cameras in a tunnel still count.
      skipSegment: () => true,
    });
    expect(found).toEqual([
      { index: 5, kind: 'speed_camera' },
      { index: 15, kind: 'red_light_camera' },
    ]);
  });

  it('finds hazards along whole roads where the route joins them, a road in several ways being one', () => {
    const ways: Record<number, Array<{ kind: MappedHazard['kind']; kmh?: number }>> = {
      2: [{ kind: 'one_lane_bridge' }],
      3: [{ kind: 'one_lane_bridge' }],
      5: [{ kind: 'floodway' }],
    };
    const found = hazardsAlongRoute({
      coords,
      points: [],
      wayRuns: [
        [0, 3, 1],
        [3, 4, 2],
        [4, 6, 3],
        [6, 10, 4],
        [10, 20, 5],
      ],
      wayHazards: (id) => ways[id] ?? [],
    });
    expect(found).toEqual([
      { index: 3, kind: 'one_lane_bridge' },
      { index: 10, kind: 'floodway' },
    ]);
  });

  it('warns of a curve only when it is advised below the limit', () => {
    const found = hazardsAlongRoute({
      coords,
      points: [],
      wayRuns: [
        [0, 5, 1],
        [5, 10, 2],
        [10, 15, 3],
        [15, 20, 4],
      ],
      wayHazards: (id) =>
        id === 1
          ? [{ kind: 'curve', kmh: 65 }]
          : id === 2
            ? [{ kind: 'curve', kmh: 100 }]
            : id === 4
              ? [{ kind: 'curve', kmh: null }]
              : [],
      limitAt: (i) => (i < 5 ? 80 : 100),
    });
    expect(found).toEqual([{ index: 0, kind: 'curve', kmh: 65 }]);
  });

  it('finds a mobile camera site where the route turns onto its road, a road in several ways being one', () => {
    const found = hazardsAlongRoute({
      coords,
      points: [],
      wayRuns: [
        [0, 4, 1],
        [4, 8, 2],
        [8, 12, 3],
        [12, 20, 4],
      ],
      wayHazards: (id) => (id === 2 || id === 3 ? [{ kind: 'mobile_camera' }] : []),
    });
    expect(found).toEqual([{ index: 4, kind: 'mobile_camera' }]);
  });

  it('says what each is', () => {
    expect(hazardWarning({ kind: 'level_crossing' })).toBe('Level crossing ahead');
    expect(hazardWarning({ kind: 'curve', kmh: 45 })).toBe('Curve ahead, advised 45');
    expect(hazardWarning({ kind: 'curve' })).toBe('Curve ahead');
    expect(hazardName({ kind: 'one_lane_bridge' })).toBe('One-lane bridge');
    expect(hazardName({ kind: 'red_light_camera' })).toBe('Red-light camera');
    expect(hazardName({ kind: 'mobile_camera' })).toBe('Mobile camera site');
    // A camera van is usually not there: shown, not said.
    expect(isSpokenHazard('mobile_camera')).toBe(false);
    expect(isSpokenHazard('speed_camera')).toBe(true);
    expect(isHazardKind('ford')).toBe(true);
    expect(isHazardKind('volcano')).toBe(false);
  });

  it('has nothing to say for a route of one point', () => {
    expect(
      hazardsAlongRoute({
        coords: [start],
        points: [point('n', 'ford', 0)],
        wayRuns: [],
        wayHazards: none,
      }),
    ).toEqual([]);
  });
});
