import { describe, expect, it } from 'vitest';
import { type LngLat, type Route, destination, haversineM, lineLengthM } from '@wayfinder/shared';
import { NavigationSession, type NavEvent, TUNNEL_SILENT_MS, simulateFixes } from '../src/engine.js';

const start: LngLat = [149.1, -35.3];
const corner = destination(start, 90, 1000);
const end = destination(corner, 0, 1000);

function lRoute(mode: 'car' | 'foot' = 'car', speed = 14): Route {
  const geometry: LngLat[] = [start, corner, end];
  const d = lineLengthM(geometry);
  return {
    id: 'r1',
    kind: 'fastest',
    mode,
    distanceM: d,
    durationS: d / speed,
    extraDurationS: 0,
    geometry,
    viaPoints: [],
    novelty: { totalKm: d / 1000, newKm: 0, noveltyPct: 0 },
    instructions: [
      { sign: 0, text: 'Continue onto Alpha Street', streetName: 'Alpha Street', distanceM: 1000, durationS: 1000 / speed, interval: [0, 1] },
      { sign: -2, text: 'Turn left onto Beta Road', streetName: 'Beta Road', distanceM: 1000, durationS: 1000 / speed, interval: [1, 2] },
      { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [2, 2] },
    ],
  };
}

function run(session: NavigationSession, fixes: ReturnType<typeof simulateFixes>) {
  const events: NavEvent[] = [];
  const states = fixes.map((f) => {
    const r = session.update(f);
    events.push(...r.events);
    return r.state;
  });
  return { events, states };
}

describe('NavigationSession', () => {
  it('announces manoeuvres at each threshold in order and arrives once', () => {
    const route = lRoute();
    const s = new NavigationSession(route);
    const { events, states } = run(s, simulateFixes(route.geometry, { speedMps: 14, intervalS: 1 }));
    const announces = events.filter((e) => e.type === 'announce');
    const turn = announces.filter((e) => e.instructionIndex === 1).map((e) => e.thresholdM);
    expect(turn).toEqual([800, 200, 40]);
    expect(announces.find((e) => e.instructionIndex === 1 && e.thresholdM === 200)!.text).toMatch(
      /^In 200 metres, turn left onto Beta Road$/,
    );
    expect(announces.find((e) => e.instructionIndex === 1 && e.thresholdM === 40)!.text).toBe('Turn left onto Beta Road');
    expect(events.filter((e) => e.type === 'arrived')).toHaveLength(1);
    expect(events.some((e) => e.type === 'offRoute')).toBe(false);
    expect(states.at(-1)!.status).toBe('arrived');
    // remaining distance is monotonically non-increasing (within snapping noise)
    for (let i = 1; i < states.length; i++) {
      expect(states[i]!.remainingDistanceM).toBeLessThanOrEqual(states[i - 1]!.remainingDistanceM + 1);
    }
    const mid = states[Math.floor(states.length / 2)]!;
    expect(mid.remainingDurationS).toBeGreaterThan(50);
    expect(mid.remainingDurationS).toBeLessThan(100);
  });

  it('says you have arrived once: the arrival, not a "now" announcement of the destination too', () => {
    for (const mode of ['car', 'foot'] as const) {
      const route = lRoute(mode, mode === 'car' ? 14 : 1.4);
      // Slow enough that a fix lands inside every threshold before the arrival radius.
      const { events } = run(new NavigationSession(route), simulateFixes(route.geometry, { speedMps: mode === 'car' ? 5 : 1.4, intervalS: 1 }));
      const toDestination = events.filter((e) => e.type === 'announce' && e.instructionIndex === 2);
      // Still told it's coming ("In 200 metres, you will arrive ..."), never "You have arrived ..." early.
      expect(toDestination.length).toBeGreaterThan(0);
      expect(toDestination.every((e) => e.type === 'announce' && e.text.startsWith('In '))).toBe(true);
      expect(events.filter((e) => e.type === 'arrived')).toHaveLength(1);
    }
  });

  it('tolerates GPS noise without going off route', () => {
    const route = lRoute();
    const s = new NavigationSession(route);
    const { events } = run(s, simulateFixes(route.geometry, { speedMps: 14, intervalS: 1, lateralOffsetM: 15 }));
    expect(events.some((e) => e.type === 'offRoute')).toBe(false);
  });

  it('requests a reroute after consecutive off-route fixes (missed turn)', () => {
    const route = lRoute();
    const s = new NavigationSession(route);
    const overshoot = destination(corner, 90, 400);
    const { events, states } = run(s, simulateFixes([start, overshoot], { speedMps: 14, intervalS: 1 }));
    const off = events.filter((e) => e.type === 'offRoute');
    expect(off).toHaveLength(1);
    const ev = off[0] as Extract<NavEvent, { type: 'offRoute' }>;
    expect(ev.to).toEqual(end);
    expect(states.at(-1)!.status).toBe('offRoute');

    // After the app fetches a new route from the current position, navigation resumes.
    const here: LngLat = [ev.from[0], ev.from[1]];
    const reroute = { ...lRoute(), id: 'r2', geometry: [here, corner, end] as LngLat[] };
    s.replaceRoute(reroute);
    expect(s.snapshot.status).toBe('navigating');
    const after = run(s, simulateFixes(reroute.geometry, { speedMps: 14, intervalS: 1 }));
    expect(after.events.filter((e) => e.type === 'arrived')).toHaveLength(1);
  });

  it('walking uses tighter thresholds', () => {
    const route = lRoute('foot', 1.4);
    const s = new NavigationSession(route);
    const { events } = run(s, simulateFixes(route.geometry, { speedMps: 1.4, intervalS: 2 }));
    const turn = events.filter((e) => e.type === 'announce' && e.instructionIndex === 1).map((e) => (e as { thresholdM: number }).thresholdM);
    expect(turn).toEqual([50, 12]);
  });

  it('handles an out-and-back route: no early arrival, no jumping to the return leg', () => {
    const far = destination(start, 90, 1500);
    const geometry: LngLat[] = [start, far, start];
    const d = lineLengthM(geometry);
    const route: Route = {
      ...lRoute('foot', 1.4),
      kind: 'roundtrip',
      geometry,
      distanceM: d,
      durationS: d / 1.4,
      viaPoints: [far],
      instructions: [
        { sign: 0, text: 'Head east', streetName: '', distanceM: 1500, durationS: 1500 / 1.4, interval: [0, 1] },
        { sign: 5, text: 'Waypoint 1', streetName: '', distanceM: 0, durationS: 0, interval: [1, 1] },
        { sign: 8, text: 'Make a U-turn', streetName: '', distanceM: 1500, durationS: 1500 / 1.4, interval: [1, 2] },
        { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [2, 2] },
      ],
    };
    const s = new NavigationSession(route);
    const { events, states } = run(s, simulateFixes(geometry, { speedMps: 1.4, intervalS: 5 }));
    // The first fix is at the start (which is also the end) but must not count as arrival.
    expect(states[0]!.status).toBe('navigating');
    expect(states[0]!.progressM).toBeLessThan(50);
    const idxVia = events.findIndex((e) => e.type === 'viaReached');
    const idxArrive = events.findIndex((e) => e.type === 'arrived');
    expect(idxVia).toBeGreaterThanOrEqual(0);
    expect(idxArrive).toBeGreaterThan(idxVia);
    // Which via it was, and that it's no longer ahead.
    expect(events[idxVia]).toEqual({ type: 'viaReached', viaIndex: 0, at: far });
    expect(s.remainingVia()).toEqual([]);
    expect(new NavigationSession(route).remainingVia()).toEqual([far]);
    // progress keeps increasing past the halfway point on the way back
    const back = states.slice(Math.floor(states.length * 0.75));
    expect(back[0]!.progressM).toBeGreaterThan(1500);
  });
});

describe('speed limit', () => {
  it('tells you the limit of the road you are on, and nothing where it is not known', () => {
    const route = { ...lRoute(), geometry: [start, destination(start, 90, 500), corner, end], speedLimits: [{ from: 0, to: 1, kmh: 60 }, { from: 2, to: 3, kmh: 80 }] };
    route.instructions = [
      { ...route.instructions[0]!, interval: [0, 2] },
      { ...route.instructions[1]!, interval: [2, 3] },
      { ...route.instructions[2]!, interval: [3, 3] },
    ];
    const s = new NavigationSession(route);
    expect(s.snapshot.speedLimitKmh).toBeNull();
    const at = (p: LngLat) => s.update({ ts: 0, lon: p[0], lat: p[1], accuracyM: 5 }).state.speedLimitKmh;
    expect(at(destination(start, 90, 200))).toBe(60);
    expect(at(destination(start, 90, 700))).toBeNull();
    expect(at(destination(corner, 0, 300))).toBe(80);
  });

  it('shows none for a route from a server that does not send limits', () => {
    const s = new NavigationSession(lRoute());
    expect(s.update({ ts: 0, lon: start[0] + 0.001, lat: start[1], accuracyM: 5 }).state.speedLimitKmh).toBeNull();
  });
});

describe('estimated speed limits', () => {
  it('falls back to the estimate where no sign is mapped, and says it is one', () => {
    const route = { ...lRoute(), speedLimits: [{ from: 1, to: 2, kmh: 80 }], estimatedSpeedLimits: [{ from: 0, to: 1, kmh: 50 }] };
    const s = new NavigationSession(route);
    expect(s.snapshot.speedLimitEstimated).toBe(false);
    const at = (p: LngLat) => s.update({ ts: 0, lon: p[0], lat: p[1], accuracyM: 5 }).state;
    expect(at(destination(start, 90, 300))).toMatchObject({ speedLimitKmh: 50, speedLimitEstimated: true });
    expect(at(destination(corner, 0, 300))).toMatchObject({ speedLimitKmh: 80, speedLimitEstimated: false });
  });
});

describe('traffic lights', () => {
  /** Three sets of lights along Alpha Street, the last at the corner where the route turns left. */
  function withLights(): Route {
    const corner2 = destination(start, 90, 1000);
    const geometry: LngLat[] = [start, destination(start, 90, 300), destination(start, 90, 600), corner2, end];
    const route = lRoute();
    return {
      ...route,
      geometry,
      trafficSignals: [
        { index: 1, kind: 'signals' },
        { index: 2, kind: 'crossing' },
        { index: 2, kind: 'ramp_meter' },
        { index: 3, kind: 'signals' },
      ],
      instructions: [
        { ...route.instructions[0]!, interval: [0, 3] },
        { ...route.instructions[1]!, text: 'At the lights, turn left onto Beta Road', atTrafficLights: true, interval: [3, 4] },
        { ...route.instructions[2]!, interval: [4, 4] },
      ],
    };
  }

  it('says which set of lights to turn at, counted from where you are', () => {
    const route = withLights();
    const { events } = run(new NavigationSession(route), simulateFixes(route.geometry, { speedMps: 14, intervalS: 1 }));
    const turn = events.filter((e): e is Extract<NavEvent, { type: 'announce' }> => e.type === 'announce' && e.instructionIndex === 1);
    expect(turn.map((e) => e.text)).toEqual([
      'In 800 metres, at the third set of lights, turn left onto Beta Road',
      'In 200 metres, at the lights, turn left onto Beta Road',
      'At the lights, turn left onto Beta Road',
    ]);
  });

  it('says it the plain way for a route from an older server', () => {
    const route = withLights();
    delete route.trafficSignals;
    const { events } = run(new NavigationSession(route), simulateFixes(route.geometry, { speedMps: 14, intervalS: 1 }));
    const first = events.find((e): e is Extract<NavEvent, { type: 'announce' }> => e.type === 'announce' && e.instructionIndex === 1)!;
    expect(first.text).toBe('In 800 metres, at the lights, turn left onto Beta Road');
  });
});

describe('the lights ahead', () => {
  const timing = (stopChance: number) => ({ stopChance, waitS: 30, waits: [10, 20, 30, 45, 60] });
  // Lights at the corner (1 km) that usually hold drives, and one with no known timing.
  const timed = (): Route => ({ ...lRoute(), trafficSignals: [{ index: 1, kind: 'signals', timing: timing(0.8) }, { index: 2, kind: 'signals' }] });
  const at = (m: number, ts: number, speedMps: number | null) => {
    const p = destination(start, 90, m);
    return { ts, lon: p[0], lat: p[1], accuracyM: 5, speedMps };
  };

  it('are marked red where you’ll likely stop, from the start and as you go, and dropped once passed', () => {
    const s = new NavigationSession(timed());
    expect(s.snapshot.lightsAhead.map((l) => [l.at, l.state])).toEqual([[corner, 'red']]);
    expect(s.update(at(500, 1000, 14)).state.lightsAhead).toHaveLength(1);
    expect(s.update(at(990, 2000, 14)).state.lightsAhead).toHaveLength(1);
    const past = destination(corner, 0, 100);
    expect(s.update({ ts: 3000, lon: past[0], lat: past[1], accuracyM: 5, speedMps: 14 }).state.lightsAhead).toEqual([]);
  });

  it('say roughly how much longer while you wait at them', () => {
    const s = new NavigationSession(timed());
    s.update(at(500, 0, 14));
    expect(s.update(at(980, 30_000, 0)).state.lightWait).toBe('Usually about 30 s more');
    expect(s.update(at(980, 45_000, 0.2)).state.lightWait).toBe('Usually about 15 s more');
    expect(s.update(at(980, 120_000, 0)).state.lightWait).toBe('Usually changes soon');
    // Moving again, or stopped well short of them, there's nothing to say.
    expect(s.update(at(985, 121_000, 3)).state.lightWait).toBeNull();
    const short = new NavigationSession(timed());
    expect(short.update(at(600, 0, 0)).state.lightWait).toBeNull();
    // A phone that doesn't give its speed can't tell.
    expect(short.update(at(980, 1000, null)).state.lightWait).toBeNull();
  });

  it('keep saying how much longer when the phone sends no fixes while you wait', () => {
    // Android sends a fix every second or 5 m: slowing to a stop just short of the lights, then nothing.
    const s = new NavigationSession(timed());
    s.update(at(900, 0, 14));
    s.update(at(975, 10_000, 4));
    expect(s.tick(11_000).lightWait).toBeNull(); // a second's silence is just the next fix not here yet
    expect(s.tick(14_000).lightWait).toBe('Usually about 25 s more');
    expect(s.tick(30_000).lightWait).toBe('Usually about 10 s more');
    expect(s.tick(130_000).lightWait).toBe('Usually changes soon');
    // Moving off, the next fix ends the wait.
    expect(s.update(at(990, 131_000, 6)).state.lightWait).toBeNull();
    // Silence while driving fast (a tunnel, a lost signal) isn't a wait at the lights.
    const fast = new NavigationSession(timed());
    fast.update(at(975, 0, 14));
    expect(fast.tick(10_000).lightWait).toBeNull();
    // Nor is silence well short of the lights, or before the first fix.
    const short = new NavigationSession(timed());
    expect(short.tick(10_000).lightWait).toBeNull();
    short.update(at(500, 0, 2));
    expect(short.tick(10_000).lightWait).toBeNull();
  });

  it('aren’t marked walking, or with no known timing', () => {
    expect(new NavigationSession({ ...timed(), mode: 'foot' }).update(at(500, 0, 1.4)).state).toMatchObject({ lightsAhead: [], lightWait: null });
    const plain = new NavigationSession({ ...lRoute(), trafficSignals: [{ index: 1, kind: 'signals' }] });
    expect(plain.update(at(980, 0, 0)).state).toMatchObject({ lightsAhead: [], lightWait: null });
  });
});

describe('warnings about the road ahead', () => {
  // Two kilometres east, a point every 100 m.
  const geometry: LngLat[] = Array.from({ length: 21 }, (_, i) => destination(start, 90, i * 100));
  function straight(over: Partial<Route> = {}): Route {
    return {
      id: 'r2',
      kind: 'fastest',
      mode: 'car',
      distanceM: 2000,
      durationS: 2000 / 20,
      extraDurationS: 0,
      geometry,
      viaPoints: [],
      novelty: { totalKm: 2, newKm: 0, noveltyPct: 0 },
      instructions: [
        { sign: 0, text: 'Continue onto Gamma Road', streetName: 'Gamma Road', distanceM: 2000, durationS: 100, interval: [0, 20] },
        { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [20, 20] },
      ],
      ...over,
    };
  }
  const warns = (events: NavEvent[]) => events.flatMap((e) => (e.type === 'warn' ? [e.text] : []));

  it('warns of each hazard once, about 12 s before it at the speed going', () => {
    const route = straight({
      hazards: [
        { index: 6, kind: 'level_crossing' },
        { index: 12, kind: 'curve', kmh: 45 },
        { index: 18, kind: 'speed_camera' },
      ],
    });
    const s = new NavigationSession(route);
    const fixes = simulateFixes(route.geometry, { speedMps: 20, intervalS: 1 });
    const events: NavEvent[] = [];
    let crossingWarnedAt: number | null = null;
    for (const f of fixes) {
      const r = s.update(f);
      events.push(...r.events);
      if (crossingWarnedAt === null && r.events.some((e) => e.type === 'warn' && e.kind === 'level_crossing')) crossingWarnedAt = r.state.progressM;
    }
    expect(warns(events)).toEqual(['Level crossing ahead', 'Curve ahead, advised 45', 'Speed camera ahead']);
    // 20 m/s for 12 s is 240 m before the crossing at 600 m.
    expect(crossingWarnedAt).toBeGreaterThanOrEqual(355);
    expect(crossingWarnedAt).toBeLessThanOrEqual(365);
  });

  it('shows the nearest hazard ahead once warned of, until it is passed', () => {
    const route = straight({ hazards: [{ index: 6, kind: 'ford' }] });
    const s = new NavigationSession(route);
    const fix = (m: number) => ({ ts: m * 100, lon: destination(start, 90, m)[0], lat: start[1], speedMps: 15 });
    expect(s.update(fix(100)).state.hazardAhead).toBeNull();
    expect(s.update(fix(450)).state.hazardAhead).toEqual({ kind: 'ford', kmh: null, distanceM: expect.closeTo(150, 0) });
    expect(s.update(fix(605)).state.hazardAhead).toMatchObject({ kind: 'ford', distanceM: 0 });
    expect(s.update(fix(650)).state.hazardAhead).toBeNull();
  });

  it('shows a mobile camera site without saying it', () => {
    const route = straight({ hazards: [{ index: 8, kind: 'mobile_camera' }] });
    const { events, states } = run(new NavigationSession(route), simulateFixes(route.geometry, { speedMps: 20, intervalS: 1 }));
    expect(warns(events)).toEqual([]);
    expect(states.some((st) => st.hazardAhead?.kind === 'mobile_camera')).toBe(true);
  });

  it('warns in slow traffic from no closer than 150 m', () => {
    const s = new NavigationSession(straight({ hazards: [{ index: 10, kind: 'speed_bump' }] }));
    const at = (m: number) => s.update({ ts: m, lon: destination(start, 90, m)[0], lat: start[1], speedMps: 3 }).events;
    expect(warns(at(800))).toEqual([]);
    expect(warns(at(860))).toEqual(['Speed hump ahead']);
  });

  it('says when the signposted limit drops ahead, and not when it rises or is a guess', () => {
    const route = straight({
      speedLimits: [
        { from: 0, to: 5, kmh: 80 },
        { from: 5, to: 10, kmh: 60 },
        { from: 10, to: 15, kmh: 100 },
        { from: 16, to: 20, kmh: 40 },
      ],
      estimatedSpeedLimits: [{ from: 15, to: 16, kmh: 50 }],
    });
    const s = new NavigationSession(route);
    const { events, states } = run(s, simulateFixes(route.geometry, { speedMps: 20, intervalS: 1 }));
    expect(warns(events)).toEqual(['Speed limit drops to 60 ahead']);
    expect(states.find((st) => st.limitAhead)!.limitAhead).toEqual({ kmh: 60, distanceM: expect.any(Number) });
  });

  it('says nothing of a hazard it doesn’t know, or on foot', () => {
    const hazards = [{ index: 5, kind: 'volcano' }, { index: 10, kind: 'ford' }];
    const car = run(new NavigationSession(straight({ hazards })), simulateFixes(geometry, { speedMps: 20, intervalS: 1 }));
    expect(warns(car.events)).toEqual(['Ford ahead']);
    const foot = run(new NavigationSession(straight({ mode: 'foot', hazards })), simulateFixes(geometry, { speedMps: 1.4, intervalS: 5 }));
    expect(warns(foot.events)).toEqual([]);
    expect(foot.states.every((st) => st.hazardAhead === null)).toBe(true);
  });

  it('doesn’t warn again of what it already has after a new route', () => {
    const route = straight({ hazards: [{ index: 8, kind: 'speed_camera' }] });
    const s = new NavigationSession(route);
    const fix = (m: number) => ({ ts: m, lon: destination(start, 90, m)[0], lat: start[1], speedMps: 20 });
    expect(warns(s.update(fix(600)).events)).toEqual(['Speed camera ahead']);
    s.replaceRoute(straight({ id: 'r3', hazards: [{ index: 8, kind: 'speed_camera' }] }));
    expect(warns(s.update(fix(620)).events)).toEqual([]);
  });

  it('chimes once on going over the limit, and again only after coming back under it', () => {
    const s = new NavigationSession(straight({ speedLimits: [{ from: 0, to: 10, kmh: 60 }], estimatedSpeedLimits: [{ from: 10, to: 20, kmh: 50 }] }));
    const over = (m: number, kmh: number) => s.update({ ts: m, lon: destination(start, 90, m)[0], lat: start[1], speedMps: kmh / 3.6 }).events.filter((e) => e.type === 'overLimit');
    expect(over(100, 62)).toEqual([]);
    expect(over(150, 64)).toEqual([{ type: 'overLimit', limitKmh: 60 }]);
    expect(over(200, 70)).toEqual([]);
    expect(over(250, 61)).toEqual([]);
    expect(over(300, 58)).toEqual([]);
    expect(over(350, 65)).toEqual([{ type: 'overLimit', limitKmh: 60 }]);
    // Over an estimated limit too: its readout turns red alike.
    expect(over(1100, 45)).toEqual([]);
    expect(over(1200, 80)).toEqual([{ type: 'overLimit', limitKmh: 50 }]);
    // No limit known, nothing to be over.
    const none = new NavigationSession(straight());
    expect(none.update({ ts: 0, lon: start[0], lat: start[1], speedMps: 40 }).events).toEqual([]);
  });
});

describe('through a tunnel with no GPS', () => {
  // 3 km east, a point every 100 m, in a tunnel from 1 km to 2 km with a split inside it at 1.5 km.
  const west: LngLat = [153.02, -27.45];
  const geometry = Array.from({ length: 31 }, (_, i) => destination(west, 90, i * 100));
  const tunnelRoute = (over: Partial<Route> = {}): Route => ({
    id: 'tunnel',
    kind: 'fastest',
    mode: 'car',
    distanceM: 3000,
    durationS: 150,
    extraDurationS: 0,
    geometry,
    viaPoints: [],
    novelty: { totalKm: 3, newKm: 0, noveltyPct: 0 },
    instructions: [
      { sign: 0, text: 'Continue onto Clem Jones Tunnel', streetName: 'Clem Jones Tunnel', distanceM: 1500, durationS: 75, interval: [0, 15] },
      { sign: -7, text: 'Keep left towards Airport', streetName: 'Clem Jones Tunnel', distanceM: 1500, durationS: 75, interval: [15, 30] },
      { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [30, 30] },
    ],
    speedLimits: [{ from: 0, to: 30, kmh: 60 }],
    tunnels: [{ from: 10, to: 20 }],
    ...over,
  });
  const T = 1_800_000_000_000;
  /** A fix [m] along the route at [ts], [offM] north of it. */
  const at = (m: number, ts: number, speedMps: number | null = 20, accuracyM = 5, offM = 0) => {
    const [lon, lat] = destination(destination(west, 90, m), 0, offM);
    return { ts, lon, lat, speedMps, accuracyM };
  };
  /** Drives up to [m] at 20 m/s, the last fix at T. */
  const driveTo = (s: NavigationSession, m: number) => {
    for (let x = 0; x <= m; x += 50) s.update(at(x, T - ((m - x) / 20) * 1000));
  };

  it('carries on along the route at the speed going in, saying the turns inside, as far as the end', () => {
    const s = new NavigationSession(tunnelRoute());
    driveTo(s, 950);
    expect(s.estimate(T + TUNNEL_SILENT_MS - 1)).toBeNull();
    const first = s.estimate(T + TUNNEL_SILENT_MS)!;
    expect(first.state.progressM).toBeCloseTo(1010, -1);
    expect(first.state.positionEstimated).toBe(true);
    expect(first.headingDeg).toBeCloseTo(90, 0);
    expect(haversineM(first.at, destination(west, 90, 1010))).toBeLessThan(2);
    const events: NavEvent[] = [];
    for (let t = T + 4000; t <= T + 60_000; t += 1000) events.push(...(s.estimate(t)?.events ?? []));
    expect(events.filter((e) => e.type === 'announce').map((e) => (e as { thresholdM: number }).thresholdM)).toEqual([200, 40]);
    // No speed is known in there: no chime, though the 20 m/s going in is 72 in a 60.
    expect(events.some((e) => e.type === 'overLimit' || e.type === 'offRoute')).toBe(false);
    expect(s.snapshot.progressM).toBeCloseTo(2000, 0);
    expect(s.snapshot.remainingDistanceM).toBeCloseTo(1000, 0);
    // Waiting at the end, nothing more to carry on.
    expect(s.estimate(T + 61_000)).toBeNull();
  });

  it('takes the GPS back where it picks up, behind the estimate or ahead of it', () => {
    const s = new NavigationSession(tunnelRoute());
    driveTo(s, 950);
    s.estimate(T + 60_000);
    const behind = s.update(at(1800, T + 61_000));
    expect(behind.state).toMatchObject({ status: 'navigating', progressM: expect.closeTo(1800, -1) });
    expect(behind.state.positionEstimated).toBeUndefined();
    const s2 = new NavigationSession(tunnelRoute());
    driveTo(s2, 950);
    s2.estimate(T + 40_000);
    expect(s2.update(at(2300, T + 61_000)).state.progressM).toBeCloseTo(2300, -1);
  });

  it('pays no heed to phone towers guessing while it carries on', () => {
    const s = new NavigationSession(tunnelRoute());
    driveTo(s, 950);
    s.estimate(T + 5000);
    const events: NavEvent[] = [];
    for (let i = 0; i < 5; i++) events.push(...s.update(at(1100, T + 6000 + i * 1000, null, 400, 300)).events);
    expect(events).toEqual([]);
    expect(s.snapshot).toMatchObject({ status: 'navigating', positionEstimated: true });
    // A sure fix is the GPS back, off the route or on it.
    for (let i = 0; i < 3; i++) events.push(...s.update(at(1100, T + 12_000 + i * 1000, 20, 5, 300)).events);
    expect(events.some((e) => e.type === 'offRoute')).toBe(true);
  });

  it('starts from just before a tunnel, where the signal often goes', () => {
    const s = new NavigationSession(tunnelRoute());
    driveTo(s, 900);
    expect(s.estimate(T + 5000)!.state.progressM).toBeCloseTo(1000, -1);
    const far = new NavigationSession(tunnelRoute());
    driveTo(far, 800);
    expect(far.estimate(T + 5000)).toBeNull();
  });

  it('goes at the route’s own speed where the fixes gave none, and not at all standing still', () => {
    const s = new NavigationSession(tunnelRoute());
    for (let x = 0; x <= 1000; x += 50) s.update(at(x, T - ((1000 - x) / 20) * 1000, null));
    // The route takes 75 s over the first 1.5 km: 20 m/s.
    expect(s.estimate(T + 10_000)!.state.progressM).toBeCloseTo(1200, -1);
    const stopped = new NavigationSession(tunnelRoute());
    driveTo(stopped, 950);
    stopped.update(at(950, T + 1000, 0));
    expect(stopped.estimate(T + 10_000)).toBeNull();
  });

  it('carries nothing on with no tunnel, walking, or before the first fix', () => {
    const none = new NavigationSession(tunnelRoute({ tunnels: undefined }));
    driveTo(none, 950);
    expect(none.estimate(T + 10_000)).toBeNull();
    const walking = new NavigationSession(tunnelRoute({ mode: 'foot' }));
    driveTo(walking, 950);
    expect(walking.estimate(T + 10_000)).toBeNull();
    expect(new NavigationSession(tunnelRoute()).estimate(T)).toBeNull();
  });
});
