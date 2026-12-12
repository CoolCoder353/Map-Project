# Architecture

How the pieces fit together today. Why they are this way is in the ADRs:
[0001](adr/0001-h3-instead-of-postgis.md) (no PostGIS),
[0002](adr/0002-place-search.md) (place search),
[0003](adr/0003-coverage-by-roads.md) (coverage by roads). The original design spec
([specs/2026-09-17](superpowers/specs/2026-09-17-explore-maps-design.md)) is kept as history; where
it disagrees with this page, this page is right.

**The one rule:** everything runs on one server. Routing, tiles and search never call an outside
service. The only outside downloads are public data the map is built from, fetched when map data
is built and never while the app is used: the OpenStreetMap extract, the national address file
(G-NAF) and Queensland Police's mobile speed camera sites in the monthly refresh, and Queensland's
speed sign survey, imported once.

## Components

```
 phone (Expo)      browser (React)
      │  HTTPS            │
      └──────┬────────────┘
           Caddy  ── static web build
             │  /api, /tiles, /map
            API (Fastify, :3000) ──── GraphHopper (:8989)
             │                              ▲
         PostgreSQL 17 ◄──── worker (pg-boss jobs) ─┘
             ▲                  │
             └── PMTiles file ◄─┘ (monthly map build)
```

| Component | Code | Role |
|---|---|---|
| Caddy | `infra/caddy/Caddyfile` | TLS (or plain HTTP behind a proxy), serves the web build, forwards `/api`, `/tiles`, `/map` to the API |
| API | `apps/api` | REST API, map style and vector tiles, admin CLI (`dist/cli.js`). Runs migrations on start |
| Worker | `apps/worker` | Background jobs and the OSM refresh pipeline |
| Core | `packages/core` | Services shared by API and worker: database, auth, routing, tracks, roads, places, admin, metrics |
| Shared | `packages/shared` | Zod schemas (the API contract), geo/H3 helpers, novelty scoring, trip segmentation, copy catalogue |
| Nav | `packages/nav` | Turn-by-turn engine, pure TypeScript, used by the Android app |
| GraphHopper | `infra/graphhopper` | Self-hosted routing: CH for fastest, LM plus per-request custom models for explore, `/match` for snapping trips to roads |
| PostgreSQL | `packages/core/src/db/migrations` | Everything else. Stock Postgres 17 with `pg_trgm`; no PostGIS |
| Web | `apps/web` | Planner, coverage, trips, settings, admin dashboard at `/admin` |
| Android | `apps/mobile` | The same planning features, turn-by-turn, background tracking, contacts search |

## Main flows

### Recording travel → coverage

1. The phone records fixes (`apps/mobile/src/tracking/background.ts`) into a SQLite queue and
   uploads them in batches to `POST /api/tracks/batches`. A batch id makes retries idempotent. A
   batch the server rejects as invalid is dropped, so it cannot block later ones. While a
   navigated trip runs, background recording leaves that time to it (it records its own fixes).
   Waiting points go up once 50 are queued or three minutes after the last try, when the app is
   opened or comes back to the screen, and when a navigated trip starts or ends, so a short trip
   without directions still reaches Trips. A network check or upload that never answers is given
   up on (10 s and 2 min) so it cannot hold back every later upload; one given up on sends nothing more, and every batch is checked against the signed-in account before it goes (`src/tracking/sync.ts`).
   The session (`src/lib/session.tsx`) keeps the device in line with the account's tracking
   setting, and checks again each time the app comes to the foreground, so tracking that was
   waiting on "Allow all the time" starts as soon as it is granted in the phone's settings.
2. `trackService.ingestBatch` stores `track_points` and queues `process-tracks`.
3. `processUserTracks` (`packages/core/src/services/tracks.ts`) splits points into trips (a
   10-minute gap or a 5-minute stop ends a trip; under 100 m is discarded) and records visited
   H3 cells. A batch that continues a trip extends it and clears its road match. Batches arrive
   a minute or so at a time, so a rest of a minute or more at the end of one is held back until
   the next shows whether it was a red light or the end of the trip; that way a stop spread over
   several uploads still ends the trip. Fixes the filter rejects (inaccurate, GPS jumps) are
   deleted at once, and background fixes from the time of a navigated trip are dropped in its
   favour (navigation groups are processed first).
4. `roadService.matchTrips` (`roads.ts`) sends each unmatched trip to GraphHopper `/match` with
   `osm_way_id` details and records the ways in `visited_ways` (every stretch travelled of each
   way, in `pieces`, with each metre counted once in `length_m`), the snapped line in
   `trips.matched_geometry`, and roads new to the person in `trips.new_roads`. Oldest trips go
   first, so a road counts as new for the trip that first travelled it. Trips that can't be
   matched (off-road) keep their raw line and count no road, and so does a match more than 1.5
   times the recorded line plus 300 m (`plausibleMatch`): sparse or jumping fixes let the engine
   wander the street grid between them (a 1.6 km drive once matched 11.5 km and 185 roads). The
   phone records no fix less sure than 50 m, nor a jump faster than 70 m/s (`navigationService.ts`).
5. `GET /api/coverage` draws `visited_ways` in the map view; `GET /api/coverage/stats` counts
   kilometres of road.

Hexagons (`visited_cells`) are still recorded, but only as an internal index for steering explore
routes; nothing user-facing shows them.

### Planning routes

`routingService` (`packages/core/src/services/routing.ts`):

- **Fastest:** one GraphHopper request (CH).
- **Explore A→B:** builds the person's visited set, asks GraphHopper for alternatives that avoid
  visited areas (a custom model with `areas`) and routes via unexplored areas. Via points are
  snapped to through-roads so detours don't end in cul-de-sacs. A detour that still turns around
  at its via (a dead end, or a via on a road node, where GraphHopper's `pass_through` can't tell
  through from back) is asked for again, up to twice, with the via moved to the middle of the road
  it turned off (`viasAvoidingTurnarounds`). Candidates within the extra-time budget are scored by
  new kilometres of road (`packages/shared/src/novelty.ts`), with out-and-back retracing penalised.
  A driving detour or round trip that asks for any U-turn is never offered (they're illegal at
  lights and wherever signed); on foot, one is allowed.
- **Speed limits:** every route carries GraphHopper's `max_speed` as `speedLimits`, and Android
  turn-by-turn shows the limit of the road you're on. A short unknown stretch between two known
  roads (a junction) keeps the limit before it; longer unknown ones show none. Where no limit is
  mapped, GraphHopper's limit estimator (`max_speed_calculator`, with urban density) fills in the
  legal default; those come as `estimatedSpeedLimits` and show in a grey ring on the phone and in
  the car. School zones (`maxspeed:conditional`) lower the limit while in force, by the road's own
  clock; roads with electronic signs (`maxspeed:variable`, `maxspeed=signals`) show none. Tapping the
  limit on the phone's Navigate screen files a `speed_limit` report with where it was, which the
  admin dashboard links to OpenStreetMap for fixing.
- **Finishing each route** (`road-facts.ts`, `packages/shared/src/road-facts.ts`): after the
  candidates are chosen, every route gets what the database knows about its roads. Driving routes
  get the sets of traffic lights on them (`traffic_signals` within 12 m of the line, one set per
  junction, none beside a bridge or tunnel), turns at them say "At the lights, …", and the engine
  says which set ("at the third set of lights") from further back. The time adds an average wait
  per set (15 s; 6 s at a pedestrian crossing, 10 s at a ramp meter), and replaces the engine's time
  with the speed trips actually go wherever enough of them have driven that road at this time.
- **Speeds learned from drives** (`road-speeds.ts`): matching a car trip also times it along each
  road (`road_speed_samples`, leaving out the first and last road, short stretches and gaps in the
  fixes). The nightly `road-speeds` job keeps the median per road, weekday or weekend and hour
  (and the whole day): each person's median, then the median of those, wherever three or more
  trips from two or more people agree, from the last 180 days. So one person can't set a road's
  speed for everyone, and a road only one person drives keeps the engine's. Only drives that still
  stand count: not deleted trips, trips since marked as walks, or deleted, disabled or test accounts (an admin marks an account used for testing, so test drives never change anyone's routes). Where those say
  the fastest route is usually slow at this time, the routing engine's alternatives are asked for
  and the quickest by the same measure is offered, marked "Usually slow at this time" if it still
  is. With a small group most roads have no learned speed, and keep the engine's.
- **Limits to check** (`rebuildLimitChecks` in `road-speeds.ts`): each sample also keeps the limit
  the map gave the road (map matching asks for `max_speed`) and where. The same nightly job lists
  in `limit_checks` the roads where drives from two or more people (three or more trips) typically
  go 15 km/h or more over the limit, or, on a road of 80 or more, are 30 under it even at their
  quicker (85th percentile). Admin → Limits to check shows them with links to fix them in
  OpenStreetMap; the next map refresh brings the fix in.
- **Lanes** (`packages/shared/src/lanes.ts`): driving routes look up `way_lanes` for their ways.
  For each turn, the way leading into it gives its `turn:lanes` in the direction travelled (found
  by where the route lies along the way's line), only where the turn is within 30 m of the way's
  end. The lanes that suit the turn (a left turn's left lanes, a roundabout's by how far round the
  exit is) are marked; the phone draws them under the turn with "Use the left lane" for screen
  readers. The car screen doesn't show them yet.
- **Surveyed speed signs** (`speed-signs.ts`, `surveyedEstimates`): Queensland's 2019-20 survey of
  speed limit signs (data.qld.gov.au, CC BY 4.0), imported once by an admin
  (`node dist/speed-signs-cli.js`) into `speed_signs`. It is an outside download agreed for this
  use, like G-NAF's addresses, and never called while the app is used. Routes use a
  sign only on stretches the map has no limit for. School zones, roadworks and signs that hold
  part of the time are left out. The map's credits name the survey.
- **Waits at lights learned from drives** (`light-timing.ts`, `packages/shared/src/light-timing.ts`):
  matching a car trip also times it through each set of lights where its fixes are at most 5 s
  apart while moving (in practice navigated drives, a fix a second; standing still the phone sends
  none, as navigation asks for a fix every second or 5 m, so a silence between fixes within 15 m of
  each other is a wait, not missing data): which way it went (the heading it came on,
  in eighths, and straight, left, right or U-turn), whether it stopped within 120 m before them and
  for how long, and for a stop near the front of the queue when they most likely turned green (when
  it moved off, less 1.5 s, and 1.5 s per car ahead) (`signal_passes`). The nightly `light-timings`
  job keeps, per set of lights, way through, weekday or weekend and hour (and the whole day, and
  every way through), how often drives stopped and the spread of their waits, wherever five passes
  from two people agree, each person counting once, test accounts not at all (`signal_timings`). Where the changes to green
  from four or more days line up on one cycle (40–180 s), the cycle is kept too, but only if a
  cycle fitted without each day in turn predicts that day's drives better than how often drives
  stop there; most lights adjust to traffic and won't have one. The job's result also says how many
  of the last 14 days' passes the older ones predicted right. Finishing a route gives each set of
  lights its timing for the way the route goes through; arrival times use the expected wait in
  place of the flat one, and the maps draw lights with a timing red (stopped on half or more of
  drives, or red on its cycle when under 45 s away) or green. While navigating, stopped at such
  lights, the phone says roughly how much longer drives usually wait ("Usually about 20 s more"),
  counting down from the usual wait; the navigation service asks the engine every second, so the
  count goes on with no fixes coming.
  Only drives that still stand count, as for speeds; passes go with their trip and after 180 days.
- **What to warn of** (`packages/shared/src/hazards.ts`, `hazardsAlongRoute`): driving routes get
  `hazards` from `road_hazards` (points: level crossings, speed humps, fords, floodways, speed and
  red-light cameras) and `way_hazards` (whole roads: fords, floodways, one-lane bridges, curves with
  an advised speed), from OpenStreetMap, and roads with a Queensland mobile speed camera site
  (`mobile_camera`, also in `way_hazards`). A point counts within 12 m of the route (a camera
  within 30 m, and only facing the way the route goes), except a crossing, hump or ford beside a
  bridge or tunnel, which the route passes over or under. A road's hazard starts where the route
  joins it, and a road in several ways is one. A curve counts only where it's advised below the
  limit there, and a cluster of one kind (a street of humps) is one.
- **Turn-by-turn warnings** (`packages/nav/src/engine.ts`): driving, each hazard is said once
  ("Level crossing ahead", "Curve ahead, advised 45"; a mobile camera site is only shown, since a
  van is usually not there), 12 s before it at the speed going and never
  closer than 150 m, and so is a signposted limit about to drop ("Speed limit drops to 60 ahead").
  A new route doesn't say again what has been said. Warnings are spoken after whatever is being
  said rather than cutting it off. Once warned of, the nearest is shown until passed: a yellow plate
  at the top right of the phone's Navigate screen and above the car's speed readout (`aheadOf` in
  `src/car/navModel.ts`, `AheadView` in `CarOverlays.kt`). The engine also says when the speed
  goes over the limit shown (by 3 km/h), once each time until back under it; the phone plays a
  short chime for it (`NavVoice.chime`, navigation audio, so it sounds in the car too), unless
  switched off in Settings or the voice is muted.
- **Through tunnels** (`estimate` in `packages/nav/src/engine.ts`): driving routes carry their
  `tunnels`. In a tunnel, or within 150 m before one (the signal often goes at the approach), 3 s
  with no fix is the GPS gone: each second the navigation service asks the engine, which carries the
  position on along the route from the last fix at the speed then (the route's own speed there
  where the fix gave none), no further than the tunnel's end. Turns inside are said, the map and
  the car's map follow, the time left counts down, and Navigate says "No GPS in the tunnel.
  Following the route." Nothing estimated is recorded as driven, and no over-the-limit chime comes
  from an assumed speed. While carried on, fixes less sure than 50 m (phone towers guessing, often
  hundreds of metres out) are left aside, so they don't take the trip off its route; the first sure
  fix takes over, matched from the last real one, wherever the car turns out to be. A car whose
  own position keeps coming in the tunnel (some estimate it themselves) is simply followed.
- **Adding a stop** (`packages/core/src/services/stops.ts`, `POST /api/routes/stops`): during a
  drive, Add a stop on the phone's Navigate screen or in the car lists places of a kind (petrol, EV
  charging, food, coffee, toilets; `STOP_KIND_TYPES` in `packages/shared/src/stops.ts`) near the
  rest of the route. The server routes the trip from where you are, matches places within 1 km of
  its next 80 km, judges them by how far off and how far ahead they are, then routes the eight
  likeliest by way of each to say how many minutes each adds. Choosing one gives the trip a new
  route from where you are with the stop among its via points, in the order the route meets them
  (`insertStop`), and says "Stop added". The navigation service keeps the trip's added stops until
  each is reached, so a reroute after a missed turn keeps them (an explore route's detour points
  may still be dropped), and the arrival there is said by name ("You have reached Shell
  Hawthorne"). A trip takes five via points at most.
- **Round trip:** loops through unexplored areas around the start. Driving loops that need a
  U-turn aren't offered, so when the first six directions leave fewer than three loops, the other
  six are tried, then the 15° directions between them. A loop that goes back over more than 15% of
  itself the other way (an out-and-back spur, `doubledBackShare`) is only offered when there is
  nothing better, and walks keep off trunk, primary and secondary roads where they can
  (`QUIETER_WALKING`).
- **Discover:** an isochrone for the time budget, then places in areas the person hasn't reached.
  Two nearer isochrones (a third and two thirds of the time) give each place its `withinMinutes`.

### Place search

Built once per map refresh, then served from Postgres. The worker extracts places with osmium
(`apps/worker/src/pipeline/osm-places.ts`), works out each place's suburb, state and postcode
from OSM boundaries (`boundaries.ts`, `import-places.ts`), and swaps a staging table in.
Street addresses also come from G-NAF, the national address file (`gnaf.ts`): one place for each
number on each street (units and flats share their building's), with its locality, state and
postcode, loaded into the same staging table. Where OpenStreetMap has the same address, G-NAF's is
kept. Their ids start `GA`. The map's credits and the privacy page carry the credit Geoscape asks for.
`placeService.searchPlaces` ranks exact, prefix, fuzzy and category matches by text quality and
distance. Details in [ADR 0002](adr/0002-place-search.md).

### Map tiles

Planetiler builds one PMTiles file from the extract. The API serves tiles at
`/tiles/{z}/{x}/{y}.mvt` and the style at `/map/style.json`, with fonts from `infra/map-assets`.
Traffic lights aren't in the OpenMapTiles schema: the API builds them into small vector tiles from
the `traffic_signals` table (`/tiles/signals/{z}/{x}/{y}.mvt`, `signal-tiles.ts`), drawn from zoom
15 on the web, the phone and the car alike.
URLs in the style are absolute, from `PUBLIC_ORIGIN`: the Android map cannot resolve relative
URLs.

### Map data refresh

`apps/worker/src/pipeline/refresh.ts`: download the extract → G-NAF (`gnaf`: asks data.gov.au for
the current release and downloads its zip, 1.9 GB, only when it is newer than the one in
`gnaf/`; releases are quarterly) → camera sites (`cameras`: Queensland Police's mobile speed
camera and trailer site lists, two small CSVs, downloaded every refresh into `cameras/`, all or
none; if data.qld.gov.au can't be reached the last ones are kept, and with none the build goes on
without them) → GraphHopper graph → tiles → places → swap all three in. The places step also extracts traffic lights, speed-limit rules, lane
markings and what to warn drivers of (`osm-roads.ts`) into `traffic_signals`, `way_speed_rules`,
`way_lanes`, `road_hazards` and `way_hazards`, swapped in the same way. Each camera site is a road
and a suburb with no position ("Gympie Rd, Kedron"; `qld-cameras.ts`): the roads filter also keeps
ways with the sites' road names, spelled out ("Gympie Road"), and a way is a site's when it has
one of them and it or a point 30 m to either side is in the site's suburb, since roads often are
a suburb's edge. The log says how many sites were found on the map and names some that weren't. Live data is untouched until every step succeeds. Needs about 16 GB of RAM,
so a small server gets its data built elsewhere ([deploy-small-server.md](deploy-small-server.md)).

### Admin and monitoring

The API and worker record request, job and routing timings into `metrics_minute` (rolled up to
`metrics_daily`), errors into `error_events` (coordinates scrubbed), and every admin action into
the append-only `audit_log`. The dashboard reads these; there is no separate monitoring stack.

## Background jobs

pg-boss queues, handled in `apps/worker/src/jobs.ts`:

| Job | When | Does |
|---|---|---|
| `process-tracks` | after each upload | trips and visited cells, then road matching |
| `rebuild-coverage` | trip deleted, restored or re-moded; admin button | recompute cells, clear and re-match roads |
| `purge-deleted` | daily 03:17 | hard-delete users and trips deleted over 7 days ago |
| `system-sample` | every minute | CPU, memory, disk, queue depth, worker heartbeat |
| `metrics-maintenance` | hourly | roll up and prune metrics |
| `road-speeds` | daily 03:37 | rebuild typical road speeds from drives and the limits to check, drop samples over 180 days old |
| `light-timings` | daily 03:41 | rebuild how long lights hold drives, and fixed cycles; check against the last 14 days; drop passes over 180 days old |
| `osm-refresh` | `OSM_REFRESH_CRON`, or the admin button | the map data refresh |

## Clients and the API contract

Both clients and the API share the Zod schemas in `packages/shared/src/schemas`, so types agree
at compile time. The Android app still ships separately from the server, so an older APK can
read fields a newer server no longer sends. `pnpm verify:mobile` checks a running server against
what the app asks for. The server address is baked into the APK at build time.

The Android app keeps its refresh token in secure storage and restores the session on launch. If
the server can't be reached then, it says so with a Try again button rather than asking someone
who is still signed in to sign in again. Cached server data (trips, coverage, planned routes) is
dropped whenever the signed-in account changes, so the next person on a phone never sees it.

## Android Auto

The car app is a local Expo module, `apps/mobile/modules/wayfinder-car` (Kotlin; `android/` is
generated, so nothing native lives there). Android Auto binds `WayfinderCarAppService`; its screens
are Car App Library templates, and it draws its own map (MapLibre, the phone map's engine) onto
the car's surface through a virtual display, using the server's `/map/style.json`. A screen puts
a scene on the car map only while it is on top (`Screen.show` in `screens/ScreenKit.kt`), so a
late answer never repaints the map under the screen that took over.

Home offers Home (a saved place of that name) as a row of its own, one tap from its routes, and the
other saved places behind one "Saved places" row, then Search, Planned routes, Discover nearby and
Test drive: six rows at most, Android Auto's limit while driving. With no trip, while Home is on top,
its map follows the car (`IdleDrive.kt`) with the driving camera, the car's arrow, its speed and the
road's limit. Positions are the car's GNSS, which works with the phone locked, else the phone's GPS
when the car has said nothing for 5 s (`IdleFixes.kt`, listening to the phone only while Home or a trip wants
positions, asking for GPS accuracy and leaving out any rougher than 100 m). Each phone position used
also goes to the phone app, so planning starts from where the car's map shows you; the phone is
listened to on every car screen while Wayfinder is showing (`WhileShowing`), not only on Home. A plan
asked for while the car is moving carries its heading, so its routes start the way it is going
(`heading` on `POST /api/routes/explore`). Home asks the phone for its status every 30 s, and every
2 minutes while the car is moving. Positions with no heading get one from movement (20 m or more). The limit is asked of the server (`GET /api/roads/speed-limit`) one request at a time,
after 150 m of driving or 30 m over 20 s, never while parked, and isn't shown once the car is 300 m
from where it was looked up.

The car screens hold no data of their own. They ask the JavaScript side through a small bridge
(`CarBridge` in Kotlin, `src/car/controller.ts` in JS): `status` (with the saved places, Home first
then the nearest), `search`, `discover`, `plan`, `planned`, `routeLine`, `start`, `stop`, `mute`,
`speedLimit`, and `stopsAlong` and `addStop` for Add stop (its action on the directions opens the
kinds, then the places with the minutes each adds; the lists close if the trip ends), and JS pushes every navigation change back
(`src/car/navModel.ts`). The car also sends its own position once a second (`location`, from the car's
GNSS via `CarLocation.kt`): while it comes, the phone's navigation follows it and sets the phone's own
fixes aside, as the car's map does (`IdleFixes`); a car position dropped as older than one already
followed sets nothing aside; the phone's are followed again once the car's have
stopped for 5 s (`CAR_FIX_AFTER_MS`), as in a car with no location of its own. `CarLocation` logs once
a session whether the car's position is followed. Planning and Discover use the
position the car session last sent (the car's GNSS, else the phone's GPS as the car session hears it)
from the last minute, else the phone's own recent one, and only then wait for a new fix from the
phone, for at most 8 s (`PHONE_FIX_WAIT_MS`): a locked phone in a pocket may never give one. Each
request gives up after 25 s (`CarBridge`), longer than the 15 s the phone waits for the server on the
car's behalf (`CAR_SERVER_TIMEOUT_MS`) plus that 8 s, so a weak signal shows as "No connection to the server" rather than as the phone not
answering (`carModule.test.ts` keeps the three in that order). The trip handed to the car's cluster carries the current step and the
one after it. The messages are defined in `src/car/protocol.ts` and `bridge/Protocol.kt`,
pinned by fixtures both test suites read. Another test (`carModule.test.ts`) checks that every
request `BridgeCarApi.kt` sends has a handler in `src/car/handlers.ts`.

Navigation is one session for the whole app (`src/nav/navigationService.ts`), followed by the
phone's Navigate screen and the car alike; a trip started on either shows on both. Only End,
arriving, or another trip ends it: leaving the Navigate screen doesn't, and the banner over the tabs
leads back. Once one ends, the snapshot keeps `ended` (where to, how far, how long, arrived or not)
for five minutes: the banner sums it up with Resume, and the car says "Directions stopped on your
phone" when they ended without the car asking and before arriving. While it runs,
a location foreground service keeps directions coming with the phone locked. It's refused with no app screen showing (a trip started from the car, phone locked), so it's tried again when one next shows; location permission is read first and asked for only when not granted, as asking needs a screen too; the module's listener below starts either way. With the phone locked, expo-location
stops its watch and passes the service's fixes on through one background job each, which Android 16
holds back under its job quota, so the module's own listener (`PhoneLocation.kt`, events `onPhoneFix`)
sends each fix to navigation directly for the length of the trip (`src/nav/navigationLocation.ts`); its starts and stops
run one at a time, and one left over from a trip the app never ended (swiped away mid-trip) is
stopped when the app starts. A request for a new route that hasn't answered within 20 s is given up
on as the next fix arrives and asked again later. JavaScript timers only run with an app screen showing or a headless task running, so one runs for the length of a trip and while the car app is open (`src/lib/keepTimers.ts`); the checks made as fixes arrive stay in case it can't start. A new
route that starts by turning around (the car is in a dead end) is said once, "Route updated. Turn
around when you can", and not asked for again for a minute while the driver finds somewhere to
turn, unless the car gets 150 m from where it was told (it has carried on, or taken another road);
asking sooner only gave the same answer every few seconds. Arriving is said once, and the trip
ends by itself 15 s later (on a timer, or the next fix with the phone locked); the phone's Navigate
screen then closes. The session also keeps the road driven and the speed, for the maps. A muted
voice stays muted from trip to trip and across restarts (kept in secure storage, as the contacts
switch is). The phone's Navigate screen shows the turn after the next and the speed against the
limit by the same rules as the car (`thenAfter` and `overLimit` in `src/car/navModel.ts`). Back on
the car's driving screen leaves the trip running, and Home offers "Back to directions". Spoken
directions use the module's own `NavVoice`, which plays as navigation guidance and asks other audio
to duck, so music dips and comes back; where the module isn't there, `expo-speech` speaks instead
(`src/nav/voice.ts`).

If Android Auto opens Wayfinder while the phone app is closed, Kotlin starts React, and the app
entry (`apps/mobile/index.ts`) starts the car controller without any screen.

Manoeuvre icons are Material Symbols (Apache 2.0, credited in the module's `NOTICE`); both kinds of
roundabout use the clockwise icon, `wf_roundabout_cw`. A release build only answers Google's own
Android Auto hosts (the `HostValidator` allowlist in `WayfinderCarAppService`); a debug build
answers any host.

**Navigate requests.** The car service also declares the `androidx.car.app.action.NAVIGATE` filter
(`geo:` scheme), and so does `NavigateActivity`, because Android Auto looks for it on an activity
(on the phone alone that activity just opens Wayfinder), so "navigate to ..." through Google Assistant, or a `geo:` link from another app,
opens the route preview for that place. `NavigateIntents` reads the URI (`geo:lat,lon`, or
`geo:0,0?q=name`; the lat/lon order is swapped to our `[lon, lat]` there, once) and
`NavigateRequests` handles it both when it opens the car app (`onCreateScreen`) and while it is open
(`onNewIntent`): ask the phone for the account (which starts React if needed), then show the preview
for a point, or search the name and preview the first match. Signed out or offline shows the same
sentences as Home, with "Try again".

**Navigation notification.** While a trip runs, `NavNotifications` keeps one ongoing, alert-once
notification (category navigation, extended with `CarAppExtender`) with the next instruction, which
the car shows in its notification area. It is a heads-up only when the instruction changes, updates
quietly with the distance, and is removed when the trip ends or the car session does. Tapping it
brings the car app forward on the directions: the car app is started with a `wayfinder:directions`
link, which the session answers by stepping back to Home and putting the driving screen on top, from
wherever the driver was. The phone's own "Navigating to ..." service notification is separate.

**Test drive.** The host's "auto drive" (`onAutoDriveEnabled`, switched on by Google's reviewers and
the Desktop Head Unit) sends the `simulate` request. `src/car/simulation.ts` then runs the same
navigation session with made-up fixes, one a second, along the trip already running if there is
one, otherwise a built-in two-kilometre route that starts where the phone is (central Brisbane
without a position), so it works with no route chosen and no server. It is marked `simulated` in
the navigation service, which then records nothing, uploads nothing, starts no location service and
ignores the phone's real position, so a test drive can never become a trip in someone's coverage.
It ends with the trip (Done, or the car session closing).

**The map while driving.** The car's position is a view fixed where the camera keeps the car
(`SceneLayout.followPoint`), not a dot on the map, so it stays still while the map glides under it
from fix to fix. Each glide runs at an even speed and lasts as long as the fixes are apart (about a
second, kept between 0.3 and 1.5 s; `SceneLayout.glideMs`, `FollowPace`), so the map is still
moving when the next fix comes; a redraw with the car where it was doesn't start the glide again.
The phone's Navigate map does the same (`MapCanvas`'s `glideMs`), with your position held still at
the middle of the map while it follows you. Beside it, the speed limit as Australian signs show it (on the route only) and the
car's speed, red when over (`CarOverlays.kt`), and above them what's ahead to watch for, once
warned of (`AheadView`). The road driven so far is drawn too: the coordinator
keeps it (`TripTrail`), since after a reroute the route line starts where the car is. On car API
level 2 and up the map has pan, zoom and (once moved) re-centre buttons (`MapControls`,
`FollowCamera`); a drag stops it following until Re-centre. The map's styles are asked for when
the car connects (`MapStyles`), not only by Home: a trip already running puts the driving screen
straight over Home, which used to leave the map black. Roundabouts are drawn with the exit taken
(`RoundaboutIcon`, from the route's `exitAngleDeg`). Before the first fix the screen says "Finding
where you are…" rather than spinning; after 30 s without one, why.

**Using the screens.** Home's rows each carry a Material Symbols icon, tinted by the host for day
and night. A message pushed over another screen (an unreadable navigate request, a place not found)
has Back in its header, as a touch-only head unit has no other way off it. A list (Planned routes,
Discover) or a route preview that couldn't load says why with Try again, which asks again in place.
Search runs once typing pauses for half a second (or at once on submit), keeps the last results up
while the next load, and clears them when the box is emptied; an answer to older words is dropped.
Arriving shows the destination flag.

**What the car map marks.** Search results, Discover and Planned routes are numbered: each row's
image is a numbered badge (`numberIcon`), and the same badge marks it on the map (a planned route at
its middle, where routes that start together have parted), so "2" on the map is the second row.
`SceneLayout.drawing` decides the numbers, `MapPins` draws the badges and the destination pin, and
`MapFeatures` turns them into the GeoJSON the renderer's symbol layer shows; only that last step
needs MapLibre. A chosen route, on the preview and while driving, ends at a red destination pin and
has a white edge so it stands clear of the roads under it. Home marks where you are. On the driving
screen the speaker button shows whether directions are spoken (struck through when muted), and the
turn card is the route line's blue (`NavTemplates.TURN_CARD`, darker at night).

**Report.** The driving screen's Report sends a bug report from the phone with one tap
(`report` in `src/car/handlers.ts`): what the car showed, the speed limit and speed, the heading and
where, as a feedback report with the map position and a picture of the car's map (`MapPictures.kt`: only what the app draws; Android Auto draws the rest, and an app can't read it). The report waits at most 1.5 s for the picture. Typing or speaking can't be done while driving;
the driver adds details later from the phone. It sends one a minute at most (the hour's five are
shared with the phone's own form) and says so when an admin has feedback switched off or the hour's
limit is used up.

**A new route at speed.** The phone sends its speed with the heading. If the route's first turn is under
6 s of driving away (at 5 m/s or more), the server asks again through a point that far up the road, then
removes that stop from the instructions (`routePastTurnTooClose`). If the route still turns before
reaching it, the point has landed off the road, and the first answer stands. What the phone can do while
locked, and what stops: [android-auto-locked-phone.md](android-auto-locked-phone.md).

**A new route that starts by turning round.** Only a route asked for with the car's heading says
"Turn around when you can"; the phone then waits a minute before asking again, until the driver is
50 m along the new route or back on it, or 150 m from where they were told. Asked again within the
minute and told the same, it updates the route without saying so again. A U-turn on a route asked for without a heading is just the
best way from there, so it isn't waited on. The road driven is kept to 1,500 points: past that it
is drawn more coarsely further back, rather than growing for the whole trip.

Templates are the ones every Android Auto version has (`minCarApiLevel` 1). Not yet: cars with
Android built in (Android Automotive).
