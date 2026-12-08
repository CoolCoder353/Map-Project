# Deploying to a small server

For a server too small to build images or map data itself: about 2 GB RAM and 10 GB disk, behind a proxy that terminates HTTPS. The live example is `maps.coolcodertech.com` (host `maps`, Proxmox CT 112), serving **Queensland only**. HTTPS ends at Cloudflare, and a Cloudflare Tunnel (`cloudflared`, running on the CT itself) brings requests to Caddy on port 8080. Until 2026-10-26 it was `maps.paulsjones.com`, through an nginx proxy at 192.168.50.34; that path stays up until everyone has an APK built for the new address (see [Open items](#open-items)).

Everything heavy happens on a bigger machine: Docker images, the OSM import (graph, tiles, places). `infra/scripts/deploy-small.sh` streams the results over SSH.

**Access:** `ssh root@maps` from the build machine (key-based). The checkout is `/opt/wayfinder`, and compose commands there always take both files:

```bash
cd /opt/wayfinder/infra && docker compose -f docker-compose.yml -f docker-compose.small.yml ps
```

## What runs on the server

`docker compose -f docker-compose.yml -f docker-compose.small.yml`:

| Service | Memory (measured) | Notes |
|---|---|---|
| graphhopper | ~1.05 GB | Graph memory-mapped (`MMAP`), 1 GB heap; 512 MB thrashes in garbage collection on isochrones |
| db | ~220 MB | `shared_buffers=128MB` |
| api | ~90 MB | |
| worker | ~70 MB | Slim image: no Java, Planetiler or osmium; map refreshes refused (`OSM_REFRESH_ENABLED=false`) |
| web (Caddy) | ~20 MB | Plain HTTP on `HTTP_PORT` (8080); the proxy does HTTPS |

Disk: about 2.2 GB of images, 0.6 GB of map data (Queensland graph 355 MB, tiles 264 MB), about 1 GB of database (0.5 GB before G-NAF's addresses), plus the OS.

`infra/.env` on the server (created with generated secrets; readable by root only):

```
PUBLIC_URL=https://maps.coolcodertech.com
SITE_ADDRESS=http://:8080
HTTP_PORT=8080
ACME_EMAIL=admin@localhost          # unused behind the proxy
POSTGRES_PASSWORD=…                 # change inside Postgres first; see operations.md
JWT_SECRET=…
```

`PUBLIC_URL` makes the API hand out `https://` tile and style URLs whatever the proxy forwards. Caddy trusts `X-Forwarded-For` and `X-Forwarded-Proto` from private-range addresses, so rate limits apply per visitor. If the proxy connects from a public address, add that address to `trusted_proxies` in `infra/caddy/Caddyfile`.

## Building a region's map data (on the big machine)

Queensland is cut from the Australia extract using its own boundary, then run through the normal pipeline into a separate volume and a throwaway database:

```bash
# 1. cut Queensland (needs the Australia extract in wayfinder_osmdata)
docker volume create wayfinder_qlddata
docker run --rm -v wayfinder_osmdata:/src:ro -v wayfinder_qlddata:/data --entrypoint sh wayfinder-worker -c '
  set -e; mkdir -p /data/osm /data/sources
  osmium tags-filter --overwrite /src/osm/australia-latest.osm.pbf r/ISO3166-2=AU-QLD -o /tmp/b.pbf
  osmium export --overwrite --geometry-types=polygon /tmp/b.pbf -o /tmp/b.geojson
  node -e "const fs=require(\"fs\"),fc=JSON.parse(fs.readFileSync(\"/tmp/b.geojson\"));fs.writeFileSync(\"/data/osm/qld.geojson\",JSON.stringify({type:\"FeatureCollection\",features:fc.features.filter(f=>f.properties[\"ISO3166-2\"]===\"AU-QLD\").slice(0,1)}))"
  TS=$(osmium fileinfo -g header.option.osmosis_replication_timestamp /src/osm/australia-latest.osm.pbf)
  osmium extract --overwrite -s smart --set-bounds -p /data/osm/qld.geojson /src/osm/australia-latest.osm.pbf \
    --output-header=osmosis_replication_timestamp="$TS" -o /data/osm/australia-latest.osm.pbf
  cp -r /src/sources/. /data/sources/'

# 2. a throwaway database for the places import
docker run -d --name wf-qld-db --network wayfinder_default -e POSTGRES_USER=wayfinder \
  -e POSTGRES_PASSWORD=qld-build-only -e POSTGRES_DB=wayfinder postgres:17-bookworm
docker run --rm --network wayfinder_default -e DATABASE_URL=postgres://wayfinder:qld-build-only@wf-qld-db:5432/wayfinder \
  -e JWT_SECRET=build-only-build-only-build-only-0000 wayfinder-api node dist/cli.js migrate

# 3. G-NAF, camera sites, graph, tiles and places (~15 min; gnaf downloads 1.9 GB when there is a newer release)
docker run --rm --network wayfinder_default -v wayfinder_qlddata:/data \
  -e DATABASE_URL=postgres://wayfinder:qld-build-only@wf-qld-db:5432/wayfinder -e DATA_DIR=/data \
  -e GNAF_STATES=QLD \
  -e GRAPHHOPPER_IMPORT_HEAP=8g -e PLANETILER_HEAP=6g wayfinder-worker node dist/refresh-cli.js gnaf cameras graph tiles places
```

`GNAF_STATES` keeps the national address file to the state the extract covers (for another state, its abbreviation: `NSW`, `VIC`, …). With Queensland's addresses the database is about 1.1 GB rather than 0.4 GB.

The extract keeps the pipeline's file name (`australia-latest.osm.pbf`) and tiles name (`australia.pmtiles`), so nothing else needs to change. For another state, swap `AU-QLD` for its ISO code (`AU-NSW`, `AU-VIC`, …).

## Shipping

The build database (`wf-qld-db`) must be running for the `places` step: `docker start wf-qld-db`.

```bash
infra/scripts/deploy-small.sh images   # builds and loads api, worker (slim), web, graphhopper
infra/scripts/deploy-small.sh data     # graph + tiles; swapped in beside the live data, then GraphHopper restarts
infra/scripts/deploy-small.sh places   # search data, traffic lights, speed-limit rules, lanes, warnings and camera sites + data date (needs the server stack running)
```

Each step checks free disk space on the server first. Configuration (compose files, Caddyfile, GraphHopper config) comes from the server's git checkout, `/opt/wayfinder`, so bring it up to date too. If the commits are on GitHub:

```bash
ssh root@maps "cd /opt/wayfinder && git pull --ff-only"
```

If they aren't pushed yet, send them as a bundle (replace `<last-deployed>` with the commit the server is on, from `git log -1` there):

```bash
git bundle create /tmp/wf.bundle <last-deployed>..HEAD master && scp /tmp/wf.bundle root@maps:/tmp/ && ssh root@maps "cd /opt/wayfinder && git fetch /tmp/wf.bundle master:refs/remotes/bundle/master && git merge --ff-only refs/remotes/bundle/master"
```

Then restart onto the new images. The API and the worker each apply any new migrations as they start; whichever is second waits for the first and finds them done:

```bash
cd /opt/wayfinder/infra && docker compose -f docker-compose.yml -f docker-compose.small.yml up -d
```

Finish with `verify:stack` and `verify:mobile` (below).

First admin (then invite people from the dashboard):

```bash
cd /opt/wayfinder/infra && docker compose -f docker-compose.yml -f docker-compose.small.yml exec api node dist/cli.js bootstrap-admin you@example.com
```

## Refreshing the map data

Monthly, or whenever you like: refresh Australia on the big machine (Admin → Jobs & data, or `refresh-cli.js`), re-run steps 1 and 3 above, then `deploy-small.sh data` and `deploy-small.sh places`. The server keeps serving throughout. Routing restarts for about a minute when the new graph goes in, and search is briefly empty while places load (about 20 s before G-NAF's addresses; expect a minute or so with them).

## Keeping the phone app in step

The Android app and the server move together: the app is built from the same checkout. After a
release that changes the API's shape — the coverage switch from hexagons to roads did — install
the new APK, because an older build reads fields that no longer exist.

```bash
EXPO_PUBLIC_API_URL=https://maps.coolcodertech.com infra/scripts/build-apk.sh
VERIFY_REGION=qld API_URL=https://maps.coolcodertech.com EMAIL=… PASSWORD=… pnpm verify:mobile
```

The address is baked into the APK at build time and is what the app talks to, so pass the real
one. The script refuses a documentation address and checks the finished file points where you
meant; `verify:mobile` then proves the server still answers everything the app asks for. The
checks before a build, and how to test the file before sharing it, are in
[build-android.md](build-android.md).

## What is deployed now

On 2026-10-26 the public address moved from `maps.paulsjones.com` to `maps.coolcodertech.com` (a Cloudflare Tunnel in place of the nginx proxy and router port 443). The server, its database and its map data did not move: both addresses reach the same containers, so nothing was copied. `PUBLIC_URL` in `infra/.env` is the new address, so CORS allows only the web app there, and tile and style URLs point there. A full database dump from before the docs and app changed is at `/root/wayfinder-2026-10-26-host-migration.sql.gz` (3 users, 206 trips, 33 feedback items; the newest trip is from 2026-10-25). Checked: `/api/health`, `/privacy` and `/delete-account` answer on both addresses. `verify:stack` and `verify:mobile` were not run against the new address (they need an admin and a throwaway account's passwords).

Queensland (OSM 2026-11-04, G-NAF August 2026), 2,325,579 places, 28,825 traffic lights, 3,996 roads with limit rules, 10,908 roads with lanes, 185,687 surveyed speed signs and, new, 39,526 roads with something to warn of (36,806 of them with a mobile speed camera site: 3,020 of Queensland Police's 3,122 active sites found on the map) and 18,950 hazards at points (level crossings, humps, fords, 82 speed and 1 red-light camera from OSM). Code from 2026-12-08 (`005d642`: warnings about the road ahead and "limit drops ahead" with the over-the-limit chime, Queensland's mobile speed camera sites, adding a stop during a trip with `POST /api/routes/stops`, and `tunnels` on routes; migrations 015 and 016), deployed with `deploy-small.sh images`, `git pull`, `up -d` (the worker applied both migrations), then `cameras places` run here against the build database with the new worker and `deploy-small.sh places` (61 s, search empty meanwhile). A dump from just before is at `/root/wayfinder-before-2026-12-08-driving.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up; and, read-only inside the API container (the routing engine and the live road facts, nothing recorded), routes through Clem7 and AirportlinkM7 carry tunnel stretches of 4.8 km and 2.8 km, routes in Brisbane carry mobile camera sites and speed cameras, and from Cleveland to Capalaba Add a stop lists six petrol stations (0–1 min added) and four cafes in 36–87 ms. A Toowong to Kelvin Grove trip took the surface roads rather than Legacy Way. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). App 0.8.0 (versionCode 22) went to Play's internal testing the same day. Before that, Queensland (OSM 2026-11-04, G-NAF August 2026) had 2,325,579 places (2,070,034 of them G-NAF addresses), 28,825 traffic lights, 3,996 roads with limit rules, 10,908 roads with lanes and 185,687 surveyed speed signs, on a 3 GB / 14 GB VM. Code from 2026-11-16 (`0efdae3`: street addresses from G-NAF in search, and the two app-side trip upload fixes before it; migration 014), deployed with `deploy-small.sh images`, `git pull`, `up -d`, then `gnaf places` run here against the build database with the new worker and `deploy-small.sh places` (65 s, search empty meanwhile). The database went from 484 MB to 1,032 MB, leaving 6.5 GB of disk free. A dump from just before is at `/root/wayfinder-before-2026-11-16-gnaf.sql.gz` (all but `places`). On `up -d` the API and the worker both tried to apply migration 014 at once; the worker won, the API stopped with a duplicate-key error and came back by itself on its restart a few seconds later (migrating now happens under a lock, so the second waits; that fix went out the same day). Checked: `/api/health` reports database and routing up; the web app served carries Geoscape's credit; and, read-only inside the API container, from Cleveland "12 Wellington St, Cleveland QLD 4163" and "100 Adelaide Street Brisbane" put that address first, "3/45 Shore Street West Cleveland" lists 45 Shore Street West second after the street, and "Woolworths Cleveland", "pharmacy" and a misspelt "wellingtn street" answer as before, all in 95–160 ms ("12-14 Middle Street Cleveland", where there is no number 12, took 251 ms and lists 122 and 123). `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, Queensland (OSM 2026-11-04) had 929,419 places and no G-NAF addresses, with code from 2026-11-14 (`faded99`: a plan asked for from a moving car starts the way it is going, `heading` on `POST /api/routes/explore`; no migration), deployed with `deploy-small.sh images`, `git pull` and `up -d`. A dump from just before is at `/root/wayfinder-before-2026-11-14-car-fixes.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up, the running API image carries the change, and the day before, read-only, the live routing engine accepted a heading with alternatives, a detour model and a via point. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, code from 2026-11-13 (`3fff424`: lanes for turns, Queensland's surveyed speed signs for estimated limits, limits to check from drives, and a business's phone, website and check date; migration 013), deployed with `deploy-small.sh images`, `git pull`, `up -d`, the places step rebuilt here with the new worker and `deploy-small.sh places` (which now carries `way_lanes`), then `speed-signs-cli.js` run once on the server (it reached data.qld.gov.au directly; 64 regions, 185,687 signs). A dump from just before is at `/root/wayfinder-before-2026-11-13-lanes-signs.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up; migration 013's tables exist; and, read-only inside the API container, five real drives (CBD to Carina, Cleveland to Capalaba, Toowong to Chermside, Ipswich to Springfield, Townsville to Kirwan) route in 35–176 ms and show lanes on 14 of their turns, each marking the lanes the turn needs; the survey gives Burnett Lane in the CBD its signed 10 km/h and Ann Street 40 where the map has no limit; searching "pharmacy" from Cleveland shows a phone number. `limit_checks` is empty until drives matched from now on build it. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, Queensland (OSM 2026-11-04) had 929,466 places and 28,825 traffic lights. Map data refreshed 2026-11-06 with `deploy-small.sh data` and `places` (no code change; `/api/health` up, GraphHopper restarted on the new graph; `verify:stack` and `verify:mobile` were not run); it was OSM 2026-09-16, 892,695 places, 28,796 traffic lights and 3,910 speed-limit rules (2,299 school zones) before. Code from 2026-11-10 (`8b63e58`: the second phone and car run's and the usability pass's server parts: a shop and the suburb after it with no comma, "gym" as a kind of place, navigated trips under 100 m not kept, trips named by where they went; migration 012, `destination_name` on `track_batches` and `trips`), deployed with `deploy-small.sh images`, `git pull` and `up -d`. A dump from just before is at `/root/wayfinder-before-2026-11-10-trip-destinations.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up, the API logged migration 012 and both columns exist; and, read-only inside the API container, from Cleveland "gym" lists gyms, and "Woolworths Cleveland", "Bunnings Capalaba" and "McDonalds Victoria Point" each put that shop in that suburb first, in 100–150 ms (the last two were missed by the first deploy of `93a9e0f` the same evening and fixed in `8b63e58`). `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, code from 2026-11-10 (`09c94b7`: the phone and Android Auto run's findings: drive-time bands in Discover, where trips ended, road dates on coverage, the driving map style without bus stops or clutter, "1 George St Brisbane", loops without out-and-back spurs and walks off main roads; no migration), deployed with `deploy-small.sh images`, `git pull` and `up -d`. A dump taken just after (no migration, so the data is as before) is at `/root/wayfinder-2026-11-10-device-fixes.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up, and the live style leaves out `poi` and `building` with `&driving=1`. `verify:stack` and `verify:mobile` were not run. The bird-hide filter (P42) waits for the next `deploy-small.sh places`. Before that, code from 2026-11-09 (`dc79354`: test accounts, left out of learned speeds and light timings and switched in `/admin`; migration 011), deployed with `deploy-small.sh images`, `git pull` and `up -d`. A dump from just before is at `/root/wayfinder-before-2026-11-09-test-accounts.sql.gz` (all but `places`). Checked: `/api/health` reports database and routing up; `users.test_account` exists with no account marked yet (4 users); the admin user `PATCH` still asks for a sign-in. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, code from 2026-11-05 (`c605a7f`: the open feedback fixes and the car's Home with saved places, a map following the car and `GET /api/roads/speed-limit`; deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration; `/api/health` up, the new endpoint asks for a sign-in, and read-only inside the API container it gives the limits trips showed at five reported spots (60 at the Ziegenfusz Road lights, 70, 80, and none on Russell Street and Shore Street North) in 6–71 ms; `verify:stack` and `verify:mobile` were not run). Before that, code from 2026-11-03 (`cad0f70`: turns too close to make left out of new routes, the map picture with car reports and its privacy wording, and the review fixes from PR 7; deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration; `/api/health` up and the new privacy wording served; `verify:stack` and `verify:mobile` were not run). Before that, `008fe73` ( the to-do list, deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration; `/api/health` up, and read-only, the newest trips come with their road-matched line and as many new-road stretches as their new-road counts). Before that, `3b93324` ( the 2 November playtest fixes, deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration; `/api/health` up, and read-only, Cleveland Redland Bay Road at Cleveland now shows no limit where it showed a guessed 50). Before that, `630b65a` ( traffic lights, school zones, estimated limits, speeds and waits at lights learned from drives; migrations 009 and 010), deployed with `deploy-small.sh images`, `git pull`, `deploy-small.sh data` (the graph rebuilt from the same extract with estimated limits and urban density; tiles unchanged), `up -d` and `deploy-small.sh places`, in that order: GraphHopper's new config doesn't load the old graph, and `places` needs migration 009. A dump from just before is at `/root/wayfinder-before-2026-11-02-lights.sql.gz` (all but `places`; 3 users, 268 trips). Checked: `/api/health` reports database and routing up; the lights tile for the CBD and the style's `traffic-signals` layers answer; and, read-only inside the API container, CBD to Carina routed through the live graph and finished with the live data finds 21 sets of lights, 3 turns at them, a 40 km/h school zone at 8:15 on a Tuesday that is gone at noon, and 3 estimated stretches, its time going from 11.3 to 16.4 min. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, code from 2026-10-30 (`b996f68`: the 0.5.4 app release, the security review fixes, 404 and 400 for malformed ids and cursors), deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration. A dump from just before is at `/root/wayfinder-before-2026-10-30-deploy.sql.gz` (all but `places`). `/api/health` reports database and routing up and `/privacy` answers; `verify:stack` and `verify:mobile` were not run. Before that, code from 2026-10-26 (`1c17d43`: fixes from reviewing the October feedback changes: search no longer repeats a saved place, the 50-place limit holds under simultaneous saves, a roundabout split by a stop keeps its exit angle), deployed with `deploy-small.sh images`, `git pull` and `up -d`; no migration. A dump from just before is at `/root/wayfinder-before-2026-10-26-review-fixes.sql.gz` (all but `places`). `/api/health` reports database and routing up; `verify:stack` and `verify:mobile` were not run. Before that, code from 2026-10-08 (`330316f`: the 5–7 October feedback fixes; migration 008, saved places), deployed with `deploy-small.sh images` and `git pull` on the server. Checked read-only against the live graph: a new route from Ironbark Street heading north (the dead end of the 5 October reroute loop) starts "Turn around when you can", and the Boundary Road roundabout's exit 1 carries its angle (154°); `/api/health` reports database and routing up and `/api/saved-places` asks for a sign-in. `verify:stack` and `verify:mobile` were not run (they need an admin and a throwaway account's passwords). Before that, code from 2026-10-04 (`84f250e`: the public contact WeaponryAndResourcesGame@gmail.com on `/privacy` and `/delete-account`), deployed through a git bundle; checked that both pages show the new address and `/api/health` reports database and routing up. `verify:stack` and `verify:mobile` were not run for this deploy, which changed only the web pages. Before that, code from 2026-10-01 (the 28-29 September feedback fixes: one trip per drive, every stretch of a road kept, roundabout exits, reroutes that start the way you're going, addresses found in their suburb; migration 007), deployed through a git bundle and checked read-only against the live graph and places: a U-turn round the Waterloo Street roundabout reads "exit 4" wherever a detour's stop lands on it, a reroute heading north carries on to the roundabout instead of turning back, and contact-style addresses resolve in the named suburb. The reporter's 14 duplicate trips were soft-deleted and coverage rebuilt for every user; a database dump from before is at `/root/wayfinder-before-2026-10-01-fixes.sql.gz` (all but `places`). Before that, code from 2026-09-28 (explore without U-turns, speed limits on routes), checked by running the deployed routing against the live graph and places, read-only: detours on four Brisbane-area trips with no U-turns, and car loops offered from Cleveland, Carindale and Toowoomba at 20, 30 and 60 minutes, except Toowoomba at 30 (no loop there fits the time). Caddy sees `cloudflared` on the CT, which reaches the published port through the Docker bridge (172.18.0.1, a private address), and takes the forwarded client IP (`X-Forwarded-For`, the same as `Cf-Connecting-Ip`) and `https` from it. Requests still arriving through the old host come from the nginx proxy at 192.168.50.34.

## Checking it

```bash
VERIFY_REGION=qld API_URL=https://maps.coolcodertech.com ADMIN_EMAIL=… ADMIN_PASSWORD=… pnpm verify:stack
```

```bash
VERIFY_REGION=qld API_URL=https://maps.coolcodertech.com EMAIL=… PASSWORD=… pnpm verify:mobile
```

`VERIFY_REGION=qld` matters: the default tests Canberra, which this server has no map for. `verify:mobile` records a short trip and a feedback item, so use a throwaway account and delete it afterwards.

Live on 2026-09-23 against `https://maps.paulsjones.com`: all 19 `verify:stack` checks and all 15 `verify:mobile` checks pass. Search takes about 100 ms, fastest routes about 100 ms, and Discover about 7 s (its isochrone is the slow part with a memory-mapped graph). Explore finds nothing for Brisbane to the Gold Coast within 45 minutes extra: every road that differs from the M1 costs more than that.

## Open items

Found on the live server and not yet dealt with (checked 2026-09-27):

- **The old address is still up** (2026-10-26). `maps.paulsjones.com` runs through the nginx
  proxy (NPM proxy host 8), the AdGuard rewrite, cPanel DDNS and router port 443. Keep it until
  everyone has an APK built for `maps.coolcodertech.com`: older builds talk to it. After that,
  retire it step by step outside this repo, and here publish port 8080 on `127.0.0.1` only
  (`cloudflared` is on the same host) so nothing on the LAN bypasses the tunnel.

- **No backups.** There is no cron entry for `infra/scripts/backup.sh`, so the database (accounts,
  trips, feedback) exists only on this VM. Set one up as in
  [operations.md](operations.md#daily--weekly), pointing at storage off the VM.
- **The Docker API listens unauthenticated on `127.0.0.1:2375`.** Only local processes can reach
  it, but any of them can control every container, which is root on the host. Unless something
  needs it, remove the `tcp://` host from the Docker daemon's configuration.
