/// <reference types="jest" />
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { createRef } from 'react';
import { FOLLOW_ZOOM, GLIDE_MAX_MS, GLIDE_MIN_MS, GLIDE_MS, glideMs, MAP_LABEL, MapCanvas, type MapCanvasHandle, MINE_ZOOM, NEARBY_ZOOM, ROUTES_BELOW } from '../src/map/MapCanvas';
import { forgetMapView, lastMapView } from '../src/lib/mapView';
import { route } from './fakes';

let mockServer = 'https://maps.example.test';
jest.mock('../src/lib/server', () => ({ getServerUrl: async () => mockServer }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getLastKnownPositionAsync: jest.fn(async () => ({ coords: { longitude: 153.25, latitude: -27.52 } })),
}));
const mockCamera = { fitBounds: jest.fn(), flyTo: jest.fn(), easeTo: jest.fn() };
const mockSources: Record<string, { data: GeoJSON.FeatureCollection; onPress?: (e: unknown) => void }> = {};
let mockMapProps: Record<string, unknown> = {};
let mockCameraProps: Record<string, unknown> = {};
jest.mock('@maplibre/maplibre-react-native', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  return {
    Map: (props: Record<string, unknown>) => {
      mockMapProps = props;
      return React.createElement(View, { testID: 'native-map' }, props.children);
    },
    Camera: React.forwardRef((p: Record<string, unknown>, ref: unknown) => {
      mockCameraProps = p;
      React.useImperativeHandle(ref, () => mockCamera);
      return null;
    }),
    GeoJSONSource: (props: { id: string; data: GeoJSON.FeatureCollection; onPress?: () => void; children: unknown }) => {
      mockSources[props.id] = props;
      return props.children;
    },
    Layer: () => null,
    UserLocation: () => React.createElement(Text, null, 'user-location'),
  };
});

beforeEach(() => {
  mockServer = 'https://maps.example.test';
  for (const k of Object.keys(mockSources)) delete mockSources[k];
  jest.clearAllMocks();
});

it('loads the server’s map style', async () => {
  await render(<MapCanvas />);
  await screen.findByTestId('native-map');
  expect(mockMapProps.mapStyle).toBe('https://maps.example.test/map/style.json?theme=light');
});

it('explains a missing server instead of crashing the native map', async () => {
  mockServer = '';
  await render(<MapCanvas />);
  expect(await screen.findByText(/No server set, so the map can’t load/)).toBeOnTheScreen();
  expect(screen.queryByTestId('native-map')).toBeNull();
});

it('shows your position only once location permission is granted', async () => {
  await render(<MapCanvas />);
  await screen.findByTestId('native-map');
  expect(screen.queryByText('user-location')).toBeNull();
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
  await render(<MapCanvas />);
  expect(await screen.findByText('user-location')).toBeOnTheScreen();
});

it('draws routes with the selected one last, markers, the track and travelled roads', async () => {
  const onRoutePress = jest.fn();
  const coverage: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
  await render(
    <MapCanvas
      routes={[route({ id: 'a' }), route({ id: 'b', kind: 'explore' })]}
      selectedRouteId="a"
      onRoutePress={onRoutePress}
      markers={[{ id: 's', lngLat: [153, -27], kind: 'start', label: 'Home' }, { id: 'e', lngLat: [153.1, -27.1], kind: 'end' }]}
      track={[[153, -27], [153.1, -27.1]]}
      coverage={coverage}
    />,
  );
  await screen.findByTestId('native-map');
  expect(mockSources.routes!.data.features.map((f) => f.properties)).toEqual([
    { id: 'b', kind: 'explore', selected: false },
    { id: 'a', kind: 'fastest', selected: true },
  ]);
  expect(mockSources.markers!.data.features.map((f) => f.properties)).toEqual([{ id: 's', kind: 'start', label: 'Home' }, { id: 'e', kind: 'end', label: '' }]);
  expect(mockSources.track!.data.features).toHaveLength(1);
  expect(mockSources.coverage!.data).toBe(coverage);
  mockSources.routes!.onPress!({ nativeEvent: { features: [{ properties: { id: 'b' } }] } });
  mockSources.routes!.onPress!({ nativeEvent: { features: [] } });
  expect(onRoutePress.mock.calls).toEqual([['b']]);
});

it('marks the chosen route’s lights red where you’ll likely stop and green where not, or the ones it’s given', async () => {
  const timing = (stopChance: number) => ({ stopChance, waitS: 30, waits: [10, 20, 30, 40, 50] });
  const geometry: Array<[number, number]> = [[153, -27.4], [153.01, -27.4], [153.02, -27.4]];
  const lit = route({ id: 'a', geometry, trafficSignals: [{ index: 1, kind: 'signals', timing: timing(0.9) }, { index: 2, kind: 'signals', timing: timing(0.1) }] });
  const { rerender } = await render(<MapCanvas routes={[lit]} selectedRouteId="a" />);
  await screen.findByTestId('native-map');
  expect(mockSources['route-lights']!.data.features.map((f) => [f.properties!.state, (f.geometry as GeoJSON.Point).coordinates])).toEqual([['red', geometry[1]], ['green', geometry[2]]]);
  await rerender(<MapCanvas routes={[lit]} selectedRouteId={null} />);
  expect(mockSources['route-lights']!.data.features).toHaveLength(0);
  await rerender(<MapCanvas routes={[lit]} selectedRouteId="a" lights={[{ at: [153.05, -27.4], state: 'green' }]} />);
  expect(mockSources['route-lights']!.data.features.map((f) => f.properties!.state)).toEqual(['green']);
});

it('leaves out travelled roads when none are given, and a one-point track', async () => {
  await render(<MapCanvas track={[[153, -27]]} />);
  await screen.findByTestId('native-map');
  expect(mockSources.coverage).toBeUndefined();
  expect(mockSources.track!.data.features).toHaveLength(0);
});

it('moves the camera: fit to points, fly to a place', async () => {
  const ref = createRef<MapCanvasHandle>();
  await render(<MapCanvas ref={ref} />);
  await screen.findByTestId('native-map');
  ref.current!.fitTo([]);
  expect(mockCamera.fitBounds).not.toHaveBeenCalled();
  ref.current!.fitTo([[153, -27], [153.2, -27.4], [152.9, -27.1]]);
  expect(mockCamera.fitBounds).toHaveBeenCalledWith([152.9, -27.4, 153.2, -27], expect.objectContaining({ duration: 600 }));
  ref.current!.flyTo([150, -33]);
  expect(mockCamera.flyTo).toHaveBeenCalledWith({ center: [150, -33], zoom: 15, duration: 600 });
});

it('starts on the country overview when nothing is followed', async () => {
  await render(<MapCanvas routes={[route()]} />);
  await screen.findByTestId('native-map');
  expect(mockCameraProps.initialViewState).toEqual({ center: [134.5, -27.5], zoom: 3.6 });
  expect(mockCameraProps.zoom).toBeUndefined();
  expect(mockCameraProps.trackUserLocation).toBeUndefined();
});

it('zooms in when following you, starting at the route’s start before a fix arrives', async () => {
  // Following only re-centres on you at the current zoom, so the map has to set the zoom itself.
  const trip = route({ id: 'go', geometry: [[153.02, -27.47], [153.05, -27.5]] });
  await render(<MapCanvas routes={[route({ id: 'other', geometry: [[150, -30], [150.1, -30.1]] }), trip]} selectedRouteId="go" followUser />);
  await screen.findByTestId('native-map');
  expect(mockCameraProps.trackUserLocation).toBe('course');
  expect(mockCameraProps.zoom).toBe(FOLLOW_ZOOM);
  expect(FOLLOW_ZOOM).toBeGreaterThanOrEqual(15);
  expect(mockCameraProps.initialViewState).toEqual({ center: [153.02, -27.47], zoom: FOLLOW_ZOOM });
});

it('stops following once the map is dragged, and Re-centre picks it up again', async () => {
  await render(<MapCanvas followUser />);
  await screen.findByTestId('native-map');
  expect(screen.queryByRole('button', { name: 'Re-centre' })).toBeNull();
  // MapLibre says it stopped tracking when the map is moved by hand.
  await act(async () => (mockCameraProps.onTrackUserLocationChange as (e: unknown) => void)({ nativeEvent: { trackUserLocation: null } }));
  expect(mockCameraProps.trackUserLocation).toBeUndefined();
  await fireEvent.press(screen.getByRole('button', { name: 'Re-centre' }));
  expect(mockCameraProps.trackUserLocation).toBe('course');
  expect(mockCameraProps.zoom).toBe(FOLLOW_ZOOM);
  expect(screen.queryByRole('button', { name: 'Re-centre' })).toBeNull();
});

it('has no Re-centre on a map that isn’t following you', async () => {
  await render(<MapCanvas />);
  await screen.findByTestId('native-map');
  expect(mockCameraProps.onTrackUserLocationChange).toBeUndefined();
  expect(screen.queryByRole('button', { name: 'Re-centre' })).toBeNull();
});

it('still zooms in to follow you when there is no usable route start', async () => {
  await render(<MapCanvas routes={[route({ geometry: [[Number.NaN, 0], [153, -27]] })]} followUser />);
  await screen.findByTestId('native-map');
  expect(mockCameraProps.zoom).toBe(FOLLOW_ZOOM);
  expect(mockCameraProps.initialViewState).toEqual({ center: [134.5, -27.5], zoom: FOLLOW_ZOOM });
});

it('reports taps and remembers the view after moving', async () => {
  const onPress = jest.fn();
  const onRegionChange = jest.fn();
  await render(<MapCanvas onPress={onPress} onRegionChange={onRegionChange} />);
  await screen.findByTestId('native-map');
  await act(async () => (mockMapProps.onPress as (e: unknown) => void)({ nativeEvent: { lngLat: [153, -27] } }));
  expect(onPress).toHaveBeenCalledWith([153, -27]);
  await act(async () => (mockMapProps.onRegionDidChange as (e: unknown) => void)({ nativeEvent: { bounds: [153, -27.6, 153.2, -27.4], zoom: 12 } }));
  expect(onRegionChange).toHaveBeenCalledWith([153, -27.6, 153.2, -27.4], 12);
  await waitFor(() => expect(lastMapView()).toEqual({ center: [153.1, -27.5], zoom: 12 }));
});

it('fits a very long route without overflowing, and skips points that aren’t on Earth', async () => {
  const ref = createRef<MapCanvasHandle>();
  await render(<MapCanvas ref={ref} />);
  await screen.findByTestId('native-map');
  // Spread into Math.min, 300,000 points overflow the stack.
  const long: Array<[number, number]> = Array.from({ length: 300_000 }, (_, i) => [150 + i / 100_000, -30 + i / 100_000]);
  long.push([Number.NaN, 0], [999, -27]);
  ref.current!.fitTo(long);
  expect(mockCamera.fitBounds).toHaveBeenCalledWith([150, -30, 152.99999, -27.00001], expect.anything());
  ref.current!.fitTo([[Number.NaN, Number.NaN]]);
  expect(mockCamera.fitBounds).toHaveBeenCalledTimes(1);
});

it('shows a single point close up instead of fitting an empty box', async () => {
  const ref = createRef<MapCanvasHandle>();
  await render(<MapCanvas ref={ref} />);
  await screen.findByTestId('native-map');
  ref.current!.fitTo([[153, -27], [153, -27]]);
  expect(mockCamera.fitBounds).not.toHaveBeenCalled();
  expect(mockCamera.flyTo).toHaveBeenCalledWith({ center: [153, -27], zoom: 15, duration: 600 });
  ref.current!.flyTo([Number.NaN, 0]);
  expect(mockCamera.flyTo).toHaveBeenCalledTimes(1);
});

it('ignores a map move that arrives without a usable view', async () => {
  const onRegionChange = jest.fn();
  await render(<MapCanvas onRegionChange={onRegionChange} />);
  await screen.findByTestId('native-map');
  await act(async () => (mockMapProps.onRegionDidChange as (e: unknown) => void)({ nativeEvent: { zoom: 12 } }));
  await act(async () => (mockMapProps.onRegionDidChange as (e: unknown) => void)({ nativeEvent: { bounds: [153, Number.NaN, 153.2, -27.4], zoom: 12 } }));
  expect(onRegionChange).not.toHaveBeenCalled();
});

it('leaves out a route line with fewer than two points', async () => {
  await render(<MapCanvas routes={[route({ id: 'ok' }), route({ id: 'dot', geometry: [[153, -27]] })]} />);
  await screen.findByTestId('native-map');
  expect(mockSources.routes!.data.features.map((f) => f.properties!.id)).toEqual(['ok']);
});

it('treats a half-typed server address as no server', async () => {
  mockServer = 'https://';
  await render(<MapCanvas />);
  expect(await screen.findByText(/No server set/)).toBeOnTheScreen();
});

describe('finding yourself on a map that isn’t following you', () => {
  it('opens on where you are rather than the whole country, with a plain label', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    forgetMapView();
    try {
      await render(<MapCanvas />);
      await screen.findByTestId('native-map');
      expect(mockMapProps.accessibilityLabel).toBe(MAP_LABEL);
      // Only where no map has been looked at yet this run.
      await waitFor(() => expect(mockCamera.flyTo).toHaveBeenCalledWith({ center: [153.25, -27.52], zoom: NEARBY_ZOOM, duration: 0 }));
    } finally {
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    }
  });

  it('has a button that goes to where you are', async () => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    try {
      await render(<MapCanvas routes={[route()]} />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Show my location' }));
      await waitFor(() => expect(mockCamera.flyTo).toHaveBeenCalledWith({ center: [153.25, -27.52], zoom: MINE_ZOOM, duration: 600 }));
    } finally {
      jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    }
  });

  it('has none without location permission', async () => {
    await render(<MapCanvas />);
    await screen.findByTestId('native-map');
    expect(screen.queryByRole('button', { name: 'Show my location' })).toBeNull();
  });
});

// Navigation's own position, turned to the way you're going (P27, P85); a drag stops it.
it('follows the position it is given, turned to your direction, until dragged away', async () => {
  const view = await render(<MapCanvas followUser follow={{ at: [153.01, -27.47], headingDeg: 80 }} />);
  await screen.findByTestId('native-map');
  expect(mockCameraProps.trackUserLocation).toBeUndefined();
  expect(mockCamera.easeTo).toHaveBeenLastCalledWith({ center: [153.01, -27.47], bearing: 80, duration: GLIDE_MS, easing: 'linear' });
  await act(async () => (mockMapProps.onRegionWillChange as (e: unknown) => void)({ nativeEvent: { userInteraction: true } }));
  mockCamera.easeTo.mockClear();
  await view.rerender(<MapCanvas followUser follow={{ at: [153.02, -27.47], headingDeg: 80 }} />);
  expect(mockCamera.easeTo).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Re-centre' }));
  expect(mockCamera.easeTo).toHaveBeenCalled();
});

// Eased glides shorter than the gap between fixes stopped and set off again once a second.
it('glides to each fix at an even speed, as long as the fixes are apart', async () => {
  let now = 1_000_000;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    const view = await render(<MapCanvas followUser follow={{ at: [153.01, -27.47], headingDeg: 80 }} />);
    await screen.findByTestId('native-map');
    expect(mockCamera.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ duration: GLIDE_MS, easing: 'linear' }));
    now += 1200;
    await view.rerender(<MapCanvas followUser follow={{ at: [153.02, -27.47], headingDeg: 82 }} />);
    expect(mockCamera.easeTo).toHaveBeenLastCalledWith({ center: [153.02, -27.47], bearing: 82, duration: 1200, easing: 'linear' });
    // The same position again (another navigation update) starts no new glide.
    mockCamera.easeTo.mockClear();
    now += 400;
    await view.rerender(<MapCanvas followUser follow={{ at: [153.02, -27.47], headingDeg: 82 }} />);
    expect(mockCamera.easeTo).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it('keeps each glide within bounds, a second when there was none before', () => {
  expect(glideMs(null)).toBe(GLIDE_MS);
  expect(glideMs(Number.NaN)).toBe(GLIDE_MS);
  expect(glideMs(950)).toBe(950);
  expect(glideMs(40)).toBe(GLIDE_MIN_MS);
  expect(glideMs(60_000)).toBe(GLIDE_MAX_MS);
});

// On the map, the marker leapt to each fix while the camera was still on its way there.
it('holds your position still where the map looks while following, and puts it back on the map once dragged away', async () => {
  const markers = [{ id: 'you', lngLat: [153.01, -27.47] as [number, number], kind: 'position' as const }, { id: 'destination', lngLat: [153.1, -27.5] as [number, number], kind: 'end' as const }];
  await render(<MapCanvas followUser follow={{ at: [153.01, -27.47], headingDeg: 80 }} markers={markers} />);
  await screen.findByTestId('native-map');
  expect(screen.getByTestId('following-position')).toBeOnTheScreen();
  expect(mockSources.markers!.data.features.map((f) => f.properties?.id)).toEqual(['destination']);
  await act(async () => (mockMapProps.onRegionWillChange as (e: unknown) => void)({ nativeEvent: { userInteraction: true } }));
  expect(screen.queryByTestId('following-position')).toBeNull();
  expect(mockSources.markers!.data.features.map((f) => f.properties?.id)).toEqual(['you', 'destination']);
});

it('draws no fixed position when there is none to show', async () => {
  await render(<MapCanvas followUser follow={{ at: [153.01, -27.47], headingDeg: 80 }} />);
  await screen.findByTestId('native-map');
  expect(screen.queryByTestId('following-position')).toBeNull();
});

// Routes under place names (P7), the driving style without clutter (P28), and taps on pins and roads.
it('draws routes under place names, asks for the driving map, and reports taps on pins and roads', async () => {
  const onMarkerPress = jest.fn();
  const onCoveragePress = jest.fn();
  await render(
    <MapCanvas driving markers={[{ id: 'd1', lngLat: [153, -27], kind: 'poi', label: '1' }]} coverage={{ type: 'FeatureCollection', features: [] }} onMarkerPress={onMarkerPress} onCoveragePress={onCoveragePress} />,
  );
  await screen.findByTestId('native-map');
  expect(String(mockMapProps.mapStyle)).toContain('&driving=1');
  expect(ROUTES_BELOW).toBe('place-suburb');
  mockSources.markers!.onPress!({ nativeEvent: { features: [{ properties: { id: 'd1' } }] } });
  expect(onMarkerPress).toHaveBeenCalledWith('d1');
  mockSources.coverage!.onPress!({ nativeEvent: { features: [{ properties: { firstAt: 'x' } }] } });
  expect(onCoveragePress).toHaveBeenCalledWith({ firstAt: 'x' });
});
