# Restaurant-Table-Reservation-Management-System

MERN restaurant table reservation system (SDLC Team 5). This repository contains
customer accounts, table booking, and the staff dashboard.

The live customer page is
[Table Reservations](https://hzyu-hub.github.io/Restaurant-Table-Reservation-Management-System/).
The API is
[restaurant-reservations-api](https://restaurant-reservations-api-eqnl.onrender.com).

## What works today

- Browse availability for any upcoming date and party size: 20 bookable start
  times per day, every 30 minutes from 11:00 to 20:30 local time. The client
  party-size selector offers 1 to 10 guests plus a **Custom** option for 11 to
  20 guests.
- Book a table. Each booking holds 90 minutes (three consecutive 30-minute
  slots per table) and is assigned the smallest single table that fits (up to 10
  guests), or an optimal two-table pair (up to 20 guests, holding six slot rows
  across both tables) when no single table is large enough or free.
- Double-booking is prevented **in the database**, not in application code, so
  it holds even with several API processes running.
- Startup **refuses to boot** if that unique index is missing or non-unique, so
  the system cannot silently begin double booking after a bad migration or a
  database restore. Startup creates `StaffUser`, `Reservation`, and `TableSlot`
  indexes in parallel and auto-syncs the default 20-table inventory (`T1` to
  `T20`, 116 total seats) without overwriting existing table edits.
- Orphaned slot rows from a crashed request are swept at startup, with a grace
  period so in-flight bookings are never touched.
- A single-page React client opens at sign-in with a warm translucent glass
  theme over a bundled canteen photo across **Sign in**, **Create your
  account**, and the signed-in workspaces, with solid fallbacks for
  `prefers-reduced-transparency` and `prefers-contrast`.
- Authentication uses Node's native `crypto.scrypt` password hashing (with
  seamless verification and upgrade for legacy bcrypt hashes) and persists the
  signed-in session in tab-scoped `sessionStorage` across refreshes until expiry.
- Sign-in includes an accessible password show/hide toggle and prefetches
  `GET /api/health` (2-minute cache) and default availability so the free-tier
  Render API wakes while credentials are entered. The API also caches CORS
  preflight responses for 10 minutes (`maxAge: 600`).
- Customers register with a username, password, name, phone, and optional
  email, then use **Table Reservation** and **My Bookings**. On the booking
  form, the **Contact details** header row displays
  `(Select a time above to continue.)` before switching to a compact warm pill
  once a time slot is selected.
- Customers see only their own reservations and can cancel a future confirmed
  booking after confirming the action.
- Staff sign in with the seeded account (`staff`) and land on today's
  **Bookings** (with **New Reservation** above **Bookings** in the sidebar),
  including `DAY`, `WEEK`, `MONTH`, and `YEAR` reservation totals and an
  interactive **Booking trend** chart. They can create a reservation and seat,
  complete, cancel, or mark a no-show. Cancelling, completing, or marking a
  no-show releases every table held by the reservation (including paired tables).
  Seating does not.

## Prerequisites

- Node.js 20 or newer (developed on Node 24)
- npm 10 or newer
- A MongoDB database: a free [Atlas](https://www.mongodb.com/atlas) cluster is
  easiest. No local `mongod` is required, and **tests never touch your real
  database** (they start an ephemeral in-memory MongoDB instead).

## Install

```bash
npm install
```

This installs both workspaces (`server` and `client`) from the repository root.

## Configure

```bash
cp server/.env.example server/.env
```

Then set these values in `server/.env`:

```
MONGODB_URI="mongodb+srv://<user>:<password>@<cluster>/<db>?retryWrites=true&w=majority"
PORT=4000
JWT_SECRET="<at least 32 random characters>"
SEED_STAFF_PASSWORD="<password you can type at staff sign-in>"
```

`PORT` defaults to `4000`. The Vite dev server proxies `/api` to it.

`JWT_SECRET` is required and must be at least 32 characters. Account sign-in
and customer registration return `500 AUTH_NOT_CONFIGURED` when it is missing
or shorter. `SEED_STAFF_PASSWORD` is the password for the seeded username
`staff`.

## Seed the database

```bash
npm run seed
```

Creates 20 tables (`T1` to `T20`: 4x2, 4x4, 5x6, 4x8, 3x10, 116 total seats)
and one staff account (`staff`). The password comes from `SEED_STAFF_PASSWORD`.
If that variable is unset, the script generates a random password and prints it
once. Running the seed again replaces the stored password hash.

The script is idempotent for the 20 tables: running it repeatedly leaves the
same 20 tables and one staff user. Server startup also auto-syncs any missing
default tables without overwriting manual edits. It requires `MONGODB_URI`.
Without it, the script prints setup instructions and exits non-zero instead of
crashing.

## Run in development

```bash
npm run dev
```

- API: http://localhost:4000
- Web app: http://localhost:5173

The five-minute presentation path is in [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

Useful subsets:

```bash
npm run dev:server   # API only (tsx watch)
npm run dev:client   # Vite only
```

## Test

```bash
npm test
```

Runs the server test suite with Vitest against `mongodb-memory-server`: a real
MongoDB instance, with real unique indexes, no mocking. The first run downloads
a MongoDB binary and may take a minute; later runs are fast.

The suite is **135 tests across 16 files**. It covers the public API contract
and, most importantly, the correctness properties:

| File | Guards |
| --- | --- |
| `availability.test.ts` | Availability grid generation, occupancy filtering, and date/party-size validation |
| `booking.test.ts` | Reservation creation, best-fit table selection, past/off-grid rejection, and oversized-party guidance |
| `large-party-booking.test.ts` | Two-table pairing for 11 to 20 guests, combined capacity selection, paired slot release, and pair concurrency |
| `tables-sync.test.ts` | Startup default 20-table inventory auto-sync without overwriting manual edits |
| `concurrency.test.ts` | Five simultaneous bookings for the same table and window produce exactly one `201`, four `409`s, and exactly three slot rows |
| `index-guard.test.ts` | Startup aborts when the unique index is missing, non-unique, or shadowed by a name collision |
| `invariant.test.ts` | Slot rows exist if and only if the owning reservation is in a blocking status |
| `architecture.test.ts` | No file outside `lib/slots.ts` imports the slot model |
| `reconciler.test.ts` | Orphaned slot rows older than the grace period are removed |
| `error-handling.test.ts` | Malformed JSON returns 400, oversized bodies 413, and no customer PII reaches the log |
| `status-transitions.test.ts` | All 25 status pairs match the transition matrix |
| `staff-auth.test.ts` | Login issues a bearer token, bad logins are indistinguishable, the staff list returns local-date bookings, counts, and trends |
| `staff-status.test.ts` | A legal status change is saved, an illegal one is rejected, and cancelling frees only that reservation's table(s) |
| `customer-accounts.test.ts` | Customer registration, role isolation, authenticated booking, customer booking history, and self-cancellation |
| `rate-limit.test.ts` | `POST /api/reservations` is throttled; availability is not |
| `performance.test.ts` | Availability latency against the PRD 2 second target |

Removing the unique index makes `concurrency.test.ts` and `index-guard.test.ts`
fail. That is the point: the guard is checked, not assumed.

## Build

```bash
npm run build            # type-checks and bundles the client into client/dist
npm run typecheck        # tsc --noEmit for both workspaces
```

## Deploy

GitHub Pages hosts the customer page. [Render](https://render.com) hosts the API
from `render.yaml` on the free instance, building the server TypeScript to
`server/dist` and starting `node dist/index.js`. That instance sleeps after 15
minutes without traffic; `.github/workflows/keep-alive.yml` pings `/api/health`
every 10 minutes to keep it warm, and the client prefetches `GET /api/health` on
the sign-in screen so wake-up starts before login.

`.github/workflows/pages.yml` builds the page on every push to `main`. The build
sets `VITE_API_BASE_URL` to
`https://restaurant-reservations-api-eqnl.onrender.com`. `GET /api/health`
returns `{ "ok": true, "today": "YYYY-MM-DD", "timezone": "America/Toronto" }`
when the API is awake.

The database contains the 20 default tables (`T1` to `T20`, auto-synced on server
startup) and the seeded staff user (`staff`). The password is not stored in this
repository.
### Rebuild

Use these steps only to recreate the deployment. Do not commit `MONGODB_URI`,
`JWT_SECRET`, or `SEED_STAFF_PASSWORD`.

1. Create a free [MongoDB Atlas](https://www.mongodb.com/atlas) M0 cluster, a database
   user, and a network rule of `0.0.0.0/0`. Copy the `mongodb+srv://` connection string
   and set its database name to `restaurant_reservations`.
2. In Render, create a Blueprint from this repository. When prompted, enter
   `MONGODB_URI`, `JWT_SECRET` (at least 32 characters), and `SEED_STAFF_PASSWORD`.
3. From a machine that has those same values in `server/.env`, run `npm run seed`.
   The staff username is `staff`.
4. Open `https://<service>.onrender.com/api/health`. A response with `"ok": true`
   means the API is up. Set `VITE_API_BASE_URL` in `.github/workflows/pages.yml`
   to that origin, without `/api`.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request to `main`, on Node 20
and Node 22: `npm ci`, then `npm run typecheck`, then `npm test`, then the client
build. The test suite needs no database service because it starts an ephemeral
MongoDB itself.

## Booking rules

| Rule | Value |
| --- | --- |
| Restaurant timezone | `America/Toronto` (DST aware) |
| Service hours | 11:00 to 22:00 local |
| Booking duration | 90 minutes |
| Slot increment | 30 minutes |
| Bookable start times | 11:00, 11:30 ... 20:30 (20 per day) |
| Slots held per booking | 3 |
| Party size, accepted range | 1 to 20 (client selector offers 1 to 10 plus Custom 11 to 20) |
| Party size, largest seatable | 10 on a single table; 20 with two-table pairing (from the 20 default tables) |
| Statuses | `CONFIRMED`, `SEATED`, `COMPLETED`, `CANCELLED`, `NO_SHOW` |
| Statuses that block capacity | `CONFIRMED`, `SEATED` |

Past start times are rejected. Customers can cancel their own future confirmed
reservations from **My Bookings**. Email and SMS confirmations are out of scope
in this milestone.

Parties of 1 to 10 are assigned the smallest free single table first; if no
single table fits (including all parties of 11 to 20), the service pairs two free
tables with the smallest combined capacity waste (largest primary table first). A
party larger than the two largest active tables combined gets `409 NO_TABLE_AVAILABLE`
with a message naming the real maximum and directing the customer to phone the
restaurant. The maximum is read from the active table inventory at request time,
so it never drifts from the database.
## API

All errors use `{ "error": { "code": string, "message": string } }`. Stack
traces and database internals are never returned to a client.

### `GET /api/health`

```json
{ "ok": true, "today": "2026-12-02", "timezone": "America/Toronto" }
```

`today` is the restaurant-local date. The client prefetches this endpoint on
the sign-in screen to wake the API and seed the default booking date instead of
relying on the browser clock, so a customer in another timezone does not get a
`400 DATE_IN_PAST` on first page load.

### `GET /api/availability?date=YYYY-MM-DD&partySize=N`

Both parameters are required. Returns all 20 start times for the day, including
unavailable ones.

```json
{
  "date": "2026-12-02",
  "partySize": 2,
  "timezone": "America/Toronto",
  "today": "2026-12-02",
  "durationMinutes": 90,
  "slots": [
    {
      "startTime": "2026-12-02T16:00:00.000Z",
      "endTime": "2026-12-02T17:30:00.000Z",
      "available": true,
      "tablesAvailable": 20
    }
  ]
}
```

When the party size requires two tables, the payload also includes
`"tablesPerReservation": 2` and `tablesAvailable` reports the maximum disjoint
pairs available at that start time. `400`: `INVALID_DATE`, `INVALID_PARTY_SIZE`,
`DATE_IN_PAST`.

### `POST /api/reservations`

Requires a valid customer or staff bearer token (`Authorization: Bearer <token>`).
When called by a customer account, the reservation is linked to that account so
it appears in **My Bookings**. `customerEmail` is optional.

```json
{
  "customerName": "Ada Lovelace",
  "customerEmail": "ada@example.com",
  "customerPhone": "416-555-0134",
  "partySize": 2,
  "date": "2026-12-02",
  "time": "18:00"
}
```

`201`

```json
{
  "reference": "R7KMYKSQ",
  "table": { "label": "T1", "capacity": 2 },
  "tables": [{ "label": "T1", "capacity": 2 }],
  "startTime": "2026-12-02T23:00:00.000Z",
  "endTime": "2026-12-03T00:30:00.000Z",
  "status": "CONFIRMED",
  "customerName": "Ada Lovelace",
  "partySize": 2
}
```

| Status | Codes | Meaning |
| --- | --- | --- |
| `400` | `INVALID_BODY`, `INVALID_NAME`, `INVALID_PHONE`, `INVALID_EMAIL`, `INVALID_PARTY_SIZE`, `INVALID_DATE`, `INVALID_TIME`, `OUTSIDE_SERVICE_HOURS`, `RESERVATION_IN_PAST`, `INVALID_JSON` | The request is malformed or the details are not bookable |
| `401` | `UNAUTHENTICATED` | Bearer token is missing or invalid |
| `409` | `NO_TABLE_AVAILABLE` | No table is big enough for the party |
| `409` | `BOOKING_CONFLICT` | That window was taken first |
| `413` | `PAYLOAD_TOO_LARGE` | Request body over 64 kb |
| `429` | `RATE_LIMITED` | More than 10 booking attempts per minute from one address |
| `503` | `CAPACITY_EXHAUSTED` | Internal candidate exhaustion; distinct from a real conflict |

### `POST /api/auth/register`

Creates a customer account and returns a signed bearer token. Shares an
IP-based rate limit of 20 attempts per 15 minutes with `POST /api/auth/login`.
`email` is optional.

```json
{
  "username": "alice",
  "password": "at-least-8-characters",
  "name": "Alice Chen",
  "phone": "416-555-0101",
  "email": "alice@example.com"
}
```

`201`

```json
{
  "token": "<jwt>",
  "tokenType": "Bearer",
  "expiresInSeconds": 28800,
  "today": "2026-12-08",
  "timezone": "America/Toronto",
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "username": "alice",
    "role": "customer",
    "name": "Alice Chen",
    "phone": "416-555-0101",
    "email": "alice@example.com"
  }
}
```

`400`: `INVALID_BODY`, `INVALID_USERNAME`, `INVALID_PASSWORD`, `INVALID_ROLE`,
`INVALID_NAME`, `INVALID_PHONE`, `INVALID_EMAIL`. `409 USERNAME_TAKEN` means
the username already exists. `429 RATE_LIMITED` means the auth attempt budget
was exceeded. `500 AUTH_NOT_CONFIGURED` means `JWT_SECRET` is missing or
shorter than 32 characters.

### `POST /api/auth/login`

Accepts both customer and staff credentials. Shares an IP-based rate limit of
20 attempts per 15 minutes with `POST /api/auth/register`.

```json
{
  "username": "staff",
  "password": "the seeded password"
}
```

`200` returns a bearer token. Send it as `Authorization: Bearer <token>`.
No cookie is set. `user` is always included; `staff` is also included for staff
and admin accounts.

```json
{
  "token": "<jwt>",
  "tokenType": "Bearer",
  "expiresInSeconds": 28800,
  "today": "2026-12-08",
  "timezone": "America/Toronto",
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "username": "staff",
    "role": "staff",
    "name": "",
    "phone": "",
    "email": null
  },
  "staff": { "username": "staff", "role": "staff" }
}
```

`400 INVALID_CREDENTIALS` means the body is incomplete. `401 INVALID_CREDENTIALS`
means the username or password is wrong. Those two failures use the same code and
message, so the response does not reveal which accounts exist. `429 RATE_LIMITED`
means the auth attempt budget was exceeded. `JWT_SECRET` is required and must be
at least 32 characters; login returns `500 AUTH_NOT_CONFIGURED` when it is missing.

### `GET /api/customer/reservations`

Requires a valid customer bearer token. Returns `{ timezone, today, reservations }`
for the signed-in customer only, ordered earliest first.

`401 UNAUTHENTICATED` means the token is missing or invalid. `403 FORBIDDEN`
means the token belongs to a non-customer role.

### `PATCH /api/customer/reservations/:reference/cancel`

Requires a valid customer bearer token. Cancels a future `CONFIRMED`
reservation owned by the signed-in customer and deletes its slot rows so the
table can be booked again.

`200` returns the updated reservation. `401 UNAUTHENTICATED` means the token is
missing or invalid. `403 FORBIDDEN` means the token belongs to a non-customer
role. `404 NOT_FOUND` means the reference does not exist or belongs to another
account. `409 INVALID_TRANSITION` means the booking is already in the past or
not in `CONFIRMED` status.

### `GET /api/staff/reservations?date=YYYY-MM-DD`

Requires a valid staff bearer token. Returns `{ date, timezone, counts, trend, reservations }`
for that restaurant-local date, ordered earliest first, including customer contact
details, `table` and `tables`, period totals (`day`, `week`, `month`, `year`), and
bucketed trend data. A 20:30 booking stays on its local date even when its UTC
instant is on the next calendar day.

`401 UNAUTHENTICATED` means the token is missing or invalid. `403 FORBIDDEN`
means the token belongs to a customer account. `400 INVALID_DATE` means the
date is not a real `YYYY-MM-DD` value.

### `PATCH /api/staff/reservations/:reference/status`

Requires a valid staff bearer token. Body:

```json
{ "status": "SEATED" }
```

`reference` is the public booking reference, not the database id. Allowed
changes: `CONFIRMED` to `SEATED`, `CANCELLED`, or `NO_SHOW`; `SEATED` to
`COMPLETED`. `COMPLETED`, `CANCELLED`, and `NO_SHOW` do not change again.
Sending the status the reservation already has returns `200` and changes
nothing.

Leaving `CONFIRMED` or `SEATED` for a status that does not hold a table deletes
that reservation's slot rows, so the table can be booked again. `SEATED` still
holds the table.

`200` returns the updated reservation, including contact details. `400
INVALID_STATUS` means the status is not one of the five. `401 UNAUTHENTICATED`
and `403 FORBIDDEN` guard against missing, invalid, or customer tokens. `409
INVALID_TRANSITION` means the matrix forbids the change and nothing was saved.
`404 NOT_FOUND` means the reference does not exist.

## How double-booking is prevented

The `tableSlots` collection stores one row per occupied 30-minute slot per
table, with a **unique compound index on `{ tableId, slotStart }`**.

Creating a reservation never checks-then-inserts. Instead it:

1. Validates the request and resolves the local wall-clock time to a UTC window.
2. Pre-filters already-occupied tables with `findOccupiedSlots` and orders
   candidate single tables (smallest sufficient capacity first) followed by
   two-table pairs (least combined capacity waste, largest primary table first).
3. Generates the reservation's `ObjectId` up front.
4. `insertMany`s the three slot rows (or six across both tables for a pair) with
   `{ ordered: false }`. A racing request loses the unique-index race and gets a
   duplicate-key error (code `11000`).
5. On a duplicate key it deletes any rows written by that attempt
   (`deleteMany({ reservationId })`), then tries the next candidate arrangement,
   up to 25 attempts (`MAX_CANDIDATE_ATTEMPTS`) before returning `503
   CAPACITY_EXHAUSTED`, or `409 BOOKING_CONFLICT` once every fitting arrangement
   has been tried.
6. Only once the slots are secured does it write the `Reservation`. If that
   write fails, the slot rows are released again.
Because `ordered: false` allows partial insertion, the cleanup step in step 5 is
required for correctness, not defensive coding.

## Project layout

```
package.json          npm workspaces root (dev, test, seed, build, typecheck)
render.yaml           Render free-tier API blueprint
.github/workflows/    ci.yml, pages.yml, keep-alive.yml
server/
  src/
    index.ts          entry point: connect to Mongo, sync default tables, start Express
    app.ts            Express app factory (mounted directly by tests)
    db.ts             Mongoose connection helpers, parallel index creation, startup sweep
    config/booking.ts service hours, duration, statuses, transitions, timezone
    lib/              time, validation, auth, http errors, slots, tables, rate-limit
    middleware/       account, customer, and staff bearer-token guards
    models/           Table, Reservation, StaffUser, TableSlot
    services/         booking orchestration, staff/customer list, trends, status changes
    routes/           auth, availability, customer, reservations, staff
    scripts/seed.ts   idempotent 20-table + staff seeding
  tests/              16 files, 135 tests (see Test section)
client/
  src/                single-page React app (api.ts, App.tsx, errors.ts, sessionStorage.ts,
                      staff.ts, styles.css, assets/canteen-background.webp, components/)
```
