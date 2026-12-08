import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAvailability, fetchServerClock,
  type AvailabilityResponse, type ServerClock,
} from './api.ts';
import AccountAccess from './components/AccountAccess.tsx';
import BookingPanel, { DEFAULT_PARTY_SIZE, type AvailabilityPrefetch } from './components/BookingPanel.tsx';
import BookingsPanel from './components/BookingsPanel.tsx';
import ErrorBanner from './components/ErrorBanner.tsx';
import { friendlyError, isExpired } from './errors.ts';
import { clearAccountSession, readAccountSession, storeAccountSession, type StoredAccountSession } from './sessionStorage.ts';

const CLOCK_TTL_MS = 2 * 60 * 1000;
const AVAILABILITY_TTL_MS = 60 * 1000;

interface ClockCache {
  clock: ServerClock | null;
  fetchedAt: number;
  inFlight: Promise<ServerClock> | null;
}

interface AvailabilityCache {
  key: string | null;
  data: AvailabilityResponse | null;
  fetchedAt: number;
  inFlight: Promise<AvailabilityResponse> | null;
}

type View = 'reservation' | 'bookings';

function availabilityCacheKey(date: string, partySize: number): string {
  return `${date}:${partySize}`;
}

function AccountWorkspace({ session, initialClock, loadClock, availabilityPrefetch, onSignOut }: {
  session: StoredAccountSession;
  initialClock: ServerClock | null;
  loadClock: (force?: boolean) => Promise<ServerClock>;
  availabilityPrefetch: AvailabilityPrefetch;
  onSignOut: (expired?: boolean) => void;
}) {
  const customer = session.user.role === 'customer';
  const [view, setView] = useState<View>(customer ? 'reservation' : 'bookings');
  const [menuOpen, setMenuOpen] = useState(false);
  const [clock, setClock] = useState<ServerClock | null>(initialClock);
  const [clockError, setClockError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const expire = useCallback(() => onSignOut(true), [onSignOut]);

  useEffect(() => {
    if (clock !== null) return;
    let cancelled = false;
    setClockError(null);
    void loadClock(retry > 0).then((result) => {
      if (!cancelled) setClock(result);
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (isExpired(error)) { expire(); return; }
      setClockError(friendlyError(error));
    });
    return () => { cancelled = true; };
  }, [clock, retry, loadClock, expire]);

  useEffect(() => {
    const timer = window.setTimeout(expire, Math.max(0, session.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session.expiresAt, expire]);

  const reservationLabel = customer ? 'Table Reservation' : 'New Reservation';
  const bookingsLabel = customer ? 'My Bookings' : 'Bookings';
  const items: View[] = ['reservation', 'bookings'];

  return (
    <div className="account-app" onKeyDown={(event) => {
      if (event.key === 'Escape' && menuOpen) {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }}>
      <a className="skip-link" href="#account-content">Skip to content</a>
      <header className="topbar">
        <span className="topbar__brand">Table Reservations</span>
        <span className="topbar__greeting">Hello, {session.user.name || session.user.username}</span>
        <button ref={menuButton} type="button" className="ghost-button menu-toggle"
          aria-expanded={menuOpen} aria-controls="account-navigation"
          onClick={() => setMenuOpen((open) => !open)}>Menu</button>
      </header>
      <div className="account-layout">
        <nav id="account-navigation" aria-label="Main navigation"
          className={`sidebar${menuOpen ? ' sidebar--open' : ''}`}>
          <div className="sidebar__links">
            {items.map((item) => (
              <button type="button" key={item} className="nav-item"
                aria-current={view === item ? 'page' : undefined}
                onClick={() => {
                  setView(item);
                  setMenuOpen(false);
                  heading.current?.focus();
                }}>{item === 'reservation' ? reservationLabel : bookingsLabel}</button>
            ))}
          </div>
          <button type="button" className="nav-item sidebar__signout" onClick={() => onSignOut()}>Sign Out</button>
        </nav>
        <main className="account-content" id="account-content" tabIndex={-1}>
          <div className="card card--wide">
            <header className="page-header">
              <h1 ref={heading} tabIndex={-1} className="brand">{view === 'reservation' ? reservationLabel : bookingsLabel}</h1>
              {clock !== null && <p className="subtitle">All times in {clock.timezone.replaceAll('_', ' ')}.</p>}
            </header>
            {clockError !== null ? <>
              <ErrorBanner message={clockError} onDismiss={() => setRetry((value) => value + 1)} />
              <button type="button" className="ghost-button" onClick={() => setRetry((value) => value + 1)}>Try again</button>
            </> : clock === null ? <p role="status">Getting ready… This may take a moment.</p> : view === 'reservation' ? (
              <BookingPanel session={session} clock={clock} prefetched={availabilityPrefetch} onExpired={expire} />
            ) : (
              <BookingsPanel session={session} clock={clock} onExpired={expire} onReservationChanged={availabilityPrefetch.invalidate} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState(readAccountSession);
  const activeSession = useRef(session);
  const [expired, setExpired] = useState(false);
  const clockCache = useRef<ClockCache>({ clock: null, fetchedAt: 0, inFlight: null });
  const availabilityCache = useRef<AvailabilityCache>({ key: null, data: null, fetchedAt: 0, inFlight: null });

  const readFreshClock = useCallback((): ServerClock | null => {
    const cache = clockCache.current;
    if (cache.clock !== null && Date.now() - cache.fetchedAt < CLOCK_TTL_MS) {
      return cache.clock;
    }
    return null;
  }, []);

  const readFreshAvailability = useCallback((date: string, partySize: number): AvailabilityResponse | null => {
    const cache = availabilityCache.current;
    const key = availabilityCacheKey(date, partySize);
    if (cache.key === key && cache.data !== null && Date.now() - cache.fetchedAt < AVAILABILITY_TTL_MS) {
      return cache.data;
    }
    return null;
  }, []);

  const awaitInFlightAvailability = useCallback((date: string, partySize: number): Promise<AvailabilityResponse> | null => {
    const cache = availabilityCache.current;
    if (cache.key === availabilityCacheKey(date, partySize)) {
      return cache.inFlight;
    }
    return null;
  }, []);

  const invalidateAvailability = useCallback(() => {
    availabilityCache.current = { key: null, data: null, fetchedAt: 0, inFlight: null };
  }, []);

  const prefetchAvailability = useCallback((date: string, partySize: number): void => {
    const key = availabilityCacheKey(date, partySize);
    const cache = availabilityCache.current;
    if (cache.key === key) {
      if (cache.data !== null && Date.now() - cache.fetchedAt < AVAILABILITY_TTL_MS) return;
      if (cache.inFlight !== null) return;
    }
    const request = fetchAvailability(date, partySize).then(
      (result) => {
        if (availabilityCache.current.inFlight === request) {
          availabilityCache.current = { key, data: result, fetchedAt: Date.now(), inFlight: null };
        }
        return result;
      },
      (error: unknown) => {
        if (availabilityCache.current.inFlight === request) {
          availabilityCache.current = { key: null, data: null, fetchedAt: 0, inFlight: null };
        }
        throw error;
      },
    );
    availabilityCache.current = { key, data: null, fetchedAt: 0, inFlight: request };
    void request.catch(() => undefined);
  }, []);

  const availabilityPrefetch = useMemo<AvailabilityPrefetch>(() => ({
    readFresh: readFreshAvailability,
    awaitInFlight: awaitInFlightAvailability,
    invalidate: invalidateAvailability,
  }), [readFreshAvailability, awaitInFlightAvailability, invalidateAvailability]);

  const loadClock = useCallback((force = false): Promise<ServerClock> => {
    const cache = clockCache.current;
    if (!force) {
      const fresh = readFreshClock();
      if (fresh !== null) return Promise.resolve(fresh);
      if (cache.inFlight !== null) return cache.inFlight;
    }
    const request = fetchServerClock().then(
      (result) => {
        cache.clock = result;
        cache.fetchedAt = Date.now();
        if (cache.inFlight === request) cache.inFlight = null;
        return result;
      },
      (error: unknown) => {
        if (cache.inFlight === request) cache.inFlight = null;
        throw error;
      },
    );
    cache.inFlight = request;
    return request;
  }, [readFreshClock]);

  useEffect(() => {
    // Warm up the API, restaurant clock, and default availability while the user signs in.
    if (session !== null) return;
    void loadClock()
      .then((result) => { prefetchAvailability(result.today, DEFAULT_PARTY_SIZE); })
      .catch(() => undefined);
  }, [session, loadClock, prefetchAvailability]);

  const handleSignOut = useCallback((wasExpired = false) => {
    // A request from a previous workspace can finish after another sign-in.
    if (session === null || activeSession.current !== session) return;
    activeSession.current = null;
    clearAccountSession();
    invalidateAvailability();
    setSession(null);
    setExpired(wasExpired);
  }, [session, invalidateAvailability]);

  return session === null ? (
    <AccountAccess expired={expired} onSession={(nextSession) => {
      if (nextSession.clock !== undefined) {
        clockCache.current = { clock: nextSession.clock, fetchedAt: Date.now(), inFlight: null };
      }
      setExpired(false);
      const stored = storeAccountSession(nextSession);
      activeSession.current = stored;
      setSession(stored);
    }} />
  ) : (
    <AccountWorkspace
      session={session}
      initialClock={readFreshClock()}
      loadClock={loadClock}
      availabilityPrefetch={availabilityPrefetch}
      onSignOut={handleSignOut}
    />
  );
}
