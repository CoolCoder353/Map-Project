-- What to warn drivers of, rebuilt with each map data refresh beside traffic lights.

-- At a point: level crossings, speed humps, fords, floodways and cameras.
CREATE TABLE road_hazards (
  -- Where it comes from and its id there: "n123" for an OSM node.
  id text PRIMARY KEY,
  lon double precision NOT NULL,
  lat double precision NOT NULL,
  kind text NOT NULL CHECK (kind IN ('level_crossing', 'speed_bump', 'ford', 'floodway', 'speed_camera', 'red_light_camera')),
  -- Which way a camera faces traffic, degrees clockwise from north, where mapped.
  bearing real
);
CREATE INDEX road_hazards_point_idx ON road_hazards USING gist (point(lon, lat));

-- Along a whole road: fords, floodways, one-lane bridges and curves with an advised speed.
CREATE TABLE way_hazards (
  way_id bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ford', 'floodway', 'one_lane_bridge', 'curve')),
  -- A curve's advised speed (OSM maxspeed:advisory).
  kmh smallint,
  PRIMARY KEY (way_id, kind)
);
