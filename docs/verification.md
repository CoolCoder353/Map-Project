# Verification record

What has been checked, how to repeat it, and what is still open. Update this when the checks change.

## Automated

| Check | Command | Status |
|---|---|---|
| Lint | `pnpm lint` | clean |
| Types (7 packages) | `pnpm typecheck` | clean |
| Whole gate | `pnpm check` | passing, 2026-10-08 |
| Unit tests | `pnpm test:unit` | passing, 149 tests: geo/H3/novelty/segmentation, schemas, copy in every voice, nav engine, OSM tag mapping, boundaries, opening hours, GraphHopper client, metrics, API and worker config, job registration, refresh steps, mobile upload queue and API client (timeouts, server addresses, answers checked against the schemas), the Android manifest's permissions |
| Web component tests | `pnpm test:web` | passing, 164 tests: every planner panel, sign-in/register/reset, route guards, account menu, feedback, every admin page, the map layer against a fake MapLibre |
| Integration tests, PGlite | `pnpm test:integration` | passing, 125 (+4 skipped unless `GRAPHHOPPER_LIVE_URL` is set): services, every API area, the admin CLI, the job queue, data export, worker jobs and the refresh pipeline |
| Integration tests, real Postgres 17 | `TEST_DATABASE_URL=… pnpm test:coverage` | passing, 413 (+4 skipped) across all Vitest projects, against `postgres:17-bookworm`, 2026-09-27 |
| Vitest coverage | `pnpm test:coverage` | 96.6% lines, 94.2% statements, 92.4% functions, 86.0% branches; floors 95 / 92 / 90 / 84 |
| Android tests | `pnpm test:mobile` | passing, 126 tests: every screen (the native map faked), navigation, background tracking and the upload queue, contacts, session, the map component, and each failure below that the phone can throw at them |
| Android coverage | `pnpm test:mobile:coverage` | 93.9% lines, 90.1% statements, 79.5% functions, 87.8% branches; floors 92 / 88 / 77 / 85 |
| Android app on the emulator | [development.md](development.md#emulator), APK built for the local stack | 2026-09-27: launches; register, sign-in errors, a server address without `https://`, planning (directions, explore, loops), contact search, navigation without a GPS fix, opening offline and Try again, Coverage against an older server. 2026-09-28: background tracking recording with the app open, and driving a real route (27 Whitby Place, Thornlands to Goodlife Ormiston, on the local Australia graph) to arrival with background tracking on: fastest and explore routes, speed limits, points from both reaching the server |
| Web end-to-end | `pnpm test:e2e` | passing, 15 specs |
| Flakiness | web and Android suites together, 8 rounds | 16/16 clean runs, 2026-09-27 |
| Android JS bundle | `pnpm --filter @wayfinder/mobile exec expo export --platform android` | builds (Hermes bytecode) |
| Web production build | `pnpm --filter @wayfinder/web build` | builds; smoke-tested under `vite preview` |
| Design detector | `impeccable detect --json src` (in `apps/web`) | no findings |
| Docker images | `cd infra && docker compose build` | api, worker, web, graphhopper all build |
| Deployment smoke test | `pnpm verify:stack` | 19/19 against the live server (then `maps.paulsjones.com`, Queensland), 2026-09-23; not yet run at `maps.coolcodertech.com` |
| App against server | `pnpm verify:mobile` | 15/15 against the live server (then `maps.paulsjones.com`), 2026-09-23; not yet run at `maps.coolcodertech.com`: every endpoint the Android app calls, validated against the app's schemas |
| APK points at the right server | `infra/scripts/build-apk.sh` | checked on every build: the address is read back out of the finished APK |
| Explore performance | `pnpm bench:explore 50000 20` | explore p95 1.05 s, round trip p95 0.19 s (targets 2 s / 3 s) |

### What the end-to-end specs cover

- Sign in; plan a trip; fastest route plus explore routes with extra-time and new-kilometre comparisons; select an explore route; send it to the phone; see it under planned routes.
- Coverage stats; trip replay; delete a trip.
- Round trips and Discover return results.
- Admin: create an invite → register with it → promote to `dev` → `dev` sees the dashboard but has no mutation controls and the API rejects mutations → admin deletes and restores a trip → every step appears in the audit log.
- Changing the app name and voice in the dashboard reaches the sign-in page and the browser title.
- A plain user cannot reach the dashboard.
- Settings → Back returns to the same planned trip.
- Admin switches feedback on → a user sends a bug report with the auto-captured screenshot and map view → admin sees it, sets Planned, adds a note → views and changes are in the audit log → switched off, the menu item is gone for new sessions.
- Search suggestions show type, suburb, state, postcode, distance and opening hours.
- Coverage shows roads travelled, with kilometres of road in the stats.
- The start field fills itself with "Your location" when the browser already allows it, and stays empty when it doesn't.
- A wrong password is refused; a deep link (`/coverage`) survives signing in.
- Settings persist across a reload; Download my data returns the account and travelled roads; signing out ends the session.
- An admin's reset link sets a new password once; the old password stops working.
- Deleting your account signs you out and blocks sign-in; an admin restores it, and the next sign-in starts at Directions.
- Every dashboard page loads its data with no failed API call or script error, and the side menu reaches each one.

### Notable bugs these checks caught

- The map was created in a ref callback, so React StrictMode's remount left no map (web).
- MapLibre's worker path breaks under Vite (dev and production need different fixes); without the fix no route, marker or coverage layer renders.
- Passing `padding` to `easeTo` leaves it set on the map, which silently made every later `fitBounds` a no-op.
- 60 fps replay updates starved React Router's transitions: deleting a trip mid-replay changed the URL without re-rendering.
- A rejected refresh token rolled back its own family revocation (a stolen-token path).
- Coverage cells were sent to the map without their `recent` flag, so "first reached this week" never showed.
- The worker container could not write to the data volume (ownership), which failed the first OSM refresh.
- Vector tiles were labelled gzip after pmtiles had already decompressed them, so browsers could not decode any real tile (found by `verify:stack`).
- Routes and the coverage fog were drawn over place labels; in dark mode the fog made unexplored place names unreadable (found in live screenshots).
- On the real data, search listed shops twice (point + building), let "Erin Street" beat "Main Street", missed "St" for Street, and took 3–6 s (the planner scanned all 6.1M rows nearest-first). All fixed; 80–140 ms now.
- Named places carrying a street address were imported as plain addresses, losing their names: 22% of named places in Queensland. Found by a user report, measured against the extract.
- Explore aimed detours at cul-de-sacs, so routes asked for U-turns; and it sent cars down tracks and service roads.
- An APK was built against the README's example address, `maps.example.com`, so nothing in it could reach the server. The build now refuses example addresses and checks the finished file.
- A trip that grew across uploads was only ever snapped to roads once, so everything after the first upload counted for nothing; and re-snapping it then reset its count of new roads.
- One GPS fix the server rejected jammed the phone's upload queue for good: the same batch was retried forever.
- Trips, admin pages and icons still counted hexagons after coverage moved to roads.
- CI only ran on pushes to `main`; the branch is `master`, so it never ran on a push.
- A loop whose turning point had no mapped street within 3 km was dropped, so round trips vanished in sparsely mapped areas (caught by the E2E suite).
- Signing in from a deep link always landed on Directions: the sign-in route's guard redirected before the page could (found by the web component tests).
- Fixing that exposed a leak: after someone signed out on a planned trip, the next person to sign in on that browser landed on it, places and all. Signing out now forgets the page.
- The Invites page's count box snapped back to 1 when cleared, so typing "2" gave "12".
- Download my data left out the roads travelled, the main coverage data, while including the internal hexagon index.
- The explore benchmark could never finish (a 40 km disc cannot hold 50k res-9 cells), and 21 integration tests were also running in the unit project.
- Explore detours still U-turned at their via points after the cul-de-sac fix (a user report, 2026-09-27). Via points sit on road nodes, where GraphHopper's `pass_through` has no effect, so the route dipped into the side street and turned round. Measured on the live GraphHopper around Cleveland: 19 of 25 street-snapped vias gave a U-turn at the via; moving the via to the road the route turned off left 21 of 25 with no U-turn, and driving routes with any U-turn are no longer offered.
- Android contacts with several addresses offered only the first, and the feedback message box drew black text on the dark panel (a caller's `style` replaced the field's own, colour included). Both user reports, 2026-09-27.
- Android closed a few seconds into a trip (a user report, 2026-09-28; found on the emulator). With background tracking on, `expo-task-manager` hands each batch of locations to a persisted JobScheduler job, which Android refuses to apps without `RECEIVE_BOOT_COMPLETED`; the app lists its permissions, so it never had it, and the refusal went uncaught on the main thread. It took moving to set it off, so it showed up as starting a trip.
- The Android app died on launch: `expo-contacts` was from an older Expo SDK (found on the emulator). Its SDK 57 main entry also throws for the functions the app used, so a bare version bump would have left contact search silently empty.
- Android, found reading every screen after crash reports (each now has a test):
  - A round trip that finished after switching to Directions crashed Plan (`routes[0].id` of an empty list); clearing a place left its routes up, with Start still going there.
  - Starting a route with fewer than two points (a planned route, or from and to the same place) threw inside navigation with nothing to catch it, and the app had no error boundary, so any render error closed it.
  - Leaving navigation while the phone was still asking for location left GPS running; location switched off failed silently; a failed reroute was never retried, although the screen said it would be.
  - Fitting the map to a long route spread every point into `Math.min`, which overflows the stack past about 100k points.
  - Typing over a chosen place swallowed the first key; "Your location" failures were unhandled, and their message sat in a list the permission prompt closes.
  - A server address typed without `https://` (or with a keyboard's stray space) failed with "No server address set"; a server that never answered spun forever; a login page or the wrong site gave "JSON Parse error".
  - Opening the app offline signed people out; the next account on a phone saw the last one's trips and planned routes until they refetched.
  - A place category the app didn't know crashed Discover; Trips said "no trips yet" when it couldn't load them; Settings' Sync, Remove, and switches failed silently.
  - Against a server from before coverage-by-roads, Coverage crashed on the missing numbers (found on the emulator). APKs and the server update separately, so the answers screens depend on are now checked against the shared schemas, and a mismatch says the app or server needs updating.
- Read through again on 2026-10-28 (each now has a test). Server: a trip, saved place, planned route or admin user id that wasn't an id (or was 36 dashes, which the old check let through) answered 500 and logged an error event, as did a trips `cursor` or audit `before` that wasn't one; they're 404 and 400 now. Android: tracking switched on while waiting for "Allow all the time" didn't start after it was granted in the phone's settings, and Settings kept warning, until the app restarted; Trips and planned routes from the website stayed as they were until the app restarted or the list was pulled down; Discover kept showing places found for filters since changed, and ignored the default travel mode; mute reset at every trip.
- Read through again on 2026-11-03 (each now has a test that fails without the fix). A GPS jump was always blamed on the new fix, so a stale first fix (Android's last known location, kilometres away) threw away every fix after it for minutes, and after a flight every fix was thrown away for hours, until the jump looked like driving speed; three fixes that agree with each other now count as where the device really is, and a lone stray at the start is dropped. Two browser tabs renewing a session at the same moment (both share the cookie), or a phone that lost the answer to a renewal, looked like a stolen token and signed the person out everywhere; a token rotated in the last 15 s may renew once more while its sign-in is still live. The website signed people out whenever renewing a session failed at all, a server restarting (502) or a rate limit (429) included; only a 401 or 403 ends it now. The admin user search treated `%` and `_` as wildcards, so searching `%` listed everyone.
- Android navigation never zoomed in when a trip started (a user report, 2026-09-27). Following your position only re-centres the map at the zoom it already has, and the map opened on the whole of Australia, so the trip was followed from the country overview; the screen's fit-to-the-whole-route never ran at start (the map wasn't loaded yet) but zoomed back out on every reroute. The map now sets a street-level zoom while following, opens at the route's start before the first fix, and navigation no longer fits the whole route.

## Live stack (Docker, real data)

Bring it up with the local override so the API and routing engine are reachable from the host:

```bash
cd infra && docker compose -f docker-compose.yml -f docker-compose.expose.yml up -d
```

Then:

```bash
API_URL=http://localhost:3000 ADMIN_EMAIL=… ADMIN_PASSWORD=… pnpm verify:stack
GRAPHHOPPER_LIVE_URL=http://localhost:8989 pnpm test:integration   # adds real-graph routing tests
DATABASE_URL=postgres://wayfinder:…@localhost:5432/wayfinder GRAPHHOPPER_URL=http://localhost:8989 pnpm bench:explore 50000 20
```

Results are recorded in [live-stack-results.md](live-stack-results.md).

## Android Auto (Desktop Head Unit)

To run these, use the device harness on a phone: the first run's steps are in
[todo.md](todo.md#first-run-of-the-device-harness-on-a-phone-start-here-for-any-android-auto-check).

**First run on a phone, 2026-11-09:** Nothing Phone A059 (Android 16), app 0.6.1 (versionCode 17),
DHU 2.0, over wireless debugging (USB kept dropping). Seen working: the car's Home, Search (parked,
and voice-only with driving restrictions on), route preview with explore options, Go, the driving
screen with turn card, ETA and speed sign, rerouting after a jump, Discover nearby, Planned routes
(empty), ending a trip from the car, and a trip started on the phone appearing on the car. Seen
failing, among 100 car and 100 phone findings: route preview empty when there are no explore
options, duplicate heads-up turn cards, and a reroute that keeps an explore trip's detour points.
Everything found is in [device-test-2026-11-09.md](device-test-2026-11-09.md). Spoken directions,
the zoom buttons and lists below the fold weren't checked (see that file), so the boxes below are
still unticked.

**Fixes from that run, 2026-11-10:** most findings are fixed in code with tests (`pnpm check`
passed); the report's "Fixed on 10 November" section lists them and why the rest aren't. Not yet
seen on the phone or head unit: the next run should check by eye a trip with no explore options
starting from the car's preview, no heads-up card over the car's directions, End taking two taps,
and the harness's car taps landing where aimed. The harness no longer fakes a phone's own GPS.

**Second run, 2026-11-10 (0.7.0, versionCode 18):** seen working on the phone and head unit: a trip
surviving leaving the Navigate screen, the in-app End confirmation, the ended-trip summary and
Resume, the car's route preview with a named alternative, car search and Discover (drive-time
bands, numbered pins), the rotary reaching rows below the fold, Coverage's key and road dates,
and the appearance control. Not checked: a moving drive (the harness's drive moved nothing on the
real phone), spoken directions. New findings are in the report's "Second run" section.

**The rest, also 2026-11-10:** the findings left that day are fixed in code with tests too, but
lane guidance (C90) and the few the report's "Still not fixed" lists. Not seen on a device: check by
eye that a trip survives leaving the Navigate screen, the phone's driving map turns with you and
marks where you are, the car's speed box sits clear of the route at the left, and `car scroll`
reaches rows below the fold.

Deployed to maps.coolcodertech.com and shipped as 0.7.0 (versionCode 18) to internal testing on
2026-11-10. `/api/health` up; `verify:stack` and `verify:mobile` not run.

Shipped as 0.7.3 (versionCode 21) to internal testing on 2026-11-14, with the server deployed
first (`faded99`): the locked-phone and start-while-driving fixes and the phone-to-car scan's
([android-auto-locked-phone.md](android-auto-locked-phone.md), "Since 0.7.2"). Nothing of 0.7.3
has been seen on a phone or in a car: the build was not opened on the emulator either.

Shipped as 0.7.2 (versionCode 20) to internal testing on 2026-11-13, with the server deployed
first (`3fff424`): lane arrows under the next turn on Navigate. Nothing of 0.7.2 has been seen on a
device yet.

Shipped as 0.7.1 (versionCode 19, `9b074d7`) to internal testing on 2026-11-10: the second run's
and the usability pass's fixes. The server was not deployed with it, so its parts of those fixes
(brand and suburb search, gyms, short navigated trips, trips named by their destination, migration
012) wait for the next deploy; until then the app's `destinationName` on track uploads is ignored
by the server, not refused. Nothing of 0.7.1 has been seen on a device yet.

Before that run nothing below had been tried on a head unit; the automated tests pass
(`pnpm test:android`, `pnpm test:mobile`, `carModule.test.ts`). Run it against a release APK on a real phone (build-android.md, "Trying it in a
car"), tick each item as it passes, and record the date. Fix anything that fails, with a test.

`pnpm test:android:device` checks the part of this that needs no head unit: the release APK installs on the
local emulator, Android resolves the car app service and the geo: navigate filter, and the app runs 5 s
after opening (last run 2026-10-27, passed). It can't draw Home, because the emulator image has no
Android Auto app for the head unit to talk to, so none of the boxes below are ticked by it.

Known gaps against Google's car app quality guidelines (navigation requests from other apps and
Assistant, navigation notifications, a test-drive mode) are written up, with the phone app's core
and adaptive quality gaps, in
[quality-gaps.md](quality-gaps.md); they are not on this checklist until they are built.

- [ ] Wayfinder is listed in Android Auto; opening it with the phone app force-stopped shows Home within 5 s
- [ ] Signed out on the phone: the car asks to sign in; after signing in, Try again shows Home
- [ ] Search (parked) finds a place; its preview shows Fastest and Explore rows, the chosen one blue on the map
- [ ] The route-preview rows for explore routes show their "(N min longer)" text
- [ ] Discover nearby lists places with "% unexplored area"; Planned routes lists driving routes only
- [ ] The car map draws through the virtual display: the style loads, and the map follows each screen (places, routes, directions)
- [ ] Go: directions with icon, distance and arrival; "then" hint on close turns; map follows heading-up
- [ ] Wrong turn: "Off route", then "Finding a new route…", then new directions and route line
- [ ] Wrong turn with no signal and the phone locked: "Finding a new route…" gives way within about 20 s to "Couldn’t get a new route…", and a new route comes once there is signal again
- [ ] Back on the driving screen goes to Home with "Back to directions" first, which returns to the directions; the trip keeps going meanwhile
- [ ] The cluster behind the wheel shows the step after the current one with its distance (even when it is far off), and the Test drive row on Home starts a pretend trip that shows the same
- [ ] Phone locked and the phone app closed, open Wayfinder from the car: Planned routes and Go work (the car's own location is used), and directions follow the car, not "Still finding where you are"
- [ ] Roundabout icons turn clockwise (both kinds of roundabout)
- [ ] Music dips for each spoken direction and comes back after; the speaker button silences them and shows struck through until tapped again
- [ ] Test drive with the phone locked, and with the phone on its home screen: the car moves along the route
- [ ] Phone locked for the whole drive: directions keep coming, and the trip uploads every minute rather than all at the end
- [ ] Android 16 phone, trip started on the phone or the car, then the phone locked: the car's directions and map keep moving straight away, not only once it is unlocked (feedback 2026-11-01 on 0.5.4; fixed in 0.5.5)
- [ ] Trip started on the phone appears in the car; trip started in the car shows the phone banner, with its padding clear of the status bar and gesture bar
- [ ] End in the car, End on the phone, and the car's own "End navigation" each end the trip everywhere
- [ ] Night mode switches the map to the dark style; OSM attribution visible
- [ ] Cold start from the car: force-stop the phone app, open Wayfinder from the car, and Home appears without opening the phone
- [ ] Cold start from the car with the phone app never opened since the phone started and the phone locked, then start a trip: directions keep coming (phone GPS with location allowed all the time, else the car's position); the "Navigating to …" notification appears once the app is next on screen, as Android and expo-location refuse the service before that (docs/android-auto-locked-phone.md) (Android 12+ limits on starting foreground services from the background; Android 14's "while using the app" location rules)
- [ ] Swipe the app away mid-trip, then open it again: no "Navigating" notification left over, and GPS isn't left running
- [ ] "Navigate to Mt Coot-tha Lookout" by voice (Assistant) opens its route preview, with the phone app closed and with it open; `adb shell am start -a androidx.car.app.action.NAVIGATE -d "geo:-27.47,153.03"` (or the DHU's equivalent) does the same for a point
- [ ] A navigate request while signed out on the phone asks to sign in, and Try again continues to the place
- [ ] During a trip, the car's notification area shows the next instruction, with a heads-up only when it changes; tapping it returns to the directions, also from Search or Planned routes (Home under them, nothing piled up); it is gone when the trip ends
- [ ] DHU "auto drive" (`adb shell dumpsys activity service androidx.car.app.samples.navigation.car.NavigationCarAppService AUTO_DRIVE`, with our service name) starts a test drive with no route chosen and with one running; it arrives, ends cleanly, and the trip does not appear in the web app's trips or coverage
- [ ] Start a trip with no signal at all: the car map is blank at first, then draws once there is signal (the style is tried again)
- [ ] Every car message that sends the driver to the phone (signed out, phone not answering, update needed, location off) says "When it’s safe" (VI-1)
- [ ] Choosing places, routes or a list row jumps the car map straight to them with no glide; only the map following the car moves smoothly (SA-1)
- [ ] "Navigate to …" by voice works from a Play install, where Android Auto finds Wayfinder through `NavigateActivity`'s filter (NF-6, VC-1); `adb shell am start -a androidx.car.app.action.NAVIGATE -d "geo:0,0?q=Mt+Coot-tha"` on the phone alone just opens Wayfinder
- [ ] Another navigation app starts directions while Wayfinder's trip runs: Wayfinder's voice, notification and cluster info stop (NF-5)
- [ ] Launch to Home in under 10 s and content (search, Discover, route preview) in under 10 s; every button answers within 2 s (DR-1 to DR-3)
- [ ] Maneuver icons and the map's route colours are legible in day and night on the DHU (VD-1)
- [ ] Start a trip on the phone, then connect the car: the driving screen's map draws (it was black until End; 2026-10-06 report)
- [ ] Driving: the map moves at an even speed with no lurch at each fix, and the position marker stays put while the map glides under it; the speed-limit sign and the speed show bottom left of the map, the speed red when over the limit
- [ ] Driving: + and − zoom the followed map; dragging (pan mode, or touch) stops it following and shows Re-centre, which brings it back
- [ ] Off route and rerouted: the road driven before the reroute stays on the map, in purple
- [ ] Roundabout icons show the exit taken (left, straight on, right) for a few real roundabouts
- [ ] Report on the driving screen: a toast, and the report under Admin → Feedback with what the car showed, the place and a picture of the map with the marker and speed in the right places
- [ ] Before the first fix the driving screen says "Finding where you are…", not a spinner
- [ ] Arriving: "You have arrived" said once; the trip ends by itself about 15 s later, on the car and the phone
- [ ] Drive into a dead end mid-trip: "Route updated. Turn around when you can" once, and no new route every few seconds while you find somewhere to turn
- [ ] Home's rows each show their icon (directions arrow, search, route, compass, car), clear in day and night (VD-1)
- [ ] A message pushed over another screen ("Wayfinder couldn’t read that destination", "Nothing found for …") has Back in its header, on a touch-only head unit too
- [ ] Discover nearby, Planned routes and a route preview that couldn't load (phone offline, or location off) say why with Try again, which loads them once that is fixed
- [ ] Search (parked): typing searches once you pause, not on every letter; the last results stay up while the next load; emptying the box clears the list and its pins
- [ ] Arriving shows the destination flag beside "You’ve arrived"
- [ ] Plan with the phone locked in a pocket and no recent fix on it: the preview comes from the car's position within a few seconds, not "isn’t answering"
- [ ] Search results, Discover and Planned routes: each row's numbered badge matches a numbered marker on the map, the same blue, readable day and night
- [ ] Route preview and driving: the route ends at a red destination pin, and the chosen route has a white edge; Home shows a dot where you are
- [ ] The turn card on the driving screen is Wayfinder blue (darker at night), with its white text clear; if the head unit shows its own colour instead, note it

## Phone app: window sizes, keyboard and mouse

Not run yet: needs an APK built with the orientation change (see quality-gaps.md, gap 4) on
emulators. Jest covers the layouts at phone, 600 dp and 1000 dp with the window faked; these check
what Jest can't (the real window, the real map, a real keyboard and mouse). Android Studio
emulators are enough.

- [ ] Phone (portrait, about 393 dp wide): the app stays upright when the phone is turned, on every screen
- [ ] Foldable 841 x 701 dp, 8" tablet 1024 x 640 dp, 10.5" tablet 1280 x 800 dp, 13" Chromebook 1600 x 900 dp: fills the window with no letterboxing; sign in and register keep a narrow centred form
- [ ] The same four sizes in landscape and portrait: Plan, Discover and Coverage show the map beside the details; Trip replay and Navigate do too, with the turn banner and the time left in the left panel
- [ ] Rotate, fold and unfold, and drag the window between sizes in multi-window, with a trip running on Navigate: the trip keeps going, the map keeps following, nothing resets
- [ ] The same with text typed in Plan's search fields, the feedback message, and the sign-in form; scroll positions on Settings and Trips stay
- [ ] Resize a window down below 600 dp (phone-sized multi-window): the app locks upright again, and large again lifts the lock
- [ ] Touch targets: every button, segment, chip, search clear button and the mute button is easy to hit; layout inspector shows none under 48 dp
- [ ] Keyboard: Tab moves through every control in a sensible order with a visible outline; Enter or Space presses the focused control; Enter submits sign in and register
- [ ] Esc in a search box closes the suggestions, then clears the box (a Chromebook's Esc may act as Back, so check what it does there)
- [ ] Feedback on a tablet or Chromebook: Enter sends once there is a message; on a phone Enter starts a new line
- [ ] Mouse: buttons, list rows, chips and cards shade under the pointer; scroll wheel scrolls lists; the map zooms with Ctrl plus the scroll wheel and with pinch on a touchscreen
- [ ] A password manager offers to save and generate on the register form, and fills sign in

## Phone app: 2026-10-28 additions

Checked by Jest with the map and the phone's services faked; these need a phone or emulator.

- [ ] Navigate, driving: the map glides on evenly from fix to fix with no stop-start, and your dot stays still in the middle of it until the map is dragged
- [ ] Navigate, driving: "Arrive 3:42 pm" matches the phone's clock and moves as the time left does; a turn within 150 m after the next shows "Then …" under the turn banner; your speed shows under the limit sign, red once 3 km/h or more over, and not at all on foot
- [ ] Mute on a trip, end it and start another, then force-stop the app and start one more: still muted each time, and the car's speaker button agrees
- [ ] Settings, tracking on with location "while using" only: Open app settings, allow all the time, come back: the warning is gone and the recording notification appears without restarting the app
- [ ] Plan: the swap button between the two fields swaps them and plans the other way; saved places show as one-tap buttons (Home and Work first) until a destination is chosen; a search with no matches says so
- [ ] Discover opens from your location in your usual way of travelling; changing a filter after a search searches again once the taps stop
- [ ] A trip shows how long it took and its average speed; switching Drive/Walk saves, and coverage catches up once the worker has run; Trips shows a trip just recorded on coming back to the tab

## Google Play permission checks (phone)

- [ ] Settings, Background tracking on, with location never granted: the "Use your location in the background?" disclosure shows first; "Not now" leaves the switch off with no Android prompt; "Continue" leads to Android's location prompt, then "Allow all the time"
- [ ] With "Allow all the time" already granted, turning tracking on asks nothing
- [ ] Android 13+, notifications never allowed: turning tracking on (after location) and starting a trip on the phone each ask to allow notifications; a trip started from the car does not ask on the phone
- [x] Record the disclosure, the system prompts and the recording notification for the Play background location declaration video (2026-10-04, emulator, app 0.4.0: `store/play/background-location.mp4`). On that run, with location and notifications never granted: the disclosure came first, Continue led to Android's prompt and then its location page, "Allow all the time" stuck, notifications were asked for next, and the notification showed with the app in the background. Its small icon is a plain circle, not the Wayfinder arrow

## Open / manual

- **The driving map gliding evenly from fix to fix (2026-12-12; app only, 0.8.1 on internal testing).**
  Checked by tests (`map-canvas.native.test.tsx`, `FollowPaceTest`, `SceneLayoutTest`), and the
  0.8.1 build opens on the emulator to the live server's sign-in. Not yet seen on a drive. To check:
  on Navigate and on the car's driving screen, the map moves on at an even speed with no stop-start
  at each fix, the phone's dot stays still in the middle of the map until it is dragged (then it is
  on the map again, and Re-centre brings it back to the middle), and zooming in the car still works.

- **Directions through tunnels (2026-12-08; deployed 2026-12-08, app 0.8.0 on internal testing).**
  Checked by tests, and on the live server, read-only: routes through Clem7 and AirportlinkM7 carry
  tunnel stretches of 4.8 km and 2.8 km. Not yet seen on a drive. To check on a drive through Clem7,
  Legacy Way or AirportlinkM7: "No GPS in the tunnel. Following the route." soon after the portal,
  the arrow moving on along the tunnel on the phone and the car, a split inside said in time (the
  Airport and Toombul exits in AirportlinkM7), and the position right again within a few seconds of
  coming out. Worth noting how far ahead or behind the estimate was at the exit, and whether the
  car's own position kept coming inside (then nothing was estimated). Brisbane's tunnel beacons
  aren't used.

- **Adding a stop during a trip (2026-12-07; deployed 2026-12-08, app 0.8.0 on internal testing).**
  Checked by tests, and on the live server, read-only: from Cleveland to Capalaba it lists six petrol
  stations (0–1 min added) and four cafes in 36–87 ms. Not yet seen on a phone or in a car. To check
  on a device: on a drive, the pin-and-plus button on Navigate, then Petrol, lists stations ahead
  with "+N min" that roughly match the arrival time going up once one is chosen; "Stop added" is
  said, the route goes by it, a missed turn after keeps it, and arriving there says its name. In the
  car: Add stop on the directions, a kind, a place, then back on the directions going by it. Worth
  timing on the small server: the request routes the trip nine times, at once.

- **Queensland's mobile speed camera sites (2026-12-07; deployed 2026-12-08 with 3,020 of 3,122 sites
  found on 36,806 roads, app 0.8.0 on internal testing).**
  Checked by tests, and against the real lists: on 2026-12-07 they held 3,068 active mobile sites
  and 54 active trailer sites (another 609 parked, left out), each a road and a suburb with no
  position. Of the 3,122, 2,987 have a street of that name in that suburb in the live server's
  search data and 3,086 have the name somewhere in Queensland (dashes ignored; read-only, from
  `places`), so most should be found; the rest are spelled differently ("Seaworld Dr" for Sea World
  Drive, "Hemmant and Tingalpa Rd"). Needs migration 016 and a refresh with the `cameras` and
  `places` steps. To check: the refresh log's "mobile camera sites: N of 3122 found on the map" and
  its examples of ones not found; on a device, "Mobile camera site" on the yellow plate as a route
  turns onto, say, Gympie Road in Kedron, with nothing said. The credit is in the map's credits and
  on `/privacy`.

- **Warnings about the road ahead, "limit drops ahead" and one over-the-limit chime (2026-12-06; deployed 2026-12-08 with 39,526 roads and 18,950 points to warn of, app 0.8.0 on internal testing).**
  Checked by tests only, with made-up routes and tags. Needs migration 015 and a places refresh
  (the road facts step) before any route has `hazards`; until then routes are as before and only
  "limit drops ahead" and the chime work. The car's own beep (C69) is gone: the chime now comes
  from the phone's navigation, as navigation audio, on unless switched off in Settings, never while
  muted. To check: the refresh log's count of hazards ("… hazards at points and … along roads") is
  in the thousands for Queensland; on a device, a level crossing and a camera said once and shown
  on the phone and above the car's speed, a curve's advised speed, the chime once on going over
  (through the car's speakers on Android Auto) and not at all with it switched off. Whether OSM's
  `maxspeed:advisory` and `lanes=1` bridges are mapped widely enough in Queensland to be worth
  having is unknown until the refresh. Until 2026-12-07 `deploy-small.sh places` didn't copy
  `road_hazards` or `way_hazards`, so the small server would have had none; it does now.
- **Street addresses from G-NAF (2026-11-15; deployed 2026-11-16).** The `gnaf` and `places` steps run from the worker image against a copy of the Queensland build database, with the real August 2026 release: the release found on data.gov.au and the zip already there reused; 2,070,034 addresses in, 673,874 OpenStreetMap copies dropped, 2,325,579 places. Read-only searches from Cleveland: "12 Wellington St, Cleveland QLD 4163" finds the address (the street only, before); "3/27 Whitby Place, Thornlands" and the misspelt "27 whitby plce" find 27 Whitby Place; "pharmcy", "bunings" and "clevland libary" find what they did before, in 95–135 ms. On the live server the next day `deploy-small.sh places` took 65 s and the same kinds of search answer in 95–160 ms (see [deploy-small-server.md](deploy-small-server.md#what-is-deployed-now)). Not checked: a national import (only Queensland was run).
- **Lanes, surveyed speed signs, limits to check and business details (2026-11-13, deployed 2026-11-13 as `3fff424`; app 0.7.2 on internal testing).**
  Checked by tests, and read-only on the live server (see deploy-small-server.md): lanes on 14 turns
  of five real drives, survey limits filling unmapped stretches, phone numbers in search. Lanes come from OSM `turn:lanes` with the next places refresh (and
  migration 013); the survey's sign codes and filters were set from two of its files (Winton and
  Brisbane South: 18,470 rows, of which UNSIGNED 11,985, R4-1 speed signs about 4,000, school zones
  about 1,400, roadworks about 400); the live import kept 185,687 signs. Still to do: on a device, the lane arrows under a turn on a mapped junction (Brisbane's
  main roads have the most `turn:lanes`); a route with an estimated stretch near a surveyed sign;
  the web place card's phone and website. Limits to check needs drives matched after the update
  (older samples have no limit), from two people, before anything is listed. The car screen
  doesn't show lanes yet.
- **Traffic lights, school zones, estimated limits and learned speeds (2026-11-01, deployed 2026-11-02 with a rebuilt graph and places; see deploy-small-server.md).**
  Checked by tests, and by hand against real data: a Brisbane extract (152.98–153.12°E,
  27.42–27.53°S) built into a GraphHopper 11 graph with the new `config.yml` (estimates on), which
  answers routes with `max_speed_estimated`, `road_environment` and `time` details and names an
  unknown detail with "Cannot find the path details". The extract has 4,231 lights and 483 roads with
  limit rules (286 school zones). A route from the CBD to Carina (9.2 km) finds 15 sets of lights,
  four turns "at the lights" (onto Ann Street, Cavendish Road, Old Cleveland Road, Leicester Street),
  40 in a school zone at 8 am on a Tuesday and 60 there at noon, and three short estimated stretches;
  its time goes from GraphHopper's 11.4 min to 15.0 min. Live since 2026-11-02 (graph and places rebuilt, migration 009 run). Still to do: on a device, the grey ring,
  tapping the sign to report, lights on the map at zoom 15 and in the car, and "at the third set of
  lights" spoken. Learned speeds need three trips from two people on a road before they count, so expect few at first.
  School and public holidays aren't known, so a school zone shows on holidays too.
- **Lights red or green ahead (2026-11-02, deployed 2026-11-02; app 0.5.6 on internal testing).**
  Checked by tests only, with made-up drives. It needs navigated drives through the same lights by
  two or more people (five passes going one way) before any light is coloured; until then routes
  and maps are as before. To check on real data: after a few weeks, the `light-timings` job's
  result on the admin jobs page (`checked` and `correct`: how many recent passes the older ones
  predicted), lights coloured on the route preview and while driving on the phone and in the car,
  and "Usually about … more" while stopped. Expect few or no fixed cycles: most lights here adjust
  to traffic. The pass detector's stop and queue rules are set from first principles, not yet
  tuned against real drives.
- **The 2026-11-03 to-do list (docs/todo.md), done 2026-11-03 (server live, app 0.5.8 on internal testing).** Checked by tests, and read-only on the live server (trips' new-road stretches match their counts). Trips
  draw the roads they took and pick out their new roads (phone and web); the web's Discover says
  "Beach" and "Historic site" (one table with the phone's) and its search says when nothing
  matches; the phone waits 400 ms for extra-time taps to stop, and cancels a request a newer one
  replaces; an explore trip stays one (and green) through a reroute, and the phone offers "Skip
  the detour" (not the car yet); phone and web draw the car's turn arrows (shared paths, roundabouts
  with the exit); coverage that fails to load says so with Try again; phone navigation has
  Re-centre after the map is dragged, and End asks first unless you've arrived. Still to see on a
  device: the arrows' look, and Re-centre with the real MapLibre camera. The device and head-unit
  checks stay on docs/todo.md: they need a phone with Play.
- **The phone locked, and starting a route while driving, 2026-11-13 (server live 2026-11-14 as `faded99`; app 0.7.3 on internal testing).** From the live
  server's log of that day's drives on 0.7.2 and the code: a trip started with no app screen was
  refused location permission it already had; the car session's listener was given Wi-Fi and
  mobile-tower positions, not GPS; and positions the car's map had never reached planning. All three
  fixed with tests; none seen on a phone, as none was attached, and the third is the likely cause of
  routes not starting while driving, not a proven one. A scan of the phone-to-car code the same day
  fixed seven more (a plan on the move now carries the car's heading, which needs the server
  deployed; the rest need only a build), all by tests. See
  [android-auto-locked-phone.md](android-auto-locked-phone.md) ("Since 0.7.2").
- **The phone locked, fixed 2026-11-03 (server live, app 0.5.9 on internal testing).** JavaScript timers now run for a trip and while the car
  app is open, and the phone's location listener starts even when the location service is refused; the
  service is tried again when the app next shows. Timers checked on the Android 16 emulator with the screen off
  and the activity stopped: uploads every 60 s, where the 2 November drive went 12 minutes without one.
  Not run: a car session, test drive, or the listener working without the service, as the emulator has no
  Android Auto. See [android-auto-locked-phone.md](android-auto-locked-phone.md).
- **The to-do list of 3 November, part two, 2026-11-03 (server live, app 0.5.9 on internal testing).**
  A new route for a car at speed no longer starts with a turn too close to make (under 6 s of driving at
  5 m/s or more): it's asked for again through a point further up the road. Checked by tests, and by
  asking the live graph along the 3 November track: from Gordon Street at 12 to 15 m/s, a left turn 5 to
  55 m on became carrying on to the Bainbridge Street roundabout. Needs the server and the app together; each
  alone changes nothing. Reports from the car now include a picture of the map with the car's marker and speed
  (not the turn card or buttons, which Android Auto draws and an app can't read), sent without one if
  it isn't ready in 1.5 s. Checked by tests with a stand-in for the map: MapLibre's snapshot on the car's
  virtual display hasn't been seen running. The privacy page now says so. The device checks stay on
  docs/todo.md: no phone attached. Analysis of the phone being locked:
  [android-auto-locked-phone.md](android-auto-locked-phone.md); from it, the Android Auto checklist's
  "Cold start … the 'Navigating to …' notification appears" is expected to fail.
- **The 3 November server check and drive (app 0.5.8), 2026-11-03 (fixed in code; not yet in an app build).**
  The server itself was healthy: all containers up, no stored errors or failed jobs in 30 days, the only
  5xx a 502 while the API restarted for the deploy, no reply over 3 s, no memory kills, disk 45%. The
  issues were the reports from the morning drive. *"Couldn't reroute"* (6:56 am, Cleveland): every
  reroute request answered 200 in under 20 ms, so the failure was in the app. Replayed read-only
  against the live graph along the recorded track, to the place the trip ended (the trip's real
  destination and any detour points aren't stored): a new route on Gordon Street heading north began
  with a U-turn (177 m, then "Continue", which is the "Continue in 180 m" in the report). The driver
  carried on and turned onto Bainbridge Street, but the app waits a minute after a turn-around route
  before asking again (requests at 6:55:44 and 6:56:45), so it showed the old route, off route, with
  no new one. It now asks again once the car is 150 m from where it was told to turn, and doesn't
  repeat the turn-around if the answer is the same. Checked by tests and the replay; not yet driven.
  Two one-tap reports (6:46 am Russell Street, no limit shown; 6:50 am Shore Street North, 60
  estimated) came with no details. The road data shows both as main roads with no signposted limit
  there, which show none or the same road's limit by design, so nothing was changed; they wait on
  what the driver saw. The two 2 November evening reports (0.5.7) also have no details and weren't
  investigated. The tester's idea of a screenshot with each report is done above, as far as an app can.
- **Android Auto Home with no trip, 2026-11-05 (server endpoint deployed and checked live, app 0.6.0 on internal testing).**
  Home now offers Home as a row of its own, one tap from its routes, and the other saved places behind
  one "Saved places" row; it stays at six rows. With no trip its map follows the car, pointing the way
  it's driving, with the speed and the road's limit from the new `GET /api/roads/speed-limit`, on the
  car's GNSS so it works with the phone locked. Checked by tests at each layer (server, phone
  JavaScript, Kotlin); no phone with Android Auto was attached, so nothing has been seen on a car
  screen. The live lookup, run read-only on the server, matches the limits trips showed at five
  reported spots, except Shore Street North: a trip there showed an estimated 60, the lookup none,
  as 400 m ahead is too short to borrow the main road's signs. None is shown rather than a guess.
- **The open feedback, worked through 2026-11-05 (app fixes in 0.6.0 on internal testing; the reports updated with notes on the server).** Three fixes, each with a test.
  The password field capitalised its first letter on Android: password fields now turn off
  capitalising and autocorrect. Discover "silently failed" when it found nothing: the server log
  shows the 4 November searches all answered, and on a phone the "nothing new" line sits below the
  category buttons with the map unchanged, so the panel now scrolls to the message or error. The
  5 November car report at the Ziegenfusz Road lights showed the car's arrow pointing north while it
  was heading south: stopped, Android reports a heading of 0, which was taken as north; a stopped
  car now keeps the way it was going (not driven yet). The two lights reports are marked done, as
  0.5.6 brought lights into routes; the 22 September start-up crash is closed, as the same phone has
  reported from 0.5.9. Two 2 November one-tap reports still have no details. Lane guidance is an
  idea waiting on a decision. That idea's web screenshot shows the map with red and blue swapped;
  the capture, not the map, and not yet looked into.
- **The 2 November playtest (app 0.5.6), fixed 2026-11-02 (server live, app 0.5.7 on internal testing; the reports marked done or won't fix with notes).** Four reports. The car's one-tap
  Report says the driver can explain from Settings → Send feedback, which couldn't attach anything
  to it: it now lists your reports from the car to add to. The car's position marker vanished while
  the map kept following: MapLibre reports a tile that fails to load (a weak signal) as the map
  failing, which reloaded the whole style on the next update, and the marker waited on the style;
  now only a style that never loaded is retried, and the marker and camera don't wait on it (by
  reasoning from the code; not reproduced, as the head unit isn't set up). Cleveland Redland Bay
  Road, unsigned in OSM at Cleveland, showed an estimated 50: main roads now take the same road's
  signs or show none. A right turn at Boundary Road and Panorama Drive reported as banned is
  allowed in OSM and was made on the drive; left as it is. Found in the playtest's fixes: the phone
  sends no fixes standing still, so passes through lights with a stop were all dropped (every
  light would have learned "usually green") and the wait line never showed; both fixed.
- **The 1 October reports** of wrong speed limits and traffic lights not recognised: the limits
  matched OSM then; school zones were the likely cause, and lights weren't used at all. Both are
  addressed above, not yet confirmed with the reporter.

- **`pnpm play` against the real Play API (2026-10-04):** `status` lists the tracks and `listing` committed the store listing. An upload of a new bundle hasn't run against Play yet. Service account permission changes took more than 10 minutes to reach the API.

- **Android on a device.** Install the APK (`infra/scripts/build-apk.sh`) and check: background tracking survives the app being killed and Doze; a real walk appears as new coverage on the web; turn-by-turn with a deliberate wrong turn triggers a reroute; the offline queue uploads when connectivity returns.
- **The native map itself.** Every Android screen is tested in Jest with the map faked, and the map component with MapLibre Native mocked; MapLibre Native on a device is covered only by device testing.
- **Restore drill.** `infra/scripts/backup.sh` and `restore.sh` are written but a full restore has not been rehearsed on this machine.
- **The live server's new address, `maps.coolcodertech.com` (2026-10-26).** Same server and data, now through a Cloudflare Tunnel. Checked: `/api/health` (database and routing up), `/privacy` and `/delete-account` answer there; Caddy logs the real client address. App 0.5.1 (versionCode 7) moves an address saved by an older build to the new one, keeping the sign-in (Jest). In Chrome, signed in as admin at the new address: the dashboard shows every service up, and the map draws with no console errors; at the old address the map is blank (tiles come from the new address, which CORS keeps to its own web app), as expected until the old address is retired. App 0.5.1 was built for the new address, installs over the earlier build on the emulator, opens with no crash, and its sign-in screen shows the server's app name. The bundle is on Play's closed and internal tracks, in review with the new privacy and deletion URLs ([store/play/console-changes-2026-10-26.md](../store/play/console-changes-2026-10-26.md)). Still to do: `verify:stack` and `verify:mobile` against the new address (they need an admin's and a throwaway account's passwords). Reachable from abroad: Cloudflare has no country block; `/privacy` answers 200 from the US, Europe and Asia (check-host.net, 2026-10-26).
- **Security review of the live site (2026-10-29).** Fixed in code, not yet deployed: the web build
  no longer makes source maps (they published 51 of our source files), Caddy answers 404 for any
  `*.map`, and every page sends `Content-Security-Policy: frame-ancestors 'none'` (plus
  `X-Frame-Options: DENY`) so no other site can frame the sign-in page. Guarded by
  `scripts/test/web-hardening.test.ts`; the Caddyfile itself was not run here. After the next deploy, run the
  header checks in [operations.md](operations.md#verifying-a-deployment). Already in place: invite
  codes are 12 random characters (60 bits, `packages/core/test/tokens.test.ts`), and sign-in,
  register, refresh and password reset are limited to `AUTH_RATE_LIMIT_PER_MIN` (10) a minute per
  client address on the server. Still open: a Cloudflare rate-limiting rule on `/api/auth/login`
  and `/api/auth/register` (a dashboard change; the existing rule covers all of `/api/`), and
  `/tiles/tiles.json` answering Cloudflare 520 to the reviewer, which needs a look on the server
  (`curl -i http://127.0.0.1:8080/tiles/tiles.json` and the `api` and `caddy` logs). `/api/health`
  still shows database and routing up/down to anyone: it carries no detail beyond that, and
  `verify:stack` and the deploy checks read it without signing in.
- **The live server has no backups yet.** Nothing is scheduled on `maps.coolcodertech.com`; see [deploy-small-server.md](deploy-small-server.md#open-items).
- **"The app crashes when I start the map"** (a user report, 2026-09-22) is unconfirmed. The likely causes were closed in code, but it has not been reproduced on a device; a logcat from an affected phone would settle it:
  ```bash
  adb logcat -c && adb logcat | grep -iE "wayfinder|AndroidRuntime|maplibre"
  ```
- **The 2026-09-23 APK crashes on launch; the fix needs a new APK in people's hands.** Found on
  the emulator, 2026-09-27: `expo-contacts ~15.0.11` was from an older Expo SDK and needs
  `AnyTypeProvider`, which `expo-modules-core` 57 no longer has, so every launch died with
  `NoClassDefFoundError` before the first screen. Fixed in code (`expo-contacts ~57.0.6`, used
  through `expo-contacts/legacy`) and checked on the emulator with a build against the dev stack.
  App 0.2.0 (versionCode 2), with this fix and the 2026-09-28 feedback fixes, was built for
  `maps.paulsjones.com` on 2026-09-28: it installs over the old build, opens on the emulator with no
  crash, and its sign-in screen reaches the server. It hasn't been shared with testers yet. This
  is likely what the crash reports were.
- **App 0.6.1 (versionCode 17, 2026-11-09)**: each account's queued drive points stay with that account (points recorded on one account and not yet sent no longer upload as the next account to sign in), and the car app logs when its screen shows or hides Wayfinder, for the device harness. Server deployed the same day with test accounts (migration 011). Passed `pnpm check`. Built for `maps.coolcodertech.com`; installs on the emulator (Android 16) as versionCode 17, opens on its sign-in screen with no crash, and `pnpm device ui` reads that screen ("Password", "Sign in"). Rolled out to internal testing only with `pnpm play upload --rollout`. Not yet tried on a phone or head unit.
- **App 0.5.5 (versionCode 11, 2026-11-01)**: the car's directions stopping as soon as the phone locks on Android 16 (feedback 2026-11-01): the phone's fixes now reach navigation straight from the car module instead of through background jobs Android 16 holds back. Passed `pnpm check`. Built for `maps.coolcodertech.com`; installs on the emulator (Android 16) with no crash and its sign-in screen reaches the server. Rolled out to internal and closed testing with `pnpm play`. No server change. Not yet tried in a car or on a head unit.
- **App 0.5.2 (versionCode 8, 2026-10-26)**: fixes from a review of the October changes (car Report says why and sends one a minute; the wait after a turn-around route ends once you're along it, and only applies to routes asked for with a heading; the road driven is bounded; saved places and search; Google Maps start flag). Passed `pnpm check`. Built for `maps.coolcodertech.com`, rolled out to internal testing with `pnpm play upload`; server deployed the same day. Not yet tried on a device or head unit.
- **2026-10-08 feedback fixes** (reports from 5–7 October; app 0.5.0, versionCode 6, server
  changes for routes and saved places). Checked by tests, and on the live server's data where noted:
  the car map black when a trip was already running (the styles were only asked for by Home);
  "You have arrived" said twice (the destination's "now" announcement and the arrival); a new route
  asked for every 7 seconds in a dead-end street (Ironbark Street, 5 Oct: reproduced against the
  live graph, where the only way on is back); the car's endless spinner before the first fix;
  roundabout icons that ignored the exit; no zoom, pan, speed limit or speed in the car; a jerky
  position marker; the road driven vanishing after a reroute. Added from ideas: Report in the car,
  the trip ending itself after arriving, Discover places opening directions, Open in Google Maps,
  and saved places ("Home", "Work"). Still to do: the car checklist above on a head unit or car.
- **App 0.4.0 (versionCode 5)** adds Delete account and a privacy policy link in Settings, and builds an `.aab` for Google Play. Not built or deployed yet; the web `/privacy` and `/delete-account` pages need the web deploy, then check both load signed out.
- **App 0.3.1 (versionCode 4), with Android Auto and the 2026-10-01 feedback fixes, is not shared
  yet.** 0.3.0 was never built. Still to do for 0.3.1: its install over 0.2.0, `pnpm verify:mobile`
  against the live server and the Android Auto checklist above.
- **2026-10-01 feedback fixes** (reports from 28–29 September). Checked by tests, and on the live
  server's data where noted: background trips cut into one per upload by a rejected fix (the
  reporter's 28 Sept trips); parked time kept on trips, so drives averaged walking pace; a navigated
  drive recorded a second time by background tracking; roads drawn and counted only by their
  longest stretch (gaps on the coverage map); a U-turn round a roundabout announced as "exit 1"
  when a detour's stop lay on it (reproduced against the live graph); new routes mid-drive starting
  backwards; contacts' addresses found in the wrong suburb (reproduced against the live places);
  coverage not refreshing or framing the roads on Android, nor framing them on the web; trip replay
  speed. Not reproduced, waiting on detail from the reporter: wrong speed limits (the limits along
  their navigated route match OSM), traffic lights not recognised.
