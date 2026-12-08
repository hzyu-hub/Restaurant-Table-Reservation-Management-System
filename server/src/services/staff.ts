/**
 * Staff queries and status changes.
 *
 * Slot rows are released only through `releaseWindow`. This module never
 * imports the `TableSlot` model.
 */
import mongoose from 'mongoose';
import { formatInTimeZone } from 'date-fns-tz';
import {
  COUNTED_RESERVATION_STATUSES,
  RESERVATION_STATUSES,
  RESTAURANT_TIMEZONE,
  holdsCapacity,
  isTransitionAllowed,
  type ReservationStatus,
} from '../config/booking.js';
import { ApiError } from '../lib/http.js';
import { releaseWindow } from '../lib/slots.js';
import {
  minutesToClock,
  restaurantLocalDayRange,
  restaurantLocalMonthRange,
  restaurantLocalWeekRange,
  restaurantLocalYearRange,
  shiftLocalDate,
  toIsoString,
} from '../lib/time.js';
import { parseDate } from '../lib/validation.js';
import { Reservation, type ReservationAttributes } from '../models/Reservation.js';
import { Table } from '../models/Table.js';

export interface StaffReservationView {
  reference: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string;
  partySize: number;
  table: {
    label: string;
    capacity: number;
  };
  tables: { label: string; capacity: number }[];
  startTime: string;
  endTime: string;
  status: string;
}

export interface StaffReservationCounts {
  day: number;
  week: number;
  month: number;
  year: number;
}

interface StaffReservationBucket {
  start: string;
  count: number;
}

type StaffReservationTrend = Record<keyof StaffReservationCounts, StaffReservationBucket[]>;

export interface StaffReservationList {
  date: string;
  timezone: string;
  counts: StaffReservationCounts;
  trend: StaffReservationTrend;
  reservations: StaffReservationView[];
}

function dailyBuckets(
  range: ReturnType<typeof restaurantLocalDayRange>,
  counts: ReadonlyMap<string, number>,
): StaffReservationBucket[] {
  const start = formatInTimeZone(range.start, RESTAURANT_TIMEZONE, 'yyyy-MM-dd');
  const end = formatInTimeZone(range.end, RESTAURANT_TIMEZONE, 'yyyy-MM-dd');
  const buckets: StaffReservationBucket[] = [];
  for (let date = start; date < end; date = shiftLocalDate(date, 1)) {
    buckets.push({ start: date, count: counts.get(date) ?? 0 });
  }
  return buckets;
}

function sumBuckets(buckets: StaffReservationBucket[]): number {
  return buckets.reduce((total, bucket) => total + bucket.count, 0);
}

async function summarizeReservationsByPeriod(
  date: string,
  dayRange: ReturnType<typeof restaurantLocalDayRange>,
): Promise<Pick<StaffReservationList, 'counts' | 'trend'>> {
  const weekRange = restaurantLocalWeekRange(date);
  const monthRange = restaurantLocalMonthRange(date);
  const yearRange = restaurantLocalYearRange(date);
  const queryStart = weekRange.start < yearRange.start ? weekRange.start : yearRange.start;
  const queryEnd = weekRange.end > yearRange.end ? weekRange.end : yearRange.end;

  const [summary] = await Reservation.aggregate<{ groups: { start: string; count: number }[] }>([
    {
      $match: {
        startTime: { $gte: queryStart, $lt: queryEnd },
        status: { $in: [...COUNTED_RESERVATION_STATUSES] },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            date: '$startTime',
            timezone: RESTAURANT_TIMEZONE,
            format: {
              $cond: [
                { $and: [{ $gte: ['$startTime', dayRange.start] }, { $lt: ['$startTime', dayRange.end] }] },
                '%Y-%m-%dT%H:00',
                '%Y-%m-%d',
              ],
            },
          },
        },
        count: { $sum: 1 },
      },
    },
    // The bounded set of groups fits in one result document, avoiding cursor getMore calls.
    { $group: { _id: null, groups: { $push: { start: '$_id', count: '$count' } } } },
  ]);

  const hourlyCounts = new Map<string, number>();
  const dailyCounts = new Map<string, number>();
  const monthlyCounts = new Map<string, number>();
  for (const { start, count } of summary?.groups ?? []) {
    const [localDate, hour] = start.split('T');
    if (hour !== undefined) {
      hourlyCounts.set(hour, count);
    }
    dailyCounts.set(localDate, (dailyCounts.get(localDate) ?? 0) + count);
    const month = localDate.slice(0, 7);
    monthlyCounts.set(month, (monthlyCounts.get(month) ?? 0) + count);
  }

  const year = date.slice(0, 4);
  const trend: StaffReservationTrend = {
    day: Array.from({ length: 24 }, (_, hour) => {
      const start = minutesToClock(hour * 60);
      return { start, count: hourlyCounts.get(start) ?? 0 };
    }),
    week: dailyBuckets(weekRange, dailyCounts),
    month: dailyBuckets(monthRange, dailyCounts),
    year: Array.from({ length: 12 }, (_, index) => {
      const start = `${year}-${String(index + 1).padStart(2, '0')}`;
      return { start, count: monthlyCounts.get(start) ?? 0 };
    }),
  };
  return {
    counts: {
      day: sumBuckets(trend.day),
      week: sumBuckets(trend.week),
      month: sumBuckets(trend.month),
      year: sumBuckets(trend.year),
    },
    trend,
  };
}

/** Lists reservations whose start falls on one restaurant-local date. */
export async function listReservationsForDate(rawDate: unknown): Promise<StaffReservationList> {
  const date = parseDate(rawDate);
  const dayRange = restaurantLocalDayRange(date);

  const [reservations, summary] = await Promise.all([
    Reservation.find({
      startTime: { $gte: dayRange.start, $lt: dayRange.end },
    })
      .sort({ startTime: 1, reference: 1 })
      .lean(),
    summarizeReservationsByPeriod(date, dayRange),
  ]);

  return {
    date,
    timezone: RESTAURANT_TIMEZONE,
    ...summary,
    reservations: await reservationViews(reservations),
  };
}

/** Shared, explicitly allowlisted representation for staff and owner responses. */
export async function reservationViews(reservations: ReservationAttributes[]): Promise<StaffReservationView[]> {
  const tableIdsByReservation = reservations.map(({ tableId, additionalTableIds }) =>
    [tableId, ...(additionalTableIds ?? [])],
  );
  const tables = await Table.find({ _id: { $in: tableIdsByReservation.flat() } }).lean();
  const tablesById = new Map(tables.map((table) => [String(table._id), table]));
  return reservations.map((reservation, index) => {
    const bookedTables = tableIdsByReservation[index].map((tableId) => {
      const table = tablesById.get(String(tableId));
      return { label: table?.label ?? 'Unknown', capacity: table?.capacity ?? 0 };
    });
    return {
      reference: reservation.reference,
      customerName: reservation.customerName,
      customerEmail: reservation.customerEmail ?? null,
      customerPhone: reservation.customerPhone,
      partySize: reservation.partySize,
      table: bookedTables[0],
      tables: bookedTables,
      startTime: toIsoString(reservation.startTime),
      endTime: toIsoString(reservation.endTime),
      status: reservation.status,
    };
  });
}

function isReservationStatus(value: string): value is ReservationStatus {
  return (RESERVATION_STATUSES as readonly string[]).includes(value);
}

function parseStatusBody(body: unknown): ReservationStatus {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.badRequest(
      'INVALID_STATUS',
      'status must be one of CONFIRMED, SEATED, COMPLETED, CANCELLED, NO_SHOW.',
    );
  }
  const raw = (body as { status?: unknown }).status;
  if (typeof raw !== 'string' || !isReservationStatus(raw)) {
    throw ApiError.badRequest(
      'INVALID_STATUS',
      'status must be one of CONFIRMED, SEATED, COMPLETED, CANCELLED, NO_SHOW.',
    );
  }
  return raw;
}

/**
 * Moves one reservation along `ALLOWED_TRANSITIONS`.
 *
 * Repeating the status the reservation already has is a no-op success, so a
 * retried request cannot fail after the first one landed.
 *
 * Slots are released only when the reservation leaves the blocking set.
 * `CONFIRMED -> SEATED` stays blocking and must keep the table.
 */
export async function changeReservationStatus(
  rawReference: string,
  body: unknown,
  customerId?: string,
): Promise<StaffReservationView> {
  const reference = rawReference.trim();
  if (reference.length === 0) {
    throw ApiError.notFound('No reservation matches that reference.');
  }

  const nextStatus = parseStatusBody(body);
  const reservation = await Reservation.findOne({ reference, ...(customerId === undefined ? {} : { customerId }) });
  if (reservation === null) {
    throw ApiError.notFound('No reservation matches that reference.');
  }

  if (customerId !== undefined &&
    (nextStatus !== 'CANCELLED' || reservation.status !== 'CONFIRMED' || reservation.startTime.getTime() <= Date.now())) {
    throw ApiError.conflict('INVALID_TRANSITION', 'Only future confirmed reservations can be cancelled.');
  }

  const currentStatus = reservation.status;
  if (!isReservationStatus(currentStatus)) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Stored reservation status is not recognized.');
  }

  if (currentStatus !== nextStatus) {
    if (!isTransitionAllowed(currentStatus, nextStatus)) {
      throw ApiError.conflict(
        'INVALID_TRANSITION',
        `A ${currentStatus} reservation cannot become ${nextStatus}.`,
      );
    }

    // Compare-and-set protects against a staff transition racing a cancellation.
    const updated = await Reservation.findOneAndUpdate({
      _id: reservation._id,
      status: currentStatus,
      ...(customerId === undefined ? {} : { customerId, startTime: { $gt: new Date() } }),
    }, { $set: { status: nextStatus } }, { new: true, runValidators: true });
    if (updated === null) {
      throw ApiError.conflict('INVALID_TRANSITION', 'The reservation changed. Please refresh and try again.');
    }
    reservation.status = updated.status;

    if (holdsCapacity(currentStatus) && !holdsCapacity(nextStatus)) {
      const reservationId = reservation._id;
      if (!(reservationId instanceof mongoose.Types.ObjectId)) {
        throw new Error('Reservation is missing its id after save.');
      }
      await releaseWindow(reservationId);
    }
  }

  const [view] = await reservationViews([reservation]);
  return view;
}
