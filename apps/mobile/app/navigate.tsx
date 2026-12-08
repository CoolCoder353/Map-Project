import { formatDistanceShort, formatDuration } from '@wayfinder/nav';
import { useLocalSearchParams } from 'expo-router';
import { type StopOption } from '@wayfinder/shared/schemas';
import { STOP_KINDS, STOP_KIND_LABELS, type StopKind, addedTimeLabel } from '@wayfinder/shared/stops';
import { FastForward, Flag, MapPinPlus, Volume2, VolumeX, X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, Text, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { aheadOf, overLimit, thenAfter } from '../src/car/navModel';
import { formatClock } from '../src/lib/format';
import { goBack } from '../src/lib/goBack';
import { PANEL_WIDTH, useLayout } from '../src/lib/layout';
import { destinationToNavigate, takeRouteToNavigate } from '../src/lib/plannedStore';
import { space, useTheme } from '../src/lib/theme';
import { MapCanvas } from '../src/map/MapCanvas';
import { sendSpeedLimitReport } from '../src/nav/speedLimitReport';
import { STOP_FAILED, STOP_NEEDS_POSITION, STOP_WHILE_REROUTING, TOO_MANY_STOPS } from '../src/nav/navigationService';
import { type TurnByTurn, useTurnByTurn } from '../src/nav/useTurnByTurn';
import { Button, Card, Empty, Loading, Notice, Press } from '../src/ui/kit';
import { LaneGuide } from '../src/ui/LaneGuide';
import { ManeuverIcon } from '../src/ui/ManeuverIcon';


/**
 * The limit as Australian signs show it: black on white in a red ring, in both themes. A limit that
 * is only the legal default for the road (no sign in the map data) has a grey ring.
 */
function SpeedSign({ kmh, estimated }: { kmh: number; estimated: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={estimated ? `Speed limit probably ${kmh} km/h, no sign mapped` : `Speed limit ${kmh} km/h`}
      style={{
        width: 60,
        height: 60,
        borderRadius: 30,
        borderWidth: 6,
        borderColor: estimated ? '#8a8f98' : '#d0021b',
        backgroundColor: '#ffffff',
        alignItems: 'center',
        justifyContent: 'center',
        elevation: 3,
      }}
    >
      <Text style={{ color: '#000000', fontSize: kmh >= 100 ? 19 : 22, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{kmh}</Text>
    </View>
  );
}

/**
 * What's ahead to watch for, as Australian warning signs show it: black on yellow, in both themes.
 * "Level crossing" and how far; the same as the car shows.
 */
function AheadPlate({ label, distanceM }: { label: string; distanceM: number }) {
  const distance = formatDistanceShort(distanceM);
  return (
    <View
      accessible
      accessibilityLabel={`${label} in ${distance}`}
      style={{ maxWidth: 150, paddingVertical: space[2], paddingHorizontal: space[3], borderRadius: 8, borderWidth: 3, borderColor: '#000000', backgroundColor: '#ffd200', elevation: 3 }}
    >
      <Text style={{ color: '#000000', fontSize: 15, fontWeight: '800' }}>{label}</Text>
      <Text style={{ color: '#000000', fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{distance}</Text>
    </View>
  );
}

/** How fast you're going, under the limit sign; red when over it, as in the car. */
function Speed({ kmh, over }: { kmh: number; over: boolean }) {
  const t = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`Your speed ${kmh} km/h${over ? ', over the limit' : ''}`}
      style={{ minWidth: 60, paddingVertical: 4, paddingHorizontal: space[2], borderRadius: 12, alignItems: 'center', backgroundColor: over ? '#d0021b' : t.surface, elevation: 3 }}
    >
      <Text style={{ color: over ? '#ffffff' : t.text, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{kmh}</Text>
      <Text style={{ color: over ? '#ffffff' : t.text2, fontSize: 11, fontWeight: '600' }}>km/h</Text>
    </View>
  );
}

/** Words to show for a stop that couldn't be looked for or added: the service's own, or a general one. */
const STOP_WORDS = [STOP_FAILED, STOP_NEEDS_POSITION, STOP_WHILE_REROUTING, TOO_MANY_STOPS];
const STOPS_NOT_FOUND = 'Couldn’t look for places along the way. Try again.';
const stopWords = (e: unknown, fallback: string) => (e instanceof Error && STOP_WORDS.includes(e.message) ? e.message : fallback);

/**
 * Add a stop: a kind of place, then the places of that kind along the rest of the route with the
 * time each adds, least first. Choosing one sends the trip by it. In the bar's place, like End's
 * confirm, so the map and the next turn stay in sight.
 */
function AddStop({ nav, onClose, style }: { nav: TurnByTurn; onClose: () => void; style: Array<ViewStyle | false | null> }) {
  const t = useTheme();
  const [kind, setKind] = useState<StopKind | null>(null);
  const [options, setOptions] = useState<StopOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  // Only the latest kind's answer counts: tapping Petrol then Coffee shows coffee.
  const asked = useRef(0);
  const look = (k: StopKind) => {
    const n = ++asked.current;
    setKind(k);
    setOptions(null);
    setError(null);
    nav.findStops(k).then(
      (found) => n === asked.current && setOptions(found),
      (e: unknown) => n === asked.current && setError(stopWords(e, STOPS_NOT_FOUND)),
    );
  };
  const add = (o: StopOption) => {
    setAdding(o.place.id);
    setError(null);
    nav.addStop({ name: o.place.name, location: o.place.location }).then(onClose, (e: unknown) => {
      setAdding(null);
      setError(stopWords(e, STOP_FAILED));
    });
  };
  return (
    <View accessibilityLiveRegion="polite" style={[{ padding: space[4], gap: space[3], backgroundColor: t.surface }, ...style]}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>Add a stop</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
        {STOP_KINDS.map((k) => (
          <Button key={k} label={STOP_KIND_LABELS[k]} kind={k === kind ? 'primary' : 'secondary'} compact onPress={() => look(k)} />
        ))}
      </View>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {kind && !options && !error ? <Loading /> : null}
      {options && options.length === 0 ? <Text style={{ color: t.text2 }}>{`No ${STOP_KIND_LABELS[kind!].toLowerCase()} open near the road ahead.`}</Text> : null}
      {options && options.length > 0 ? (
        <ScrollView style={{ maxHeight: 280 }} contentContainerStyle={{ gap: space[2] }}>
          {options.map((o) => (
            <Card key={o.place.id} onPress={adding ? undefined : () => add(o)}>
              <View accessible accessibilityLabel={`${o.place.name}, ${addedTimeLabel(o.addedS)}, ${formatDistanceShort(o.aheadM)} ahead`} style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }} numberOfLines={1}>{o.place.name}</Text>
                  <Text style={{ color: t.text2 }} numberOfLines={1}>{[`${formatDistanceShort(o.aheadM)} ahead`, o.place.typeLabel].filter(Boolean).join(' · ')}</Text>
                </View>
                {adding === o.place.id ? <Loading /> : <Text style={{ color: t.text, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{addedTimeLabel(o.addedS)}</Text>}
              </View>
            </Card>
          ))}
        </ScrollView>
      ) : null}
      <Button label="Cancel" kind="secondary" onPress={onClose} />
    </View>
  );
}

export default function Navigate() {
  const t = useTheme();
  const { resume } = useLocalSearchParams<{ resume?: string }>();
  // Resuming follows the trip already running (started in the car, say) instead of starting one.
  const initial = useMemo(() => (resume === '1' ? null : takeRouteToNavigate()), [resume]);
  const nav = useTurnByTurn(initial, initial ? destinationToNavigate() : null);
  const { sideBySide } = useLayout();
  // The trip ended without this screen (arrived and closed by itself, or ended in the car). Not
  // after End here, which goes back itself.
  const leaving = useRef(false);
  useEffect(() => {
    if (nav.ended && !leaving.current) {
      leaving.current = true;
      goBack();
    }
  }, [nav.ended]);
  // End was tapped on a trip not yet arrived: the bar asks first.
  const [confirming, setConfirming] = useState(false);
  // Add stop was tapped: the bar shows the kinds and places to stop at instead.
  const [addingStop, setAddingStop] = useState(false);
  // What sending a wrong-limit report said, shown for a few seconds.
  const [reported, setReported] = useState<string | null>(null);
  useEffect(() => {
    if (!reported) return;
    const id = setTimeout(() => setReported(null), 5000);
    return () => clearTimeout(id);
  }, [reported]);

  if (!initial && !(resume === '1' && nav.route)) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: t.bg, justifyContent: 'center', padding: space[5] }}>
        <Empty icon={Flag} text="No route selected." />
        <Button label="Back" onPress={() => goBack()} />
      </SafeAreaView>
    );
  }

  const s = nav.state;
  const next = s?.nextInstruction ?? s?.currentInstruction;
  const arrived = s?.status === 'arrived';
  const then = nav.route && !arrived ? thenAfter(nav.route, s) : null;
  // Only while on the route: off it, the road you are on isn't the one the limit is for.
  const limitKmh = s?.status === 'navigating' ? s.speedLimitKmh : null;
  const ahead = aheadOf(s);
  // A speedometer is for driving; walking, it's only something else to look at.
  const speedKmh = nav.route?.mode === 'car' && nav.speedMps != null ? Math.round(nav.speedMps * 3.6) : null;
  // One colour whatever the route: green means somewhere new elsewhere in the app, and the car
  // draws every route blue (P21, P86).
  const banner = t.accent;
  const destination = nav.route?.geometry.at(-1);
  // Tapping the limit reports it as wrong, after a confirm so a stray tap sends nothing.
  const reportLimit = () =>
    Alert.alert('Wrong speed limit?', limitKmh != null ? `Report that ${limitKmh} km/h is wrong here.` : 'Report that the limit here is missing.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Report', onPress: () => void sendSpeedLimitReport({ state: s, position: nav.position }).then(setReported) },
    ]);

  const end = () => {
    setConfirming(false);
    leaving.current = true;
    nav.stop();
    goBack();
  };
  // A trip ends with one tap once you're there; before that, a stray tap mustn't end it. Asked in
  // the bar itself, in the app's own buttons, not Android's capitalised dialog (P22).
  const confirmEnd = () => (arrived ? end() : setConfirming(true));
  // On an explore route, the detour can be dropped for the fastest way from here.
  const canSkipDetour = nav.route?.kind === 'explore' && s?.status === 'navigating' && !nav.rerouting;
  // A stop is for a drive, on the way: not once there.
  const canAddStop = nav.route?.mode === 'car' && !!s && !arrived;

  // The same views in every window size: the map is never remounted, so a trip keeps running
  // and following you through a rotation or a fold. Narrow: banner, map, bar stacked. Wide: the
  // banner and bar stack in a left panel and the map fills the rest (taken out of the flow).
  const panel = sideBySide ? { width: PANEL_WIDTH } : null;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={panel}>
      <View style={{ backgroundColor: banner, padding: space[4], flexDirection: 'row', alignItems: 'center', gap: space[4] }} accessibilityLiveRegion="polite">
        <ManeuverIcon sign={next?.sign ?? 0} exitAngleDeg={next?.exitAngleDeg} size={40} color="#ffffff" />
        <View style={{ flex: 1 }}>
          {s?.distanceToNextManeuverM != null && !arrived ? (
            <Text style={{ color: '#ffffff', fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatDistanceShort(s.distanceToNextManeuverM)}</Text>
          ) : null}
          <Text style={{ color: '#ffffff', fontSize: 18, fontWeight: '600' }} numberOfLines={2}>
            {arrived ? 'You’ve arrived' : next?.text ?? 'Getting your location…'}
          </Text>
        </View>
      </View>
      {next?.lanes && !arrived && s?.status === 'navigating' ? (
        // The lanes leading to the turn, part of the banner, under the words.
        <View style={{ backgroundColor: banner, paddingHorizontal: space[4], paddingBottom: space[3], marginTop: -space[2] }}>
          <LaneGuide lanes={next.lanes} color="#ffffff" />
        </View>
      ) : null}
      {then ? (
        // The banner's colour, darkened: part of it, but read second.
        <View accessible accessibilityLabel={`Then ${then.text.charAt(0).toLowerCase()}${then.text.slice(1)}`} style={{ backgroundColor: banner, paddingHorizontal: space[4], paddingBottom: space[3], marginTop: -space[2] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: space[3], borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.22)' }}>
            <Text style={{ color: '#ffffff', fontWeight: '700' }}>Then</Text>
            <ManeuverIcon sign={then?.sign ?? 0} exitAngleDeg={then?.exitAngleDeg} size={20} color="#ffffff" />
            <Text style={{ color: '#ffffff', fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{then.text}</Text>
          </View>
        </View>
      ) : null}
      {nav.rerouting ? <Notice tone="warning">Finding a new route…</Notice> : null}
      {s?.status === 'offRoute' && !nav.rerouting ? <Notice tone="warning">Off route</Notice> : null}
      {/* The GPS gone in a tunnel: where you're shown is carried on along the route, not a fix. */}
      {s?.positionEstimated && s.status === 'navigating' ? <Notice tone="info">No GPS in the tunnel. Following the route.</Notice> : null}
      {nav.error ? <Notice tone="error">{nav.error}</Notice> : null}
      {canSkipDetour ? (
        <View style={{ paddingHorizontal: space[4], paddingTop: space[2] }}>
          <Button label="Skip the detour" kind="secondary" icon={FastForward} compact onPress={nav.skipDetour} style={{ alignSelf: 'flex-start' }} />
        </View>
      ) : null}
      </View>
      <View style={sideBySide ? { position: 'absolute', top: 0, bottom: 0, left: PANEL_WIDTH, right: 0 } : { flex: 1 }}>
        {/* Follows you close up. No fitting to the whole route: that zooms out of the drive. */}
        <MapCanvas
          style={{ flex: 1 }}
          routes={nav.route ? [nav.route] : []}
          selectedRouteId={nav.route?.id ?? null}
          track={nav.travelled.length >= 2 ? nav.travelled : null}
          lights={s?.status === 'navigating' ? s.lightsAhead : []}
          // Where navigation has you (the car's position, when it's following the car) and the
          // destination, also once arrived (P84, P85); the map turns with your direction (P27).
          markers={[
            ...(destination ? [{ id: 'destination', lngLat: destination, kind: 'end' as const }] : []),
            ...nav.stops.map((x, i) => ({ id: `stop-${i}`, lngLat: x.location, kind: 'poi' as const, label: x.name })),
            ...(nav.position ? [{ id: 'you', lngLat: nav.position, kind: 'position' as const }] : []),
          ]}
          follow={nav.position ? { at: nav.position, headingDeg: nav.headingDeg } : null}
          showUser={false}
          driving
          followUser
        />
        {limitKmh != null || speedKmh != null ? (
          <Press
            accessibilityRole="button"
            accessibilityHint="Reports the speed limit here as wrong"
            onPress={reportLimit}
            style={{ position: 'absolute', top: space[3], left: space[3], alignItems: 'center', gap: space[2] }}
          >
            {limitKmh != null ? <SpeedSign kmh={limitKmh} estimated={s?.speedLimitEstimated === true} /> : null}
            {speedKmh != null ? <Speed kmh={speedKmh} over={overLimit(limitKmh, speedKmh)} /> : null}
          </Press>
        ) : null}
        {ahead ? (
          <View style={{ position: 'absolute', top: space[3], right: space[3] }} accessibilityLiveRegion="polite">
            <AheadPlate label={ahead.label} distanceM={ahead.distanceM} />
          </View>
        ) : null}
        {reported || s?.lightWait ? (
          <View style={{ position: 'absolute', bottom: space[3], left: space[3], right: space[3] }} accessibilityLiveRegion="polite">
            <Notice tone="info">{reported ?? s!.lightWait!}</Notice>
          </View>
        ) : null}
      </View>
      {addingStop && canAddStop && !confirming ? (
        <AddStop nav={nav} onClose={() => setAddingStop(false)} style={[panel, sideBySide && { marginTop: 'auto' }]} />
      ) : confirming && !arrived ? (
        <View accessibilityLiveRegion="polite" style={[{ padding: space[4], gap: space[3], backgroundColor: t.surface }, panel, sideBySide && { marginTop: 'auto' }]}>
          <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>End this trip?</Text>
          <Text style={{ color: t.text2 }}>Directions stop, and the trip so far is kept.</Text>
          <View style={{ flexDirection: 'row', gap: space[3] }}>
            <Button label="Keep going" kind="secondary" onPress={() => setConfirming(false)} style={{ flex: 1 }} />
            <Button label="End trip" onPress={end} style={{ flex: 1 }} />
          </View>
        </View>
      ) : (
      <View style={[{ flexDirection: 'row', alignItems: 'center', padding: space[4], gap: space[3], backgroundColor: t.surface }, panel, sideBySide && { marginTop: 'auto' }]}>
        <View style={{ flex: 1 }}>
          {arrived ? (
            // Not "0 min, 0 m to go" (P84).
            <Text style={{ color: t.text, fontSize: 22, fontWeight: '700' }}>{nav.destinationName ? `At ${nav.destinationName}` : 'You’re there'}</Text>
          ) : (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space[2], flexWrap: 'wrap' }}>
                <Text style={{ color: t.text, fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{s ? formatDuration(s.remainingDurationS) : '–'}</Text>
                {s ? <Text style={{ color: t.text2, fontSize: 15, fontVariant: ['tabular-nums'] }}>{`Arrive ${formatClock(Date.now() + s.remainingDurationS * 1000)}`}</Text> : null}
              </View>
              <Text style={{ color: t.text2 }}>{s ? `${formatDistanceShort(s.remainingDistanceM)} to go` : ''}</Text>
            </>
          )}
          {/* Muted is kept trip to trip: say so, or a trip starts silent with nothing to say why. */}
          {nav.muted && !arrived ? <Text style={{ color: t.text2 }}>Voice directions are off</Text> : null}
          {nav.stops.length > 0 && !arrived ? <Text style={{ color: t.text2 }} numberOfLines={1}>{`Stopping at ${nav.stops.map((x) => x.name).join(', then ')}`}</Text> : null}
        </View>
        {canAddStop ? (
          <Press accessibilityRole="button" accessibilityLabel="Add a stop" onPress={() => setAddingStop(true)} style={({ hovered }) => ({ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: hovered ? t.surface3 : 'transparent' })}>
            <MapPinPlus size={24} color={t.text} />
          </Press>
        ) : null}
        <Press accessibilityRole="button" accessibilityLabel={nav.muted ? 'Unmute voice' : 'Mute voice'} onPress={() => nav.setMuted(!nav.muted)} style={({ hovered }) => ({ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: hovered ? t.surface3 : 'transparent' })}>
          {nav.muted ? <VolumeX size={24} color={t.text2} /> : <Volume2 size={24} color={t.text} />}
        </Press>
        <Button label={arrived ? 'Done' : 'End'} kind={arrived ? 'primary' : 'secondary'} icon={X} onPress={confirmEnd} compact />
      </View>
      )}
    </SafeAreaView>
  );
}
