/**
 * Booking domain service.
 *
 * Availability reads are plain queries. Writes use the FR4 concurrency guard:
 * 3 `tableSlots` rows per physical table, protected by the unique `{tableId, slotStart}`
 * index. We never do "check then insert" - we insert and let the unique index
 * arbitrate, then repair whatever the insert left behind.
 *
 * Slot rows are never touched directly here: every read and write of
 * `tableSlots` goes through `lib/slots.ts`, which is the only module allowed to
 * import the model (enforced by `tests/architecture.test.ts`).
 */
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import {
  BOOKABLE_START_MINUTES,
  BOOKING_DURATION_MINUTES,
  LAST_BOOKABLE_START_MINUTES,
  MAX_CANDIDATE_ATTEMPTS,
  RESTAURANT_TIMEZONE,
  SLOTS_PER_BOOKING,
  SERVICE_OPEN_MINUTES,
} from '../config/booking.js';
import { ApiError } from '../lib/http.js';
import {
  findOccupiedSlots,
  releaseWindow,
  reserveWindow,
} from '../lib/slots.js';
import type { ReservationInput } from '../lib/validation.js';
import {
  addMinutes,
  bookableSlotIndex,
  bookingSlotInstants,
  clockTimeToMinutes,
  occupancyProbeInstants,
  todayInRestaurantTimezone,
  toIsoString,
  zonedWallClockToUtc,
} from '../lib/time.js';
import { Reservation } from '../models/Reservation.js';
import { Table } from '../models/Table.js';

/** One bookable start time on a given day, as returned by the availability API. */
export interface AvailabilitySlot {
  startTime: string;
  endTime: string;
  available: boolean;
  tablesAvailable: number;
}

/** Full availability payload for one date + party size. */
export interface AvailabilityResult {
  date: string;
  partySize: number;
  timezone: string;
  /**
   * Today's date in the RESTAURANT's timezone, as `YYYY-MM-DD`.
   *
   * The client must default its date input from this, not from the browser
   * clock: a customer in Hawaii sees a browser "today" that the restaurant
   * already considers yesterday, and the first request would come back
   * `400 DATE_IN_PAST`.
   */
  today: string;
  durationMinutes: number;
  tablesPerReservation?: 2;
  slots: AvailabilitySlot[];
}

/** The public shape of a newly created reservation. */
export interface CreatedReservation {
  reference: string;
  table: { label: string; capacity: number };
  tables: { label: string; capacity: number }[];
  startTime: string;
  endTime: string;
  status: string;
  customerName: string;
  partySize: number;
}

/** Reference alphabet without look-alike characters (no 0/O, 1/I). */
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const REFERENCE_LENGTH = 8;

/** Human-readable, collision-resistant booking reference, e.g. `R7K4M9QX`. */
function generateReference(): string {
  const bytes = randomBytes(REFERENCE_LENGTH);
  let reference = 'R';
  for (let index = 0; index < REFERENCE_LENGTH - 1; index += 1) {
    reference += REFERENCE_ALPHABET[bytes[index] % REFERENCE_ALPHABET.length];
  }
  return reference;
}

/** Resolves `{ date, time }` to the UTC booking window, or throws a 400. */
function resolveRequestedWindow(date: string, time: string): {
  startTime: Date;
  endTime: Date;
  slotIndex: number;
} {
  const startMinutes = clockTimeToMinutes(time);
  if (startMinutes === null) {
    throw ApiError.badRequest(
      'INVALID_TIME',
      'time must be a 24 hour clock time formatted as HH:mm.',
    );
  }

  if (startMinutes < SERVICE_OPEN_MINUTES || startMinutes > LAST_BOOKABLE_START_MINUTES) {
    throw ApiError.badRequest(
      'OUTSIDE_SERVICE_HOURS',
      `Bookings are accepted from 11:00 until 20:30 (the restaurant closes at 22:00).`,
    );
  }

  const slotIndex = bookableSlotIndex(startMinutes);
  if (slotIndex < 0) {
    throw ApiError.badRequest(
      'INVALID_TIME',
      'time must sit on a 30 minute boundary, for example 18:00 or 18:30.',
    );
  }

  const startTime = zonedWallClockToUtc(date, startMinutes);
  if (startTime.getTime() <= Date.now()) {
    throw ApiError.badRequest(
      'RESERVATION_IN_PAST',
      'Reservations cannot be made for a start time in the past.',
    );
  }

  return {
    startTime,
    endTime: addMinutes(startTime, BOOKING_DURATION_MINUTES),
    slotIndex,
  };
}

const LARGE_PARTY_PRIMARY_CAPACITY = 10;
const EXACT_PAIR_PARTY_SIZE = 12;

type SeatingTable = { _id: mongoose.Types.ObjectId; label: string; capacity: number };

async function findSeatingTables(partySize: number) {
  const paired = partySize > LARGE_PARTY_PRIMARY_CAPACITY;
  const exactPair = partySize === EXACT_PAIR_PARTY_SIZE;
  const minimumCapacity = paired ? partySize - LARGE_PARTY_PRIMARY_CAPACITY : partySize;
  const capacity = exactPair
    ? { $in: [LARGE_PARTY_PRIMARY_CAPACITY, minimumCapacity] }
    : { $gte: minimumCapacity };
  const tables = await Table.find({ active: true, capacity })
    .sort({ capacity: 1, label: 1, _id: 1 })
    .lean();
  return { tables, paired, exactPair };
}

/** Counts disjoint bookings among the eligible tables that are free. */
function countBookings(tables: SeatingTable[], paired: boolean, exactPair: boolean): number {
  if (!paired) return tables.length;

  const primaries = tables.filter(({ capacity }) => capacity === LARGE_PARTY_PRIMARY_CAPACITY).length;
  const otherSecondaries = tables.length - primaries;
  const mixedPairs = Math.min(primaries, otherSecondaries);
  // Any remaining 10-seaters can pair with one another, except for 12 guests.
  return exactPair ? mixedPairs : mixedPairs + Math.floor((primaries - mixedPairs) / 2);
}

function* seatingCandidates(
  tables: SeatingTable[],
  paired: boolean,
  exactPair: boolean,
): Generator<[SeatingTable, SeatingTable?]> {
  if (!paired) {
    for (const table of tables) yield [table];
    return;
  }

  const primaries = tables.filter(({ capacity }) => capacity === LARGE_PARTY_PRIMARY_CAPACITY);
  // Try the secondary tables in best-fit order. For two 10-seaters, yield
  // each physical pair once, with the earlier table as primary.
  for (const secondary of tables) {
    if (exactPair && secondary.capacity === LARGE_PARTY_PRIMARY_CAPACITY) continue;
    for (const primary of primaries) {
      if (primary === secondary) break;
      yield [primary, secondary];
    }
  }
}

/**
 * Availability for every bookable start time on a local date.
 *
 * Unavailable slots are returned with `available: false` rather than omitted,
 * so the client can render the whole service window.
 */
export async function getAvailability(
  date: string,
  partySize: number,
): Promise<AvailabilityResult> {
  const { tables, paired, exactPair } = await findSeatingTables(partySize);
  const candidateIds = tables.map((table) => table._id);
  const probeInstants = occupancyProbeInstants(date);

  // Every slot row that could block any booking of this day sits inside the
  // 11:00..21:30 probe grid.
  const occupiedByTable = new Map<string, Set<number>>();
  const occupiedRows = await findOccupiedSlots(
    candidateIds,
    probeInstants[0],
    probeInstants[probeInstants.length - 1],
  );

  for (const row of occupiedRows) {
    const instants = occupiedByTable.get(row.tableId) ?? new Set<number>();
    instants.add(row.slotStart.getTime());
    occupiedByTable.set(row.tableId, instants);
  }

  const now = Date.now();
  const slots = BOOKABLE_START_MINUTES.map((startMinutes, slotIndex) => {
    const windowInstants = probeInstants.slice(
      slotIndex,
      slotIndex + SLOTS_PER_BOOKING,
    );
    const startTime = zonedWallClockToUtc(date, startMinutes);
    const endTime = addMinutes(startTime, BOOKING_DURATION_MINUTES);
    const isPast = startTime.getTime() <= now;

    const tablesAvailable = isPast
      ? 0
      : countBookings(tables.filter((table) => {
          const occupied = occupiedByTable.get(String(table._id));
          return !windowInstants.some((instant) => occupied?.has(instant.getTime()));
        }), paired, exactPair);

    return {
      startTime: toIsoString(startTime),
      endTime: toIsoString(endTime),
      available: tablesAvailable > 0,
      tablesAvailable,
    } satisfies AvailabilitySlot;
  });

  return {
    date,
    partySize,
    timezone: RESTAURANT_TIMEZONE,
    today: todayInRestaurantTimezone(),
    durationMinutes: BOOKING_DURATION_MINUTES,
    ...(paired ? { tablesPerReservation: 2 } : {}),
    slots,
  };
}

/** Builds the inventory-level error when no valid seating arrangement exists. */
async function describeNoTableAvailable(partySize: number): Promise<string> {
  const largest = await Table.findOne({ active: true })
    .sort({ capacity: -1 })
    .select({ capacity: 1 })
    .lean();

  if (largest === null) {
    return 'Online booking is unavailable right now. Please call the restaurant.';
  }

  if (largest.capacity < LARGE_PARTY_PRIMARY_CAPACITY && partySize > largest.capacity) {
    return (
      `Online booking seats up to ${largest.capacity} guests. ` +
      'For a larger party, please call the restaurant.'
    );
  }

  return 'No table arrangement can seat that party size. Please call the restaurant.';
}

/**
 * Creates a reservation, or throws:
 * - 400 `ApiError` for invalid input / past start / off-grid start
 * - 409 `NO_TABLE_AVAILABLE` when the inventory cannot fit the party
 * - 409 `BOOKING_CONFLICT` when every eligible arrangement overlaps an existing hold
 * - 503 `CAPACITY_EXHAUSTED` when the attempt cap is hit before that
 *
 * Creation and availability use the same eligible inventory. The slot
 * unique index arbitrates writes before we persist the reservation.
 */
export async function createReservation(
  input: ReservationInput,
  customerId?: string,
): Promise<CreatedReservation> {
  const { startTime, endTime, slotIndex } = resolveRequestedWindow(
    input.date,
    input.time,
  );

  const slotInstants = bookingSlotInstants(input.date, slotIndex);
  if (slotInstants.length !== SLOTS_PER_BOOKING) {
    throw new Error(
      `Expected ${SLOTS_PER_BOOKING} slot instants, received ${slotInstants.length}.`,
    );
  }

  const { tables, paired, exactPair } = await findSeatingTables(input.partySize);

  const reservationId = new mongoose.Types.ObjectId();
  let attempts = 0;
  let hitAttemptCap = false;

  for (const [primary, secondary] of seatingCandidates(tables, paired, exactPair)) {
    const additionalTableIds = secondary ? [secondary._id] : undefined;
    if (attempts >= MAX_CANDIDATE_ATTEMPTS) {
      // The cap, not the candidate list, is what stopped us.
      hitAttemptCap = true;
      break;
    }
    attempts += 1;

    const reserved = await reserveWindow({
      tableIds: [primary._id, ...(additionalTableIds ?? [])],
      reservationId,
      slotStarts: slotInstants,
    });

    if (!reserved.reserved) {
      continue;
    }

    try {
      const reservation = await Reservation.create({
        _id: reservationId,
        reference: generateReference(),
        customerId,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        partySize: input.partySize,
        tableId: primary._id,
        additionalTableIds,
        startTime,
        endTime,
        status: 'CONFIRMED',
      });

      const table = { label: primary.label, capacity: primary.capacity };
      const bookedTables = [table];
      if (secondary) bookedTables.push({ label: secondary.label, capacity: secondary.capacity });

      return {
        reference: reservation.reference,
        table,
        tables: bookedTables,
        startTime: toIsoString(reservation.startTime),
        endTime: toIsoString(reservation.endTime),
        status: reservation.status,
        customerName: reservation.customerName,
        partySize: reservation.partySize,
      };
    } catch (error) {
      // Slots are already secured but the reservation failed: release them.
      await releaseWindow(reservationId);
      throw error;
    }
  }

  if (attempts === 0) {
    throw ApiError.conflict('NO_TABLE_AVAILABLE', await describeNoTableAvailable(input.partySize));
  }

  if (hitAttemptCap) {
    throw new ApiError(
      503,
      'CAPACITY_EXHAUSTED',
      'We could not seat this booking right now. Please call the restaurant.',
    );
  }

  throw ApiError.conflict(
    'BOOKING_CONFLICT',
    'That time slot was just taken. Please choose another time.',
  );
}
