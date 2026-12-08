/// <reference types="jest" />
import { AppState } from 'react-native';
import { timerHold } from '../src/lib/keepTimers';
import { startNavigationLocation } from '../src/nav/navigationLocation';
import { waitFor } from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import { ARRIVED_END_MS, FIRST_FIX_WAIT_MS, navigation, RECORD_MAX_ACCURACY_M, REROUTE_RETRY_MAX_MS, REROUTE_RETRY_MS, REROUTE_TIMEOUT_MS, STOP_FAILED, STOP_NEEDS_POSITION, STOP_WHILE_REROUTING, TOO_MANY_STOPS, TRAVELLED_MAX_POINTS, TURNAROUND_GRACE_MS, viaStillWorthIt, withStopNames } from '../src/nav/navigationService';
import { isNavigationRecording } from '../src/tracking/navigationRecording';
import { fake, resetFakes, route } from './fakes';

jest.mock('../src/lib/api', () => require('./fakes').apiModule);
let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `session-${++mockUuid}` }));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
const mockRemove = jest.fn();
let mockOnFix: ((loc: unknown) => void) | null = null;
jest.mock('expo-location', () => ({
  Accuracy: { BestForNavigation: 6 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
  watchPositionAsync: jest.fn(async (_opts: unknown, cb: (loc: unknown) => void) => {
    mockOnFix = cb;
    return { remove: mockRemove };
  }),
}));
const mockAppend = jest.fn(async (_points: unknown[]) => undefined);
jest.mock('../src/lib/account', () => ({ currentAccountId: async () => 'u1', cachedAccountId: () => 'u1' }));
jest.mock('../src/tracking/sqliteStore', () => ({ sqliteQueueStore: { append: (p: unknown[]) => mockAppend(p) } }));
const mockSync = jest.fn(async () => null);
jest.mock('../src/tracking/sync', () => ({ syncQueue: () => mockSync() }));
jest.mock('../src/nav/navigationLocation', () => ({
  startNavigationLocation: jest.fn(async () => undefined),
  stopNavigationLocation: jest.fn(async () => undefined),
  setNavigationFixHandler: jest.fn(),
}));
const mockStore: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore[k] ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void (mockStore[k] = v)),
}));
const mockAskForNotifications = jest.fn(async () => true);
jest.mock('../src/lib/notifications', () => ({ askForNotifications: () => mockAskForNotifications() }));
import * as NavLocation from '../src/nav/navigationLocation';

// Registered once when navigationService loads, before resetFakes() clears mock records.
const mockFeed = jest.mocked(NavLocation.setNavigationFixHandler).mock.calls[0]![0]!;
const stopsAtLoad = jest.mocked(NavLocation.stopNavigationLocation).mock.calls.length;
const mockResults: Array<{ state: object; events: object[] } | Error> = [];
/** What the engine says between fixes; null leaves the state as it was. */
let mockTick: object | null = null;
const mockTicks: number[] = [];
/** What the engine carries on with in a tunnel; null when there's no GPS gap to cover. */
let mockEstimate: object | null = null;
jest.mock('@wayfinder/nav', () => ({
  NavigationSession: class {
    mode: string;
    currentRoute: unknown;
    constructor(r: { mode: string }) {
      this.mode = r.mode;
      this.currentRoute = r;
    }
    update() {
      const next = mockResults.shift();
      if (next instanceof Error) throw next;
      return next ?? { state: { status: 'navigating' }, events: [] };
    }
    replaceRoute(r: unknown) {
      this.currentRoute = r;
    }
    remainingVia() {
      return (this.currentRoute as { viaPoints: unknown[] }).viaPoints;
    }
    tick(now: number) {
      mockTicks.push(now);
      return mockTick ?? { status: 'navigating' };
    }
    estimate() {
      return mockEstimate;
    }
  },
}));

const fix = (lon: number, lat: number, ts = 1000) => ({ timestamp: ts, coords: { longitude: lon, latitude: lat, accuracy: 5, speed: 10, heading: 90 } });

beforeEach(() => {
  resetFakes();
  mockResults.length = 0;
  mockOnFix = null;
});
afterEach(() => navigation.stop());

it('navigates with no screen open, as the car starts it', async () => {
  let changes = 0;
  const off = navigation.subscribe(() => changes++);
  navigation.start(route({ id: 'r1' }), { destinationName: 'Mt Coot-tha Lookout' });
  expect(navigation.getSnapshot()).toMatchObject({ active: true, route: { id: 'r1' }, destinationName: 'Mt Coot-tha Lookout', state: null });
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push({ state: { status: 'navigating', remainingDistanceM: 500 }, events: [{ type: 'announce', text: 'Turn left' }] });
  mockOnFix!(fix(153, -27.4));
  expect(navigation.getSnapshot()).toMatchObject({ position: [153, -27.4], headingDeg: 90, state: { remainingDistanceM: 500 } });
  expect(Speech.speak).toHaveBeenCalledWith('Turn left', expect.anything());
  expect(changes).toBeGreaterThanOrEqual(2);
  off();
});

// Asking needs an app screen. With none (a trip started from the car, the phone locked), Expo
// answers "denied" for a permission that is granted, or never answers at all.
it('a trip started with no app screen uses the location already allowed, without asking', async () => {
  const Location = jest.requireMock('expo-location') as { getForegroundPermissionsAsync: jest.Mock; requestForegroundPermissionsAsync: jest.Mock };
  Location.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true });
  navigation.start(route({ id: 'r1' }), { destinationName: 'Home' });
  await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalled());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(navigation.getSnapshot().error).toBeNull();
  navigation.stop();
});

it('asks for location when it is not allowed yet, and says so when refused', async () => {
  const Location = jest.requireMock('expo-location') as { requestForegroundPermissionsAsync: jest.Mock };
  Location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false });
  navigation.start(route({ id: 'r1' }));
  await waitFor(() => expect(navigation.getSnapshot().error).toBe('Navigation needs location permission.'));
  expect(NavLocation.startNavigationLocation).not.toHaveBeenCalled();
  navigation.stop();
});

// Android 13+ hides "Navigating to …" without permission; the phone asks, the car never does.
it('asks for notifications for a trip started on the phone, after location, and never for the car', async () => {
  navigation.start(route({ id: 'r1' }), { destinationName: 'Mt Coot-tha Lookout' });
  await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalled());
  expect(mockAskForNotifications).not.toHaveBeenCalled();
  navigation.stop();
  navigation.start(route({ id: 'r2' }), { askForNotifications: true });
  await waitFor(() => expect(mockAskForNotifications).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalledTimes(2));
});

it('a trip ended while the notification question is up starts no location service', async () => {
  let answer!: (v: boolean) => void;
  mockAskForNotifications.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)));
  navigation.start(route({ id: 'r1' }), { askForNotifications: true });
  await waitFor(() => expect(mockAskForNotifications).toHaveBeenCalled());
  navigation.stop();
  answer(true);
  await new Promise((r) => setTimeout(r, 0));
  expect(NavLocation.startNavigationLocation).not.toHaveBeenCalled();
});

it('starting another trip ends the first and records the new one separately', async () => {
  navigation.start(route({ id: 'r1' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153, -27.4));
  const first = (mockAppend.mock.calls[0]![0] as Array<{ sessionId: string }>)[0]!.sessionId;
  mockOnFix = null;
  navigation.start(route({ id: 'r2' }));
  expect(mockRemove).toHaveBeenCalled();
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153.1, -27.4));
  const second = (mockAppend.mock.calls[1]![0] as Array<{ sessionId: string }>)[0]!.sessionId;
  expect(second).not.toBe(first);
  expect(navigation.getSnapshot().route?.id).toBe('r2');
});

it('stop() clears everything, uploads what was recorded, and is safe to repeat', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  navigation.stop();
  navigation.stop();
  expect(navigation.getSnapshot()).toMatchObject({ active: false, route: null, state: null });
  expect(mockSync).toHaveBeenCalledTimes(1);
});

it('keeps the voice muted from one trip to the next, and after the app restarts', async () => {
  navigation.setMuted(true);
  expect(mockStore['wf.voiceMuted']).toBe('on');
  navigation.start(route());
  expect(navigation.getSnapshot()).toMatchObject({ active: true, muted: true });
  navigation.stop();
  expect(navigation.getSnapshot()).toMatchObject({ active: false, muted: true });
  // A fresh start of the app reads it back.
  let fresh: typeof navigation | undefined;
  jest.isolateModules(() => {
    fresh = require('../src/nav/navigationService').navigation;
  });
  await waitFor(() => expect(fresh!.getSnapshot().muted).toBe(true));
  navigation.setMuted(false);
  expect(mockStore['wf.voiceMuted']).toBe('off');
});

it('says a warning after the turn it comes with, without cutting the turn off', async () => {
  navigation.start(route({ id: 'r1' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  jest.mocked(Speech.stop).mockClear();
  jest.mocked(Speech.speak).mockClear();
  mockResults.push({
    state: { status: 'navigating' },
    events: [
      { type: 'announce', text: 'In 200 metres, turn left' },
      { type: 'warn', text: 'Speed camera ahead', kind: 'speed_camera' },
    ],
  });
  mockOnFix!(fix(153, -27.4));
  expect(jest.mocked(Speech.speak).mock.calls.map((c) => c[0])).toEqual(['In 200 metres, turn left', 'Speed camera ahead']);
  expect(Speech.stop).toHaveBeenCalledTimes(1);
  // Muted, warnings are quiet too.
  navigation.setMuted(true);
  mockResults.push({ state: { status: 'navigating' }, events: [{ type: 'warn', text: 'Level crossing ahead', kind: 'level_crossing' }] });
  mockOnFix!(fix(153.001, -27.4, 2000));
  expect(Speech.speak).not.toHaveBeenCalledWith('Level crossing ahead', expect.anything());
  navigation.setMuted(false);
});

it('chimes on going over the limit unless switched off or muted, and keeps the choice', async () => {
  const voice = require('../src/nav/voice') as typeof import('../src/nav/voice');
  const chime = jest.spyOn(voice, 'chime');
  navigation.start(route({ id: 'r1' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  const over = (ts: number) => {
    mockResults.push({ state: { status: 'navigating' }, events: [{ type: 'overLimit', limitKmh: 60 }] });
    mockOnFix!(fix(153, -27.4, ts));
  };
  expect(navigation.getSnapshot().limitChime).toBe(true);
  over(1000);
  expect(chime).toHaveBeenCalledTimes(1);
  navigation.setMuted(true);
  over(2000);
  expect(chime).toHaveBeenCalledTimes(1);
  navigation.setMuted(false);
  navigation.setLimitChime(false);
  expect(mockStore['wf.limitChime']).toBe('off');
  over(3000);
  expect(chime).toHaveBeenCalledTimes(1);
  navigation.stop();
  expect(navigation.getSnapshot().limitChime).toBe(false);
  // A fresh start of the app reads it back.
  let fresh: typeof navigation | undefined;
  jest.isolateModules(() => {
    fresh = require('../src/nav/navigationService').navigation;
  });
  await waitFor(() => expect(fresh!.getSnapshot().limitChime).toBe(false));
  navigation.setLimitChime(true);
  expect(mockStore['wf.limitChime']).toBe('on');
  chime.mockRestore();
});

it('tells listeners nothing when stopped with no trip running', () => {
  navigation.stop();
  const heard = jest.fn();
  const off = navigation.subscribe(heard);
  navigation.stop();
  off();
  expect(heard).not.toHaveBeenCalled();
});

it('ignores fixes once navigation has ended', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  const late = mockOnFix!;
  navigation.stop();
  late(fix(153, -27.4));
  expect(navigation.getSnapshot().position).toBeNull();
  expect(mockAppend).not.toHaveBeenCalled();
});

it('keeps a location service running for the trip, named after the destination', async () => {
  navigation.start(route(), { destinationName: 'Mt Coot-tha Lookout' });
  await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalledWith('Mt Coot-tha Lookout'));
  navigation.stop();
  expect(NavLocation.stopNavigationLocation).toHaveBeenCalled();
});

it('stops a location service that only finishes starting after the trip has ended', async () => {
  let resolveStart: () => void = () => undefined;
  jest.mocked(NavLocation.startNavigationLocation).mockImplementationOnce(() => new Promise((resolve) => (resolveStart = resolve)));
  navigation.start(route());
  await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalled());
  navigation.stop();
  const callsBefore = jest.mocked(NavLocation.stopNavigationLocation).mock.calls.length;
  resolveStart();
  await waitFor(() => expect(jest.mocked(NavLocation.stopNavigationLocation).mock.calls.length).toBeGreaterThan(callsBefore));
});

it('still navigates when the location service cannot start', async () => {
  jest.mocked(NavLocation.startNavigationLocation).mockRejectedValueOnce(new Error('no'));
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  expect(navigation.getSnapshot().error).toBeNull();
});

it('follows fixes from the location service, skipping ones the GPS watch already gave', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153, -27.4, 5000));
  mockFeed([fix(153, -27.4, 5000) as never, fix(153.0002, -27.4, 6000) as never]);
  expect(mockAppend).toHaveBeenCalledTimes(2);
  expect(navigation.getSnapshot().position).toEqual([153.0002, -27.4]);
});

it('keeps the last position but skips recording a fix the route engine could not match', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push(new Error('off the end of the route'));
  mockOnFix!(fix(153, -27.4, 5000));
  expect(navigation.getSnapshot()).toMatchObject({ position: [153, -27.4] });
  expect(mockAppend).not.toHaveBeenCalled();
  // The next fix carries on as normal.
  mockOnFix!(fix(153.01, -27.41, 6000));
  expect(mockAppend).toHaveBeenCalledTimes(1);
});

it('keeps the fix even when the local write to disk fails', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockAppend.mockRejectedValueOnce(new Error('disk full'));
  mockOnFix!(fix(153, -27.4, 5000));
  await waitFor(() => expect(mockAppend).toHaveBeenCalledTimes(1));
  expect(navigation.getSnapshot().position).toEqual([153, -27.4]);
});

it('still finishes stopping when turning off the location service and the last upload both fail', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  jest.mocked(NavLocation.stopNavigationLocation).mockRejectedValueOnce(new Error('no'));
  mockSync.mockRejectedValueOnce(new Error('offline'));
  navigation.stop();
  expect(navigation.getSnapshot()).toMatchObject({ active: false, route: null, state: null });
  // Let the swallowed rejections settle before the test ends.
  await Promise.resolve();
  await Promise.resolve();
});

it('switches off a location service left running by a trip the app never got to end', () => {
  // Android restarts a registered location task when the app next starts (after being swiped
  // away mid-trip, say), but no trip can be running when the app's code has only just loaded.
  expect(stopsAtLoad).toBe(1);
});

it('keeps the newer trip’s location service running when a second trip starts while the first one’s is starting', async () => {
  const started: Array<() => void> = [];
  jest.mocked(NavLocation.startNavigationLocation).mockImplementation(() => new Promise<void>((resolve) => started.push(resolve)));
  try {
    navigation.start(route({ id: 'a' }), { destinationName: 'A' });
    await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalledWith('A'));
    navigation.start(route({ id: 'b' }), { destinationName: 'B' });
    started[0]!();
    await waitFor(() => expect(NavLocation.startNavigationLocation).toHaveBeenCalledWith('B'));
    started[1]!();
    await new Promise((resolve) => setImmediate(resolve));
    const lastStart = jest.mocked(NavLocation.startNavigationLocation).mock.invocationCallOrder.at(-1)!;
    expect(jest.mocked(NavLocation.stopNavigationLocation).mock.invocationCallOrder.filter((order) => order > lastStart)).toEqual([]);
    expect(navigation.getSnapshot().route?.id).toBe('b');
  } finally {
    jest.mocked(NavLocation.startNavigationLocation).mockImplementation(async () => undefined);
  }
});

it('gives up on a new route that never comes (the phone locked mid-request), says so, and asks again later', async () => {
  let lateAnswer: (r: unknown) => void = () => undefined;
  let asked = 0;
  fake.api.on({
    'POST api/routes/fastest': () => (++asked === 1 ? new Promise((resolve) => (lateAnswer = resolve)) : route({ id: 'r-new' })),
  });
  // Shift the clock rather than freeze it: waitFor keeps time with Date.now too.
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
    mockOnFix!(fix(153.2, -27.4, 1000));
    expect(navigation.getSnapshot().rerouting).toBe(true);
    // No timer fires while the phone is locked; the next fix is what notices.
    ahead = REROUTE_TIMEOUT_MS;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.21, -27.4, 2000));
    expect(navigation.getSnapshot()).toMatchObject({ rerouting: false, error: expect.stringMatching(/Couldn’t get a new route/) });
    // The abandoned request answering after all changes nothing.
    lateAnswer(route({ id: 'r-late' }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(navigation.getSnapshot()).toMatchObject({ route: { id: 'r-fast' }, rerouting: false });
    // Not straight away...
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.215, -27.4, 2500));
    expect(asked).toBe(1);
    // ...but a little later, from where you are then.
    ahead = REROUTE_TIMEOUT_MS + REROUTE_RETRY_MS;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.22, -27.4, 3000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
    expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).toMatchObject({ from: [153.22, -27.4], to: [153.1, -27.5] });
    expect(navigation.getSnapshot().error).toBeNull();
  } finally {
    now.mockRestore();
  }
});

it('drops a GPS watch fix the location service already gave', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockFeed([fix(153, -27.4, 5000) as never]);
  mockOnFix!(fix(153, -27.4, 5000));
  expect(mockAppend).toHaveBeenCalledTimes(1);
  // A newer one from the watch is followed as usual.
  mockOnFix!(fix(153.0002, -27.4, 6000));
  expect(mockAppend).toHaveBeenCalledTimes(2);
});

it('gives up quietly on a new route that never comes once you are back on the old one', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => new Promise(() => undefined) });
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
    mockOnFix!(fix(153.2, -27.4, 1000));
    mockResults.push({ state: { status: 'navigating' }, events: [{ type: 'backOnRoute' }] });
    mockOnFix!(fix(153.05, -27.45, 2000));
    expect(navigation.getSnapshot().rerouting).toBe(true);
    ahead = REROUTE_TIMEOUT_MS;
    mockOnFix!(fix(153.06, -27.45, 3000));
    expect(navigation.getSnapshot()).toMatchObject({ rerouting: false, error: null });
  } finally {
    now.mockRestore();
  }
});

it('asks for a new route that starts the way you are driving, not back the way you came', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  // Driving west at 10 m/s: the phone's heading says so.
  mockOnFix!({ timestamp: 1000, coords: { longitude: 153.2, latitude: -27.4, accuracy: 5, speed: 10, heading: 270 } });
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.199, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
  mockOnFix!({ timestamp: 2000, coords: { longitude: 153.199, latitude: -27.4, accuracy: 5, speed: 10, heading: 270 } });
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ heading: 270 });
});

it('keeps an explore trip an explore trip through a new route, detour and all', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
  navigation.start(route({ kind: 'explore' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153.2, -27.4, 1000));
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.199, -27.4], to: [153.1, -27.5], remainingVia: [[153.15, -27.45]] }] });
  mockOnFix!(fix(153.199, -27.4, 2000));
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
  expect(navigation.getSnapshot().route?.kind).toBe('explore');
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ via: [[153.15, -27.45]] });
});

it('skips an explore route’s detour for the fastest way from here', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-direct' }) });
  const explore = route({ kind: 'explore' });
  // Before the first fix there's no "here" to go from.
  navigation.start(explore);
  navigation.skipDetour();
  expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(0);
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153.05, -27.45, 1000));
  navigation.skipDetour();
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-direct'));
  expect(navigation.getSnapshot().route?.kind).toBe('fastest');
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ from: [153.05, -27.45], to: explore.geometry.at(-1), via: [] });
  // On the fastest route already, there's no detour to skip.
  navigation.skipDetour();
  expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(1);
});

it('works out the direction from movement when the phone gives no heading', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  const still = (lon: number, lat: number, ts: number) => ({ timestamp: ts, coords: { longitude: lon, latitude: lat, accuracy: 5, speed: null, heading: null } });
  mockOnFix!(still(153.2, -27.4, 1000));
  // About 110 m due south.
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.401], to: [153.1, -27.5], remainingVia: [] }] });
  mockOnFix!(still(153.2, -27.401, 2000));
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
  expect((fake.api.callsTo('POST api/routes/fastest')[0]!.body as { heading: number }).heading).toBeCloseTo(180, 0);
});

it('sends no direction before it is known, or on foot', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
  mockOnFix!({ timestamp: 1000, coords: { longitude: 153.2, latitude: -27.4, accuracy: 5, speed: 0, heading: 0 } });
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).not.toHaveProperty('heading');

  navigation.start(route({ id: 'walk', mode: 'foot' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!({ timestamp: 3000, coords: { longitude: 153.2, latitude: -27.4, accuracy: 5, speed: 3, heading: 90 } });
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.201, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
  mockOnFix!({ timestamp: 4000, coords: { longitude: 153.201, latitude: -27.4, accuracy: 5, speed: 3, heading: 90 } });
  await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
  expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).not.toHaveProperty('heading');
});

it('pauses background recording for the length of a navigated trip', async () => {
  expect(isNavigationRecording()).toBe(false);
  navigation.start(route());
  expect(isNavigationRecording()).toBe(true);
  navigation.stop();
  expect(isNavigationRecording()).toBe(false);
});

it('ends the trip by itself a little while after arriving, even with the phone locked', async () => {
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'arrived' }, events: [{ type: 'arrived' }] });
    mockOnFix!(fix(153, -27.4, 1000));
    expect(Speech.speak).toHaveBeenCalledWith('You have arrived', expect.anything());
    // "You've arrived" stays up for a moment...
    mockResults.push({ state: { status: 'arrived' }, events: [] });
    mockOnFix!(fix(153, -27.4, 2000));
    expect(navigation.getSnapshot().active).toBe(true);
    // ...and the next fix after that ends it (timers don't run with the phone locked).
    ahead = ARRIVED_END_MS;
    mockOnFix!(fix(153, -27.4, 3000));
    expect(navigation.getSnapshot().active).toBe(false);
    expect(mockSync).toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('asks the engine every second between fixes, so a wait at the lights counts on with none coming', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    mockTicks.length = 0;
    navigation.start(route({ id: 'r1' }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153, -27.4, 1000));
    mockTick = { status: 'navigating', lightWait: 'Usually about 25 s more' };
    jest.advanceTimersByTime(1000);
    expect(navigation.getSnapshot().state).toMatchObject({ lightWait: 'Usually about 25 s more' });
    // Ended, it stops asking.
    navigation.stop();
    const asked = mockTicks.length;
    jest.advanceTimersByTime(5000);
    expect(mockTicks.length).toBe(asked);
  } finally {
    mockTick = null;
    jest.useRealTimers();
  }
});

it('carries the position on through a tunnel, saying the turns there, and records none of it', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    navigation.start(route({ id: 'r1' }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153, -27.4, 1000));
    await waitFor(() => expect(mockAppend).toHaveBeenCalledTimes(1));
    mockTicks.length = 0;
    mockEstimate = {
      state: { status: 'navigating', positionEstimated: true, progressM: 1200 },
      events: [{ type: 'announce', text: 'Keep left towards Airport' }],
      at: [153.01, -27.4],
      headingDeg: 85,
    };
    jest.advanceTimersByTime(1000);
    expect(navigation.getSnapshot()).toMatchObject({ position: [153.01, -27.4], headingDeg: 85, state: { positionEstimated: true } });
    expect(navigation.getSnapshot().travelled.at(-1)).toEqual([153.01, -27.4]);
    expect(Speech.speak).toHaveBeenCalledWith('Keep left towards Airport', expect.anything());
    // The estimate stands in for the wait at the lights, and isn't driving to record.
    expect(mockTicks).toEqual([]);
    expect(mockAppend).toHaveBeenCalledTimes(1);
    // Nothing to carry on: the lights' count, as before.
    mockEstimate = null;
    jest.advanceTimersByTime(1000);
    expect(mockTicks).toHaveLength(1);
  } finally {
    mockEstimate = null;
    jest.useRealTimers();
  }
});

it('ends an arrived trip on a timer when no more fixes come, and not a newer trip', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    navigation.start(route({ id: 'r1' }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'arrived' }, events: [{ type: 'arrived' }] });
    mockOnFix!(fix(153, -27.4, 1000));
    jest.advanceTimersByTime(ARRIVED_END_MS);
    expect(navigation.getSnapshot().active).toBe(false);

    // Arrived, then a new trip started straight away: the old timer leaves it alone.
    mockOnFix = null;
    navigation.start(route({ id: 'r2' }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'arrived' }, events: [{ type: 'arrived' }] });
    mockOnFix!(fix(153, -27.4, 5000));
    navigation.start(route({ id: 'r3' }));
    jest.advanceTimersByTime(ARRIVED_END_MS);
    expect(navigation.getSnapshot()).toMatchObject({ active: true, route: { id: 'r3' } });
  } finally {
    jest.useRealTimers();
  }
});

it('keeps the road driven, off the route too, and your speed', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153, -27.4, 1000));
  // About 1 m on: not worth another point.
  mockOnFix!(fix(153.00001, -27.4, 2000));
  mockResults.push({ state: { status: 'offRoute' }, events: [] });
  mockOnFix!({ timestamp: 3000, coords: { longitude: 153.001, latitude: -27.4, accuracy: 5, speed: 12.5, heading: 90 } });
  expect(navigation.getSnapshot()).toMatchObject({ travelled: [[153, -27.4], [153.001, -27.4]], speedMps: 12.5 });
  // A phone that gives no speed (or a nonsense one): worked out from how far it went since the last fix.
  mockOnFix!({ timestamp: 4000, coords: { longitude: 153.0012, latitude: -27.4, accuracy: 5, speed: -1, heading: 90 } });
  expect(navigation.getSnapshot().speedMps).toBeCloseTo(19.7, 0);
  // With the last fix too long ago to say, none.
  mockOnFix!({ timestamp: 60_000, coords: { longitude: 153.0014, latitude: -27.4, accuracy: 5, speed: null, heading: 90 } });
  expect(navigation.getSnapshot().speedMps).toBeNull();
  navigation.stop();
  expect(navigation.getSnapshot().travelled).toEqual([]);
});

it('says so when it still can’t find where you are, and stops saying it once it can', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    jest.advanceTimersByTime(FIRST_FIX_WAIT_MS);
    expect(navigation.getSnapshot().error).toMatch(/Still finding where you are/);
    mockOnFix!(fix(153, -27.4, 1000));
    expect(navigation.getSnapshot().error).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

describe('the car’s own location', () => {
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  beforeEach(() => {
    ahead = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is followed when the phone gives no location at all, and ends “still finding where you are”', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'Date'] });
    try {
      navigation.start(route());
      await waitFor(() => expect(mockOnFix).not.toBeNull());
      jest.advanceTimersByTime(FIRST_FIX_WAIT_MS);
      expect(navigation.getSnapshot().error).toMatch(/Still finding where you are/);
      navigation.handleFix(fix(153, -27.4, 1000) as never, 'car');
      expect(navigation.getSnapshot()).toMatchObject({ position: [153, -27.4], error: null });
    } finally {
      jest.useRealTimers();
    }
  });

  it('wins over the phone’s own fixes while it comes, and hands back to them when it stops (R2-H1)', async () => {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153, -27.4, 1000));
    expect(navigation.getSnapshot().position).toEqual([153, -27.4]);
    navigation.handleFix(fix(153.001, -27.4, 2000) as never, 'car');
    expect(navigation.getSnapshot().position).toEqual([153.001, -27.4]);
    // The phone indoors, still where it was: set aside while the car's keep coming.
    mockOnFix!(fix(153, -27.4, 2500));
    expect(navigation.getSnapshot().position).toEqual([153.001, -27.4]);
    ahead = 6_000;
    mockOnFix!(fix(153.0005, -27.4, 9000));
    expect(navigation.getSnapshot().position).toEqual([153.0005, -27.4]);
  });

  // A car whose clock runs behind the phone's: its positions are dropped as already followed. They
  // used to set the phone's aside all the same, and the trip had no position from either.
  it('does not set the phone’s fixes aside for a car position that was dropped as old', async () => {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153, -27.4, 5000));
    navigation.handleFix(fix(153.2, -27.4, 1000) as never, 'car');
    expect(navigation.getSnapshot().position).toEqual([153, -27.4]);
    mockOnFix!(fix(153.0005, -27.4, 6000));
    expect(navigation.getSnapshot().position).toEqual([153.0005, -27.4]);
  });

  it('is not followed by a test drive', async () => {
    navigation.start(route(), { simulated: true });
    navigation.handleFix(fix(153, -27.4, 1000) as never, 'car');
    expect(navigation.getSnapshot().position).toBeNull();
  });
});

it('in a dead end, says to turn around once and lets you find somewhere to do it before asking again', async () => {
  const turnaround = route({ id: 'r-back', instructions: [{ sign: -98, text: 'Turn around when you can', streetName: 'Ironbark Street', distanceM: 98, durationS: 9, interval: [0, 1] }] });
  fake.api.on({ 'POST api/routes/fastest': () => turnaround });
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  const offRoute = (lon: number, ts: number) => {
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [lon, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
    mockOnFix!(fix(lon, -27.56, ts));
  };
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    offRoute(153.2196, 1000);
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-back'));
    expect(Speech.speak).toHaveBeenLastCalledWith('Route updated. Turn around when you can', expect.anything());
    // Still driving on up the street, away from the new route: not asked again every few seconds.
    ahead = 7_000;
    offRoute(153.2197, 8000);
    ahead = 30_000;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.2198, -27.56, 9000));
    expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(1);
    expect(navigation.getSnapshot()).toMatchObject({ rerouting: false, error: null });
    // Still off it a minute on: asked again, from where you are then.
    ahead = TURNAROUND_GRACE_MS;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.2199, -27.56, 10000));
    await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
    expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).toMatchObject({ from: [153.2199, -27.56] });
  } finally {
    now.mockRestore();
  }
});

it('told to turn around but driven on well past it, asks again without waiting out the minute', async () => {
  // Gordon Street, 3 Nov: told to go back, the driver carried on and turned onto the next road, and
  // the car showed the old route, off route, with no new one for a minute.
  const turnaround = route({ id: 'r-back', instructions: [{ sign: -98, text: 'Turn around when you can', streetName: 'Gordon Street', distanceM: 177, durationS: 20, interval: [0, 1] }] });
  const onward = route({ id: 'r-onward' });
  const answers = [turnaround, onward];
  fake.api.on({ 'POST api/routes/fastest': () => answers.shift()! });
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2196, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
    mockOnFix!(fix(153.2196, -27.56, 1000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-back'));
    ahead = 5_000;
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2197, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
    mockOnFix!(fix(153.2197, -27.56, 6000));
    expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(1);
    // About 200 m on and only ten seconds later: this is no longer looking for a place to turn.
    ahead = 10_000;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.2216, -27.56, 11000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-onward'));
    expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).toMatchObject({ from: [153.2216, -27.56] });
    // Says what to do next, not just that the route changed.
    expect(Speech.speak).toHaveBeenLastCalledWith('Route updated. Head north on Queen Street', expect.anything());
  } finally {
    now.mockRestore();
  }
});

it('asks for a new route with the speed as well as the heading, so it can leave out a turn too close to make', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push({ state: { status: 'navigating' }, events: [] });
  mockOnFix!({ timestamp: 500, coords: { longitude: 153.2195, latitude: -27.56, speed: 15, heading: 90, accuracy: 5 } });
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2196, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!({ timestamp: 1000, coords: { longitude: 153.2196, latitude: -27.56, speed: 15, heading: 90, accuracy: 5 } });
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ heading: 90, speedMps: 15 });
});

it('keeps JavaScript’s timers running for the length of a trip, test drives too', async () => {
  const hold = jest.spyOn(timerHold, 'hold');
  const release = jest.spyOn(timerHold, 'release');
  navigation.start(route(), { simulated: true });
  expect(hold).toHaveBeenLastCalledWith('trip');
  release.mockClear();
  navigation.stop();
  expect(release).toHaveBeenCalledWith('trip');
});

it('a location service refused with no screen showing is tried again when the app comes on screen', async () => {
  const changes: Array<(s: string) => void> = [];
  const removed = jest.fn();
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    changes.push(fn as (s: string) => void);
    return { remove: removed } as never;
  });
  const start = jest.mocked(startNavigationLocation);
  start.mockClear();
  start.mockRejectedValueOnce(new Error('not allowed from the background'));
  try {
    navigation.start(route());
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(changes).toHaveLength(1));
    changes[0]!('background');
    expect(start).toHaveBeenCalledTimes(1);
    changes[0]!('active');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    // Up now: coming on screen again doesn't start it again.
    await new Promise((r) => setImmediate(r));
    changes[0]!('active');
    await new Promise((r) => setImmediate(r));
    expect(start).toHaveBeenCalledTimes(2);
    navigation.stop();
    expect(removed).toHaveBeenCalled();
  } finally {
    listen.mockRestore();
  }
});

it('driven on up a long dead end, updates the route without saying to turn around again', async () => {
  const turnaround = route({ id: 'r-back', instructions: [{ sign: -98, text: 'Turn around when you can', streetName: 'Ironbark Street', distanceM: 300, durationS: 30, interval: [0, 1] }] });
  fake.api.on({ 'POST api/routes/fastest': () => turnaround });
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2196, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
    mockOnFix!(fix(153.2196, -27.56, 1000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-back'));
    await waitFor(() => expect(navigation.getSnapshot().rerouting).toBe(false));
    const spoken = (Speech.speak as jest.Mock).mock.calls.length;
    ahead = 5_000;
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2197, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
    mockOnFix!(fix(153.2197, -27.56, 6000));
    ahead = 20_000;
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.2216, -27.56, 21000));
    await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
    await waitFor(() => expect(navigation.getSnapshot().rerouting).toBe(false));
    expect((Speech.speak as jest.Mock).mock.calls.length).toBe(spoken);
  } finally {
    now.mockRestore();
  }
});

it('once turned round and back on the route, goes off it again and is rerouted straight away', async () => {
  const turnaround = route({ id: 'r-back', instructions: [{ sign: -98, text: 'Turn around when you can', streetName: '', distanceM: 98, durationS: 9, interval: [0, 1] }] });
  fake.api.on({ 'POST api/routes/fastest': () => turnaround });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(fix(153.2, -27.56, 1000));
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-back'));
  mockResults.push({ state: { status: 'navigating' }, events: [{ type: 'backOnRoute' }] });
  mockOnFix!(fix(153.21, -27.56, 2000));
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.22, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(fix(153.22, -27.56, 3000));
  await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
});

it('without the car’s heading, a U-turn is just the best way: no waiting, no “turn around when you can”', async () => {
  const uturn = route({ id: 'r-uturn', instructions: [{ sign: -98, text: 'Make a U-turn onto Ironbark Street', streetName: 'Ironbark Street', distanceM: 98, durationS: 9, interval: [0, 1] }] });
  fake.api.on({ 'POST api/routes/fastest': () => uturn });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  // Parked: no speed, no direction, so the request has no heading to send.
  const still = (lon: number, ts: number) => ({ timestamp: ts, coords: { longitude: lon, latitude: -27.56, accuracy: 5, speed: 0, heading: -1 } });
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(still(153.2, 1000));
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-uturn'));
  expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).not.toHaveProperty('heading');
  expect(Speech.speak).toHaveBeenLastCalledWith('Route updated. Make a U-turn onto Ironbark Street', expect.anything());
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(still(153.2001, 2000));
  await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
});

it('ends the wait to turn around once the driver is well along the new route, even with no back-on-route event', async () => {
  const turnaround = route({ id: 'r-back', instructions: [{ sign: -98, text: 'Turn around when you can', streetName: '', distanceM: 98, durationS: 9, interval: [0, 1] }] });
  fake.api.on({ 'POST api/routes/fastest': () => turnaround });
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(fix(153.2, -27.56, 1000));
  await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-back'));
  // Turned round and on its way along the new route (no off-route spell in between)...
  mockResults.push({ state: { status: 'navigating', progressM: 60 }, events: [] });
  mockOnFix!(fix(153.199, -27.56, 2000));
  // ...so a wrong turn a moment later is rerouted at once, not held for the minute.
  mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.198, -27.56], to: [153.25, -27.56], remainingVia: [] }] });
  mockOnFix!(fix(153.198, -27.56, 3000));
  await waitFor(() => expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(2));
});

it('keeps the road driven to a bounded number of points on a long drive, coarser the further back', async () => {
  navigation.start(route());
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  const total = TRAVELLED_MAX_POINTS * 2;
  for (let i = 0; i < total; i++) mockOnFix!(fix(153 + i * 0.0002, -27.4, 1000 + i));
  const line = navigation.getSnapshot().travelled;
  expect(line.length).toBeLessThanOrEqual(TRAVELLED_MAX_POINTS);
  expect(line.length).toBeGreaterThan(TRAVELLED_MAX_POINTS / 4);
  expect(line[0]).toEqual([153, -27.4]);
  // Up to date to within one (coarser) step of where the car is now.
  expect(153 + (total - 1) * 0.0002 - line.at(-1)![0]).toBeLessThan(0.0002 * 8);
  navigation.start(route({ id: 'again' }));
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153, -27.4, 1));
  mockOnFix!(fix(153.0002, -27.4, 2));
  // A new trip starts fine-grained again (about 20 m apart is kept).
  expect(navigation.getSnapshot().travelled).toHaveLength(2);
});

// Stopped at lights, Android reports a heading of 0 (it has no bearing): that isn't "facing north",
// and the car's arrow and map kept pointing the way the car was driving.
it('keeps the way the car was going while it is stopped, not the 0 the phone reports', async () => {
  navigation.start(route({ id: 'r1' }), { destinationName: 'Home' });
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!({ timestamp: 1000, coords: { longitude: 153.2527, latitude: -27.56, accuracy: 5, speed: 12, heading: 182 } });
  expect(navigation.getSnapshot().headingDeg).toBe(182);
  mockOnFix!({ timestamp: 2000, coords: { longitude: 153.2527, latitude: -27.5601, accuracy: 5, speed: 0, heading: 0 } });
  expect(navigation.getSnapshot().headingDeg).toBe(182);
});

describe('what counts as driven', () => {
  it('records neither a jump (a bad fix, or the phone finding itself 30 km away) nor joins the trail across it', async () => {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.2, -27.56, 1000));
    mockOnFix!(fix(153.2002, -27.56, 2000));
    expect(mockAppend).toHaveBeenCalledTimes(2);
    // Cleveland to the CBD in a second.
    mockOnFix!(fix(153.0251, -27.4698, 3000));
    expect(mockAppend).toHaveBeenCalledTimes(2);
    expect(navigation.getSnapshot().travelled).toEqual([[153.0251, -27.4698]]);
    // Driving on from there counts again.
    mockOnFix!(fix(153.0253, -27.4698, 4000));
    expect(mockAppend).toHaveBeenCalledTimes(3);
  });

  it('doesn’t record a fix unsure of where it is, though the arrow still follows it', async () => {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!({ timestamp: 1000, coords: { longitude: 153.2, latitude: -27.56, accuracy: RECORD_MAX_ACCURACY_M + 30, speed: 10, heading: 90 } });
    expect(mockAppend).not.toHaveBeenCalled();
    expect(navigation.getSnapshot().position).toEqual([153.2, -27.56]);
  });
});

describe('leaving an explore route', () => {
  it('keeps detour points on the way, and drops ones that would drag you back across town', () => {
    const from: [number, number] = [153.0251, -27.4698]; // Brisbane CBD
    const to: [number, number] = [152.966, -27.62]; // Forest Lake
    const onTheWay: [number, number] = [153.0, -27.55];
    const cleveland: [number, number] = [153.265, -27.525];
    expect(viaStillWorthIt(from, to, [cleveland, onTheWay])).toEqual([onTheWay]);
    expect(viaStillWorthIt(from, to, [])).toEqual([]);
  });

  it('after a missed turn, routes on without the far detour points, as the fastest way once none are left', async () => {
    fake.api.on({ 'POST api/routes/fastest': () => route({ id: 'r-new' }) });
    navigation.start(route({ kind: 'explore' }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0251, -27.4698, 1000));
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.0251, -27.4698], to: [152.966, -27.62], remainingVia: [[153.265, -27.525]] }] });
    mockOnFix!(fix(153.0252, -27.4698, 2000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-new'));
    expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ via: [] });
    expect(navigation.getSnapshot().route?.kind).toBe('fastest');
  });
});

it('waits longer each time a new route can’t be had, so a long outage isn’t asked every 15 s', async () => {
  fake.api.on({ 'POST api/routes/fastest': () => Promise.reject(new Error('offline')) });
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  const asked = () => fake.api.callsTo('POST api/routes/fastest').length;
  let ts = 1000;
  const offRouteFix = () => {
    mockResults.push({ state: { status: 'offRoute' }, events: [] });
    mockOnFix!(fix(153.2, -27.4, (ts += 1000)));
  };
  try {
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.2, -27.4], to: [153.1, -27.5], remainingVia: [] }] });
    mockOnFix!(fix(153.2, -27.4, ts));
    await waitFor(() => expect(navigation.getSnapshot().error).toMatch(/Couldn’t get a new route/));
    ahead = REROUTE_RETRY_MS;
    offRouteFix();
    await waitFor(() => expect(asked()).toBe(2));
    await waitFor(() => expect(navigation.getSnapshot().rerouting).toBe(false));
    // Two failures in a row: 15 s more isn't enough now, 30 s is.
    ahead += REROUTE_RETRY_MS;
    offRouteFix();
    expect(asked()).toBe(2);
    ahead += REROUTE_RETRY_MS;
    offRouteFix();
    await waitFor(() => expect(asked()).toBe(3));
    expect(REROUTE_RETRY_MAX_MS).toBeGreaterThan(REROUTE_RETRY_MS);
  } finally {
    now.mockRestore();
  }
});

// What a trip came to, kept after it ends for the summary and Resume (P23, P63, P97).
it('keeps a summary of the trip that ended, until it is dismissed or another starts', async () => {
  navigation.start(route({ id: 'r1' }), { destinationName: 'Coot-tha Place' });
  await waitFor(() => expect(mockOnFix).not.toBeNull());
  mockOnFix!(fix(153, -27.4, 1000));
  mockOnFix!(fix(153.01, -27.4, 60_000));
  navigation.stop();
  const ended = navigation.getSnapshot().ended!;
  expect(ended).toMatchObject({ route: { id: 'r1' }, destinationName: 'Coot-tha Place', arrived: false });
  expect(ended.distanceM).toBeGreaterThan(900);
  expect(navigation.getSnapshot().active).toBe(false);
  navigation.dismissEnded();
  expect(navigation.getSnapshot().ended).toBeNull();
  navigation.start(route({ id: 'r2' }), { simulated: true });
  navigation.stop();
  expect(navigation.getSnapshot().ended).toBeNull(); // a test drive leaves no summary
});

describe('adding a stop during a trip', () => {
  const shell = { name: 'Shell Hawthorne', location: [153.05, -27.45] as [number, number] };
  /** The route by the stop, with GraphHopper's "Waypoint 1" where it is. */
  const byShell = (over: Parameters<typeof route>[0] = {}) =>
    route({
      id: 'r-stop',
      geometry: [[153.0, -27.4], shell.location, [153.1, -27.5]],
      viaPoints: [shell.location],
      instructions: [
        { sign: 0, text: 'Head east on Oxford Street', streetName: 'Oxford Street', distanceM: 300, durationS: 30, interval: [0, 1] },
        { sign: 5, text: 'Waypoint 1', streetName: '', distanceM: 0, durationS: 0, interval: [1, 1] },
        { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [2, 2] },
      ],
      ...over,
    });

  it('finds places along the rest of the trip, from where the car is and the way it’s going', async () => {
    const items = [{ place: { id: 'f1', name: 'Shell Hawthorne', kind: 'poi', description: 'Petrol station', location: shell.location }, addedS: 120, aheadM: 2000 }];
    fake.api.on({ 'POST api/routes/stops': () => ({ items }) });
    navigation.start(route({ viaPoints: [[153.08, -27.48]] }));
    await expect(navigation.findStops('fuel')).rejects.toThrow(STOP_NEEDS_POSITION);
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    mockOnFix!(fix(153.001, -27.4, 2000));
    expect(await navigation.findStops('fuel')).toEqual(items);
    expect(fake.api.callsTo('POST api/routes/stops')[0]!.body).toEqual({ from: [153.001, -27.4], to: [153.1, -27.5], via: [[153.08, -27.48]], kind: 'fuel', heading: expect.any(Number) });
  });

  it('goes by it: a new route, said, the stop named where it’s reached, and gone once it is', async () => {
    fake.api.on({ 'POST api/routes/fastest': () => byShell() });
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    jest.mocked(Speech.speak).mockClear();
    await navigation.addStop(shell);
    expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ from: [153.0, -27.4], to: [153.1, -27.5], via: [shell.location] });
    const now = navigation.getSnapshot();
    expect(now).toMatchObject({ route: { id: 'r-stop', kind: 'fastest' }, stops: [shell], rerouting: false, error: null });
    expect(now.route!.instructions[1]).toMatchObject({ sign: 5, text: 'Arrive at Shell Hawthorne', stopName: 'Shell Hawthorne' });
    expect(jest.mocked(Speech.speak).mock.calls.map((c) => c[0])).toEqual(['Stop added: Shell Hawthorne. Head east on Oxford Street']);
    // Reached: done with.
    mockResults.push({ state: { status: 'navigating' }, events: [{ type: 'viaReached', viaIndex: 0, at: shell.location }] });
    mockOnFix!(fix(153.05, -27.45, 2000));
    expect(navigation.getSnapshot().stops).toEqual([]);
  });

  it('keeps a stop through a missed turn, however far, and when skipping a detour', async () => {
    const far: [number, number] = [153.265, -27.525]; // a detour point across town
    let next = 0;
    fake.api.on({ 'POST api/routes/fastest': () => (next++ === 0 ? byShell({ kind: 'explore', viaPoints: [shell.location, far] }) : route({ id: `r-${next}`, viaPoints: [shell.location] })) });
    navigation.start(route({ kind: 'explore', viaPoints: [far] }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    await navigation.addStop(shell);
    expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ via: [shell.location, far] });
    expect(navigation.getSnapshot().route?.kind).toBe('explore');
    // Off the route far from the detour: the detour point goes, the stop stays.
    mockResults.push({ state: { status: 'offRoute' }, events: [{ type: 'offRoute', from: [153.0251, -27.4698], to: [152.966, -27.62], remainingVia: [shell.location, far] }] });
    mockOnFix!(fix(153.0251, -27.4698, 2000));
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-2'));
    expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).toMatchObject({ via: [shell.location] });
    expect(navigation.getSnapshot().stops).toEqual([shell]);
  });

  it('keeps a stop when the detour is skipped', async () => {
    const far: [number, number] = [153.265, -27.525];
    let next = 0;
    fake.api.on({ 'POST api/routes/fastest': () => (next++ === 0 ? byShell({ kind: 'explore', viaPoints: [shell.location, far] }) : route({ id: 'r-direct', viaPoints: [shell.location] })) });
    navigation.start(route({ kind: 'explore', viaPoints: [far] }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    await navigation.addStop(shell);
    navigation.skipDetour();
    await waitFor(() => expect(navigation.getSnapshot().route?.id).toBe('r-direct'));
    expect(fake.api.callsTo('POST api/routes/fastest')[1]!.body).toMatchObject({ via: [shell.location] });
  });

  it('says so when it can’t be added, and the trip goes on as it was', async () => {
    fake.api.on({ 'POST api/routes/fastest': () => Promise.reject(new Error('offline')) });
    navigation.start(route({ id: 'r-before' }));
    await expect(navigation.addStop(shell)).rejects.toThrow(STOP_NEEDS_POSITION);
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    await expect(navigation.addStop(shell)).rejects.toThrow(STOP_FAILED);
    expect(navigation.getSnapshot()).toMatchObject({ route: { id: 'r-before' }, stops: [], rerouting: false, error: null });
    // Not asked for again by itself.
    mockOnFix!(fix(153.001, -27.4, 2000 + REROUTE_RETRY_MS));
    expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(1);
  });

  it('turns one away while a new route is coming, and past the most a trip can take', async () => {
    let answer: (r: unknown) => void = () => undefined;
    fake.api.on({ 'POST api/routes/fastest': () => new Promise((resolve) => (answer = resolve)) });
    navigation.start(route());
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    const first = navigation.addStop(shell);
    await expect(navigation.addStop({ name: 'Ampol', location: [153.06, -27.46] })).rejects.toThrow(STOP_WHILE_REROUTING);
    answer(byShell());
    await first;
    navigation.stop();

    const five = Array.from({ length: 5 }, (_, i) => [153.01 * (i + 1), -27.4] as [number, number]);
    navigation.start(route({ viaPoints: five }));
    await waitFor(() => expect(mockOnFix).not.toBeNull());
    mockOnFix!(fix(153.0, -27.4, 1000));
    await expect(navigation.findStops('coffee')).rejects.toThrow(TOO_MANY_STOPS);
    await expect(navigation.addStop(shell)).rejects.toThrow(TOO_MANY_STOPS);
  });

  it('names only a stop’s arrival, not a detour point’s', () => {
    const r = byShell({ viaPoints: [shell.location] });
    expect(withStopNames(r, [])).toBe(r);
    expect(withStopNames(r, [{ name: 'Elsewhere', location: [152.0, -27.0] }]).instructions[1]).toEqual(r.instructions[1]);
  });
});
