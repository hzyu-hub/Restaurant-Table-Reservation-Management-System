import { describe, expect, it } from 'vitest';
import { DEFAULT_TABLES, ensureDefaultTables } from '../src/lib/tables.js';
import { Table } from '../src/models/Table.js';

describe('ensureDefaultTables', () => {
  it('populates all 20 default tables (116 seats) on an empty database and is idempotent', async () => {
    const first = await ensureDefaultTables();
    expect(first).toEqual({ insertedCount: 20, totalCount: 20 });

    const tables = await Table.find().select({ _id: 0, label: 1, capacity: 1, active: 1 }).lean();
    expect(tables).toHaveLength(DEFAULT_TABLES.length);

    const byCapacity: Record<number, number> = {};
    let totalSeats = 0;
    for (const table of tables) {
      expect(table.active).toBe(true);
      byCapacity[table.capacity] = (byCapacity[table.capacity] ?? 0) + 1;
      totalSeats += table.capacity;
    }

    expect(totalSeats).toBe(116);
    expect(byCapacity).toEqual({ 2: 4, 4: 4, 6: 5, 8: 4, 10: 3 });

    const second = await ensureDefaultTables();
    expect(second).toEqual({ insertedCount: 0, totalCount: 20 });
  });

  it('inserts only missing tables (T7-T20) without overwriting existing T1-T6 rows', async () => {
    await Table.insertMany([
      { label: 'T1', capacity: 2, active: false },
      { label: 'T2', capacity: 2, active: true },
      { label: 'T3', capacity: 4, active: true },
      { label: 'T4', capacity: 4, active: true },
      { label: 'T5', capacity: 6, active: true },
      { label: 'T6', capacity: 8, active: true },
    ]);

    const result = await ensureDefaultTables();
    expect(result).toEqual({ insertedCount: 14, totalCount: 20 });

    const t1 = await Table.findOne({ label: 'T1' }).lean();
    expect(t1?.active).toBe(false);
    expect(t1?.capacity).toBe(2);

    const t7 = await Table.findOne({ label: 'T7' }).lean();
    const t20 = await Table.findOne({ label: 'T20' }).lean();
    expect(t7?.capacity).toBe(10);
    expect(t20?.capacity).toBe(10);
  });
});
