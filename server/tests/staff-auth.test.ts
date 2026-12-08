/**
 * Sprint 3a: staff login and the read-only reservation list.
 *
 * These tests describe the contract before the routes exist:
 * - a valid login returns a bearer token, never a cookie
 * - unknown users and wrong passwords are indistinguishable
 * - staff endpoints reject missing or invalid tokens
 * - an authorized staff member sees one local date, with contact details
 */
import { staffAuthorization } from './auth-helper.js';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { zonedWallClockToUtc } from '../src/lib/time.js';
import { Reservation } from '../src/models/Reservation.js';
import { StaffUser } from '../src/models/StaffUser.js';
import { futureDateIso, reservationBody, seedTables } from './helpers.js';

const STAFF_USERNAME = 'staff';
const STAFF_PASSWORD = 'correct-horse-battery';
const BCRYPT_ROUNDS = 4;

interface ErrorBody {
  error: {
    code: string;
    message: string;
  };
}

interface LoginBody {
  token: string;
  tokenType: string;
  expiresInSeconds: number;
  staff: {
    username: string;
    role: string;
  };
}

interface StaffReservation {
  reference: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string;
  partySize: number;
  table: {
    label: string;
    capacity: number;
  };
  startTime: string;
  endTime: string;
  status: string;
}

interface StaffListBody {
  date: string;
  timezone: string;
  counts: { day: number; week: number; month: number; year: number };
  trend: Record<'day' | 'week' | 'month' | 'year', { start: string; count: number }[]>;
  reservations: StaffReservation[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorBody(value: unknown): ErrorBody {
  if (!isRecord(value) || !isRecord(value.error)) {
    throw new Error('Response is not an API error payload.');
  }
  if (typeof value.error.code !== 'string' || typeof value.error.message !== 'string') {
    throw new Error('API error payload is missing code or message.');
  }
  return { error: { code: value.error.code, message: value.error.message } };
}

async function seedStaff(username = STAFF_USERNAME, password = STAFF_PASSWORD): Promise<void> {
  await StaffUser.create({
    username,
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    role: 'staff',
  });
}

async function login(
  username = STAFF_USERNAME,
  password = STAFF_PASSWORD,
): Promise<LoginBody> {
  const response = await request(createApp())
    .post('/api/auth/login')
    .send({ username, password });

  expect(response.status).toBe(200);
  if (
    !isRecord(response.body) ||
    typeof response.body.token !== 'string' ||
    response.body.tokenType !== 'Bearer' ||
    typeof response.body.expiresInSeconds !== 'number' ||
    !isRecord(response.body.staff) ||
    typeof response.body.staff.username !== 'string' ||
    (response.body.staff.role !== 'staff' && response.body.staff.role !== 'admin')
  ) {
    throw new Error('Login did not return a staff session.');
  }

  return {
    token: response.body.token,
    tokenType: 'Bearer',
    expiresInSeconds: response.body.expiresInSeconds,
    staff: {
      username: response.body.staff.username,
      role: response.body.staff.role,
    },
  };
}

describe('POST /api/auth/login', () => {
  it('returns a bearer token for valid staff credentials', async () => {
    await seedStaff();

    const response = await request(createApp())
      .post('/api/auth/login')
      .send({ username: ' Staff ', password: STAFF_PASSWORD });

    expect(response.status).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body).toMatchObject({
      tokenType: 'Bearer',
      staff: { username: STAFF_USERNAME, role: 'staff' },
    });

    const body = response.body as LoginBody;
    expect(body.token.split('.')).toHaveLength(3);
    expect(body.expiresInSeconds).toBeGreaterThan(0);
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');
  });

  it('accepts an existing staff password exceeding 72 UTF-8 bytes', async () => {
    const password = 'x'.repeat(73);
    await seedStaff(STAFF_USERNAME, password);

    const session = await login(STAFF_USERNAME, password);

    expect(session.staff).toEqual({ username: STAFF_USERNAME, role: 'staff' });
    expect(session.token.split('.')).toHaveLength(3);
  });

  it('rejects a wrong password and an unknown user with the same response', async () => {
    await seedStaff();

    const wrongPassword = await request(createApp())
      .post('/api/auth/login')
      .send({ username: STAFF_USERNAME, password: 'wrong-password' });
    const unknownUser = await request(createApp())
      .post('/api/auth/login')
      .send({ username: 'nobody', password: STAFF_PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    expect(errorBody(unknownUser.body)).toEqual(errorBody(wrongPassword.body));
    expect(errorBody(wrongPassword.body).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('refuses to sign a token when JWT_SECRET is missing', async () => {
    await seedStaff();
    const previousSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;

    try {
      const response = await request(createApp())
        .post('/api/auth/login')
        .send({ username: STAFF_USERNAME, password: STAFF_PASSWORD });

      expect(response.status).toBe(500);
      expect(errorBody(response.body).error.code).toBe('AUTH_NOT_CONFIGURED');
    } finally {
      if (previousSecret !== undefined) {
        process.env.JWT_SECRET = previousSecret;
      }
    }
  });

  it('rejects a missing password before looking up a user', async () => {
    const response = await request(createApp())
      .post('/api/auth/login')
      .send({ username: STAFF_USERNAME });

    expect(response.status).toBe(400);
    expect(errorBody(response.body).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('includes the restaurant clock and upgrades legacy bcrypt hashes to scrypt on login', async () => {
    await seedStaff();
    const before = await StaffUser.findOne({ username: STAFF_USERNAME }).select('+passwordHash').lean();
    expect(before?.passwordHash.startsWith('$2')).toBe(true);

    const first = await request(createApp())
      .post('/api/auth/login')
      .send({ username: STAFF_USERNAME, password: STAFF_PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      timezone: 'America/Toronto',
    });
    expect((first.body as { today?: unknown }).today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const after = await StaffUser.findOne({ username: STAFF_USERNAME }).select('+passwordHash').lean();
    expect(after?.passwordHash.startsWith('scrypt$')).toBe(true);

    const second = await request(createApp())
      .post('/api/auth/login')
      .send({ username: STAFF_USERNAME, password: STAFF_PASSWORD });
    expect(second.status).toBe(200);

    const wrong = await request(createApp())
      .post('/api/auth/login')
      .send({ username: STAFF_USERNAME, password: 'wrong-password' });
    expect(wrong.status).toBe(401);
  });
});

describe('GET /api/staff/reservations', () => {
  it('rejects a request without a token', async () => {
    const response = await request(createApp()).get('/api/staff/reservations').query({
      date: futureDateIso(),
    });

    expect(response.status).toBe(401);
    expect(errorBody(response.body).error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a token that was not issued by this server', async () => {
    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', 'Bearer not-a-real-token')
      .query({ date: futureDateIso() });

    expect(response.status).toBe(401);
    expect(errorBody(response.body).error.code).toBe('UNAUTHENTICATED');
  });

  it('returns one local date for an authorized staff member, including contact details', async () => {
    await seedStaff();
    await seedTables([2, 4]);
    const date = futureDateIso();
    const otherDate = futureDateIso(15);

    const first = await request(createApp())
      .post('/api/reservations').set('Authorization', staffAuthorization())
      .send(
        reservationBody({
          date,
          time: '18:00',
          partySize: 2,
          customerName: 'Ada Lovelace',
          customerEmail: 'ada@example.com',
          customerPhone: '416-555-0142',
        }),
      );
    const second = await request(createApp())
      .post('/api/reservations').set('Authorization', staffAuthorization())
      .send(
        reservationBody({
          date,
          time: '12:00',
          partySize: 4,
          customerName: 'Grace Hopper',
          customerPhone: '416-555-0134',
        }),
      );
    const otherDay = await request(createApp())
      .post('/api/reservations').set('Authorization', staffAuthorization())
      .send(reservationBody({ date: otherDate, time: '18:00', partySize: 2 }));

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(otherDay.status).toBe(201);

    const session = await login();
    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ date });

    expect(response.status).toBe(200);
    const body = response.body as StaffListBody;
    expect(body.date).toBe(date);
    expect(body.timezone).toBe('America/Toronto');
    expect(body.reservations.map((reservation) => reservation.customerName)).toEqual([
      'Grace Hopper',
      'Ada Lovelace',
    ]);
    expect(body.reservations[1]).toMatchObject({
      reference: (first.body as { reference: string }).reference,
      customerEmail: 'ada@example.com',
      customerPhone: '416-555-0142',
      partySize: 2,
      table: { label: 'T1', capacity: 2 },
      status: 'CONFIRMED',
    });
    expect(body.reservations[0]?.customerEmail).toBeNull();
  });

  it('keeps a late booking on its restaurant-local date across the UTC day boundary', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Keep the winter fixture in the future without faking MongoDB's timers.
      vi.setSystemTime(new Date('2026-11-17T12:00:00.000Z'));
      await seedStaff();
      await seedTables([2]);
      const date = '2026-11-17';

      const created = await request(createApp())
        .post('/api/reservations').set('Authorization', staffAuthorization())
        .send(
          reservationBody({
            date,
            time: '20:30',
            partySize: 2,
            customerName: 'Ada Lovelace',
          }),
        );
      expect(created.status).toBe(201);

      const session = await login();
      const sameDay = await request(createApp())
        .get('/api/staff/reservations')
        .set('Authorization', `Bearer ${session.token}`)
        .query({ date });
      const nextDay = await request(createApp())
        .get('/api/staff/reservations')
        .set('Authorization', `Bearer ${session.token}`)
        .query({ date: '2026-11-18' });

      expect(sameDay.status).toBe(200);
      expect(nextDay.status).toBe(200);
      expect((sameDay.body as StaffListBody).reservations).toHaveLength(1);
      expect((nextDay.body as StaffListBody).reservations).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a staff date query that is not a calendar date', async () => {
    await seedStaff();
    const session = await login();

    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ date: 'tomorrow' });

    expect(response.status).toBe(400);
    expect(errorBody(response.body).error.code).toBe('INVALID_DATE');
  });

  it('returns counts and zero-filled trends for confirmed, seated, and completed bookings', async () => {
    await seedStaff();
    const [table] = await seedTables([4]);
    const makeBooking = async (
      reference: string,
      dateIso: string,
      minutes: number,
      status: 'CONFIRMED' | 'SEATED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW',
    ): Promise<void> => {
      const startTime = zonedWallClockToUtc(dateIso, minutes);
      const endTime = new Date(startTime.getTime() + 90 * 60_000);
      await Reservation.create({
        reference,
        customerName: 'Guest',
        customerPhone: '4165550100',
        partySize: 2,
        tableId: table._id,
        startTime,
        endTime,
        status,
      });
    };

    // Target date: Wednesday 2026-12-09 (week: Mon 2026-12-07 to Sun 2026-12-13)
    await makeBooking('RDAY01', '2026-12-09', 12 * 60, 'CONFIRMED');
    await makeBooking('RDAY02', '2026-12-09', 18 * 60, 'SEATED');
    await makeBooking('RDAYCAN', '2026-12-09', 14 * 60, 'CANCELLED');
    await makeBooking('RDAYNS', '2026-12-09', 16 * 60, 'NO_SHOW');
    await makeBooking('RWEEK1', '2026-12-07', 12 * 60, 'COMPLETED');
    await makeBooking('RWEEK2', '2026-12-13', 20 * 60 + 30, 'CONFIRMED');
    await makeBooking('RMON01', '2026-12-20', 18 * 60, 'CONFIRMED');
    await makeBooking('RYEAR1', '2026-06-15', 18 * 60, 'COMPLETED');
    await makeBooking('ROTHYR', '2025-12-09', 18 * 60, 'COMPLETED');

    const session = await login();
    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ date: '2026-12-09' });

    expect(response.status).toBe(200);
    const body = response.body as StaffListBody;
    expect(body.counts).toEqual({ day: 2, week: 4, month: 5, year: 6 });
    expect(body.trend).toEqual({
      day: Array.from({ length: 24 }, (_, hour) => ({
        start: `${String(hour).padStart(2, '0')}:00`,
        count: hour === 12 || hour === 18 ? 1 : 0,
      })),
      week: [
        { start: '2026-12-07', count: 1 },
        { start: '2026-12-08', count: 0 },
        { start: '2026-12-09', count: 2 },
        { start: '2026-12-10', count: 0 },
        { start: '2026-12-11', count: 0 },
        { start: '2026-12-12', count: 0 },
        { start: '2026-12-13', count: 1 },
      ],
      month: Array.from({ length: 31 }, (_, index) => ({
        start: `2026-12-${String(index + 1).padStart(2, '0')}`,
        count: ({ 7: 1, 9: 2, 13: 1, 20: 1 } as Record<number, number>)[index + 1] ?? 0,
      })),
      year: Array.from({ length: 12 }, (_, index) => ({
        start: `2026-${String(index + 1).padStart(2, '0')}`,
        count: ({ 6: 1, 12: 5 } as Record<number, number>)[index + 1] ?? 0,
      })),
    });
  });

  it.each([
    ['2027-01-01', { day: 1, week: 2, month: 2, year: 2 }, { start: '2027-01', count: 2 }],
    ['2026-12-31', { day: 0, week: 2, month: 1, year: 1 }, { start: '2026-12', count: 1 }],
  ] as const)('returns the full New Year week for %s', async (date, counts, yearBucket) => {
    await seedStaff();
    const [table] = await seedTables([2]);
    const insert = async (reference: string, dateIso: string): Promise<void> => {
      const startTime = zonedWallClockToUtc(dateIso, 18 * 60);
      await Reservation.create({
        reference,
        customerName: 'Guest',
        customerPhone: '4165550101',
        partySize: 2,
        tableId: table._id,
        startTime,
        endTime: new Date(startTime.getTime() + 90 * 60_000),
        status: 'CONFIRMED',
      });
    };

    // 2027-01-01 is Friday; its Monday-to-Sunday week runs 2026-12-28 .. 2027-01-03.
    await insert('RPREV1', '2026-12-29');
    await insert('RNEW01', '2027-01-01');
    await insert('RNEW02', '2027-01-10');

    const session = await login();
    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ date });

    expect(response.status).toBe(200);
    const body = response.body as StaffListBody;
    expect(body.counts).toEqual(counts);
    expect(body.trend).toMatchObject({
      week: [
        { start: '2026-12-28', count: 0 },
        { start: '2026-12-29', count: 1 },
        { start: '2026-12-30', count: 0 },
        { start: '2026-12-31', count: 0 },
        { start: '2027-01-01', count: 1 },
        { start: '2027-01-02', count: 0 },
        { start: '2027-01-03', count: 0 },
      ],
    });
    expect(body.trend.year.filter(({ count }) => count > 0)).toEqual([yearBucket]);
  });

  it.each([
    {
      date: '2026-03-08',
      starts: ['2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z', '2026-03-09T03:30:00Z'],
      nextMidnight: '2026-03-09T04:00:00Z',
      hours: { 1: 1, 3: 1, 23: 1 },
    },
    {
      date: '2026-11-01',
      starts: ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-02T04:30:00Z'],
      nextMidnight: '2026-11-02T05:00:00Z',
      hours: { 1: 2, 23: 1 },
    },
  ])('groups the 24 Toronto wall-clock labels on $date', async ({ date, starts, nextMidnight, hours }) => {
    await seedStaff();
    const [table] = await seedTables([2]);
    await Reservation.insertMany([...starts, nextMidnight].map((start, index) => {
      const startTime = new Date(start);
      return {
        reference: `RDST${index}`,
        customerName: 'Guest',
        customerPhone: '4165550100',
        partySize: 2,
        tableId: table._id,
        startTime,
        endTime: new Date(startTime.getTime() + 90 * 60_000),
        status: 'CONFIRMED',
      };
    }));

    const session = await login();
    const response = await request(createApp())
      .get('/api/staff/reservations')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ date });

    expect(response.status).toBe(200);
    const body = response.body as StaffListBody;
    expect(body.counts.day).toBe(3);
    expect(body.trend).toMatchObject({
      day: Array.from({ length: 24 }, (_, hour) => ({
        start: `${String(hour).padStart(2, '0')}:00`,
        count: (hours as Record<number, number>)[hour] ?? 0,
      })),
    });
  });
});
