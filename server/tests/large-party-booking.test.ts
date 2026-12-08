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
  it('books exactly 10 + 2 for 12 and returns the primary first in each view', async () => {
    const [primary, secondary] = await seedTables([10, 2, 4, 8, 12]);
    const customer = await registerCustomer();
    expect(await availability(12)).toMatchObject({
      tablesPerReservation: 2, slot: { available: true, tablesAvailable: 1 },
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

  it.each([
    { capacities: [2, 4, 8, 12], disabled: 0 },
    { capacities: [10, 4, 8, 12], disabled: 0 },
    { capacities: [10, 10, 4, 8, 12], disabled: 0 },
    { capacities: [10, 10, 2, 4, 8, 12], disabled: 2 },
    { capacities: [10, 2, 4, 8, 12], disabled: 10 },
    { capacities: [10, 2, 4, 8, 12], disabled: 2 },
  ])('requires both exact capacities in active inventory ($capacities, disabled $disabled)', async ({ capacities, disabled }) => {
    await seedTables(capacities);
    await Table.updateOne({ capacity: disabled }, { active: false });
    expect(await availability(12)).toMatchObject({ slot: { available: false, tablesAvailable: 0 } });
    const response = await book(12);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'NO_TABLE_AVAILABLE' } });
    expect(await TableSlot.countDocuments()).toBe(0);
  });

  it('uses the smallest available secondary that seats the remaining guests', async () => {
    await seedTables([10, 2, 4, 6, 8]);
    expect((await book(4, '18:30')).status).toBe(201);
    expect(await availability(13)).toMatchObject({ slot: { available: true, tablesAvailable: 1 } });
    const created = await book(13);
    expect(created.status).toBe(201);
    expect(created.body.tables).toEqual([pair[0], { label: 'T4', capacity: 6 }]);
  });

  it('keeps a ten-person booking on a single table', async () => {
    await seedTables([10, 2]);
    const created = await book(10);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ table: pair[0], tables: [pair[0]] });
    expect(await TableSlot.countDocuments()).toBe(3);
  });

  it('counts independent bookings without reusing a ten-seater across pairs', async () => {
    await seedTables([10, 10, 10, 10, 10, 2, 2]);
    expect(await availability(12)).toMatchObject({ slot: { available: true, tablesAvailable: 2 } });
    expect(await availability(20)).toMatchObject({ slot: { available: true, tablesAvailable: 2 } });
    const created = await book(20);
    expect(created.status).toBe(201);
    expect(created.body.tables).toEqual([pair[0], { label: 'T2', capacity: 10 }]);
    expect(await availability(20)).toMatchObject({ slot: { available: true, tablesAvailable: 1 } });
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

  it.each([2, 10])('rejects an overlapping busy %i-seater and rolls back the losing attempt', async (busyCapacity) => {
    await seedTables([10, 2, 4, 8]);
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
