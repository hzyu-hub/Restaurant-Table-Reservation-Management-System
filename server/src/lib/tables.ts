import { Table } from '../models/Table.js';

export interface DefaultTableSpec {
  readonly label: string;
  readonly capacity: number;
}

/**
 * Default 20-table restaurant inventory (116 total seats):
 * 4x2, 4x4, 5x6, 4x8, 3x10.
 *
 * T1-T8 keep their original capacities so syncing against an existing
 * database preserves every table already referenced by historical bookings.
 */
export const DEFAULT_TABLES: readonly DefaultTableSpec[] = [
  { label: 'T1', capacity: 2 },
  { label: 'T2', capacity: 2 },
  { label: 'T3', capacity: 4 },
  { label: 'T4', capacity: 4 },
  { label: 'T5', capacity: 6 },
  { label: 'T6', capacity: 8 },
  { label: 'T7', capacity: 10 },
  { label: 'T8', capacity: 10 },
  { label: 'T9', capacity: 2 },
  { label: 'T10', capacity: 2 },
  { label: 'T11', capacity: 4 },
  { label: 'T12', capacity: 4 },
  { label: 'T13', capacity: 6 },
  { label: 'T14', capacity: 6 },
  { label: 'T15', capacity: 6 },
  { label: 'T16', capacity: 6 },
  { label: 'T17', capacity: 8 },
  { label: 'T18', capacity: 8 },
  { label: 'T19', capacity: 8 },
  { label: 'T20', capacity: 10 },
];

export interface SyncTablesResult {
  readonly insertedCount: number;
  readonly totalCount: number;
}

/**
 * Ensures every table in `DEFAULT_TABLES` exists in MongoDB.
 *
 * Uses `$setOnInsert` so startup sync only inserts missing tables and never
 * overwrites manual capacity or `active` edits on existing rows.
 */
export async function ensureDefaultTables(): Promise<SyncTablesResult> {
  await Table.createIndexes();

  const result = await Table.bulkWrite(
    DEFAULT_TABLES.map((table) => ({
      updateOne: {
        filter: { label: table.label },
        update: {
          $setOnInsert: {
            label: table.label,
            capacity: table.capacity,
            active: true,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );

  const totalCount = await Table.countDocuments();
  return {
    insertedCount: result.upsertedCount,
    totalCount,
  };
}
