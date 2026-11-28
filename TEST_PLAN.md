# CargoBid presentation test plan

Create a dedicated PostgreSQL database named `cargobid_test`, owned by the configured database user, then run `npm test` or `mvn test` from the project folder. Override `TEST_DATABASE_URL` to use another dedicated database whose name ends in `_test`. These tests clear accounts and snapshots in the test database.

## Core acceptance cases

| ID | Scenario | Expected result |
|---|---|---|
| AUTH-01 | Open a protected page while signed out | Login page opens and preserves the requested destination |
| AUTH-02 | Sign in as a shipper | Shipper dashboard opens and the session survives refresh/navigation |
| AUTH-03 | Sign in as a transporter | Transporter dashboard opens and transporter navigation is shown |
| AUTH-04 | Use a shipper session on a transporter-only page | Access is denied without a redirect loop |
| AUTH-05 | Register a new account | Account is validated, password is hashed, and the user is stored in PostgreSQL |
| AUTH-06 | Call `/api/auth/me` with and without a session | Authenticated request returns the user; unauthenticated request returns 401 |
| DATA-01 | Load malformed state with numeric clock/string sequence | State is normalized and the simulator starts without errors |
| DATA-02 | Save/load state with PostgreSQL disconnected | API returns a clear 503 and the UI does not claim the save succeeded |
| LOAD-01 | Shipper opens Post a Load | Page opens without losing the session |
| LOAD-02 | Submit an invalid load | Inline validation explains the missing or invalid field |
| LOAD-03 | Submit a valid load | Load is saved, a success response is shown, and My Loads contains it after refresh |
| LOAD-04 | Double-click Post Load | Only one load is created |
| LOAD-05 | Transporter opens the new load | Canonical origin/destination data renders and the page does not crash |
| LOAD-06 | Transporter bids on the load | Bid is persisted and visible to the shipper |
| LOC-01 | Click Detect my location and allow permission | Pickup fields are populated with location and coordinates |
| LOC-02 | Deny location permission | A clear fallback message appears and manual entry remains available |
| NAV-01 | Open My Loads, Trips, Escrow, Disputes, Messages, and All Loads | Each page loads once, keeps the session, and has no console exception |
| SEC-01 | Request backend files or `.env` through the web server | Files return 404 and secrets are not exposed |
| SEC-02 | Submit invalid or unauthorized API payloads | API rejects them with 400/401/403 and does not modify data |

## Presentation smoke test

1. Start PostgreSQL and CargoBid with the configured `.env`.
2. Open the app at `http://localhost:3000`.
3. Sign in as the demo shipper `rakesh` with the demo password.
4. Visit Dashboard, My Loads, Trips, Escrow Ledger, Transporters, Disputes, Messages, and Post a Load.
5. Post one test load and refresh the page.
6. Sign out, sign in as transporter `vikram`, open Marketplace, open the test load, and place a bid.
7. Sign back in as `rakesh` and confirm the bid is visible.
8. Check the browser console and `/api/health`; there should be no repeated auth, state, or render errors.

## Current verification notes

- Spring Boot API integration tests and Node bcrypt compatibility checks are included under `src/test/java/`.
- The former Node tests remain under `test/` and can be run with `npm run test:legacy` against a separate MongoDB test environment.
- PostgreSQL integration tests require a reachable dedicated test database. Browser smoke tests cover the frontend workflows listed above.
