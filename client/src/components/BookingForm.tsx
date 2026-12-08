import { useState, type FormEvent } from 'react';

export interface CustomerFormValues {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
}

interface BookingFormProps {
  selectedTimeLabel: string | null;
  partySize: number | null;
  tablesPerReservation?: 1 | 2 | undefined;
  submitting: boolean;
  initialValues?: CustomerFormValues;
  onSubmit: (values: CustomerFormValues) => void;
}

/** Collects the customer's contact details for the selected slot. */
export default function BookingForm({
  selectedTimeLabel,
  partySize,
  tablesPerReservation,
  submitting,
  initialValues,
  onSubmit,
}: BookingFormProps) {
  const [customerName, setCustomerName] = useState(initialValues?.customerName ?? '');
  const [customerEmail, setCustomerEmail] = useState(initialValues?.customerEmail ?? '');
  const [customerPhone, setCustomerPhone] = useState(initialValues?.customerPhone ?? '');

  const canSubmit =
    selectedTimeLabel !== null &&
    partySize !== null &&
    customerName.trim().length >= 2 &&
    customerPhone.trim().length >= 10 &&
    !submitting;

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    onSubmit({
      customerName: customerName.trim(),
      customerEmail: customerEmail.trim(),
      customerPhone: customerPhone.trim(),
    });
  };

  return (
    <form className="booking-form" onSubmit={handleSubmit}>
      <div className="booking-form__header">
        <h2>Contact details</h2>
        <p
          className={`booking-form__summary${selectedTimeLabel !== null ? ' booking-form__summary--selected' : ''}`}
        >
          {selectedTimeLabel === null || partySize === null
            ? '(Select a time above to continue.)'
            : `${partySize} ${partySize === 1 ? 'guest' : 'guests'}${tablesPerReservation === 2 ? ' across 2 tables' : ''} at ${selectedTimeLabel}`}
        </p>
      </div>
      <label className="field">
        <span className="field__label">Full name</span>
        <input
          type="text"
          name="customerName"
          autoComplete="name"
          required
          minLength={2}
          maxLength={80}
          value={customerName}
          onChange={(event) => {
            setCustomerName(event.target.value);
          }}
          disabled={submitting}
        />
      </label>

      <label className="field">
        <span className="field__label">Phone</span>
        <input
          type="tel"
          name="customerPhone"
          autoComplete="tel"
          required
          value={customerPhone}
          onChange={(event) => {
            setCustomerPhone(event.target.value);
          }}
          disabled={submitting}
          minLength={10}
        />
      </label>

      <label className="field">
        <span className="field__label">
          Email <span className="field__optional">(optional)</span>
        </span>
        <input
          type="email"
          name="customerEmail"
          autoComplete="email"
          value={customerEmail}
          onChange={(event) => {
            setCustomerEmail(event.target.value);
          }}
          disabled={submitting}
        />
      </label>

      <button type="submit" className="primary-button" disabled={!canSubmit}>
        {submitting ? 'Booking…' : 'Confirm reservation'}
      </button>
    </form>
  );
}
