-- Roads where Queensland's police may set up a mobile speed camera (their list of sites, by road
-- and suburb), matched to OSM ways in each map data refresh and kept with the other hazards along
-- whole roads.

-- The kind check, by whatever name a refresh's table swap left it with.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'way_hazards'::regclass AND contype = 'c' LOOP
    EXECUTE format('ALTER TABLE way_hazards DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE way_hazards ADD CONSTRAINT way_hazards_kind_check
  CHECK (kind IN ('ford', 'floodway', 'one_lane_bridge', 'curve', 'mobile_camera'));
