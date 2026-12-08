import { useEffect, useRef, useState } from 'react';
import {
  ApiRequestError, createReservation, fetchAvailability,
  type AccountSession, type AvailabilityResponse, type AvailabilitySlot,
  type ReservationResponse, type ServerClock,
} from '../api.ts';
import { friendlyError, isExpired } from '../errors.ts';
import { formatRestaurantTime } from '../staff.ts';
import BookingForm, { type CustomerFormValues } from './BookingForm.tsx';
import Confirmation from './Confirmation.tsx';
import ErrorBanner from './ErrorBanner.tsx';
import SlotPicker from './SlotPicker.tsx';

export const DEFAULT_PARTY_SIZE = 2;
const MAX_STANDARD_PARTY_SIZE = 10;
const MIN_CUSTOM_PARTY_SIZE = MAX_STANDARD_PARTY_SIZE + 1;
const MAX_CUSTOM_PARTY_SIZE = 20;
const CUSTOM_SIZE_DELAY_MS = 300;
const NO_TABLE_PAIR = 'No table pair is available for this date and party size. Try another day or a smaller party.';

function parseCustomPartySize(value: string): number | null {
  const size = Number(value);
  return Number.isInteger(size) && size >= MIN_CUSTOM_PARTY_SIZE && size <= MAX_CUSTOM_PARTY_SIZE ? size : null;
}

export interface AvailabilityPrefetch {
  readFresh: (date: string, partySize: number) => AvailabilityResponse | null;
  awaitInFlight: (date: string, partySize: number) => Promise<AvailabilityResponse> | null;
  invalidate: () => void;
}

export default function BookingPanel({ session, clock, prefetched, onExpired }: {
  session: AccountSession;
  clock: ServerClock;
  prefetched?: AvailabilityPrefetch;
  onExpired: () => void;
}) {
  const initialAvailability = prefetched?.readFresh(clock.today, DEFAULT_PARTY_SIZE) ?? null;
  const [date, setDate] = useState(clock.today);
  const [sizeOption, setSizeOption] = useState(String(DEFAULT_PARTY_SIZE));
  const [customSize, setCustomSize] = useState('');
  const [availability, setAvailability] = useState(initialAvailability);
  const [selected, setSelected] = useState<AvailabilitySlot | null>(null);
  const [loading, setLoading] = useState(initialAvailability === null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reservation, setReservation] = useState<ReservationResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  const alive = useRef(true);
  const pending = useRef(false);

  const isCustomSize = sizeOption === 'custom';
  const partySize = isCustomSize ? parseCustomPartySize(customSize) : Number(sizeOption);
  const timeZone = availability?.timezone ?? clock.timezone;
  const currentAvailability = availability?.date === date && availability.partySize === partySize ? availability : null;
  const tablesPerReservation = currentAvailability?.tablesPerReservation;
  const supportsRequestedSeating = isCustomSize ? tablesPerReservation === 2 : tablesPerReservation !== 2;
  const matchingSlots = supportsRequestedSeating ? currentAvailability?.slots : undefined;
  const selectedSlot = !loading && matchingSlots?.some((slot) => slot.available && slot.startTime === selected?.startTime)
    ? selected
    : null;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!date || partySize === null || reservation !== null) {
      setLoading(false);
      return;
    }

    if (refresh === 0) {
      const fresh = prefetched?.readFresh(date, partySize) ?? null;
      if (fresh !== null) {
        setAvailability(fresh);
        setLoading(false);
        return;
      }
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setSelected(null);

    const loadAvailability = () => {
      const pendingRequest = refresh === 0 ? (prefetched?.awaitInFlight(date, partySize) ?? null) : null;
      const request = pendingRequest ?? fetchAvailability(date, partySize, controller.signal);
      void request.then((result) => {
        if (!cancelled) setAvailability(result);
      }).catch((cause: unknown) => {
        if (cancelled) return;
        setAvailability(null);
        if (isExpired(cause)) { onExpired(); return; }
        setError(isCustomSize && cause instanceof ApiRequestError && cause.code === 'INVALID_PARTY_SIZE'
          ? NO_TABLE_PAIR
          : friendlyError(cause));
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    };
    const timer = isCustomSize ? window.setTimeout(loadAvailability, CUSTOM_SIZE_DELAY_MS) : undefined;
    if (!isCustomSize) loadAvailability();

    return () => {
      window.clearTimeout(timer);
      cancelled = true;
      controller.abort();
    };
  }, [date, isCustomSize, partySize, refresh, reservation, onExpired, prefetched]);

  const resetSelection = () => {
    setSelected(null);
    setLoading(true);
    setError(null);
  };

  const submit = async (values: CustomerFormValues) => {
    if (pending.current || selectedSlot === null || !date || partySize === null) return;
    pending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const time = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
      }).format(new Date(selectedSlot.startTime));
      const created = await createReservation(session.token, {
        ...values, customerEmail: values.customerEmail || undefined, partySize, date, time,
      });
      prefetched?.invalidate();
      if (alive.current) setReservation(created);
    } catch (cause: unknown) {
      if (!alive.current) return;
      if (isExpired(cause)) { onExpired(); return; }
      setError(friendlyError(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) {
        prefetched?.invalidate();
        setSelected(null);
        setLoading(true);
        setRefresh((value) => value + 1);
      }
    } finally {
      pending.current = false;
      if (alive.current) setSubmitting(false);
    }
  };

  if (reservation !== null) return <Confirmation reservation={reservation} timeZone={timeZone}
    onBookAnother={() => {
      prefetched?.invalidate();
      setReservation(null);
      resetSelection();
    }} />;

  const profile = session.user;
  return (
    <>
      <p className="booking-hours">Open daily 11:00 AM – 10:00 PM. Bookings last {availability?.durationMinutes ?? 90} minutes.</p>
      {error !== null && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <section className="controls" aria-label="Reservation date and party size">
        <label className="field"><span className="field__label">Date</span>
          <input type="date" name="date" value={date} min={availability?.today ?? clock.today} required disabled={submitting}
            onChange={(event) => {
              setDate(event.target.value);
              resetSelection();
            }} /></label>
        <label className="field"><span className="field__label">Party size</span>
          <select name="partySize" value={sizeOption} disabled={submitting} onChange={(event) => {
            setSizeOption(event.target.value);
            resetSelection();
          }}>
            {Array.from({ length: MAX_STANDARD_PARTY_SIZE }, (_, index) => index + 1).map((size) => (
              <option key={size} value={size}>{size} {size === 1 ? 'guest' : 'guests'}</option>
            ))}
            <option value="custom">Custom</option>
          </select></label>
        {isCustomSize && (
          <label className="field">
            <span className="field__label">Custom party size (11–20 guests)</span>
            <input
              type="number" name="customPartySize" min={MIN_CUSTOM_PARTY_SIZE} max={MAX_CUSTOM_PARTY_SIZE}
              step={1} required value={customSize} disabled={submitting} aria-invalid={partySize === null}
              onChange={(event) => {
                const value = event.target.value;
                setCustomSize(value);
                if (parseCustomPartySize(value) !== partySize) resetSelection();
              }}
            />
          </label>
        )}
      </section>
      <section className="availability" aria-labelledby="availability-title" aria-busy={loading && !!date && partySize !== null}>
        <h2 id="availability-title">Pick a time</h2>
        {partySize === null ? <p className="slots-empty" role="status">Enter a whole number from 11 to 20 to see available times.</p>
          : !date ? <p className="slots-empty">Choose a date to see available times.</p>
          : loading ? <p className="slots-empty" role="status">Finding available times… This may take a moment.</p>
          : <SlotPicker slots={matchingSlots ?? []} timeZone={timeZone} selectedStartTime={selectedSlot?.startTime ?? null}
            emptyMessage={isCustomSize && currentAvailability !== null ? NO_TABLE_PAIR : undefined}
            requiresTablePair={isCustomSize}
            disabled={submitting} onSelect={(slot) => { setSelected(slot); setError(null); }} />}
        {!loading && date && partySize !== null && error !== null && <button type="button" className="ghost-button"
          onClick={() => { prefetched?.invalidate(); resetSelection(); setRefresh((value) => value + 1); }}>Try again</button>}
      </section>
      <BookingForm selectedTimeLabel={selectedSlot === null ? null : formatRestaurantTime(selectedSlot.startTime, timeZone)}
        partySize={partySize} tablesPerReservation={tablesPerReservation} submitting={submitting}
        initialValues={profile.role === 'customer' ? {
          customerName: profile.name, customerPhone: profile.phone, customerEmail: profile.email ?? '',
        } : undefined}
        onSubmit={(values) => { void submit(values); }} />
    </>
  );
}
