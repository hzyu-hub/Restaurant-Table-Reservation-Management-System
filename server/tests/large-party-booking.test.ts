import { formatInTimeZone } from 'date-fns-tz';
import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { RESTAURANT_TIMEZONE } from '../src/config/booking.js';
import { Reservation } from '../src/models/Reservation.js';
import { Table } from '../src/models/Table.js';
import { TableSlot } from '../src/models/TableSlot.js';
import { staffAuthorization } from './auth-helper.js';
import { assertSlotInvariant, futureDateIso, reservationBody, seedTables } from './helpers.js';

const app = createApp();
const date = futureDateIso();
const pair = [{ label: 'T1', capacity: 10 }, { label: 'T2', capacity: 2 }];

function book(partySize: number, time = '18:00', authorization = staffAuthorization()) {
  return request(app).post('/api/reservations').set('Authorization', authorization)
    .send(reservationBody({ date, time, partySize }));
}

async function availability(partySize: number) {
  const response = await request(app).get('/api/availability').query({ date, partySize });
  expect(response.status).toBe(200);
  const slots = response.body.slots as { startTime: string; available: boolean; tablesAvailable: number }[];
  const slot = slots.find(({ startTime }) =>
    formatInTimeZone(new Date(startTime), RESTAURANT_TIMEZONE, 'HH:mm') === '18:00');
  return { tablesPerReservation: response.body.tablesPerReservation, slot };
}

function staffReservations() {
  return request(app).get('/api/staff/reservations').query({ date })
    .set('Authorization', staffAuthorization());
}

async function registerCustomer() {
  const response = await request(app).post('/api/auth/register').send({
    username: 'party-guest',
    password: ['party', 'test', 'passphrase'].join('-'),
    name: 'Party Guest',
    phone: ['416', '555', '0100'].join(''),
  });
  expect(response.status).toBe(201);
  return `Bearer ${response.body.token}`;
}

function customerReservations(authorization: string) {
  return request(app).get('/api/customer/reservations').set('Authorization', authorization);
}

describe('large-party seating', () => {
  it('prefers best-fit 10 + 2 for 12 when available and returns primary first in each view', async () => {
    const [primary, secondary] = await seedTables([10, 2, 4, 8]);
    const customer = await registerCustomer();
    expect(await availability(12)).toMatchObject({
      tablesPerReservation: 2, slot: { available: true, tablesAvailable: 2 },
    });

    const created = await book(12, '18:00', customer);
    expect(created.status).toBe(201);
    const view = { reference: created.body.reference, table: pair[0], tables: pair };
    expect(created.body).toMatchObject(view);
    for (const response of await Promise.all([staffReservations(), customerReservations(customer)])) {
      expect(response.status).toBe(200);
      expect(response.body.reservations).toMatchObject([view]);
    }

    const reservation = await Reservation.findOne({ reference: view.reference }).orFail();
    const slots = await TableSlot.find({}).lean();
    expect(slots.map(({ reservationId }) => String(reservationId))).toEqual(Array(6).fill(reservation.id));
    for (const table of [primary, secondary]) {
      expect(slots.filter(({ tableId }) => String(tableId) === String(table._id))).toHaveLength(3);
    }
  });

  it('pairs any two tables summing to the party size (8 + 4 for 12, 8 + 2 and 6 + 4 for 10)', async () => {
    await seedTables([2, 2, 4, 4, 6, 8]);
    expect(await availability(12)).toMatchObject({
      tablesPerReservation: 2, slot: { available: true, tablesAvailable: 1 },
    });
    const twelve = await book(12);
    expect(twelve.status).toBe(201);
    expect(twelve.body.tables).toEqual([
      { label: 'T6', capacity: 8 },
      { label: 'T3', capacity: 4 },
    ]);

    // At 20:00 all six tables are free: 10 guests can book two disjoint pairs (8+2 and 6+4).
    expect(await availability(10)).toMatchObject({ tablesPerReservation: 2 });
    const firstTen = await book(10, '20:00');
    expect(firstTen.status).toBe(201);
    expect(firstTen.body.tables).toEqual([
      { label: 'T6', capacity: 8 },
      { label: 'T1', capacity: 2 },
    ]);
    const secondTen = await book(10, '20:00');
    expect(secondTen.status).toBe(201);
    expect(secondTen.body.tables).toEqual([
      { label: 'T5', capacity: 6 },
      { label: 'T3', capacity: 4 },
    ]);
  });

  it('prefers a single fitting table and falls back to a 2-table pair when single tables are busy', async () => {
    await seedTables([2, 4, 6]);
    const first = await book(6);
    expect(first.status).toBe(201);
    expect(first.body.tables).toEqual([{ label: 'T3', capacity: 6 }]);

    const second = await book(6);
    expect(second.status).toBe(201);
    expect(second.body.tables).toEqual([
      { label: 'T2', capacity: 4 },
      { label: 'T1', capacity: 2 },
    ]);
    expect(await TableSlot.countDocuments()).toBe(9);
  });

  it.each([
    { capacities: [2, 4, 6], disabled: 0, partySize: 12 },
    { capacities: [2, 4, 8], disabled: 8, partySize: 12 },
    { capacities: [10], disabled: 0, partySize: 12 },
    { capacities: [10, 2], disabled: 10, partySize: 12 },
    { capacities: [10, 2], disabled: 2, partySize: 12 },
  ])('returns NO_TABLE_AVAILABLE when no single table or 2-table pair fits ($capacities, disabled $disabled)', async ({ capacities, disabled, partySize }) => {
    await seedTables(capacities);
    if (disabled > 0) {
      await Table.updateOne({ capacity: disabled }, { active: false });
    }
    expect(await availability(partySize)).toMatchObject({ slot: { available: false, tablesAvailable: 0 } });
    const response = await book(partySize);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'NO_TABLE_AVAILABLE' } });
    expect(await TableSlot.countDocuments()).toBe(0);
  });

  it('uses the least-waste available pair when the smallest secondary is busy', async () => {
    await seedTables([10, 2, 4, 6, 8]);
    expect((await book(4, '18:30')).status).toBe(201);
    expect(await availability(13)).toMatchObject({ slot: { available: true, tablesAvailable: 1 } });
    const created = await book(13);
    expect(created.status).toBe(201);
    expect(created.body.tables).toEqual([{ label: 'T5', capacity: 8 }, { label: 'T4', capacity: 6 }]);
  });

  it('keeps a ten-person booking on a single table when a 10-seater is free', async () => {
    await seedTables([10, 2]);
    const created = await book(10);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ table: pair[0], tables: [pair[0]] });
    expect(await TableSlot.countDocuments()).toBe(3);
  });

  it('counts independent paired bookings optimally without reusing tables', async () => {
    await seedTables([10, 10, 10, 10, 10, 2, 2]);
    expect(await availability(12)).toMatchObject({ slot: { available: true, tablesAvailable: 3 } });
    expect(await availability(20)).toMatchObject({ slot: { available: true, tablesAvailable: 2 } });
    const created = await book(20);
    expect(created.status).toBe(201);
    expect(created.body.tables).toEqual([pair[0], { label: 'T2', capacity: 10 }]);
    expect(await availability(20)).toMatchObject({ slot: { available: true, tablesAvailable: 1 } });
  });

  it('books cleanly on a 25-table inventory even when many tables are already busy', async () => {
    await seedTables([...Array<number>(23).fill(4), 6, 8]);
    for (let i = 0; i < 15; i += 1) {
      expect((await book(4, '18:00')).status).toBe(201);
    }
    const created = await book(14, '18:00');
    expect(created.status).toBe(201);
    expect(created.body.tables).toEqual([
      { label: 'T25', capacity: 8 },
      { label: 'T24', capacity: 6 },
    ]);
  });

  it('lets exactly one concurrent request take a shared pair and leaves only its slots', async () => {
    await seedTables([10, 2]);
    const results = await Promise.all(Array.from({ length: 5 }, () => book(12)));
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409, 409]);
    for (const result of results.filter(({ status }) => status === 409)) {
      expect(result.body).toMatchObject({ error: { code: 'BOOKING_CONFLICT' } });
    }
    const reservations = await Reservation.find();
    expect(reservations).toHaveLength(1);
    expect(await TableSlot.countDocuments()).toBe(6);
    await assertSlotInvariant();
  });

  it.each([2, 10])('rejects an overlapping busy %i-seater when no fallback pair remains', async (busyCapacity) => {
    await seedTables([10, 2]);
    const blocker = await book(busyCapacity, '18:30');
    expect(blocker.status).toBe(201);
    expect(await availability(12)).toMatchObject({ slot: { available: false, tablesAvailable: 0 } });
    const response = await book(12);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'BOOKING_CONFLICT' } });
    expect(await TableSlot.countDocuments()).toBe(3);
    await assertSlotInvariant();
  });
  it('releases both tables when the database rejects the reservation write', async () => {
    await seedTables([10, 2]);
    await Reservation.createCollection();
    const db = mongoose.connection.db!;
    await db.command({ collMod: 'reservations', validator: { partySize: { $ne: 12 } } });
    try {
      expect((await book(12)).status).toBe(500);
      expect(await Reservation.countDocuments()).toBe(0);
      expect(await TableSlot.countDocuments()).toBe(0);
      expect(await availability(12)).toMatchObject({ slot: { available: true, tablesAvailable: 1 } });
    } finally {
      await db.command({ collMod: 'reservations', validator: {} });
    }
  });

  it.each(['staff', 'customer'])('releases both tables on %s cancellation', async (actor) => {
    await seedTables([10, 2]);
    const customer = await registerCustomer();
    const created = await book(12, '18:00', customer);
    expect(created.status).toBe(201);
    const { reference } = created.body;
    const cancelled = actor === 'staff'
      ? await request(app).patch(`/api/staff/reservations/${reference}/status`)
        .set('Authorization', staffAuthorization()).send({ status: 'CANCELLED' })
      : await request(app).patch(`/api/customer/reservations/${reference}/cancel`)
        .set('Authorization', customer);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', tables: pair });
    expect(await TableSlot.countDocuments()).toBe(0);
    expect((await book(12)).status).toBe(201);
  });

  it('serializes a legacy record with just its primary table in both lists', async () => {
    await seedTables([2]);
    const customer = await registerCustomer();
    const created = await book(2, '18:00', customer);
    expect(created.status).toBe(201);
    const { reference, table } = created.body;
    await Reservation.collection.updateOne({ reference }, { $unset: { additionalTableIds: '' } });
    for (const response of await Promise.all([staffReservations(), customerReservations(customer)])) {
      expect(response.status).toBe(200);
      expect(response.body.reservations).toMatchObject([{ reference, table, tables: [table] }]);
    }
  });
});
