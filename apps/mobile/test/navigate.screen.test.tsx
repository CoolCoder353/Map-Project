/// <reference types="jest" />
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import Navigate from '../app/navigate';
import { setRouteToNavigate } from '../src/lib/plannedStore';
import { fake, renderScreen, resetFakes, route } from './fakes';

jest.mock('expo-router', () => require('./fakes').routerModule);
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../src/map/MapCanvas', () => require('./fakes').mapCanvasModule);
const mockNav = {
  route: null as unknown,
  state: null as unknown,
  rerouting: false,
  error: null as string | null,
  muted: false,
  setMuted: jest.fn(),
  skipDetour: jest.fn(),
  stops: [] as Array<{ name: string; location: [number, number] }>,
  findStops: jest.fn(),
  addStop: jest.fn(),
  position: null,
  speedMps: null as number | null,
  travelled: [] as unknown[],
  ended: false,
  stop: jest.fn(),
};
jest.mock('../src/nav/useTurnByTurn', () => ({ useTurnByTurn: () => mockNav }));
const mockSend = jest.fn(async (_where: unknown) => 'Thanks. We’ll check the limit here.');
jest.mock('../src/nav/speedLimitReport', () => ({ sendSpeedLimitReport: (where: unknown) => mockSend(where) }));
jest.mock('../src/lib/plannedStore', () => {
  let r: unknown = null;
  return { setRouteToNavigate: (x: unknown) => (r = x), takeRouteToNavigate: () => r, destinationToNavigate: () => 'Gumdale State School' };
});

type AlertButtons = Array<{ text?: string; onPress?: () => void }>;

beforeEach(() => {
  resetFakes();
  // Ending a trip asks first: say yes, unless a test says otherwise.
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => (buttons as AlertButtons | undefined)?.find((b) => b.text === 'End trip')?.onPress?.());
  Object.assign(mockNav, { route: route(), state: null, rerouting: false, error: null, muted: false, speedMps: null, travelled: [], ended: false, stops: [] });
  mockNav.findStops.mockReset();
  mockNav.addStop.mockReset();
  setRouteToNavigate(route());
});

it('says when there is no route to follow', async () => {
  setRouteToNavigate(null as never);
  await renderScreen(<Navigate />);
  expect(screen.getByText('No route selected.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(fake.router.back).toHaveBeenCalled();
});

it('follows a trip already running when opened to resume it', async () => {
  setRouteToNavigate(null as never);
  fake.params = { resume: '1' };
  await renderScreen(<Navigate />);
  expect(screen.queryByText('No route selected.')).toBeNull();
  expect(screen.getByRole('button', { name: 'End' })).toBeOnTheScreen();
});

it('says there is no route when asked to resume but nothing is running', async () => {
  setRouteToNavigate(null as never);
  fake.params = { resume: '1' };
  mockNav.route = null;
  await renderScreen(<Navigate />);
  expect(screen.getByText('No route selected.')).toBeOnTheScreen();
});

it('goes to Plan when there is nothing to go back to', async () => {
  fake.router.canGoBack.mockReturnValueOnce(false);
  await renderScreen(<Navigate />);
  await fireEvent.press(screen.getByRole('button', { name: 'End' }));
  await fireEvent.press(screen.getByRole('button', { name: 'End trip' }));
  expect(mockNav.stop).toHaveBeenCalled();
  expect(fake.router.replace).toHaveBeenCalledWith('/plan');
  expect(fake.router.back).not.toHaveBeenCalled();
});

it('waits for a position, then shows the next turn, distance and time left', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  expect(screen.getByText('Getting your location…')).toBeOnTheScreen();
  // Follows you close up; fitting the whole route would zoom out of the drive.
  expect(fake.map.props.followUser).toBe(true);
  expect(fake.map.fitTo).not.toHaveBeenCalled();
  mockNav.state = { status: 'navigating', nextInstruction: { sign: -2, text: 'Turn left onto Logan Road' }, distanceToNextManeuverM: 180, remainingDurationS: 600, remainingDistanceM: 5400 };
  await rerender(<Navigate />);
  expect(screen.getByText('Turn left onto Logan Road')).toBeOnTheScreen();
  expect(screen.getByText('180 m')).toBeOnTheScreen();
  expect(screen.getByText('10 min')).toBeOnTheScreen();
  expect(screen.getByText('5.4 km to go')).toBeOnTheScreen();
});

it('says when voice directions are off, as muting is kept from trip to trip (P19)', async () => {
  mockNav.muted = true;
  await renderScreen(<Navigate />);
  expect(screen.getByText('Voice directions are off')).toBeOnTheScreen();
});

it('says when you’ll arrive, by the clock', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-28T09:00:00Z'));
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400 };
  await renderScreen(<Navigate />);
  // Ten minutes on, in the phone's own time zone.
  expect(screen.getByText(/^Arrive \d{1,2}:10 (am|pm)$/)).toBeOnTheScreen();
  jest.restoreAllMocks();
});

it('shows the turn after the next when it comes straight after, as the car does', async () => {
  const instructions = [
    { sign: 0, text: 'Head north', streetName: '', distanceM: 300, durationS: 30, interval: [0, 1] as [number, number] },
    { sign: -2, text: 'Turn left onto Logan Road', streetName: 'Logan Road', distanceM: 80, durationS: 10, interval: [1, 1] as [number, number] },
    { sign: 2, text: 'Turn right onto Old Cleveland Road', streetName: 'Old Cleveland Road', distanceM: 900, durationS: 60, interval: [1, 1] as [number, number] },
    { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [1, 1] as [number, number] },
  ];
  mockNav.route = route({ instructions });
  mockNav.state = { status: 'navigating', nextInstruction: instructions[1], nextInstructionIndex: 1, distanceToNextManeuverM: 180, remainingDurationS: 600, remainingDistanceM: 5400 };
  const { rerender } = await renderScreen(<Navigate />);
  expect(screen.getByLabelText('Then turn right onto Old Cleveland Road')).toBeOnTheScreen();
  // The one after that is 900 m on: nothing to warn about yet.
  mockNav.state = { ...(mockNav.state as object), nextInstruction: instructions[2], nextInstructionIndex: 2 };
  await rerender(<Navigate />);
  expect(screen.queryByLabelText(/^Then /)).toBeNull();
});

it('shows the lanes to be in for the next turn, where they are mapped', async () => {
  const lanes = [
    { directions: ['left' as const], valid: true },
    { directions: ['straight' as const], valid: false },
    { directions: ['straight' as const, 'right' as const], valid: false },
  ];
  const instructions = [
    { sign: 0, text: 'Head north', streetName: '', distanceM: 300, durationS: 30, interval: [0, 1] as [number, number] },
    { sign: -2, text: 'Turn left onto Logan Road', streetName: 'Logan Road', distanceM: 800, durationS: 60, interval: [1, 1] as [number, number], lanes },
    { sign: 4, text: 'Arrive at destination', streetName: '', distanceM: 0, durationS: 0, interval: [1, 1] as [number, number] },
  ];
  mockNav.route = route({ instructions });
  mockNav.state = { status: 'navigating', nextInstruction: instructions[1], nextInstructionIndex: 1, distanceToNextManeuverM: 400, remainingDurationS: 600, remainingDistanceM: 5400 };
  const { rerender } = await renderScreen(<Navigate />);
  expect(screen.getByLabelText('Use the left lane')).toBeOnTheScreen();
  expect(screen.getAllByTestId('lane-use')).toHaveLength(1);
  expect(screen.getAllByTestId('lane-other')).toHaveLength(2);
  // A turn with no lanes mapped shows none.
  mockNav.state = { ...(mockNav.state as object), nextInstruction: instructions[0], nextInstructionIndex: 0 };
  await rerender(<Navigate />);
  expect(screen.queryByTestId('lane-guide')).toBeNull();
});

it('shows how fast you’re going while driving, marked when over the limit', async () => {
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 60 };
  mockNav.speedMps = 16.7; // 60 km/h
  const { rerender } = await renderScreen(<Navigate />);
  expect(screen.getByLabelText('Your speed 60 km/h')).toBeOnTheScreen();
  mockNav.speedMps = 18.1; // 65 km/h
  await rerender(<Navigate />);
  expect(screen.getByLabelText('Your speed 65 km/h, over the limit')).toBeOnTheScreen();
  // Not known: nothing, rather than 0.
  mockNav.speedMps = null;
  await rerender(<Navigate />);
  expect(screen.queryByLabelText(/^Your speed/)).toBeNull();
  // On foot it's only distraction.
  mockNav.speedMps = 1.4;
  mockNav.route = route({ mode: 'foot' });
  await rerender(<Navigate />);
  expect(screen.queryByLabelText(/^Your speed/)).toBeNull();
});

it('keeps following you, zoomed in, when a new route arrives', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  mockNav.route = route({ id: 'r-new', geometry: [[153.1, -27.5], [153.2, -27.6]] });
  await rerender(<Navigate />);
  expect(fake.map.props.selectedRouteId).toBe('r-new');
  expect(fake.map.props.followUser).toBe(true);
  expect(fake.map.fitTo).not.toHaveBeenCalled();
  expect(fake.map.flyTo).not.toHaveBeenCalled();
});

it('warns when off route or rerouting, and shows errors', async () => {
  mockNav.state = { status: 'offRoute', currentInstruction: { sign: 0, text: 'Continue' }, remainingDurationS: 60, remainingDistanceM: 500 };
  const { rerender } = await renderScreen(<Navigate />);
  expect(screen.getByText('Off route')).toBeOnTheScreen();
  mockNav.rerouting = true;
  mockNav.error = 'Couldn’t get a new route.';
  await rerender(<Navigate />);
  expect(screen.getByText('Finding a new route…')).toBeOnTheScreen();
  expect(screen.queryByText('Off route')).toBeNull();
  expect(screen.getByText('Couldn’t get a new route.')).toBeOnTheScreen();
});

it('mutes the voice and ends navigation', async () => {
  await renderScreen(<Navigate />);
  await fireEvent.press(screen.getByRole('button', { name: 'Mute voice' }));
  expect(mockNav.setMuted).toHaveBeenCalledWith(true);
  await fireEvent.press(screen.getByRole('button', { name: 'End' }));
  await fireEvent.press(screen.getByRole('button', { name: 'End trip' }));
  expect(mockNav.stop).toHaveBeenCalled();
  expect(fake.router.back).toHaveBeenCalled();
});

it('says you have arrived and offers Done', async () => {
  mockNav.state = { status: 'arrived', nextInstruction: { sign: 4, text: 'Arrive' }, distanceToNextManeuverM: 0, remainingDurationS: 0, remainingDistanceM: 0 };
  mockNav.muted = true;
  await renderScreen(<Navigate />);
  expect(screen.getByText('You’ve arrived')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Unmute voice' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  expect(fake.router.back).toHaveBeenCalled();
});

it('shows the speed limit of the road you are on, when it is known', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 60 };
  await rerender(<Navigate />);
  expect(screen.getByLabelText('Speed limit 60 km/h')).toBeOnTheScreen();
  expect(screen.getByText('60')).toBeOnTheScreen();
  mockNav.state = { ...(mockNav.state as object), speedLimitKmh: null };
  await rerender(<Navigate />);
  expect(screen.queryByLabelText(/Speed limit/)).toBeNull();
  // Off route, the road you are on isn't the route's: no limit rather than a wrong one.
  mockNav.state = { ...(mockNav.state as object), status: 'offRoute', speedLimitKmh: 80 };
  await rerender(<Navigate />);
  expect(screen.queryByLabelText(/Speed limit/)).toBeNull();
});

it('marks the lights ahead while driving, and how much longer while waiting at them', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  const lightsAhead = [{ at: [153.01, -27.4], progressM: 300, state: 'red', waitS: 30 }];
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: null, lightsAhead, lightWait: 'Usually about 20 s more' };
  await rerender(<Navigate />);
  expect(fake.map.props.lights).toBe(lightsAhead);
  expect(screen.getByText('Usually about 20 s more')).toBeOnTheScreen();
  // Off route, the lights ahead are the route's, not the road you're on.
  mockNav.state = { ...(mockNav.state as object), status: 'offRoute', lightWait: null };
  await rerender(<Navigate />);
  expect(fake.map.props.lights).toEqual([]);
  expect(screen.queryByText('Usually about 20 s more')).toBeNull();
});

it('shows what’s ahead once warned of, and nothing off the route', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 80, hazardAhead: { kind: 'level_crossing', kmh: null, distanceM: 183 }, limitAhead: null };
  await rerender(<Navigate />);
  expect(screen.getByLabelText('Level crossing in 180 m')).toBeOnTheScreen();
  mockNav.state = { ...(mockNav.state as object), hazardAhead: null, limitAhead: { kmh: 60, distanceM: 240 } };
  await rerender(<Navigate />);
  expect(screen.getByText('Limit drops to 60')).toBeOnTheScreen();
  mockNav.state = { ...(mockNav.state as object), status: 'offRoute' };
  await rerender(<Navigate />);
  expect(screen.queryByText('Limit drops to 60')).toBeNull();
});

it('shows a limit that is only the legal default in a grey ring', async () => {
  const { rerender } = await renderScreen(<Navigate />);
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 50, speedLimitEstimated: true };
  await rerender(<Navigate />);
  expect(screen.getByLabelText('Speed limit probably 50 km/h, no sign mapped')).toHaveStyle({ borderColor: '#8a8f98' });
});

it('reports the limit as wrong when you tap it and say so', async () => {
  jest.useFakeTimers();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 60, speedLimitEstimated: false };
    mockNav.position = [153.02, -27.47] as never;
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getByRole('button', { name: 'Speed limit 60 km/h' }));
    expect(alert.mock.calls[0]![1]).toBe('Report that 60 km/h is wrong here.');
    // Cancel sends nothing; Report does, and says how it went for a few seconds.
    const buttons = alert.mock.calls[0]![2]!;
    expect(buttons[0]).toMatchObject({ text: 'Cancel', style: 'cancel' });
    await act(async () => buttons[1]!.onPress!());
    expect(mockSend).toHaveBeenCalledWith({ state: mockNav.state, position: [153.02, -27.47] });
    expect(screen.getByText('Thanks. We’ll check the limit here.')).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(5000));
    expect(screen.queryByText('Thanks. We’ll check the limit here.')).toBeNull();
    // With no limit shown, the report is that one is missing.
    mockNav.state = { ...(mockNav.state as object), speedLimitKmh: null };
    mockNav.speedMps = 15;
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getAllByRole('button', { name: /Your speed/ }).at(-1)!);
    expect(alert.mock.calls.at(-1)![1]).toBe('Report that the limit here is missing.');
  } finally {
    alert.mockRestore();
    mockNav.position = null;
    jest.useRealTimers();
  }
});

it('draws the road already driven, off the route too, once there is some', async () => {
  await renderScreen(<Navigate />);
  expect(fake.map.props.track).toBeNull();
  mockNav.travelled = [[153, -27.4], [153.001, -27.4]];
  await renderScreen(<Navigate />);
  expect(fake.map.props.track).toEqual([[153, -27.4], [153.001, -27.4]]);
});

it('closes by itself when the trip ends without it (arrived, or ended in the car)', async () => {
  mockNav.ended = true;
  await renderScreen(<Navigate />);
  expect(fake.router.back).toHaveBeenCalled();
  expect(mockNav.stop).not.toHaveBeenCalled();
});

// Asked in the app's own bar, not Android's dialog with capitalised buttons (P22).
it('asks before ending a trip that hasn’t arrived, and ends at once when it has', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: null };
  const view = await render(<Navigate />);
  await fireEvent.press(screen.getByRole('button', { name: 'End' }));
  expect(screen.getByText('End this trip?')).toBeOnTheScreen();
  expect(alert).not.toHaveBeenCalled();
  // Keep going: nothing stops, and End is back.
  await fireEvent.press(screen.getByRole('button', { name: 'Keep going' }));
  expect(mockNav.stop).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'End' }));
  await fireEvent.press(screen.getByRole('button', { name: 'End trip' }));
  expect(mockNav.stop).toHaveBeenCalledTimes(1);
  // Arrived, Done ends it without asking, and the bar says where you are, not "0 min".
  mockNav.state = { ...(mockNav.state as object), status: 'arrived' };
  await view.rerender(<Navigate />);
  expect(screen.queryByText('0 m to go')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByText('End this trip?')).toBeNull();
  expect(mockNav.stop).toHaveBeenCalledTimes(2);
});

// The map shows where navigation has you and turns with you, and keeps the destination marked (P27, P84, P85).
it('marks where you are and the destination, and follows navigation’s position', async () => {
  Object.assign(mockNav, { position: [153.01, -27.47], headingDeg: 80 });
  try {
    await renderScreen(<Navigate />);
    const props = fake.map.props as { markers: Array<{ kind: string }>; follow: unknown; driving: boolean };
    expect(props.markers.map((m) => m.kind)).toEqual(['end', 'position']);
    expect(props.follow).toEqual({ at: [153.01, -27.47], headingDeg: 80 });
    expect(props.driving).toBe(true);
  } finally {
    Object.assign(mockNav, { position: null, headingDeg: null });
  }
});

it('draws the turn as the car does: keep left as keep left, a roundabout with its exit', async () => {
  mockNav.state = { status: 'navigating', nextInstruction: { sign: -7, text: 'Keep left' }, distanceToNextManeuverM: 300, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: null };
  const view = await render(<Navigate />);
  // The arrow is hidden from screen readers (the words say the turn), so looked for including hidden ones.
  expect(screen.getByTestId('maneuver-keepLeft', { includeHiddenElements: true })).toBeOnTheScreen();
  mockNav.state = { ...(mockNav.state as object), nextInstruction: { sign: 6, text: 'At roundabout, take exit 2', exitAngleDeg: 175 } };
  await view.rerender(<Navigate />);
  expect(screen.getByTestId('maneuver-roundabout', { includeHiddenElements: true })).toBeOnTheScreen();
});

it('offers to skip an explore route’s detour, and only there', async () => {
  mockNav.route = route({ kind: 'explore' });
  mockNav.state = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: null };
  const view = await render(<Navigate />);
  await fireEvent.press(screen.getByRole('button', { name: 'Skip the detour' }));
  expect(mockNav.skipDetour).toHaveBeenCalled();
  // Not while a new route is on its way, nor on the fastest route.
  mockNav.rerouting = true;
  await view.rerender(<Navigate />);
  expect(screen.queryByRole('button', { name: 'Skip the detour' })).toBeNull();
  mockNav.rerouting = false;
  mockNav.route = route();
  await view.rerender(<Navigate />);
  expect(screen.queryByRole('button', { name: 'Skip the detour' })).toBeNull();
});

it('goes back once on End, though the trip then reads as ended', async () => {
  // The same screen re-rendered (renderScreen's rerender would wrap it afresh and remount it).
  const view = await render(<Navigate />);
  await fireEvent.press(screen.getByRole('button', { name: 'End' }));
  mockNav.ended = true;
  await view.rerender(<Navigate />);
  expect(fake.router.back).toHaveBeenCalledTimes(1);
});

it('says when the position is carried on through a tunnel, and not once the GPS is back', async () => {
  mockNav.state = { status: 'navigating', nextInstruction: { sign: -7, text: 'Keep left towards Airport' }, distanceToNextManeuverM: 300, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: 80, positionEstimated: true };
  const view = await render(<Navigate />);
  expect(screen.getByText('No GPS in the tunnel. Following the route.')).toBeOnTheScreen();
  expect(screen.getByText('Keep left towards Airport')).toBeOnTheScreen();
  mockNav.state = { ...(mockNav.state as object), positionEstimated: undefined };
  await view.rerender(<Navigate />);
  expect(screen.queryByText('No GPS in the tunnel. Following the route.')).toBeNull();
});

describe('adding a stop', () => {
  const driving = { status: 'navigating', nextInstruction: { sign: 0, text: 'Continue' }, distanceToNextManeuverM: 900, remainingDurationS: 600, remainingDistanceM: 5400, speedLimitKmh: null };
  const option = (id: string, name: string, addedS: number, aheadM: number) => ({
    place: { id, name, kind: 'poi', location: [153.05, -27.45], typeLabel: 'Petrol station' },
    addedS,
    aheadM,
  });
  const shell = option('f1', 'Shell Hawthorne', 240, 2000);
  const ampol = option('f2', 'Ampol Bulimba', 10, 5000);

  it('lists places of a kind along the way with the time each adds, and goes by the one chosen', async () => {
    mockNav.state = driving;
    mockNav.findStops.mockResolvedValue([ampol, shell]);
    let done!: () => void;
    mockNav.addStop.mockReturnValue(new Promise<void>((r) => (done = r)));
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a stop' }));
    expect(screen.getByText('Add a stop')).toBeOnTheScreen();
    for (const k of ['Petrol', 'EV charging', 'Food', 'Coffee', 'Toilets']) expect(screen.getByRole('button', { name: k })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Petrol' }));
    expect(mockNav.findStops).toHaveBeenCalledWith('fuel');
    expect(await screen.findByText('Ampol Bulimba')).toBeOnTheScreen();
    expect(screen.getByText('No extra time')).toBeOnTheScreen();
    expect(screen.getByText('+4 min')).toBeOnTheScreen();
    expect(screen.getByText('2.0 km ahead · Petrol station')).toBeOnTheScreen();
    expect(screen.getByLabelText('Shell Hawthorne, +4 min, 2.0 km ahead')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Shell Hawthorne'));
    expect(mockNav.addStop).toHaveBeenCalledWith({ name: 'Shell Hawthorne', location: [153.05, -27.45] });
    // Still adding: one at a time.
    await fireEvent.press(screen.getByText('Ampol Bulimba'));
    expect(mockNav.addStop).toHaveBeenCalledTimes(1);
    await act(async () => done());
    expect(screen.queryByText('Add a stop')).toBeNull();
    expect(screen.getByRole('button', { name: 'End' })).toBeOnTheScreen();
  });

  it('says where the trip is stopping, and marks it on the map', async () => {
    mockNav.state = driving;
    mockNav.stops = [{ name: 'Shell Hawthorne', location: [153.05, -27.45] }, { name: 'Corner Cafe', location: [153.06, -27.45] }];
    await renderScreen(<Navigate />);
    expect(screen.getByText('Stopping at Shell Hawthorne, then Corner Cafe')).toBeOnTheScreen();
    expect(fake.map.props?.markers).toEqual(expect.arrayContaining([{ id: 'stop-0', lngLat: [153.05, -27.45], kind: 'poi', label: 'Shell Hawthorne' }]));
  });

  it('says when there is nothing of that kind ahead, or it couldn’t look', async () => {
    mockNav.state = driving;
    mockNav.findStops.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('HTTP 502')).mockRejectedValueOnce(new Error('This trip has as many stops as it can take.'));
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a stop' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Coffee' }));
    expect(await screen.findByText('No coffee open near the road ahead.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Food' }));
    expect(await screen.findByText('Couldn’t look for places along the way. Try again.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Toilets' }));
    expect(await screen.findByText('This trip has as many stops as it can take.')).toBeOnTheScreen();
  });

  it('shows the latest kind asked for, not a slower earlier answer', async () => {
    mockNav.state = driving;
    let petrol!: (v: unknown) => void;
    mockNav.findStops.mockReturnValueOnce(new Promise((r) => (petrol = r))).mockResolvedValueOnce([option('c1', 'Corner Cafe', 60, 3000)]);
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a stop' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Petrol' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Coffee' }));
    expect(await screen.findByText('Corner Cafe')).toBeOnTheScreen();
    await act(async () => petrol([shell]));
    expect(screen.queryByText('Shell Hawthorne')).toBeNull();
  });

  it('keeps the list open and says so when the stop can’t be added', async () => {
    mockNav.state = driving;
    mockNav.findStops.mockResolvedValue([shell]);
    mockNav.addStop.mockRejectedValueOnce(new Error('Couldn’t add that stop. Try again.'));
    await renderScreen(<Navigate />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add a stop' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Petrol' }));
    await fireEvent.press(await screen.findByText('Shell Hawthorne'));
    expect(await screen.findByText('Couldn’t add that stop. Try again.')).toBeOnTheScreen();
    expect(screen.getByText('Shell Hawthorne')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Add a stop')).toBeNull();
  });

  it('is offered only while driving to somewhere not yet reached', async () => {
    mockNav.state = driving;
    const view = await render(<Navigate />);
    expect(screen.getByRole('button', { name: 'Add a stop' })).toBeOnTheScreen();
    mockNav.route = route({ mode: 'foot' });
    await view.rerender(<Navigate />);
    expect(screen.queryByRole('button', { name: 'Add a stop' })).toBeNull();
    mockNav.route = route();
    mockNav.state = { ...driving, status: 'arrived' };
    await view.rerender(<Navigate />);
    expect(screen.queryByRole('button', { name: 'Add a stop' })).toBeNull();
  });
});
