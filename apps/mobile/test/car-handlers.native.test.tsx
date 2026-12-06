/// <reference types="jest" />
import { timerHold } from '../src/lib/keepTimers';
import { waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { formatDistanceShort } from '@wayfinder/nav';
import { CAR_SERVER_TIMEOUT_MS, carHandlers, carPlaceDetail, carReportMessage, DISCOVER_MIN_M, isHomeName, NO_OTHER_WAYS, OFFERED_KEPT, PHONE_FIX_WAIT_MS, ROUTE_EXPIRED, REPORT_COOLDOWN_MS, REPORT_JUST_SENT, REPORT_LIMIT, REPORT_OFF, resetCarHandlers } from '../src/car/handlers';
import { ApiError } from '../src/lib/apiClient';
import { getServerUrl } from '../src/lib/server';
import { fake, place, resetFakes, route } from './fakes';

jest.mock('../src/lib/api', () => require('./fakes').apiModule);
jest.mock('../src/lib/server', () => ({ getServerUrl: jest.fn(async () => 'https://maps.example.test') }));
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getLastKnownPositionAsync: jest.fn(async () => ({ coords: { longitude: 153.02, latitude: -27.47 } })),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { longitude: 153.03, latitude: -27.48 } })),
}));
const mockNavigation = { start: jest.fn(), stop: jest.fn(), handleFix: jest.fn(), setMuted: jest.fn(), findStops: jest.fn(), addStop: jest.fn(), getSnapshot: jest.fn(() => ({ route: null, active: true, error: null as string | null })) };
// Read lazily: the handlers import this before the const above is initialised.
jest.mock('../src/car/simulation', () => ({ ...jest.requireActual('../src/car/simulation'), startTestDrive: jest.fn() }));
import { DEMO_DESTINATION_NAME, DEMO_ORIGIN, startTestDrive, testDriveTarget } from '../src/car/simulation';
import { forgetDiscoverChoices, rememberDiscoverChoices } from '../src/lib/discoverChoices';
jest.mock('../src/nav/navigationService', () => ({ get navigation() { return mockNavigation; } }));

beforeEach(() => {
  resetFakes();
  resetCarHandlers();
  fake.api.on({ 'GET api/config': () => ({ ...fake.config, voice: 'plain', feedbackEnabled: true }) });
});

describe('the car’s own location', () => {
  const fixFromCar = (over: object = {}) => ({ lon: 153.05, lat: -27.45, accuracyM: 4, speedMps: 13.5, headingDeg: 90, timeMs: 1_790_000_000_000, ...over });

  it('goes to navigation as a fix from the car', async () => {
    expect(await carHandlers.location!(fixFromCar())).toEqual({});
    expect(mockNavigation.handleFix).toHaveBeenCalledWith(
      { coords: { longitude: 153.05, latitude: -27.45, accuracy: 4, speed: 13.5, heading: 90, altitude: null, altitudeAccuracy: null }, timestamp: 1_790_000_000_000 },
      'car',
    );
  });

  it('takes a car that can’t say how fast or which way', async () => {
    await carHandlers.location!(fixFromCar({ accuracyM: null, speedMps: null, headingDeg: null }));
    expect(mockNavigation.handleFix).toHaveBeenCalledWith(expect.objectContaining({ coords: expect.objectContaining({ accuracy: null, speed: null, heading: null }) }), 'car');
  });

  it('refuses a position that isn’t one', async () => {
    await expect(carHandlers.location!(fixFromCar({ lat: 'north' }))).rejects.toThrow();
    expect(mockNavigation.handleFix).not.toHaveBeenCalled();
  });

  it('says where you are for the status when the phone can’t', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    try {
      await carHandlers.location!(fixFromCar());
      expect(await carHandlers.status!({})).toMatchObject({ here: [153.05, -27.45] });
    } finally {
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    }
  });

  it('lets Discover and planning start from the car’s position when the phone has none', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    fake.api.on({ 'GET api/discover': () => ({ items: [] }) });
    try {
      await expect(carHandlers.discover!({})).rejects.toThrow(/Can’t tell where you are/);
      await carHandlers.location!(fixFromCar());
      await expect(carHandlers.discover!({})).resolves.toEqual({ places: [] });
      expect(fake.api.callsTo('GET api/discover')[0]!.query).toMatchObject({ lon: 153.05, lat: -27.45 });
    } finally {
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    }
  });

  // Without the way the car is going, a route planned on the move could begin behind it.
  it('plans the way a moving car is heading, and any way for one standing still', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest: route({ id: 'r-car' }), explore: [] }) });
    await carHandlers.location!(fixFromCar({ speedMps: 13.5, headingDeg: 90 }));
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    expect(fake.api.callsTo('POST api/routes/explore').at(-1)!.body).toEqual({ from: [153.05, -27.45], to: [152.957, -27.4846], mode: 'car', heading: 90 });
    // Stopped, a car's heading is noise (or 0).
    await carHandlers.location!(fixFromCar({ speedMps: 0.4, headingDeg: 0 }));
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    expect(fake.api.callsTo('POST api/routes/explore').at(-1)!.body).toEqual({ from: [153.05, -27.45], to: [152.957, -27.4846], mode: 'car' });
    await carHandlers.location!(fixFromCar({ speedMps: 13.5, headingDeg: null }));
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    expect(fake.api.callsTo('POST api/routes/explore').at(-1)!.body).not.toHaveProperty('heading');
  });

  it('plans from the car’s position without waiting on the phone', async () => {
    jest.mocked(Location.getLastKnownPositionAsync).mockClear();
    jest.mocked(Location.getCurrentPositionAsync).mockClear();
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest: route({ id: 'r-car' }), explore: [] }) });
    await carHandlers.location!(fixFromCar());
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    expect(fake.api.callsTo('POST api/routes/explore')[0]!.body).toMatchObject({ from: [153.05, -27.45] });
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
  });

  it('gives up on a phone that can’t find where it is, rather than leave the car waiting', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce(null as never);
      jest.mocked(Location.getCurrentPositionAsync).mockReturnValueOnce(new Promise(() => undefined) as never);
      const planned = expect(carHandlers.plan!({ to: [152.957, -27.4846] })).rejects.toThrow(/Can’t tell where you are/);
      await jest.advanceTimersByTimeAsync(PHONE_FIX_WAIT_MS);
      await planned;
      expect(fake.api.callsTo('POST api/routes/explore')).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  // The car reports every second; the phone's last fix may be minutes old (15 km at highway speed).
  it('prefers the car’s fresh position to the phone’s, and forgets the car’s after a minute', async () => {
    await carHandlers.location!(fixFromCar());
    expect(await carHandlers.status!({})).toMatchObject({ here: [153.05, -27.45] });
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    const realNow = Date.now.bind(Date);
    const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    try {
      expect(await carHandlers.status!({})).toMatchObject({ here: null });
    } finally {
      now.mockRestore();
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    }
  });
});

describe('status', () => {
  it('is signed in, with the server’s map styles and where the phone is', async () => {
    expect(await carHandlers.status!({})).toEqual({
      account: 'signedIn',
      styleUrl: { light: 'https://maps.example.test/map/style.json?theme=light', dark: 'https://maps.example.test/map/style.json?theme=dark' },
      searchHint: 'Search places and addresses',
      here: [153.02, -27.47],
      saved: [],
      plannedRoutes: null,
    });
  });

  // Home offers Planned routes only when there are some for driving (C4).
  it('says how many routes are planned for driving', async () => {
    fake.api.on({ 'GET api/planned-routes': () => ({ items: [{ id: 'a', name: 'A', createdAt: '2026-11-01T00:00:00Z', route: route({ mode: 'car' }) }, { id: 'w', name: 'W', createdAt: '2026-11-01T00:00:00Z', route: route({ mode: 'foot' }) }] }) });
    expect(await carHandlers.status!({})).toMatchObject({ plannedRoutes: 1 });
  });

  it('brings your saved places, Home first, then the nearest, each a tap away from its routes', async () => {
    const savedPlace = (name: string, location: [number, number], description = '') => ({ id: `s-${name}`, name, description, location, createdAt: '2026-10-01T00:00:00Z' });
    fake.api.on({
      'GET api/saved-places': () => ({
        items: [
          savedPlace('Gym', [153.1, -27.5], 'Fitness First, Carindale'),
          savedPlace('home', [153.2526, -27.5624], '12 Moselle Drive, Thornlands'),
          savedPlace('Work', [153.03, -27.47]),
        ],
      }),
    });
    const { saved } = (await carHandlers.status!({})) as { saved: Array<{ id: string; name: string; detail: string; distanceM: number }> };
    expect(saved.map((p) => p.name)).toEqual(['home', 'Work', 'Gym']);
    expect(saved[0]).toMatchObject({ id: 's-home', location: [153.2526, -27.5624] });
    // How far first: a car row has room for one short line.
    expect(saved[0]!.detail).toBe(`${formatDistanceShort(saved[0]!.distanceM)} away · 12 Moselle Drive, Thornlands`);
    expect(saved[1]!.detail).toBe(`${formatDistanceShort(saved[1]!.distanceM)} away`);
    expect(saved.every((p) => (p as { saved?: boolean }).saved)).toBe(true);
  });

  it('knows Home however it was written', () => {
    for (const name of ['Home', ' home ', 'Home 🏠', 'My home', 'my house', 'HOME!']) expect(isHomeName(name)).toBe(true);
    for (const name of ['Homeworld', 'Mum’s home cooking', 'Work', '', 'Home Hardware Cleveland']) expect(isHomeName(name)).toBe(false);
  });

  it('has no saved places when they can’t be fetched, or nobody is signed in', async () => {
    fake.api.on({ 'GET api/saved-places': () => { throw new Error('offline'); } });
    expect(await carHandlers.status!({})).toMatchObject({ account: 'signedIn', saved: [] });
    fake.api.signedIn = false;
    fake.api.savedSession = false;
    expect(await carHandlers.status!({})).toMatchObject({ account: 'signedOut', saved: [] });
    expect(fake.api.callsTo('GET api/saved-places')).toHaveLength(1);
  });

  it('is offline when a sign-in is saved but the server can’t be reached', async () => {
    fake.api.signedIn = false;
    expect(await carHandlers.status!({})).toMatchObject({ account: 'offline' });
  });

  it('is signed out when nobody has signed in on this phone', async () => {
    fake.api.signedIn = false;
    fake.api.savedSession = false;
    expect(await carHandlers.status!({})).toMatchObject({ account: 'signedOut' });
  });

  it('has no position without location permission, and plain words when the server is unreachable', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    fake.api.on({ 'GET api/config': () => { throw new Error('offline'); } });
    expect(await carHandlers.status!({})).toMatchObject({ here: null, searchHint: 'Search places and addresses' });
  });

  it('has no position when permission is granted but there is no last known fix', async () => {
    jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce(null as never);
    expect(await carHandlers.status!({})).toMatchObject({ here: null });
  });

  it('has no map style when the phone’s server address isn’t usable', async () => {
    jest.mocked(getServerUrl).mockResolvedValueOnce('');
    expect(await carHandlers.status!({})).toMatchObject({ styleUrl: null });
  });

  it('asks the server for its words once, then reuses them', async () => {
    await carHandlers.status!({});
    await carHandlers.status!({});
    expect(fake.api.callsTo('GET api/config')).toHaveLength(1);
  });
});

describe('search', () => {
  it('searches near the phone and gives one line per place', async () => {
    fake.api.on({ 'GET api/search': () => ({ results: [place({ id: 'p1', name: 'Mt Coot-tha Lookout', context: 'Mount Coot-tha QLD', distanceM: 6200 })] }) });
    const res = await carHandlers.search!({ q: 'coot' });
    expect(fake.api.callsTo('GET api/search')[0]!.query).toMatchObject({ q: 'coot', lon: 153.02, lat: -27.47, limit: 6 });
    expect(res).toEqual({ places: [{ id: 'p1', name: 'Mt Coot-tha Lookout', detail: '6.2 km · Mount Coot-tha', location: expect.any(Array), distanceM: 6200, address: 'Mount Coot-tha QLD' }] });
    // The car says the phone can't reach the server well before it gives up on the phone (C65).
    expect(fake.api.callsTo('GET api/search')[0]!.timeoutMs).toBe(CAR_SERVER_TIMEOUT_MS);
  });

  // "Navigate to" a point with no name: the preview says what's there (C75).
  it('looks up what is at a point, keeping the point itself', async () => {
    fake.api.on({ 'GET api/reverse': () => ({ place: place({ id: 'r1', name: '12 Moselle Drive', location: [153.2527, -27.5625] }) }) });
    const res = (await carHandlers.lookup!({ at: [153.2526, -27.5624] })) as { place: { name: string; location: number[] } };
    expect(fake.api.callsTo('GET api/reverse')[0]!.query).toMatchObject({ lon: 153.2526, lat: -27.5624 });
    expect(res.place).toMatchObject({ name: '12 Moselle Drive', location: [153.2526, -27.5624] });
    fake.api.on({ 'GET api/reverse': () => ({ place: null }) });
    expect(await carHandlers.lookup!({ at: [153.2526, -27.5624] })).toEqual({ place: null });
    fake.api.on({ 'GET api/reverse': () => { throw new Error('offline'); } });
    expect(await carHandlers.lookup!({ at: [153.2526, -27.5624] })).toEqual({ place: null });
  });

  it('refuses an empty search', async () => {
    await expect(carHandlers.search!({ q: '  ' })).rejects.toThrow();
  });
});

describe('discover', () => {
  it('finds places a drive away, nearest first, in one short line each', async () => {
    const item = (id: string, distanceM: number) => ({ id, name: id, category: 'viewpoint', location: [152.957, -27.4846], distanceM, areaUnexploredPct: 100, score: 1 });
    fake.api.on({ 'GET api/discover': () => ({ items: [item('far', 6600), item('next door', 180), item('near', 2400)] }) });
    const res = (await carHandlers.discover!({})) as { places: Array<{ name: string; detail: string }> };
    expect(fake.api.callsTo('GET api/discover')[0]!.query).toMatchObject({ mode: 'car', maxMinutes: 30, limit: 12 });
    // A place 180 m away is a walk, not somewhere to drive to.
    expect(res.places.map((p) => p.name)).toEqual(['near', 'far']);
    expect(res.places[0]!.detail).toBe('2.4 km away · Lookout');
    expect(DISCOVER_MIN_M).toBe(1000);
  });

  // The car's Discover is the phone's: same time limit, same kinds of place (C31, C53).
  it('uses the time and kinds of place last chosen in Discover on the phone', async () => {
    fake.api.on({ 'GET api/discover': () => ({ items: [] }) });
    rememberDiscoverChoices({ minutes: 45, categories: ['viewpoint', 'cafe'] as never });
    try {
      await carHandlers.discover!({});
      expect(fake.api.callsTo('GET api/discover')[0]!.query).toMatchObject({ maxMinutes: 45, categories: 'viewpoint,cafe' });
    } finally {
      forgetDiscoverChoices();
    }
  });

  it('explains when it can’t tell where you are', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    // Shown in the car: sending the driver to the phone says to wait until it's safe (VI-1).
    await expect(carHandlers.discover!({})).rejects.toThrow(/Can’t tell where you are. When it’s safe, check that location is on/);
  });
});

describe('plan and start', () => {
  const fastest = route({ id: 'r-fast', kind: 'fastest', durationS: 1500, extraDurationS: 0, novelty: { totalKm: 18, newKm: 1.2, noveltyPct: 7 } });
  const explore = route({ id: 'r-exp', kind: 'explore', durationS: 1920, extraDurationS: 420, novelty: { totalKm: 22, newKm: 9.4, noveltyPct: 43 } });

  it('offers the fastest route and ways you haven’t been, by car from where you are', async () => {
    // No recent fix, so the phone is asked where it is right now.
    jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce(null as never);
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest, explore: [explore] }) });
    const res = (await carHandlers.plan!({ to: [152.957, -27.4846] })) as { options: Array<{ routeId: string; title: string; detail: string }>; note: string | null };
    expect(fake.api.callsTo('POST api/routes/explore')[0]!.body).toEqual({ from: [153.03, -27.48], to: [152.957, -27.4846], mode: 'car' });
    expect(res.options.map((o) => [o.routeId, o.title])).toEqual([['r-fast', 'Fastest'], ['r-exp', 'Explore 1']]);
    expect(res.options[1]!.detail).toMatch(/^32 min \(7 min longer\) · /);
    expect(res.note).toBeNull();
  });

  // Named by where it goes, not "Explore 1" (P10, C94).
  it('names an explore route by the road that sets it apart', async () => {
    const via = { ...explore, id: 'r-via', instructions: [{ sign: 0, text: 'Continue onto Mount Coot-tha Road', streetName: 'Mount Coot-tha Road', distanceM: 4000, durationS: 300, interval: [0, 1] as [number, number] }] };
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest, explore: [via] }) });
    const res = (await carHandlers.plan!({ to: [152.957, -27.4846] })) as { options: Array<{ title: string }> };
    expect(res.options[1]!.title).toBe('Via Mount Coot-tha Road');
  });

  it('says why there are no other ways', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest: { ...fastest, novelty: { totalKm: 18, newKm: 17, noveltyPct: 95 } }, explore: [] }) });
    const res = (await carHandlers.plan!({ to: [152.957, -27.4846] })) as { note: string };
    expect(res.note).toMatch(/already explores somewhere new/);
  });

  it('starts navigating a route it offered, named for the car', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest, explore: [explore] }) });
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    await carHandlers.start!({ routeId: 'r-exp', destinationName: 'Mt Coot-tha Lookout' });
    expect(mockNavigation.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-exp' }), { destinationName: 'Mt Coot-tha Lookout' });
  });

  it('says why, rather than leaving the car on “Starting…”, when navigation can’t follow the route', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest, explore: [] }) });
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: null, active: false, error: 'This route can’t be followed. Plan it again, then start the new one.' });
    await expect(carHandlers.start!({ routeId: 'r-fast', destinationName: 'x' })).rejects.toThrow('This route can’t be followed. Plan it again, then start the new one.');
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: null, active: false, error: null });
    await expect(carHandlers.start!({ routeId: 'r-fast', destinationName: 'x' })).rejects.toThrow(/Couldn’t start that route/);
  });

  it('won’t start a route it doesn’t have', async () => {
    await expect(carHandlers.start!({ routeId: 'nope', destinationName: 'x' })).rejects.toThrow(ROUTE_EXPIRED);
  });
});

describe('planned routes', () => {
  it('lists driving routes sent from the web, ready to start', async () => {
    fake.api.on({
      'GET api/planned-routes': () => ({
        items: [
          { id: 'pl1', name: 'Sunday drive', createdAt: '2026-09-01T00:00:00Z', route: route({ id: 'r-sun', mode: 'car' }) },
          { id: 'pl2', name: 'Bushwalk', createdAt: '2026-09-01T00:00:00Z', route: route({ id: 'r-walk', mode: 'foot' }) },
        ],
      }),
    });
    const res = (await carHandlers.planned!({})) as { items: Array<{ name: string; option: { routeId: string } }> };
    expect(res.items.map((i) => [i.name, i.option.routeId])).toEqual([['Sunday drive', 'r-sun']]);
    await carHandlers.start!({ routeId: 'r-sun', destinationName: 'Sunday drive' });
    expect(mockNavigation.start).toHaveBeenCalled();
  });
});

describe('during a trip', () => {
  it('gives the line of the route being followed, even after a reroute', async () => {
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: route({ id: 'r-new', geometry: [[1, 2], [3, 4]] }) } as never);
    expect(await carHandlers.routeLine!({ routeId: 'r-new' })).toEqual({ geometry: [[1, 2], [3, 4]] });
  });

  it('ends and mutes', async () => {
    await carHandlers.stop!({});
    await carHandlers.mute!({ muted: true });
    expect(mockNavigation.stop).toHaveBeenCalled();
    expect(mockNavigation.setMuted).toHaveBeenCalledWith(true);
  });
});

describe('adding a stop', () => {
  const option = (i: number, addedS: number, aheadM: number) => ({
    place: place({ id: `f${i}`, name: `Servo ${i}`, location: [153 + i / 100, -27.4], context: 'Hawthorne QLD 4171' }),
    addedS,
    aheadM,
  });

  it('lists places of a kind along the way with the time each adds, as many as a car shows', async () => {
    mockNavigation.findStops.mockResolvedValueOnce([option(1, 10, 5000), option(2, 240, 2000), ...[3, 4, 5, 6, 7].map((i) => option(i, 600, 9000))]);
    const res = (await carHandlers.stopsAlong!({ kind: 'fuel' })) as { places: Array<Record<string, unknown>> };
    expect(mockNavigation.findStops).toHaveBeenCalledWith('fuel');
    expect(res.places).toHaveLength(6);
    expect(res.places[0]).toEqual({ id: 'f1', name: 'Servo 1', detail: `No extra time · ${formatDistanceShort(5000)} ahead`, location: [153.01, -27.4], distanceM: 5000, address: 'Hawthorne QLD 4171' });
    expect(res.places[1]!.detail).toBe(`+4 min · ${formatDistanceShort(2000)} ahead`);
  });

  it('refuses a kind it doesn’t know, and passes on why it couldn’t look', async () => {
    await expect(carHandlers.stopsAlong!({ kind: 'casino' })).rejects.toThrow();
    mockNavigation.findStops.mockRejectedValueOnce(new Error('Still finding where you are. Try again in a moment.'));
    await expect(carHandlers.stopsAlong!({ kind: 'coffee' })).rejects.toThrow('Still finding where you are');
  });

  it('sends the trip by the place chosen', async () => {
    mockNavigation.addStop.mockResolvedValueOnce(undefined);
    expect(await carHandlers.addStop!({ name: 'Servo 1', location: [153.01, -27.4] })).toEqual({});
    expect(mockNavigation.addStop).toHaveBeenCalledWith({ name: 'Servo 1', location: [153.01, -27.4] });
    mockNavigation.addStop.mockRejectedValueOnce(new Error('Couldn’t add that stop. Try again.'));
    await expect(carHandlers.addStop!({ name: 'Servo 1', location: [153.01, -27.4] })).rejects.toThrow('Couldn’t add that stop');
    await expect(carHandlers.addStop!({ name: '', location: [153.01, -27.4] })).rejects.toThrow();
  });
});

describe('test drive (auto drive)', () => {
  it('follows a test drive already running, under its own name', async () => {
    const current = route({ id: 'r-now' });
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: current, active: true, simulated: true, error: null, destinationName: 'Mt Coot-tha Lookout' } as never);
    expect(await carHandlers.simulate!({})).toEqual({});
    expect(startTestDrive).toHaveBeenCalledWith(mockNavigation, current, 'Mt Coot-tha Lookout');
  });

  // It would stop the real trip recording, and end it when the pretend drive "arrived".
  it('never replaces a real trip with a pretend one', async () => {
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: route({ id: 'r-real' }), active: true, simulated: false, error: null, destinationName: 'Home' } as never);
    expect(await carHandlers.simulate!({})).toEqual({});
    expect(startTestDrive).not.toHaveBeenCalled();
  });

  // A real route on the roads, not straight lines across houses (C84).
  it('with no trip, drives a real route from where the phone is', async () => {
    const real = route({ id: 'r-real-roads' });
    fake.api.on({ 'POST api/routes/fastest': () => real });
    await carHandlers.simulate!({});
    expect(fake.api.callsTo('POST api/routes/fastest')[0]!.body).toMatchObject({ from: [153.02, -27.47], to: testDriveTarget([153.02, -27.47]), mode: 'car' });
    expect(jest.mocked(startTestDrive).mock.calls[0]![1].id).toBe('r-real-roads');
  });

  it('with no trip and no server, drives the built-in route from where the phone is', async () => {
    fake.api.on({ 'POST api/routes/fastest': () => { throw new Error('offline'); } });
    await carHandlers.simulate!({});
    const [, demo, name] = jest.mocked(startTestDrive).mock.calls[0]!;
    expect(demo.id).toBe('test-drive');
    expect(demo.geometry[0]).toEqual([153.02, -27.47]); // the phone's last known fix, [lon, lat]
    expect(name).toBe(DEMO_DESTINATION_NAME);
  });

  it('with no trip and no position, starts from central Brisbane', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    await carHandlers.simulate!({});
    expect(jest.mocked(startTestDrive).mock.calls[0]![1].geometry[0]).toEqual(DEMO_ORIGIN);
  });

  it('asks the server nothing without a position', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    await carHandlers.simulate!({});
    expect(fake.api.callsTo('POST api/routes/fastest')).toHaveLength(0);
  });
});

describe('the edges', () => {
  const explored = route({ id: 'r-x', durationS: 600, extraDurationS: 0, novelty: { totalKm: 5, newKm: 0, noveltyPct: 0 } });

  it('searches without a position, and describes a place by its type when it has no address', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    fake.api.on({ 'GET api/search': () => ({ results: [place({ id: 'p2', context: undefined, typeLabel: 'Cafe', distanceM: undefined })] }) });
    const res = (await carHandlers.search!({ q: 'cafe' })) as { places: Array<{ detail: string; distanceM: number | null }> };
    expect(fake.api.callsTo('GET api/search')[0]!.query).toMatchObject({ q: 'cafe', lon: undefined, lat: undefined });
    expect(res.places[0]).toMatchObject({ detail: 'Cafe', distanceM: null });
  });

  it('leaves out how unexplored a place is: it costs a car row a whole line', async () => {
    fake.api.on({ 'GET api/discover': () => ({ items: [{ id: 'd2', name: 'Cove', category: 'beach', location: [153, -27], distanceM: 1900, areaUnexploredPct: 100, score: 1 }] }) });
    const res = (await carHandlers.discover!({})) as { places: Array<{ detail: string }> };
    expect(res.places[0]!.detail).toBe('1.9 km away · Beach');
  });

  it('won’t plan without knowing where you are', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ granted: false } as never);
    await expect(carHandlers.plan!({ to: [152.957, -27.4846] })).rejects.toThrow(/Can’t tell where you are/);
  });

  it('shows the distance when a route has nothing new, and says when no other way fits', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest: explored, explore: [] }) });
    const res = (await carHandlers.plan!({ to: [152.957, -27.4846] })) as { options: Array<{ detail: string }>; note: string };
    expect(res.options[0]!.detail).toBe(`10 min · ${formatDistanceShort(explored.distanceM)}`);
    expect(res.note).toBe(NO_OTHER_WAYS);
    expect(res.note).toMatch(/Settings on your phone/);
  });

  it('gives the line of a route it offered, and refuses one it never had', async () => {
    fake.api.on({ 'POST api/routes/explore': () => ({ fastest: explored, explore: [] }) });
    await carHandlers.plan!({ to: [152.957, -27.4846] });
    expect(await carHandlers.routeLine!({ routeId: 'r-x' })).toEqual({ geometry: explored.geometry });
    mockNavigation.getSnapshot.mockReturnValueOnce({ route: route({ id: 'other' }) } as never);
    await expect(carHandlers.routeLine!({ routeId: 'gone' })).rejects.toThrow(/no longer available/);
  });

  it(`forgets the oldest routes after ${OFFERED_KEPT}`, async () => {
    for (let i = 0; i <= OFFERED_KEPT; i++) {
      fake.api.on({ 'POST api/routes/explore': () => ({ fastest: route({ id: `r${i}` }), explore: [] }) });
      await carHandlers.plan!({ to: [152.957, -27.4846] });
    }
    await expect(carHandlers.start!({ routeId: 'r0', destinationName: 'x' })).rejects.toThrow(ROUTE_EXPIRED);
    await carHandlers.start!({ routeId: `r${OFFERED_KEPT}`, destinationName: 'x' });
    expect(mockNavigation.start).toHaveBeenCalledTimes(1);
  });
});

it('keeps JavaScript’s timers running while the car app is open', async () => {
  const hold = jest.spyOn(timerHold, 'hold');
  const release = jest.spyOn(timerHold, 'release');
  expect(await carHandlers.carSession!({ active: true })).toEqual({});
  expect(hold).toHaveBeenCalledWith('car');
  expect(await carHandlers.carSession!({ active: false })).toEqual({});
  expect(release).toHaveBeenCalledWith('car');
});

describe('report', () => {
  const navigating = () => ({
    active: true,
    route: route({ kind: 'explore' }),
    destinationName: 'Raby Bay',
    rerouting: false,
    error: null,
    muted: false,
    position: [153.27, -27.52],
    headingDeg: 87.6,
    speedMps: 16.7,
    travelled: [],
    simulated: false,
    state: {
      status: 'navigating',
      speedLimitKmh: 60,
      distanceToNextManeuverM: 240,
      currentInstruction: null,
      nextInstruction: { sign: 6, text: 'At roundabout, take exit 2 onto Shore Street', streetName: 'Shore Street', distanceM: 300, durationS: 30, interval: [0, 1] },
    },
  });

  it('files a bug report with what the car was showing, where and how fast', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    mockNavigation.getSnapshot.mockReturnValueOnce(navigating() as never);
    expect(await carHandlers.report!({})).toEqual({});
    const body = fake.api.callsTo('POST api/feedback')[0]!.body as { type: string; message: string; context: Record<string, unknown> };
    expect(body.type).toBe('bug');
    expect(body.context).toMatchObject({ screen: 'Android Auto: driving', platform: 'android', mapView: { center: [153.27, -27.52], zoom: 17 } });
    expect(body.message).toContain('explore route to Raby Bay, on the route.');
    expect(body.message).toContain(`Showing: "At roundabout, take exit 2 onto Shore Street" in ${formatDistanceShort(240)} (Shore Street).`);
    expect(body.message).toContain('Speed limit shown: 60 km/h. Speed: 60 km/h.');
    expect(body.message).toContain('Heading: 88°.');
  });

  it('sends the picture of the car’s map with the report, when there is one', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    mockNavigation.getSnapshot.mockReturnValueOnce(navigating() as never);
    await carHandlers.report!({ screenshotJpeg: 'AAAA' });
    expect((fake.api.callsTo('POST api/feedback')[0]!.body as { screenshot: unknown }).screenshot).toEqual({ mediaType: 'image/jpeg', data: 'AAAA' });
  });

  it('sends none when the map couldn’t be captured', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    mockNavigation.getSnapshot.mockReturnValueOnce(navigating() as never);
    await carHandlers.report!({});
    expect(fake.api.callsTo('POST api/feedback')[0]!.body).not.toHaveProperty('screenshot');
  });

  it('says when the limit shown was an estimate', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    const s = navigating();
    mockNavigation.getSnapshot.mockReturnValueOnce({ ...s, state: { ...s.state, speedLimitEstimated: true } } as never);
    await carHandlers.report!({});
    expect((fake.api.callsTo('POST api/feedback')[0]!.body as { message: string }).message).toContain('Speed limit shown: 60 km/h (estimated, no sign mapped).');
  });

  it('works with no trip running, placed where the phone is', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    mockNavigation.getSnapshot.mockReturnValueOnce({ active: false, route: null, error: null, position: null } as never);
    await carHandlers.report!({});
    const body = fake.api.callsTo('POST api/feedback')[0]!.body as { message: string; context: Record<string, unknown> };
    expect(body.message).toContain('No trip running.');
    expect(body.context).toMatchObject({ screen: 'Android Auto', mapView: { center: [153.02, -27.47] } });
  });

  it('passes on the server’s refusal (feedback switched off) for the car to show', async () => {
    fake.api.on({ 'POST api/feedback': () => { throw new Error('Feedback is switched off.'); } });
    mockNavigation.getSnapshot.mockReturnValueOnce({ active: false, route: null, error: null, position: [153, -27] } as never);
    await expect(carHandlers.report!({})).rejects.toThrow('Feedback is switched off.');
  });
});

describe('report limits', () => {
  const idle = () => mockNavigation.getSnapshot.mockReturnValue({ active: false, route: null, error: null, position: [153, -27] } as never);
  afterEach(() => mockNavigation.getSnapshot.mockReturnValue({ route: null, active: true, error: null } as never));

  it('says so, and sends nothing, while feedback is switched off', async () => {
    fake.api.on({ 'GET api/config': () => ({ ...fake.config, feedbackEnabled: false }) });
    idle();
    await expect(carHandlers.report!({})).rejects.toThrow(REPORT_OFF);
    expect(fake.api.callsTo('POST api/feedback')).toHaveLength(0);
  });

  it('still tries when the switch can’t be read, and says so if the server then refuses', async () => {
    fake.api.on({ 'GET api/config': () => { throw new Error('offline'); }, 'POST api/feedback': () => { throw new ApiError(404, 'feedback_disabled', 'Feedback is turned off'); } });
    idle();
    await expect(carHandlers.report!({})).rejects.toThrow(REPORT_OFF);
  });

  it('turns the hourly limit into something short for the car', async () => {
    fake.api.on({ 'POST api/feedback': () => { throw new ApiError(429, 'rate_limited', 'a long sentence'); } });
    idle();
    await expect(carHandlers.report!({})).rejects.toThrow(REPORT_LIMIT);
  });

  it('sends one report a minute, so tapping again doesn’t use up the hour’s five', async () => {
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    idle();
    expect(await carHandlers.report!({})).toEqual({});
    await expect(carHandlers.report!({})).rejects.toThrow(REPORT_JUST_SENT);
    expect(fake.api.callsTo('POST api/feedback')).toHaveLength(1);
    const real = Date.now.bind(Date);
    const now = jest.spyOn(Date, 'now').mockImplementation(() => real() + REPORT_COOLDOWN_MS);
    try {
      expect(await carHandlers.report!({})).toEqual({});
    } finally {
      now.mockRestore();
    }
    expect(fake.api.callsTo('POST api/feedback')).toHaveLength(2);
  });

  it('turns away a second tap while the first is still on its way', async () => {
    let release: (() => void) | null = null;
    fake.api.on({ 'POST api/feedback': () => new Promise((resolve) => { release = () => resolve({ id: 'f1' }); }) });
    idle();
    const first = carHandlers.report!({});
    await expect(carHandlers.report!({})).rejects.toThrow(REPORT_JUST_SENT);
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    expect(await first).toEqual({});
    expect(fake.api.callsTo('POST api/feedback')).toHaveLength(1);
  });

  it('a failed send doesn’t count against the minute', async () => {
    fake.api.on({ 'POST api/feedback': () => { throw new Error('offline'); } });
    idle();
    await expect(carHandlers.report!({})).rejects.toThrow('offline');
    fake.api.on({ 'POST api/feedback': () => ({ id: 'f1' }) });
    expect(await carHandlers.report!({})).toEqual({});
  });
});

describe('carReportMessage', () => {
  it('stamps the time in the phone’s own time zone, and names it', () => {
    const msg = carReportMessage({ active: false, route: null, destinationName: null, state: null, rerouting: false, error: null, muted: false, limitChime: false, position: null, headingDeg: null, speedMps: null, travelled: [], simulated: false, ended: null, stops: [] }, new Date('2026-10-06T09:04:22Z'), 'Australia/Perth');
    expect(msg).toContain('6 Oct 2026, 5:04:22 pm AWST');
  });

  it('says what was shown before the first position and while finding a new route', () => {
    const msg = carReportMessage({ active: true, route: route({ kind: 'fastest' }), destinationName: null, state: null, rerouting: true, error: 'Still finding where you are.', muted: false, limitChime: false, position: null, headingDeg: null, speedMps: null, travelled: [], simulated: false, ended: null, stops: [] }, new Date('2026-10-06T09:04:22Z'), 'Australia/Brisbane');
    expect(msg).toContain('6 Oct 2026, 7:04:22 pm AEST');
    expect(msg).toContain('Trip: fastest route, waiting for the first position, finding a new route.');
    expect(msg).toContain('Speed limit shown: none. Speed: unknown.');
    expect(msg).toContain('Message shown: Still finding where you are.');
  });
});

describe('the speed limit with no trip', () => {
  it('asks the server for the limit where the car is, the way it is going', async () => {
    fake.api.on({ 'GET api/roads/speed-limit': () => ({ kmh: 60, estimated: false, road: 'Panorama Drive' }) });
    expect(await carHandlers.speedLimit!({ lon: 153.25, lat: -27.56, headingDeg: 182 })).toEqual({ kmh: 60, estimated: false, road: 'Panorama Drive' });
    expect(fake.api.callsTo('GET api/roads/speed-limit')[0]!.query).toEqual({ lon: 153.25, lat: -27.56, heading: 182 });
  });

  it('leaves the heading out when the car doesn’t know it', async () => {
    fake.api.on({ 'GET api/roads/speed-limit': () => ({ kmh: null, estimated: false, road: null }) });
    expect(await carHandlers.speedLimit!({ lon: 153.25, lat: -27.56, headingDeg: null })).toEqual({ kmh: null, estimated: false, road: null });
    expect(fake.api.callsTo('GET api/roads/speed-limit')[0]!.query).toEqual({ lon: 153.25, lat: -27.56, heading: undefined });
  });

  it('refuses a position that isn’t one', async () => {
    await expect(carHandlers.speedLimit!({ lon: 'east', lat: -27.56 })).rejects.toThrow();
  });
});


it('keeps a car row to two lines: how far, then the suburb or what it is (C-U3)', () => {
  expect(carPlaceDetail({ context: 'Cleveland QLD 4163', typeLabel: 'Shooting range', distanceM: 2400 })).toBe('2.4 km · Cleveland');
  expect(carPlaceDetail({ context: 'QLD 4163', typeLabel: 'Suburb', distanceM: 4100 })).toBe('4.1 km · Suburb');
  expect(carPlaceDetail({ context: null, description: 'Map point' })).toBe('Map point');
});
