import type { Instruction, Route } from '@wayfinder/shared/schemas';
import { describe, expect, it } from 'vitest';
import { CarNavSchema } from '../src/car/protocol';
import { aheadOf, maneuverOf, overLimit, THEN_WITHIN_M, thenAfter, toCarNav } from '../src/car/navModel';
import type { NavSnapshot } from '../src/nav/navigationService';

const ins = (sign: number, text: string, distanceM: number, extra: Partial<Instruction> = {}): Instruction => ({ sign, text, streetName: '', distanceM, durationS: 10, interval: [0, 1], ...extra });
const route = (instructions: Instruction[]): Route => ({
  id: 'r1', kind: 'fastest', mode: 'car', distanceM: 5000, durationS: 600, extraDurationS: 0,
  geometry: [[153, -27.4], [153.1, -27.5]], instructions, viaPoints: [], novelty: { totalKm: 5, newKm: 1, noveltyPct: 20 },
});
const snap = (over: Partial<NavSnapshot>): NavSnapshot => ({ active: true, route: null, destinationName: 'Lookout', state: null, rerouting: false, error: null, muted: false, limitChime: false, position: null, headingDeg: null, speedMps: null, travelled: [], simulated: false, ended: null, stops: [], ...over });

describe('maneuverOf', () => {
  it.each([
    [-3, 'sharpLeft'], [-2, 'left'], [-1, 'slightLeft'], [0, 'straight'], [1, 'slightRight'], [2, 'right'], [3, 'sharpRight'],
    [4, 'destination'], [5, 'waypoint'], [-7, 'keepLeft'], [7, 'keepRight'], [-8, 'uTurnLeft'], [8, 'uTurnRight'], [-6, 'roundaboutExit'],
  ])('GraphHopper sign %i is %s', (sign, type) => expect(maneuverOf({ sign }).type).toBe(type));

  it('turns an unknown U-turn right, as Queensland drives on the left', () => expect(maneuverOf({ sign: -98 }).type).toBe('uTurnRight'));
  it('keeps the exit for a roundabout', () => expect(maneuverOf({ sign: 6, exitNumber: 2 })).toEqual({ type: 'roundabout', exit: 2, exitAngleDeg: null }));
  it('keeps how far round the roundabout the exit is, so the car can draw it', () =>
    expect(maneuverOf({ sign: 6, exitNumber: 3, exitAngleDeg: 268 })).toEqual({ type: 'roundabout', exit: 3, exitAngleDeg: 268 }));
  it('treats a sign it doesn’t know as straight on', () => expect(maneuverOf({ sign: 42 })).toEqual({ type: 'straight', exit: null, exitAngleDeg: null }));
});

describe('toCarNav', () => {
  const instructions = [ins(0, 'Continue', 300), ins(-2, 'Turn left onto Main St', 100, { streetName: 'Main St' }), ins(2, 'Turn right', 800), ins(4, 'Arrive', 0)];
  const r = route(instructions);

  it('is nothing when no trip is running', () => expect(toCarNav(snap({ active: false }), 0)).toBeNull());

  it('is "starting" before the first fix, with the route’s own totals', () => {
    const n = toCarNav(snap({ route: r }), 1_000)!;
    expect(n).toMatchObject({ status: 'starting', maneuver: null, remainingDistanceM: 5000, remainingDurationS: 600, arrivalEpochMs: 601_000 });
    expect(CarNavSchema.safeParse(n).success).toBe(true);
  });

  it('shows the next manoeuvre, and the one after when it comes close behind', () => {
    const n = toCarNav(snap({
      route: r, position: [153, -27.4], headingDeg: 90,
      state: { status: 'navigating', snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 4000, remainingDurationS: 500, currentInstruction: instructions[0]!, nextInstruction: instructions[1]!, nextInstructionIndex: 1, distanceToNextManeuverM: 250, speedLimitKmh: 60, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null },
    }), 0)!;
    expect(n).toMatchObject({ status: 'navigating', maneuver: { type: 'left', exit: null }, cue: 'Turn left onto Main St', road: 'Main St', distanceToManeuverM: 250, next: { maneuver: { type: 'right', exit: null }, cue: 'Turn right' } });
    expect(n).toMatchObject({ speedLimitKmh: 60, speedKmh: null });
    expect(instructions[1]!.distanceM).toBeLessThanOrEqual(THEN_WITHIN_M);
    expect(CarNavSchema.safeParse(n).success).toBe(true);
  });

  it('always gives the cluster the manoeuvre after the next, with how far away it is', () => {
    const n = toCarNav(snap({
      route: r, position: [153, -27.4],
      state: { status: 'navigating', snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[1]!, nextInstruction: instructions[2]!, nextInstructionIndex: 2, distanceToNextManeuverM: 50, speedLimitKmh: null, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null },
    }), 0)!;
    expect(n.next).toBeNull();
    expect(n.following).toEqual({ maneuver: { type: 'destination', exit: null, exitAngleDeg: null }, cue: 'Arrive', road: '', distanceM: 850 });
    expect(CarNavSchema.safeParse(n).success).toBe(true);
  });

  it('has nothing after the last manoeuvre', () => {
    const n = toCarNav(snap({
      route: r,
      state: { status: 'navigating', snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 40, remainingDurationS: 4, currentInstruction: instructions[2]!, nextInstruction: instructions[3]!, nextInstructionIndex: 3, distanceToNextManeuverM: 40, speedLimitKmh: null, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null },
    }), 0)!;
    expect(n.following).toBeNull();
  });

  it('leaves out a manoeuvre that is still far behind the next one', () => {
    const n = toCarNav(snap({
      route: r,
      state: { status: 'navigating', snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[1]!, nextInstruction: instructions[2]!, nextInstructionIndex: 2, distanceToNextManeuverM: 50, speedLimitKmh: null, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null },
    }), 0)!;
    expect(n.next).toBeNull();
  });

  it('keeps the speed limit off the route, where the road is unfamiliar, and gives your speed in km/h', () => {
    const state = { status: 'navigating' as const, snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[1]!, nextInstruction: instructions[2]!, nextInstructionIndex: 2, distanceToNextManeuverM: 50, speedLimitKmh: 80, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null };
    expect(toCarNav(snap({ route: r, state, speedMps: 22.3 }), 0)).toMatchObject({ speedLimitKmh: 80, speedKmh: 80 });
    expect(toCarNav(snap({ route: r, state: { ...state, status: 'offRoute' }, speedMps: 10 }), 0)).toMatchObject({ speedLimitKmh: 80, speedKmh: 36 });
    expect(toCarNav(snap({ route: r, state: { ...state, status: 'arrived' } }), 0)).toMatchObject({ speedLimitKmh: null });
    expect(toCarNav(snap({ route: r }), 0)).toMatchObject({ speedLimitKmh: null, speedKmh: null });
  });

  it('leaves a walk to the phone: the car’s driving screen is for driving', () => {
    expect(toCarNav(snap({ route: { ...r, mode: 'foot' } }), 0)).toBeNull();
  });

  it('says when the limit is only the road’s legal default, and never without a limit', () => {
    const state = { status: 'navigating' as const, snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[1]!, nextInstruction: instructions[2]!, nextInstructionIndex: 2, distanceToNextManeuverM: 50, speedLimitKmh: 50, speedLimitEstimated: true, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null };
    expect(toCarNav(snap({ route: r, state }), 0)).toMatchObject({ speedLimitKmh: 50, speedLimitEstimated: true });
    expect(toCarNav(snap({ route: r, state: { ...state, speedLimitKmh: null } }), 0)).toMatchObject({ speedLimitKmh: null, speedLimitEstimated: false });
    expect(toCarNav(snap({ route: r, state: { ...state, status: 'offRoute' } }), 0)).toMatchObject({ speedLimitKmh: 50, speedLimitEstimated: true });
  });
});

describe('lights ahead on the car map', () => {
  const instructions = [ins(0, 'Continue', 300), ins(4, 'Arrive', 0)];
  const r = route(instructions);
  const state = { status: 'navigating' as const, snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[0]!, nextInstruction: instructions[1]!, nextInstructionIndex: 1, distanceToNextManeuverM: 50, speedLimitKmh: null, speedLimitEstimated: false, lightWait: null, hazardAhead: null, limitAhead: null,
    lightsAhead: [{ at: [153.01, -27.4] as [number, number], progressM: 400, state: 'red' as const, waitS: 30 }, { at: [153.02, -27.4] as [number, number], progressM: 900, state: 'green' as const, waitS: 0 }] };

  // Red or green is a guess from learned timings; on the driving display it reads as the real light.
  it('sends no guessed light colours to the driving display', () => {
    const n = toCarNav(snap({ route: r, state }), 0)!;
    expect(n.lights).toEqual([]);
    expect(CarNavSchema.safeParse(n).success).toBe(true);
    expect(toCarNav(snap({ route: r, state: { ...state, status: 'offRoute' } }), 0)!.lights).toEqual([]);
    expect(toCarNav(snap({ route: r }), 0)!.lights).toEqual([]);
  });
});

describe('thenAfter (the phone’s Navigate screen and the car share it)', () => {
  const instructions = [ins(0, 'Continue', 300), ins(-2, 'Turn left onto Main St', THEN_WITHIN_M), ins(2, 'Turn right', THEN_WITHIN_M + 1), ins(4, 'Arrive', 0)];
  const r = route(instructions);
  const at = (nextInstructionIndex: number | null) => ({ status: 'navigating' as const, snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: null, nextInstruction: null, nextInstructionIndex, distanceToNextManeuverM: 50, speedLimitKmh: null, speedLimitEstimated: false, lightsAhead: [], lightWait: null, hazardAhead: null, limitAhead: null });

  it('is the manoeuvre after the next when it comes within reach of it', () => expect(thenAfter(r, at(1))?.text).toBe('Turn right'));
  it('is nothing when it comes later', () => expect(thenAfter(r, at(2))).toBeNull());
  it('is nothing after the last manoeuvre, or before the first fix', () => {
    expect(thenAfter(r, at(3))).toBeNull();
    expect(thenAfter(r, at(null))).toBeNull();
    expect(thenAfter(r, null)).toBeNull();
  });
});

describe('overLimit (the phone matches the car’s SpeedReadout)', () => {
  it('is over by 3 km/h or more, so GPS wobble at the limit isn’t', () => {
    expect(overLimit(60, 62)).toBe(false);
    expect(overLimit(60, 63)).toBe(true);
  });
  it('is never over without both a limit and a speed', () => {
    expect(overLimit(null, 120)).toBe(false);
    expect(overLimit(60, null)).toBe(false);
  });
});

describe('what’s ahead', () => {
  const instructions = [ins(0, 'Continue', 300), ins(4, 'Arrive', 0)];
  const base = { status: 'navigating' as const, snapped: null, distanceFromRouteM: 0, progressM: 0, remainingDistanceM: 900, remainingDurationS: 90, currentInstruction: instructions[0]!, nextInstruction: instructions[1]!, nextInstructionIndex: 1, distanceToNextManeuverM: 50, speedLimitKmh: 80, speedLimitEstimated: false, lightWait: null, lightsAhead: [], hazardAhead: null, limitAhead: null };

  it('names the nearest hazard or limit drop, for the phone and the car alike', () => {
    expect(aheadOf(null)).toBeNull();
    expect(aheadOf(base)).toBeNull();
    expect(aheadOf({ ...base, hazardAhead: { kind: 'level_crossing', kmh: null, distanceM: 180 } })).toEqual({ label: 'Level crossing', distanceM: 180 });
    expect(aheadOf({ ...base, hazardAhead: { kind: 'curve', kmh: 45, distanceM: 200 } })).toEqual({ label: 'Curve, advised 45', distanceM: 200 });
    expect(aheadOf({ ...base, limitAhead: { kmh: 60, distanceM: 240 } })).toEqual({ label: 'Limit drops to 60', distanceM: 240 });
    expect(aheadOf({ ...base, hazardAhead: { kind: 'mobile_camera', kmh: null, distanceM: 150 } })).toEqual({ label: 'Mobile camera site', distanceM: 150 });
    expect(aheadOf({ ...base, hazardAhead: { kind: 'speed_camera', kmh: null, distanceM: 300 }, limitAhead: { kmh: 60, distanceM: 120 } })).toEqual({ label: 'Limit drops to 60', distanceM: 120 });
    // Off the route, the road ahead isn't the one it was for.
    expect(aheadOf({ ...base, status: 'offRoute', hazardAhead: { kind: 'ford', kmh: null, distanceM: 50 } })).toBeNull();
  });

  it('goes to the car', () => {
    const n = toCarNav(snap({ route: route(instructions), state: { ...base, hazardAhead: { kind: 'ford', kmh: null, distanceM: 90 } } }), 0)!;
    expect(n.ahead).toEqual({ label: 'Ford', distanceM: 90 });
    expect(CarNavSchema.safeParse(n).success).toBe(true);
  });
});
