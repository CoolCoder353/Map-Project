# Testing

## The rule

**Every feature is tested, and every change passes the whole suite.**

- A new feature, endpoint, screen, job, setting or bug fix comes with tests in the same change.
  A bug fix gets a test that fails without the fix.
- A change isn't done until `pnpm check` passes: lint, types, every Vitest project with its
  coverage floors, the Android tests with theirs, and the Playwright suite. CI runs the same on
  every push to `master` and every pull request.
- A failing test is fixed, never skipped or deleted to get a change through. When a test is
  wrong, correct it, and say so in the commit.
- Coverage floors only go up. When tests are added, raise the floors in `vitest.config.ts`,
  `apps/mobile/jest.config.js` and the car module's `build.gradle` to just under the new figures. Never lower one to make a change
  pass.
- Tests must be deterministic. A test that sometimes fails is a bug in the test (usually a
  timing assumption); fix it the day it is seen.

Coverage is a floor, not the goal. What counts is that each thing a person can do has a test that
does it and checks the result. The [feature map](#what-tests-what) below lists where each one lives.
Add to it when you add a feature.

## Running the tests

```bash
pnpm check
```

The whole gate, about 5 minutes (Playwright and the Android Auto tests take most of it). The pieces:

| Command | What it runs |
|---|---|
| `pnpm lint && pnpm typecheck` | ESLint and TypeScript, every package |
| `pnpm test` | All Vitest projects: `unit`, `integration`, `web` |
| `pnpm test:unit` | Pure logic: `packages/*/test`, `apps/{api,worker}/test/unit`, `apps/mobile/test/*.test.ts`, `scripts/test` |
| `pnpm test:integration` | Services, API and worker against a real database (in-process PGlite, or Postgres with `TEST_DATABASE_URL`) |
| `pnpm test:web` | Web app components in jsdom: `apps/web/test` |
| `pnpm test:coverage` | All Vitest projects, failing below the coverage floors |
| `pnpm test:mobile` | Android screens and device code in Jest: `apps/mobile/test/*.{screen,native}.test.tsx` |
| `pnpm test:mobile:coverage` | The same, failing below the Android floors |
| `pnpm test:android` | The Android Auto module's Kotlin tests (Robolectric), in the Android build image, and their coverage floor; takes over node_modules while it prepares |
| `pnpm test:android:device` | Not in `pnpm check`. The built APK (`dist/wayfinder.apk`) on the local emulator: it installs, the car app service and the geo: "navigate to" filter resolve as Android Auto looks for them, and the app is still running 5 s after it opens with no crash. Prints `skipped: …` and exits 0 without `/dev/kvm`, an APK or `android-emulator.sh setup` |
| `pnpm test:e2e` | Playwright against a real stack it starts itself: `apps/web/e2e` |

Run the Kotlin tests as `CI=true pnpm test:android`: without `CI=true`, pnpm stops at a
node_modules prompt after the first run. Run one class with
`CI=true pnpm test:android -- --tests '*HomeScreenTest'` (a filter that matches nothing fails). The
install and prebuild only repeat when `pnpm-lock.yaml`, `apps/mobile/app.json` or the car module's
`build.gradle` changed since the last run (`apps/mobile/android/.prepare-stamp`). Don't run Jest, Vitest or pnpm while it runs, because it
swaps node_modules and the other runs fail for no reason. `pnpm check` runs it last.

Run one file: `npx vitest run apps/web/test/directions.test.tsx`, or
`cd apps/mobile && npx jest test/plan.screen.test.tsx`. Filter by name with `-t "…"`.

Coverage reports land in `coverage/` (Vitest) and `apps/mobile/coverage/` (Jest). Open
`index.html` to see the uncovered lines.

### Android Auto coverage

A full `pnpm test:android` also runs JaCoCo over the car module's Kotlin and fails below the floors in
`apps/mobile/modules/wayfinder-car/android/build.gradle` (`jacocoCarCoverageVerification`: 75% of
lines, 68% of branches). The HTML report is copied to `apps/mobile/coverage-android/`, even when the
floor fails. A run with a test filter skips the floor, since a few classes can't meet it. Left out of
the measure: generated code (`R`, `BuildConfig`) and `bridge/ReactBoot`, the glue that starts React
Native in the car process and needs a real React runtime (the head unit checks it,
[verification.md](verification.md#android-auto-desktop-head-unit)).

What the floor still leaves uncovered is the code that needs MapLibre's native library or a running
React Native: `map/CarMapRenderer` (what it draws comes from `SceneLayout`, `MapPins` and
`MapFeatures`, which are tested), `WayfinderSession.onCreateScreen` and
`WayfinderCarModule`. Robolectric can't load them, so the head unit is where they are checked.
Move code that has logic out of those files and test it there, rather than excluding it.

On a fresh machine the Playwright suite needs a browser first:

```bash
pnpm --filter @wayfinder/web exec playwright install chromium
```

Options:

- `TEST_DATABASE_URL=postgres://…` runs integration tests on real Postgres (CI does). Each test
  file gets a throwaway database.
- `GRAPHHOPPER_LIVE_URL=http://localhost:8989` adds routing tests against a real graph (skipped
  otherwise).
- `CAPTURE=1` makes the Playwright run capture design-review screenshots instead.

## Which layer a test belongs in

| You changed | Test it in | With |
|---|---|---|
| Pure logic in `packages/shared` or `packages/nav` | `packages/<pkg>/test/*.test.ts` | Plain Vitest |
| A service in `packages/core` | `packages/core/test/integration/*.test.ts` | `createTestDb()`, `FakeQueue`, `makeUser()`, `straightPath()` from `packages/core/test/helpers` |
| An API route | `apps/api/test/integration/*.test.ts` | `createTestApp()` and `tokenFor()` from `apps/api/test/helpers/app.ts`; call with `app.inject` |
| API or worker config, CLI, job wiring | `apps/{api,worker}/test/unit` or `…/integration` | Pure functions split from the entry points (`cli-commands.ts`, `register.ts`, `stepsToSkip`) |
| A worker job or the OSM pipeline | `apps/worker/test/{unit,integration}` | Job handlers with a test database; pipeline steps with a fake `RunCommand` |
| A web screen or component | `apps/web/test/*.test.tsx` | `renderApp()` from `apps/web/test/harness.tsx` (see below) |
| The web map layer (`MapProvider`) | `apps/web/test/map-provider.test.tsx` | A fake MapLibre that records sources, layers and camera moves |
| A flow across pages, or anything the real map or browser does | `apps/web/e2e/*.spec.ts` | Playwright on PGlite, the demo seed and the fake routing engine |
| An Android screen | `apps/mobile/test/*.screen.test.tsx` | `apps/mobile/test/fakes.tsx` (see below) |
| Android Auto screens, bridge, map scenes | `apps/mobile/modules/wayfinder-car/android/src/test` | `FakeCarApi`, `Samples`, `TestKit` (`TestCarContext`) |
| The car ↔ app messages | `carProtocol.test.ts` + `ProtocolTest.kt`, over the fixtures in `modules/wayfinder-car/android/src/test/resources/fixtures` | — |
| Android device code (tracking, navigation, contacts, storage) | `apps/mobile/test/*.native.test.tsx` | Jest mocks of the Expo modules |
| Android logic with no React Native imports | `apps/mobile/test/*.test.ts` | Plain Vitest (the upload queue, the API client) |
| A migration | An integration test of the service that uses it | Every test database runs every migration |
| How migrations are applied (order, once each, two services at once) | `packages/core/test/migrate.test.ts` | A stand-in database with the lock and the duplicate-key error; PGlite has one session, so it can't show two |
| The Android app's use of the live API | `scripts/verify-mobile-contract.ts` | `pnpm verify:mobile` against a server |
| Publishing to Google Play (`scripts/play`) | `scripts/test/*.test.ts` | Plain Vitest with a fake `fetch` standing in for Google |

### Web component tests

`renderApp(ui, options)` renders a screen the way the app does: query client, config, session,
toasts, planner state and a router, over a fake API and a fake map.

```tsx
const { api, map } = await renderApp(<TripsPanel />, {
  path: '/trips',
  user: user({ role: 'admin' }),          // null for signed out
  api: { 'GET /api/trips': () => ({ items: [trip()], nextCursor: null }) },
});
await userEvent.click(screen.getByRole('link', { name: /Drive/ }));
expect(where()).toBe('/trips/t-1');
expect(api.calls('GET /api/trips')[0]!.query.get('limit')).toBe('30');
```

- **Fake API** (`test/fakeApi.ts`): declare endpoints as `'METHOD /path'`, with `:param`
  segments allowed. Return a value for 200, `reply(status, body)`, `apiError(status, code,
  message)`, or a `Response`. A call to an endpoint the test didn't declare fails the test.
- **Fake map** (`test/fakeMap.ts`): every `MapApi` method is a `vi.fn()`. `map.click(p)`,
  `map.clickRoute(id)` and `map.hoverRoute(id)` simulate the user.
- **Fixtures** (`test/fixtures.ts`): `user()`, `route()`, `trip()`, `place()`, `adminUser()` and
  the rest. Each is parsed with the shared Zod schema, and one with a field the schema doesn't
  know throws. A fixture can't drift from the real API.

### Android screen tests

A test file points its module mocks at the shared fakes, then drives them:

```tsx
jest.mock('../src/lib/api', () => require('./fakes').apiModule);
jest.mock('../src/lib/session', () => require('./fakes').sessionModule);
jest.mock('../src/lib/appConfig', () => require('./fakes').appConfigModule);
jest.mock('../src/map/MapCanvas', () => require('./fakes').mapCanvasModule);
jest.mock('expo-router', () => require('./fakes').routerModule);

beforeEach(() => resetFakes());
afterEach(() => expect(fake.api.unhandled).toEqual([]));

fake.api.on({ 'GET api/trips': () => ({ items: [trip()], nextCursor: null }) });
await renderScreen(<Trips />);
```

`fake.map.props` holds what the screen last gave the map, and `fake.router` records navigation.
`jest.mock` factories can only reference variables named `mock…`, and imports load before the
file's other constants. Read a mock through a getter, or capture it after the imports, as
`tracking.native.test.tsx` does.

### Pitfalls that have bitten this suite

- **Query clients in tests use `gcTime: Infinity`** for queries and mutations. A finished
  mutation otherwise holds a 5-minute timer that keeps Jest from exiting.
- **Wait for effects, not just the element.** A list can render before the effects that update
  the map run. Assert map calls inside `waitFor`.
- **Async waits allow 5 seconds** (set in both test setups), so a busy CI machine doesn't fail
  tests.
- **React Native's `Response` isn't the web's.** Hand the mobile API client plain `{ ok, status,
  json }` objects.
- **Don't destructure a getter** (`const { handle } = await mount()` in the map-provider test)
  when you need its later value.

## What isn't automated

Checked by hand or against a live server, and recorded in [verification.md](verification.md):

- **The car map on a car surface.** `SceneLayoutTest` covers what is drawn and where the camera
  goes, and `StyleLoadsTest` that a style which failed to load is tried again; MapLibre drawing
  through the virtual display (and a surface handed over twice) is checked in the Desktop Head Unit
  ([verification.md](verification.md#android-auto-desktop-head-unit)).
- **The native Android map on a real device.** Jest covers the screens with the map faked, and
  `map-canvas.native.test.tsx` covers the component around it, but not MapLibre Native itself.
- **Routing on a real graph.** The fake engine draws curves. Set `GRAPHHOPPER_LIVE_URL` for the
  live tests, and `pnpm bench:explore` for explore's speed.
- **A deployed server.** `pnpm verify:stack` and `pnpm verify:mobile` after every deploy
  ([deploy-small-server.md](deploy-small-server.md)).
- **Infrastructure scripts** (`infra/scripts/*.sh`, Docker images, Caddy). Checked by using them;
  the APK build verifies its own output. `apps/mobile/test/buildScript.test.ts` only guards the
  script's syntax, its refusal of example addresses and that the bundle step is still there.
  `scripts/test/web-hardening.test.ts` only guards that the web build makes no source maps and
  that the Caddyfile refuses `*.map` and stops other sites framing the pages.

## What tests what

Each feature a person can use, and where its tests are. Paths are relative to the repo root.

| Feature | Unit / integration | Web components | Android | End to end |
|---|---|---|---|---|
| Sign in, register with an invite, reset a password, sign out | `packages/core/test/integration/auth.test.ts`, `apps/api/test/integration/auth-api.test.ts` | `auth-pages.test.tsx`, `app.test.tsx` (guards, deep links, sign-out) | `sign-in.screen.test.tsx`, `screens.screen.test.tsx` (Register, start-up), `device.native.test.tsx` (session; server address, including one saved before the server moved) | `account.spec.ts`, `admin.spec.ts` |
| Fastest and explore routes, including no U-turns on driving detours and one exit number per roundabout; swapping the start and destination (Android) | `routing.test.ts`, `novelty.test.ts`, `graphhopper.test.ts`, `app-api.test.ts`, `trips-places-api.test.ts` | `directions.test.tsx` | `plan.screen.test.tsx`, `route-card.screen.test.tsx` | `planner.spec.ts` |
| Round trips | `routing.test.ts`, `novelty.test.ts`, `app-api.test.ts` | `panels.test.tsx` | `plan.screen.test.tsx` | `planner.spec.ts` |
| Discover (a place found opens Plan with directions there; on Android it starts from your location in your usual way of travelling, and a change of filter after a search searches again) | `routing.test.ts`, `app-api.test.ts` | `panels.test.tsx` | `screens.screen.test.tsx`, `plan.screen.test.tsx` | `planner.spec.ts` |
| Saved places ("Home", "Work"): save from Plan, found first in search, one tap away in Plan before a destination is chosen (Android), listed and removed in Settings, downloaded with your data | `trips-places-api.test.ts` | — | `plan.screen.test.tsx`, `settings.screen.test.tsx`, `googleMaps.test.ts` (Open in Google Maps start) | — |
| Open the trip in Google Maps | — | — | `plan.screen.test.tsx` | — |
| Place search (including postal addresses, "12 Smith St, Suburb QLD 4000"; Android says when nothing matches, `plan.screen.test.tsx`) and reverse lookup | `search.test.ts`, `places-context.test.ts`, `hours.test.ts`, `osm-places.test.ts`, `boundaries.test.ts`, `trips-places-api.test.ts` | `search-field.test.tsx`, `map-shell.test.tsx` | `contacts.screen.test.tsx` | `feedback.spec.ts` (suggestions) |
| Contacts search (Android) | — | — | `contacts.screen.test.tsx`, `device.native.test.tsx`, `settings.screen.test.tsx` | — |
| Start from your location | — | `directions.test.tsx` | `plan.screen.test.tsx`, `device.native.test.tsx` | `planner.spec.ts` |
| Send a route to the phone; planned routes (Android's list fetched again on coming back to Settings) | `app-api.test.ts`, `trips-places-api.test.ts` | `directions.test.tsx`, `panels.test.tsx`, `settings.test.tsx` | `settings.screen.test.tsx` | `planner.spec.ts` |
| Turn-by-turn navigation (following you zoomed in, gliding evenly from fix to fix with your position held still, on the phone and in the car (`FollowPaceTest`, `SceneLayoutTest`); new routes start the way you're driving, and say "turn around when you can" in a dead end without asking again every few seconds; arrival said once; the trip ends itself after arriving; the road driven drawn; on the phone: the arrival time, "then" for a turn close behind the next and your speed, red over the limit, by the car's rules (`carNavModel.test.ts`); a muted voice stays muted trip to trip and across restarts) | `packages/nav/test/*`, `graphhopper.test.ts`, `routing.test.ts`, `carNavModel.test.ts` | — | `turn-by-turn.native.test.tsx`, `navigation-service.native.test.tsx`, `navigation-location.native.test.tsx`, `navigate.screen.test.tsx`, `map-canvas.native.test.tsx` | — |
| Android Auto: search, Discover, planned routes, route choice, directions, map, "navigate to" intents (`NavigateIntentsTest`, `NavigateRequestsTest`), navigation notification, auto-drive test drive and the map picture with a report (`NavigationCoordinatorTest`, `MapPictureTest`), car quality rules: messages that send the driver to the phone say "when it’s safe" (`CarMessagesTest`, VI-1), only the map following the car animates (`SceneLayoutTest`, SA-1), the navigate filter on an activity (`NavigateActivityTest`, NF-6); host validation for debug and release builds (`WayfinderCarAppServiceTest`); the cluster's second step (`NavTemplatesTest`, `carNavModel.test.ts`); the phone's own fixes reaching navigation with the phone locked, straight from the module rather than through Android's held-back jobs (`PhoneLocationTest`, `navigation-location.native.test.tsx`); the car's own location reaching the phone (`CarLocationTest`, `BridgeCarApiTest`, `car-handlers.native.test.tsx`, and `navigation-service.native.test.tsx`: followed while it comes, over the phone's); the Test drive row on Home (`HomeScreenTest`, `NavigationCoordinatorTest`); the car screen logging when it shows and hides Wayfinder, for the device harness (`CarVisibilityTest`); Home and the other saved places on Home, at most six rows (`HomeScreenTest`, `PickScreenTest`, `car-handlers.native.test.tsx`); the map following the car with no trip, with its speed and the road's limit, on the car's GNSS else the phone's, which a trip keeps listening to when the car gives none, asked for with GPS accuracy, rough ones left out, and passed to the phone app for planning with no trip, on every car screen (`WhileShowingTest`); a plan on the move carrying the car's heading (`car-handlers.native.test.tsx`, `routing.test.ts`); a trip kept through an update that can't be read (`BridgeCarApiTest`); Home asking less often on the move (`HomeScreenTest`) (`IdleDriveTest`, `IdleFixesTest`, `TripFixesTest`, `PhoneLocationTest`, `HomeScreenTest`, `routing.test.ts`, `app-api.test.ts`); the requests the car sends the phone and how a maneuver maps to Android Auto's types (`BridgeCarApiTest`, `ManeuversTest`); the map while driving: position marker, road driven, speed limit and speed, pan/zoom/re-centre (`SceneLayoutTest`, `TripTrailTest`, `SpeedReadoutTest`, `FollowCameraTest`, `NavTemplatesTest`, `NavigationCoordinatorTest`), styles for a trip already running (`MapStylesTest`), roundabouts drawn with their exit (`ManeuverIconsTest`, `NavTemplatesTest`), Report (`NavigationCoordinatorTest`, `car-handlers.native.test.tsx`); Back on every pushed message (`MessageScreenTest`), Try again on a list or route preview that couldn't load (`PickScreenTest`, `RoutePreviewScreenTest`), search once typing pauses, with the last results kept up (`SearchScreenTest`), the notification tap opening the directions (`NavigationCoordinatorTest`), Home's row icons and the arrival flag (`HomeScreenTest`, `NavTemplatesTest`); rows numbered as their markers on the map, the destination pin and Home's position (`SceneLayoutTest`, `MapPinsTest`, `MapFeaturesTest`, `PickScreenTest`, `SearchScreenTest`), the speaker button and the blue turn card (`NavTemplatesTest`), the speed readout and position marker views (`CarOverlaysTest`); planning from the car's position before waiting on the phone, and the car waiting longer than the phone waits for the server (`car-handlers.native.test.tsx`, `carModule.test.ts`) | `carProtocol.test.ts`, `carNavModel.test.ts`, `carModule.test.ts`, `categories.test.ts` | — | `car-controller.native.test.tsx`, `car-handlers.native.test.tsx`, `car-test-drive.native.test.tsx` (test drive: real engine, records nothing), `navigation-service.native.test.tsx`, `navigation-location.native.test.tsx`, `voice.native.test.tsx`, `navigating-banner.screen.test.tsx`, Kotlin tests in `modules/wayfinder-car` | — |
| Fixes from the 9 November phone and Android Auto run ([device-test-2026-11-09.md](device-test-2026-11-09.md)): the car's route preview with one route (`RoutePreviewScreenTest`); no heads-up over the car's own directions, a quiet phone channel, a readable lock screen (`NavigationCoordinatorTest`); spoken directions that wait for audio focus, queue and fall back to another English voice (`NavVoiceTest`); End takes two taps, mute shows at once (`NavigationScreenTest`); search keeps its words, says to type more, offers saved places (`SearchScreenTest`); no Test drive row, Home however it's written (`HomeScreenTest`, `car-handlers.native.test.tsx`); route numbers apart, rough or stale car fixes dropped, google.navigation links (`SceneLayoutTest`, `CarLocationTest`, `NavigateIntentsTest`); the car's fresh position first, Discover nearest first without walks, rows that add up, a real trip never replaced by a test drive, walks kept off the car, the limit kept off route and no guessed light colours (`car-handlers.native.test.tsx`, `carNavModel.test.ts`); jumps and rough fixes not recorded, detours dropped after a missed turn, the next instruction said after a new route, waits that grow when no route comes, speed from movement (`navigation-service.native.test.tsx`); "Your location" kept current (`approx-location.native.test.tsx`, `plan.screen.test.tsx`); a match far longer than the drive credits nothing (`tracks.test.ts`); fastest really fastest and Discover duplicates (`routing.test.ts`); coordinates, postcodes, nicknames, nearest branch (`search.test.ts`); bird hides (`osm-places.test.ts`); the device harness never faking a phone's GPS, picking up stale sessions, waiting for Settings and whole car screenshots, scaled car taps (`scripts/test/device/cli.test.ts`), and the car app re-logging that it's showing (`CarVisibilityTest`) | `routing.test.ts`, `search.test.ts`, `tracks.test.ts`, `osm-places.test.ts`, `carNavModel.test.ts`, `scripts/test/device` | — | the files named, Kotlin tests in `modules/wayfinder-car`, `map-canvas.native.test.tsx`, `settings.screen.test.tsx`, `feedback.screen.test.tsx`, `navigate.screen.test.tsx`, `screens.screen.test.tsx` | — |
| Speed limit while navigating: signposted and estimated limits (on main roads, the same road's signs or none), school zones in force, none on electronic signs | `geo.test.ts` (`speedLimitRuns`), `packages/shared/test/road-facts.test.ts`, `packages/core/test/road-facts.test.ts`, `packages/core/test/integration/road-facts.test.ts`, `routing.test.ts`, `graphhopper.test.ts` (and its fallback for a graph without estimates), `packages/nav/test/engine.test.ts`, `carNavModel.test.ts` | — | `navigate.screen.test.tsx` (the grey ring), Kotlin `ProtocolTest`, `NavigationCoordinatorTest` | — |
| Trip map: the roads taken (snapped line) and the trip's new roads picked out | `packages/core/test/integration/tracks.test.ts` | `trip-detail.test.tsx`, `map-provider.test.tsx` | `screens.screen.test.tsx` (Trip) | — |
| Turn arrows the same on phone, web and car (keep, slight and sharp turns; roundabouts with the exit taken) | `packages/shared/test/maneuvers.test.ts`, `carNavModel.test.ts` | `directions.test.tsx` | `navigate.screen.test.tsx` | — |
| Skipping an explore route's detour while navigating, and an explore trip staying one through a reroute; End asks first; Re-centre after dragging the map | — | — | `navigation-service.native.test.tsx`, `navigate.screen.test.tsx`, `map-canvas.native.test.tsx` | — |
| Saying when the roads travelled can't be loaded, with Try again | — | `map-provider.test.tsx`, `map-shell.test.tsx` | `screens.screen.test.tsx` (Coverage) | — |
| Adding what was wrong to a report sent from the car (Settings → Send feedback lists your recent ones) | `feedback-api.test.ts` | — | `feedback.screen.test.tsx` | — |
| Lanes for each turn, from OSM `turn:lanes` | `packages/shared/test/lanes.test.ts`, `osm-roads.test.ts` and `pipeline.test.ts` (import), `packages/core/test/integration/road-facts.test.ts` | — | `navigate.screen.test.tsx` | — |
| Street addresses from G-NAF: one place per street number, the OpenStreetMap copy dropped, the release downloaded once, found by search with units and ranges, and its credit | `gnaf.test.ts`, `config.test.ts` (settings), `refresh.test.ts` (the step), `pipeline.test.ts` (import, download, reuse, switched off), `search.test.ts` (ranges; misspelt names among many addresses), `tiles-api.test.ts` (the credit) | `public-pages.test.tsx` (the credit) | — | — |
| Warnings about the road ahead (level crossings, humps, fords, floodways, one-lane bridges, advised curves, cameras from OSM) and "limit drops to 60 ahead": found on routes, said once, shown until passed | `packages/shared/test/hazards.test.ts`, `osm-roads.test.ts` and `pipeline.test.ts` (import), `deploy-small.test.ts` (the small server gets the tables), `packages/core/test/road-facts.test.ts`, `packages/core/test/integration/road-facts.test.ts`, `packages/nav/test/engine.test.ts`, `carNavModel.test.ts`, `carProtocol.test.ts` | — | `navigation-service.native.test.tsx`, `navigate.screen.test.tsx`, Kotlin `ProtocolTest`, `CarOverlaysTest`, `MapOnlyWhileShowingTest` | — |
| The over-the-limit chime, on the phone and in the car (on unless switched off in Settings; never muted) | `packages/nav/test/engine.test.ts` | — | `navigation-service.native.test.tsx`, `voice.native.test.tsx`, `settings.screen.test.tsx`, Kotlin `NavVoiceTest` | — |
| Adding a stop during a trip (petrol, EV charging, food, coffee or toilets along the rest of the route, least time added first; the trip rerouted by it, kept through later reroutes, its arrival said by name), on the phone and in the car | `packages/shared/test/stops.test.ts`, `packages/core/test/integration/stops.test.ts`, `app-api.test.ts`, `packages/nav/test/engine.test.ts`, `phrasing.test.ts`, `carProtocol.test.ts` (the car's kinds are the phone's) | — | `navigation-service.native.test.tsx`, `navigate.screen.test.tsx`, `car-handlers.native.test.tsx`, Kotlin `StopScreensTest`, `NavTemplatesTest`, `NavigationScreenTest`, `NavigationCoordinatorTest`, `ProtocolTest` | — |
| Directions kept going through a tunnel with no GPS (the position carried on along the route at the speed going in, to the tunnel's end; turns inside said; phone-tower fixes left aside; the GPS taken back wherever it picks up; nothing recorded) | `packages/core/test/road-facts.test.ts` (`tunnels` on routes), `packages/nav/test/engine.test.ts` | — | `navigation-service.native.test.tsx`, `navigate.screen.test.tsx` | — |
| Queensland's mobile speed camera sites: downloaded each refresh (all or none, the last kept when it can't be), matched to roads by name and suburb, shown as "Mobile camera site" and never spoken, and their credit | `qld-cameras.test.ts`, `config.test.ts`, `refresh.test.ts`, `pipeline.test.ts` (refresh and import), `packages/shared/test/hazards.test.ts`, `packages/core/test/integration/road-facts.test.ts`, `packages/nav/test/engine.test.ts`, `carNavModel.test.ts`, `tiles-api.test.ts` (credit) | `public-pages.test.tsx` (credit) | Kotlin `CarOverlaysTest` (the label wraps) | — |
| Queensland's surveyed speed signs filling estimated limits | `speed-signs.test.ts` and `pipeline.test.ts` (import), `packages/shared/test/road-facts.test.ts` (`surveyedEstimates`), `packages/core/test/integration/road-facts.test.ts`, `tiles-api.test.ts` (the credit) | — | — | — |
| Limits to check, from drives that disagree with the map's limit | `packages/core/test/integration/road-facts.test.ts`, `feedback-api.test.ts`, `graphhopper.test.ts` (matching asks for limits) | `admin-management.test.tsx` | — | — |
| A business's phone, website and when it was checked; closed businesses left out | `osm-places.test.ts`, `search.test.ts`, `places-context.test.ts` | `map-shell.test.tsx` | — | — |
| Reporting a wrong speed limit (tap the sign on Navigate) | `feedback-api.test.ts` | `admin-management.test.tsx` (where, with OpenStreetMap links) | `navigate.screen.test.tsx`, `speed-limit-report.native.test.tsx`, `car-handlers.native.test.tsx` (the car's Report says when a limit was estimated) | — |
| Traffic lights: on routes, turns "at the lights" and "at the third set of lights", their wait in arrival times, on the map | `packages/shared/test/road-facts.test.ts`, `packages/core/test/road-facts.test.ts`, `packages/core/test/integration/road-facts.test.ts`, `packages/nav/test/engine.test.ts`, `apps/api/test/unit/signal-tiles.test.ts`, `signals-api.test.ts` (tiles and style), `osm-roads.test.ts` and `pipeline.test.ts` (import) | — | — | — |
| Lights red or green ahead, from how long they held the group's drives (and fixed cycles); their wait in arrival times; "Usually about 20 s more" while stopped at them | `packages/shared/test/light-timing.test.ts` (directions, predictions, the lights ahead), `packages/core/test/light-timing.test.ts` (timing a drive through lights, timings, cycles, the back-test), `packages/core/test/integration/road-facts.test.ts` (passes, the nightly rebuild, routes), `packages/nav/test/engine.test.ts`, `carNavModel.test.ts`, `jobs.test.ts`, `register.test.ts` | `map-provider.test.tsx` | `map-canvas.native.test.tsx`, `navigate.screen.test.tsx`, Kotlin `ProtocolTest`, `MapFeaturesTest`, `SceneLayoutTest`, `NavigationCoordinatorTest` | — |
| Arrival times from the group's own drives, "Usually slow at this time", a quicker way when it is | `packages/core/test/road-speeds.test.ts` (timing a trip along each road), `packages/core/test/integration/road-facts.test.ts` (samples, the nightly rebuild, lookups, alternatives), `jobs.test.ts`, `register.test.ts` | `directions.test.tsx` | `route-card.screen.test.tsx` | — |
| Recording trips (background and navigation; stops across uploads; one trip per navigated drive; tracking waiting on "Allow all the time" starts when the app comes back from the phone's settings, `device.native.test.tsx`) | `segmentation.test.ts`, `tracks.test.ts`, `queue.test.ts` (mobile), `apiClient.test.ts`, `androidManifest.test.ts` (the permissions background recording needs; also the blocked permissions, predictive back, the network security config in normal and `ALLOW_HTTP=1` builds, and the backup rules) | — | `tracking.native.test.tsx` (Google Play's background location disclosure comes before Android's prompts; waiting points sent every few minutes, not only at 50; a hung network check or upload not blocking later ones, and one given up on sending nothing more or as another account), `device.native.test.tsx` (upload on sign-in and when the app comes back to the screen), `navigation-service.native.test.tsx` (notification permission for trips started on the phone; location permission read before it is asked for, so a trip started with no app screen isn't refused), `permissions.native.test.tsx` (the disclosure wording and answers; asking for notifications), `settings.screen.test.tsx` | — |
| Coverage: roads travelled (every stretch), stats, framing the map, refreshing, the map layer | `tracks.test.ts` (road matching, new roads, stretches, bounds), `geo.test.ts` (`mergeStretches`), `app-api.test.ts`, `copy.test.ts` (no hexagon words) | `panels.test.tsx`, `map-provider.test.tsx`, `map-shell.test.tsx` | `screens.screen.test.tsx`, `map-canvas.native.test.tsx` | `planner.spec.ts` |
| Trips: list (fetched again on coming back to it, on Android), replay (at a multiple of real time, with the speed then), duration and average speed, correct mode (web and Android), delete; a malformed trip id or cursor is a 404 or 400, not a server error | `tracks.test.ts`, `trips-places-api.test.ts`, `admin-api.test.ts`, `segmentation.test.ts` (`speedAround`) | `trips.test.tsx`, `trip-detail.test.tsx` | `screens.screen.test.tsx` | `planner.spec.ts` |
| Window sizes (phone, 600 dp, 1000 dp), state kept through rotation and folding, runtime portrait lock on phones | `layout.ts` is plain logic, tested through the screens | — | `adaptive.screen.test.tsx` (window faked with `windowSize` / `resizeWindow` in `fakes.tsx`; Navigate keeps its map, trip and text across resizes), `orientation.native.test.tsx` | — |
| Touch targets (48 dp), focus outline, hover states, Esc in search, Enter sends feedback, autofill hints | — | — | `keyboard.screen.test.tsx` | — |
| Settings, download my data, delete account (web and Android) | `account.test.ts`, `auth-api.test.ts` | `settings.test.tsx` | `settings.screen.test.tsx` (delete with confirm, cancel, error; privacy policy link) | `account.spec.ts` |
| Public privacy policy (`/privacy`) and account deletion page (`/delete-account`), no sign-in | — | `public-pages.test.tsx` (also the sign-in footer link) | `settings.screen.test.tsx` (opens `/privacy` in the browser) | `account.spec.ts` |
| Play bundle: `build-apk.sh` also writes `dist/wayfinder.aab` | `apps/mobile/test/buildScript.test.ts` (shape only; the build itself is checked by running it) | — | — | — |
| Publishing to Google Play: `pnpm play` status, upload, promote, listing (text, graphics, contact details); service account sign-in | `scripts/test/play.test.ts` (against a fake Google; the real API is checked by using it) | — | — | — |
| Feedback | `feedback-api.test.ts` | `account-feedback.test.tsx`, `admin-management.test.tsx` | `feedback.screen.test.tsx` | `feedback.spec.ts` |
| App name and voice | `copy.test.ts`, `admin-api.test.ts` | `auth-pages.test.tsx`, `admin-management.test.tsx` | `app-shell.native.test.tsx`, `screens.screen.test.tsx` | `admin.spec.ts` |
| Admin: users, roles, sessions, reset links | `admin.test.ts`, `admin-api.test.ts` | `admin-management.test.tsx` | — | `admin.spec.ts`, `account.spec.ts` |
| Test accounts: their drives left out of learned speeds and light timings; marked by an admin in /admin | `road-facts.test.ts`, `admin.test.ts`, `admin-api.test.ts` | `admin-management.test.tsx` | — | — |
| Recorded points stay with the account they were recorded on: uploaded only by that account, sent before signing out, older queued points sent as whoever is signed in | `apps/mobile/test/queue.test.ts` | — | `tracking.native.test.tsx` (SQLite queue, background task signed out), `device.native.test.tsx` (sign-out) | — |
| Device harness (`pnpm device`): only safe commands on a phone, device choice, taps only in Wayfinder and never on Sign out, test-account and app-version guards, route replay, cleanup | `scripts/test/device/*.test.ts` | — | — | — |
| Admin: invites, audit log, recently deleted | `admin.test.ts`, `admin-api.test.ts`, `cli.test.ts` | `admin-management.test.tsx` | — | `admin.spec.ts`, `admin-pages.spec.ts` |
| Admin: health, performance, errors, jobs, usage | `metrics.test.ts`, `queue.test.ts` (core), `admin-api.test.ts`, `jobs.test.ts` | `admin-monitoring.test.tsx` | — | `admin-pages.spec.ts` |
| Map tiles and style | `tiles-api.test.ts`, `app-api.test.ts` | `map-provider.test.tsx` | `map-canvas.native.test.tsx` | `planner.spec.ts` |
| Device findings of 10 November: route names, drive-time bands, trip summaries and Resume, trips ending only on End, coverage dates and key, the driving map style, car Discover choices, the car's place lookup, rotary scrolling and voice logs | `phrasing.test.ts` (nav), `route-numbers.test.ts`, `style.test.ts`, `search.test.ts`, `tracks.test.ts`, `routing.test.ts`, `places-context.test.ts`, `scripts/test/device/cli.test.ts` | `directions.test.tsx` | `navigation-service.native.test.tsx`, `navigating-banner.screen.test.tsx`, `navigate.screen.test.tsx`, `plan.screen.test.tsx`, `screens.screen.test.tsx`, `settings.screen.test.tsx`, `map-canvas.native.test.tsx`, `car-handlers.native.test.tsx`, `car-test-drive.native.test.tsx`; Kotlin `SceneLayoutTest`, `CarColoursTest`, `SpeedReadoutTest`, `NavTemplatesTest`, `NavigationCoordinatorTest`, `NavigateRequestsTest`, `PickScreenTest`, `SearchScreenTest`, `HomeScreenTest`, `RoutePreviewScreenTest`, `NavVoiceTest` | — |
| Second device run (R2): brand and suburb search, gym as a category, short navigated trips not kept, trips named by their destination, one time for a trip within a minute, the keyboard put away on a pick, no turn notification over the car's directions, Home's one line, cameras centred in the visible map, car fixes followed over the phone's, harness focus, tap scale and staying signed in | `search.test.ts`, `places-context.test.ts`, `tracks.test.ts`, `queue.test.ts`, `scripts/test/device/cli.test.ts` | — | `screens.screen.test.tsx`, `contacts.screen.test.tsx`, `tracking.native.test.tsx`, `navigation-service.native.test.tsx`; Kotlin `NavigationCoordinatorTest`, `HomeScreenTest`, `SceneLayoutTest`, `CarLocationTest` | — |
| Usability pass (U): a chosen place kept while its text is edited, the trip kept across leaving the app, the map back on you when the destination is cleared, routes in time order with their times on their lines and before the controls, routes fitted again when the map resizes, Discover's numbers in their pins, its order note and near places; on the car the limit only beside a speed, results fitted with you, pill badges, two-line rows, the search key reusing results, time labels on preview lines; the harness scrolling Settings up | `phrasing.test.ts` (nav), `scripts/test/device/cli.test.ts` | — | `plan.screen.test.tsx`, `route-labels.native.test.tsx`, `contacts.screen.test.tsx`, `last-plan.native.test.tsx`, `screens.screen.test.tsx`, `car-handlers.native.test.tsx`; Kotlin `IdleDriveTest`, `SceneLayoutTest`, `MapPinsTest`, `SearchScreenTest` | — |
| Background jobs and schedules | `jobs.test.ts`, `register.test.ts`, `queue.test.ts` (core) | — | — | — |
| OSM data refresh | `pipeline.test.ts`, `refresh.test.ts`, `jobs.test.ts` | `admin-monitoring.test.tsx` | — | — |
| Admin CLI | `cli.test.ts` | — | — | — |
| Configuration | `apps/{api,worker}/test/unit/config.test.ts` | — | — | — |
| The Android app's API contract | `schemas.test.ts` | — | — | `pnpm verify:mobile` (live) |
