import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROAD_FACTS_TABLES } from '../../src/pipeline/osm-roads.js';

const script = resolve(__dirname, '../../../../infra/scripts/deploy-small.sh');
const text = readFileSync(script, 'utf8');

// The script itself is checked by using it (docs/deploy-small-server.md). This keeps `places` copying
// every table the places step builds: a table left out reaches the small server empty, and routes
// there quietly lose what it holds (warnings went missing that way once).
describe('deploy-small.sh', () => {
  it('is valid shell', () => {
    expect(() => execFileSync('sh', ['-n', script])).not.toThrow();
  });

  it('sends the places and every table the road facts import builds', () => {
    const tables = /^\s*tables="([^"]+)"/m.exec(text)?.[1]?.split(/\s+/);
    expect(tables).toBeDefined();
    expect(tables).toContain('places');
    for (const table of ROAD_FACTS_TABLES) expect(tables).toContain(table);
  });

  it('dumps, empties and analyses the tables from that one list', () => {
    expect(text).toContain('pg_dump -U wayfinder -d wayfinder --data-only $dump_args -Fc');
    expect(text).toContain("TRUNCATE $(echo $tables | tr ' ' ',')");
    expect(text).toContain("$(for t in $tables; do printf 'ANALYZE %s; ' \"$t\"; done)");
  });
});
