import { useId, useState } from 'react';

interface StaffLoginProps {
  submitting: boolean;
  onSubmit: (username: string, password: string) => void;
}

/** Username and password form. Credentials are not stored in the browser. */
export default function StaffLogin({ submitting, onSubmit }: StaffLoginProps) {
  const passwordId = useId();
  const [passwordVisible, setPasswordVisible] = useState(false);

  return (
    <form
      className="booking-form"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const username = String(data.get('username') ?? '');
        const password = String(data.get('password') ?? '');
        onSubmit(username, password);
      }}
    >
      <label className="field">
        <span className="field__label">Username</span>
        <input
          name="username"
          type="text"
          autoComplete="username"
          required
          disabled={submitting}
        />
      </label>
      <div className="field">
        <label className="field__label" htmlFor={passwordId}>Password</label>
        <div className="password-field">
          <input
            id={passwordId}
            name="password"
            type={passwordVisible ? 'text' : 'password'}
            autoComplete="current-password"
            required
            disabled={submitting}
          />
          <button
            className="password-field__toggle"
            type="button"
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            disabled={submitting}
            onClick={() => setPasswordVisible((visible) => !visible)}
          >
            <svg
              aria-hidden="true"
              focusable="false"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {passwordVisible ? (
                <>
                  <path d="M10.7 5.1A11 11 0 0 1 12 5c6 0 10 7 10 7a16 16 0 0 1-2 2.7" />
                  <path d="M6.4 6.4C3.6 8.3 2 12 2 12s4 7 10 7a9 9 0 0 0 4.8-1.5" />
                  <path d="M3 3l18 18" />
                </>
              ) : (
                <>
                  <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                </>
              )}
            </svg>
          </button>
        </div>
      </div>
      <button className="primary-button" type="submit" disabled={submitting}>
        {submitting ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
