import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { STOP_KINDS, STOP_KIND_LABELS } from '@wayfinder/shared/stops';
import { z, type ZodType } from 'zod';
import { CarNavSchema, CarParams, CarPlacesSchema, CarPlannedSchema, CarPlanSchema, CarRouteLineSchema, CarSpeedLimitSchema, CarStatusSchema } from '../src/car/protocol';

const dir = join(__dirname, '../modules/wayfinder-car/android/src/test/resources/fixtures');
const schemaFor: Record<string, ZodType> = {
  'status.json': CarStatusSchema,
  'places.json': CarPlacesSchema,
  'plan.json': CarPlanSchema,
  'planned.json': CarPlannedSchema,
  'route-line.json': CarRouteLineSchema,
  'speed-limit.json': CarSpeedLimitSchema,
  'nav-navigating.json': CarNavSchema,
  'nav-arrived.json': CarNavSchema,
  'stop-kinds.json': z.object({ kinds: z.array(z.object({ id: CarParams.stopsAlong.shape.kind, label: z.string() })) }),
};

it.each(Object.entries(schemaFor))('%s is what the JavaScript side sends', (file, schema) => {
  const parsed = schema.safeParse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
  expect(parsed.error?.issues ?? []).toEqual([]);
});

it('checks every fixture the Kotlin tests read', () => {
  expect(readdirSync(dir).sort()).toEqual(Object.keys(schemaFor).sort());
});

// The car lists the kinds itself (StopKinds.kt reads the same file in its tests): the same ones, in
// the same order, called the same, as the phone's Add a stop.
it('the car offers the same kinds of stop as the phone', () => {
  const { kinds } = JSON.parse(readFileSync(join(dir, 'stop-kinds.json'), 'utf8')) as { kinds: Array<{ id: string; label: string }> };
  expect(kinds).toEqual(STOP_KINDS.map((id) => ({ id, label: STOP_KIND_LABELS[id] })));
});
