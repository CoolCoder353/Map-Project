import { type PlannedRoute, PlannedRouteListSchema, PublicUserSchema, SavedPlaceListSchema, type UserSettings } from '@wayfinder/shared/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import * as Linking from 'expo-linking';
import { Car, ExternalLink, Footprints, LogOut, MessageSquarePlus, Navigation, RefreshCw, Trash2 } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, errorMessage } from '../../src/lib/api';
import { useAppConfig } from '../../src/lib/appConfig';
import { formatDistanceShort, formatDuration } from '../../src/lib/format';
import { setRouteToNavigate } from '../../src/lib/plannedStore';
import { getServerUrl } from '../../src/lib/server';
import { useSession } from '../../src/lib/session';
import { CONTENT_MAX_WIDTH } from '../../src/lib/layout';
import { space, useTheme } from '../../src/lib/theme';
import { contactsSearchEnabled, setContactsSearchEnabled } from '../../src/lib/contacts';
import { requestTrackingPermission, trackingPermission } from '../../src/tracking/background';
import { confirmBackgroundLocation } from '../../src/tracking/disclosure';
import { sqliteQueueStore } from '../../src/tracking/sqliteStore';
import { syncQueue } from '../../src/tracking/sync';
import { Body, Button, Card, Field, Heading, Notice, Segmented, Small, Stepper, Title } from '../../src/ui/kit';
import Constants from 'expo-constants';
import { useTopEdges } from '../../src/ui/NavigatingBanner';
import { appearance, type AppearanceChoice, setAppearance } from '../../src/lib/appearance';
import { navigation } from '../../src/nav/navigationService';

/** Which build this is, for testers to say ("0.6.1 (17)"). */
export const appVersion = () => {
  const v = Constants.expoConfig?.version ?? 'unknown';
  const code = Constants.expoConfig?.android?.versionCode;
  return code ? `${v} (${code})` : v;
};

export default function SettingsScreen() {
  const topEdges = useTopEdges();
  const t = useTheme();
  const { user, setUser, signOut } = useSession();
  const voiceMuted = useSyncExternalStore(navigation.subscribe, () => navigation.getSnapshot().muted);
  const limitChime = useSyncExternalStore(navigation.subscribe, () => navigation.getSnapshot().limitChime);
  const [look, setLook] = useState<AppearanceChoice>(appearance());
  const { config } = useAppConfig();
  const qc = useQueryClient();
  const [permission, setPermission] = useState<string>('');
  const [contactsOn, setContactsOn] = useState(false);
  const [queued, setQueued] = useState(0);
  const [server, setServer] = useState('');
  // A message, and whether the fix is in the phone's settings for this app.
  const [message, setMessageState] = useState<{ text: string; openSettings: boolean } | null>(null);
  const setMessage = (text: string | null, openSettings = false) => setMessageState(text ? { text, openSettings } : null);
  const [syncing, setSyncing] = useState(false);
  // Deleting the account asks for the email typed back, as the website does.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [typedEmail, setTypedEmail] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const planned = useQuery({ queryKey: ['planned-routes'], queryFn: () => api.request('api/planned-routes', { schema: PlannedRouteListSchema }) });
  const saved = useQuery({ queryKey: ['saved-places'], queryFn: () => api.request('api/saved-places', { schema: SavedPlaceListSchema }) });

  // Each check stands alone: one failing phone service shouldn't blank the others.
  const refreshStatus = async () => {
    await Promise.all([
      contactsSearchEnabled().then(setContactsOn, () => undefined),
      trackingPermission().then(setPermission, () => undefined),
      sqliteQueueStore.count().then(setQueued, () => undefined),
    ]);
  };
  useEffect(() => {
    void refreshStatus();
    void getServerUrl().then(setServer, () => undefined);
    // Back from the phone's settings (to allow location all the time, say): what it says now, and
    // no more advice to go there. Tracking still off is turned on with the switch, which asks again.
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      setMessageState((m) => (m?.openSettings ? null : m));
      void refreshStatus();
    });
    return () => sub.remove();
  }, []);
  // Routes sent from the website, places saved in Plan and points recorded since: on coming back
  // to this tab, not only when it first opened.
  const { refetch: refetchPlanned } = planned;
  const { refetch: refetchSaved } = saved;
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) {
        void refetchPlanned();
        void refetchSaved();
        void refreshStatus();
      }
      focusedBefore.current = true;
    }, [refetchPlanned, refetchSaved]),
  );

  const save = useMutation({
    mutationFn: (patch: Partial<UserSettings>) => api.request('api/me/settings', { method: 'PATCH', body: patch, schema: PublicUserSchema }),
    onSuccess: (u) => setUser(u),
    onError: (e) => setMessage(`Couldn’t save that setting. ${errorMessage(e)}`),
  });

  const toggleTracking = async (on: boolean) => {
    setMessage(null);
    if (on) {
      let p: Awaited<ReturnType<typeof requestTrackingPermission>>;
      try {
        // Play's prominent disclosure comes first; Android is only asked after "Continue".
        p = await requestTrackingPermission(() => confirmBackgroundLocation(config.appName));
      } catch {
        p = 'denied';
      }
      if (p === 'declined') return; // "Not now": the switch stays off, nothing to fix
      setPermission(p);
      if (p !== 'granted') {
        setMessage('Background tracking needs location access set to “Allow all the time”. Open app settings to change it.', true);
        return;
      }
    }
    save.mutate({ trackingEnabled: on });
  };

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    setMessage(null);
    try {
      const r = (await syncQueue()) as { error?: unknown; dropped?: number } | null;
      setMessage(
        r?.error
          ? errorMessage(r.error)
          : r?.dropped
            ? `${r.dropped} point${r.dropped === 1 ? '' : 's'} the server couldn’t accept were discarded.`
            : null,
      );
      void qc.invalidateQueries({ queryKey: ['trips'] });
    } catch (e) {
      setMessage(`Couldn’t upload. ${errorMessage(e)}`);
    } finally {
      await refreshStatus();
      setSyncing(false);
    }
  };

  const toggleContacts = async (on: boolean) => {
    setMessage(null);
    try {
      const now = await setContactsSearchEnabled(on);
      setContactsOn(now);
      if (on && !now) setMessage('Contacts permission was refused, so contact search stays off.', true);
    } catch (e) {
      setMessage(`Couldn’t change contact search. ${errorMessage(e)}`);
    }
  };

  const deleteAccount = async () => {
    if (!user || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.request('api/me', { method: 'DELETE', body: { confirm: typedEmail.trim() } });
    } catch (e) {
      setDeleteError(`Couldn’t delete your account. ${errorMessage(e)}`);
      setDeleting(false);
      return;
    }
    // The account is gone (restorable for 7 days): sign out here too, which stops tracking.
    await signOut().finally(() => router.replace('/sign-in'));
  };

  const removeSaved = async (id: string) => {
    if (removing) return;
    setRemoving(id);
    setMessage(null);
    try {
      await api.request(`api/saved-places/${id}`, { method: 'DELETE' });
      await saved.refetch();
    } catch (e) {
      setMessage(`Couldn’t remove that place. ${errorMessage(e)}`);
    } finally {
      setRemoving(null);
    }
  };

  const removePlanned = async (id: string) => {
    if (removing) return;
    setRemoving(id);
    setMessage(null);
    try {
      await api.request(`api/planned-routes/${id}`, { method: 'DELETE' });
      await planned.refetch();
    } catch (e) {
      setMessage(`Couldn’t remove that route. ${errorMessage(e)}`);
    } finally {
      setRemoving(null);
    }
  };

  const startPlanned = (p: PlannedRoute) => {
    // A route drawn on the website with too few points has nothing to follow.
    if (!p.route?.geometry || p.route.geometry.length < 2) return setMessage('That route can’t be followed. Plan it again on the website.');
    setRouteToNavigate(p.route, p.name);
    router.push('/navigate');
  };

  if (!user) return null;
  return (
    <SafeAreaView edges={topEdges} style={{ flex: 1, backgroundColor: t.surface }}>
      <ScrollView contentContainerStyle={{ padding: space[4], gap: space[3], width: '100%', maxWidth: CONTENT_MAX_WIDTH, alignSelf: 'center' }}>
        <Title>Settings</Title>
        {/* Sign out with the account it signs out of, quieter than the actions below (P56). */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
          <Small style={{ flex: 1 }}>{user.email} · {config.appName} at {server}</Small>
          <Button label="Sign out" kind="ghost" icon={LogOut} compact onPress={() => void signOut().finally(() => router.replace('/sign-in'))} />
        </View>

        <Heading>Location history</Heading>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Background tracking</Text>
            <Small>Records where you go, even when you’re not navigating. Shows a notification while on.</Small>
          </View>
          <Switch
            accessibilityLabel="Background tracking"
            value={user.settings.trackingEnabled}
            disabled={save.isPending}
            onValueChange={(v) => void toggleTracking(v)}
            trackColor={{ true: t.accent, false: t.borderStrong }}
          />
        </View>
        {permission && permission !== 'granted' && user.settings.trackingEnabled ? (
          <Notice tone="warning">Location access isn’t “Allow all the time”, so nothing is being recorded.</Notice>
        ) : null}
        {message ? <Notice tone="warning">{message.text}</Notice> : null}
        {message?.openSettings ? (
          <Button label="Open app settings" kind="secondary" compact onPress={() => void Linking.openSettings().catch(() => undefined)} style={{ alignSelf: 'flex-start' }} />
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <Small style={{ flex: 1 }}>{queued ? `${queued} location points waiting to upload` : 'Everything is uploaded'}</Small>
          <Button
            label="Sync now"
            kind="secondary"
            compact
            icon={RefreshCw}
            busy={syncing}
            onPress={() => void syncNow()}
          />
        </View>

        <Heading>Search</Heading>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Search my contacts</Text>
            <Small>Type a contact’s name to use their saved address. Contacts stay on your phone; only the address you pick is looked up.</Small>
          </View>
          <Switch
            accessibilityLabel="Search my contacts"
            value={contactsOn}
            onValueChange={(on) => void toggleContacts(on)}
            trackColor={{ true: t.accent, false: t.borderStrong }}
          />
        </View>

        <Heading>Route defaults</Heading>
        <Segmented
          label="Default travel mode"
          value={user.settings.defaultMode}
          onChange={(m) => save.mutate({ defaultMode: m })}
          options={[{ value: 'car', label: 'Drive', icon: Car }, { value: 'foot', label: 'Walk', icon: Footprints }]}
        />
        {/* Short enough for one line between the buttons (P57); what it means is said under it. */}
        {/* Off while saving: each step counts from the saved value, so quick taps would be lost. */}
        <Stepper
          label={`Up to ${user.settings.exploreBudgetMin} min extra`}
          disabled={save.isPending}
          onMinus={() => save.mutate({ exploreBudgetMin: Math.max(5, user.settings.exploreBudgetMin - 5) })}
          onPlus={() => save.mutate({ exploreBudgetMin: Math.min(60, user.settings.exploreBudgetMin + 5) })}
        />
        <Small>How much longer than the fastest way an explore route may take.</Small>

        <Heading>Directions</Heading>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Voice directions</Text>
            <Small>Speaks each turn. Also on the mute button while driving, on the phone and the car.</Small>
          </View>
          <Switch accessibilityLabel="Voice directions" value={!voiceMuted} onValueChange={(on) => navigation.setMuted(!on)} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }}>Chime when over the limit</Text>
            <Small>A short sound as you go over the limit while following directions, on the phone and in the car. Quiet while the voice is muted.</Small>
          </View>
          <Switch accessibilityLabel="Chime when over the limit" value={limitChime} onValueChange={(on) => navigation.setLimitChime(on)} />
        </View>
        <Segmented<AppearanceChoice>
          label="Map and app colours"
          value={look}
          onChange={(c) => {
            setLook(c);
            void setAppearance(c);
          }}
          options={[{ value: 'auto', label: 'Automatic' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]}
        />

        <Heading>Saved places</Heading>
        <Small>Type a saved place’s name, like “Home”, in any search to find it first. Save one from Plan once you’ve chosen a destination.</Small>
        {saved.error ? <Notice tone="error">{errorMessage(saved.error)}</Notice> : null}
        {saved.data?.items.length === 0 ? <Body muted>No saved places yet.</Body> : null}
        {saved.data?.items.map((p) => (
          <Card key={p.id}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text, fontWeight: '700' }}>{p.name}</Text>
                {p.description ? <Small>{p.description}</Small> : null}
              </View>
              <Button label="Remove" kind="ghost" icon={Trash2} compact busy={removing === p.id} disabled={!!removing} onPress={() => void removeSaved(p.id)} />
            </View>
          </Card>
        ))}

        <Heading>Planned routes</Heading>
        <Small>Routes sent from the website.</Small>
        {planned.error ? <Notice tone="error">{errorMessage(planned.error)}</Notice> : null}
        {planned.data?.items.length === 0 ? <Body muted>Nothing planned yet.</Body> : null}
        {planned.data?.items.map((p) => (
          <Card key={p.id}>
            <Text style={{ color: t.text, fontWeight: '700' }}>{p.name}</Text>
            <Small>{formatDistanceShort(p.route.distanceM)} · {formatDuration(p.route.durationS)}</Small>
            <View style={{ flexDirection: 'row', gap: space[2], marginTop: space[2] }}>
              <Button label="Start" icon={Navigation} compact onPress={() => startPlanned(p)} />
              <Button label="Remove" kind="ghost" icon={Trash2} compact busy={removing === p.id} disabled={!!removing} onPress={() => void removePlanned(p.id)} />
            </View>
          </Card>
        ))}

        {config.feedbackEnabled ? (
          <>
            <Heading>Feedback</Heading>
            <Small>Found a bug or have an idea? Tell the people who run {config.appName}.</Small>
            <Button label="Send feedback" kind="secondary" icon={MessageSquarePlus} onPress={() => router.push('/feedback')} style={{ alignSelf: 'flex-start' }} />
          </>
        ) : null}


        <Heading>Your data</Heading>
        <Small>Download a copy of your data from Settings on the website.</Small>
        <Button
          label="Open the website"
          kind="secondary"
          icon={ExternalLink}
          disabled={!server}
          onPress={() => void Linking.openURL(`${server.replace(/\/+$/, '')}/settings`).catch(() => setMessage('Couldn’t open the website. Is a browser installed?'))}
          style={{ alignSelf: 'flex-start' }}
        />
        <Button
          label="Privacy policy"
          kind="secondary"
          icon={ExternalLink}
          disabled={!server}
          onPress={() => void Linking.openURL(`${server.replace(/\/+$/, '')}/privacy`).catch(() => setMessage('Couldn’t open the privacy policy. Is a browser installed?'))}
          style={{ alignSelf: 'flex-start' }}
        />
        {confirmingDelete ? (
          <Card>
            <Text style={{ color: t.text, fontWeight: '700' }}>Delete your account?</Text>
            <Small>
              You’ll be signed out. Your trips, coverage and planned routes can be restored for 7 days, then they’re removed permanently.
            </Small>
            <Field
              label="Type your email to confirm"
              value={typedEmail}
              onChangeText={setTypedEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder={user.email}
              error={deleteError}
            />
            <View style={{ flexDirection: 'row', gap: space[2], marginTop: space[2] }}>
              <Button label="Cancel" kind="ghost" compact disabled={deleting} onPress={() => { setConfirmingDelete(false); setTypedEmail(''); setDeleteError(null); }} />
              <Button
                label="Delete my account"
                kind="danger"
                icon={Trash2}
                compact
                busy={deleting}
                disabled={typedEmail.trim().toLowerCase() !== user.email.toLowerCase()}
                onPress={() => void deleteAccount()}
              />
            </View>
          </Card>
        ) : (
          <Button label="Delete account" kind="danger" icon={Trash2} onPress={() => setConfirmingDelete(true)} style={{ alignSelf: 'flex-start' }} />
        )}
        <Small>{`${config.appName} ${appVersion()}`}</Small>
      </ScrollView>
    </SafeAreaView>
  );
}
