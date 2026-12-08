import { parseAccountSession, type AccountSession } from './api.ts';

const SESSION_KEY = 'restaurant-table-reservation-management-system:account-session';

export type StoredAccountSession = Omit<AccountSession, 'clock'> & { expiresAt: number };

export function readAccountSession(): StoredAccountSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (raw === null) return null;

    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && 'expiresAt' in value) {
      const { expiresAt } = value;
      if (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > Date.now()) {
        const { clock, ...session } = parseAccountSession(value);
        if (session.token.trim() && session.expiresInSeconds > 0) return { ...session, expiresAt };
      }
    }
  } catch {
    // Storage may be unavailable, or its contents may be invalid.
  }

  clearAccountSession();
  return null;
}

export function storeAccountSession({ clock, ...session }: AccountSession): StoredAccountSession {
  const stored = { ...session, expiresAt: Date.now() + session.expiresInSeconds * 1000 };
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(stored));
  } catch {
    // Sign-in still works for the current page if storage is unavailable.
  }
  return stored;
}

export function clearAccountSession(): void {
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // The current page can sign out even if storage is unavailable.
  }
}
