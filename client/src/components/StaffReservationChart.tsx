import { useId, useState } from 'react';
import type { StaffReservationTrend, StaffTrendBucket, StaffTrendPeriod } from '../api.ts';

const periods: { key: StaffTrendPeriod; label: string }[] = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
];

const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const fullMonth = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const axisNumber = new Intl.NumberFormat('en-US', { notation: 'compact' });

// The API labels are restaurant calendar dates. UTC keeps formatting on that same date.
const calendarDate = (label: string) => new Date(`${label}T00:00:00Z`);

function periodCaption(date: string, period: StaffTrendPeriod, buckets: StaffTrendBucket[]): string {
  switch (period) {
    case 'day': return fullDate.format(calendarDate(date));
    case 'week': return fullDate.formatRange(calendarDate(buckets[0].start), calendarDate(buckets[buckets.length - 1].start));
    case 'month': return fullMonth.format(calendarDate(date));
    case 'year': return date.slice(0, 4);
  }
}

function tickLabel(start: string, period: StaffTrendPeriod, index: number): string | null {
  switch (period) {
    case 'day': return index % 4 === 0 || index === 23 ? start : null;
    case 'week': return weekday.format(calendarDate(start));
    case 'month': return index % 5 === 0 ? String(Number(start.slice(-2))) : null;
    case 'year': return shortMonth.format(calendarDate(`${start}-01`));
  }
}

function BookingBars({ buckets, period, caption, peak }: {
  buckets: StaffTrendBucket[];
  period: StaffTrendPeriod;
  caption: string;
  peak: number;
}) {
  const width = 640;
  const height = 224;
  const left = 48;
  const right = 14;
  const top = 34;
  const baseline = 194;
  const plotHeight = baseline - top;
  const bucketWidth = (width - left - right) / buckets.length;
  const barWidth = Math.min(40, bucketWidth * 0.62);

  // Round the tick step up to an integer with at most four intervals.
  const roughStep = Math.max(1, peak / 4);
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = ([1, 2, 5, 10].find((value) => value * magnitude >= roughStep) ?? 10) * magnitude;
  const intervals = Math.max(1, Math.ceil(peak / step));
  const scale = plotHeight / (step * intervals);

  return (
    <div className="booking-trend__plot" tabIndex={0} role="region" aria-label="Booking chart plot">
      <svg className="booking-trend__svg" viewBox={`0 0 ${width} ${height}`} role="img"
        aria-label={`Bookings for ${caption}`}>
        <desc>{buckets.map(({ start, count }) => `${start}: ${count}`).join('; ')}</desc>
        <text className="booking-trend__unit" x={left} y={19}>Bookings</text>
        {Array.from({ length: intervals + 1 }, (_, index) => {
          const y = baseline - index * step * scale;
          return (
            <g key={index}>
              <line className={index === 0 ? 'booking-trend__baseline' : 'booking-trend__grid'}
                x1={left} x2={width - right} y1={y} y2={y} />
              <text x={left - 10} y={y} textAnchor="end" dominantBaseline="middle">
                {axisNumber.format(index * step)}
              </text>
            </g>
          );
        })}
        {buckets.map(({ start, count }, index) => {
          const x = left + (index + 0.5) * bucketWidth;
          const barHeight = count * scale;
          const label = tickLabel(start, period, index);
          const lastHour = period === 'day' && index === buckets.length - 1;
          return (
            <g key={start}>
              <title>{`${start}: ${count} ${count === 1 ? 'booking' : 'bookings'}`}</title>
              <rect x={x - bucketWidth / 2} y={top} width={bucketWidth} height={plotHeight} fill="transparent" />
              <rect className="booking-trend__bar" x={x - barWidth / 2} y={baseline - barHeight}
                width={barWidth} height={barHeight} />
              {label !== null && (
                <text x={lastHour ? width - right : x} y={baseline + 20}
                  textAnchor={lastHour ? 'end' : 'middle'}>{label}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function StaffReservationChart({ date, trend, loading }: {
  date: string;
  trend: StaffReservationTrend | null;
  loading: boolean;
}) {
  const [period, setPeriod] = useState<StaffTrendPeriod>('week');
  const headingId = useId();
  const buckets = trend?.[period];
  const caption = date && buckets ? periodCaption(date, period, buckets) : '';
  const peak = buckets ? Math.max(...buckets.map(({ count }) => count)) : 0;

  return (
    <section className="booking-trend" aria-labelledby={headingId}>
      <div className="booking-trend__header">
        <div className="booking-trend__title">
          <h3 id={headingId}>Booking trend</h3>
          {!loading && caption !== '' && (
            <p className="booking-trend__caption">{caption}</p>
          )}
        </div>
        <div className="booking-trend__periods" role="group" aria-label="Booking trend period">
          {periods.map(({ key, label }) => (
            <button type="button" className="ghost-button booking-trend__period" key={key}
              aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>
          ))}
        </div>
      </div>
      {loading ? (
        <p className="booking-trend__message" role="status">Loading booking trend…</p>
      ) : !date || buckets === undefined ? (
        <p className="booking-trend__message" role="status">
          {date ? 'Booking trend data is unavailable.' : 'Choose a date to view booking trends.'}
        </p>
      ) : (
        <>
          {peak === 0 && <p className="booking-trend__message" role="status">No bookings in this period.</p>}
          <BookingBars buckets={buckets} period={period} caption={caption} peak={peak} />
        </>
      )}
    </section>
  );
}
