# CargoBid

**A live B2B load board for Indian heavy freight.** Shippers post lorry-loads; verified
carriers bid them down in a real-time reverse auction; the shipper awards on price **or** on
trust, tracks the trip to delivery, and rates the carrier — which feeds the reliability score
that shapes the next auction. Backhaul matching kills empty return runs.

CargoBid uses a Spring Boot backend with PostgreSQL, Spring Security, bcrypt password hashes,
and JWT session cookies. The HTML/CSS/JavaScript frontend is served by the Java application.
Flyway creates and versions the database schema.

---

## Run it

1. Install Java 21 or later and Maven 3.6.3 or later.
2. Start PostgreSQL 17. With Docker, run `docker compose up -d postgres`.
   Alternatively, create a local PostgreSQL role and database named `cargobid`.
3. Copy `.env.example` to `.env` and configure `DATABASE_URL`, `DATABASE_USER`, and
   `DATABASE_PASSWORD`. `DATABASE_URL` uses JDBC syntax, such as
   `jdbc:postgresql://localhost:5432/cargobid`. Set `JWT_SECRET` to a random secret of
   at least 32 characters. Spring Boot reads `.env` directly.
4. Run `mvn spring-boot:run` (or `npm start`) and open <http://localhost:3000>.
5. To build a runnable JAR, run `mvn package -DskipTests`, then
   `java -jar target/cargobid-1.0.0.jar`. The frontend is included in the JAR.

The application requires a working PostgreSQL connection and applies Flyway migrations at
startup. Fonts and icons use CDNs. Set `CARGOBID_PRODUCTION=true`, a private database
password, a unique random `JWT_SECRET`, and HTTPS for production. Demo login and account
switching shortcuts are enabled only when `CARGOBID_PRODUCTION=false`. Session cookies
expire after eight hours and use HttpOnly and SameSite=Strict, plus Secure in production.

### Data and existing MongoDB installations

Accounts are stored in the relational `users` table. Loads, bids, fleet, trips, reviews,
ledger entries, notifications, and simulation data are stored as a versioned JSONB snapshot
in `app_state`. This migration preserves the frontend's existing snapshot API. Browser
storage provides a working cache. Further normalization of business entities into separate
tables can be done as individual workflows move into backend services.

State saves and load creation share a PostgreSQL transaction lock. Stale revisions return
HTTP 409. Reset creates a backup snapshot in the same transaction before replacing state.

To import an existing MongoDB installation into an **empty** PostgreSQL database, stop writes
to the old application, back up MongoDB, and run the following from the repository root.
The export contains password hashes and application data, so keep it private.

```sh
npm install
# Set MONGODB_URI in your environment or existing .env before exporting.
node scripts/export-mongo.cjs .codex-build/mongo-export
mvn package -DskipTests
java -jar target/cargobid-1.0.0.jar --spring.profiles.active=mongo-import \
  --spring.main.web-application-type=none \
  --users-file=.codex-build/mongo-export/users.json \
  --state-file=.codex-build/mongo-export/state.json
```

The import preserves account IDs, bcrypt hashes, state revisions, and backup snapshots.
It runs transactionally and refuses a nonempty target database. The source database is
read only during export. Standard `mongoexport --jsonArray` exports of the `users` and
`appstates` collections can also be supplied to the importer. After import, launch the
application normally. Existing users can sign in with their current passwords.
The former Express implementation and Node tests remain as migration references. The
normal start, build, and test commands use Spring Boot.

### Tests

Create a separate PostgreSQL database named `cargobid_test`, owned by the configured database
user, and run `mvn test` or `npm test`. Set `TEST_DATABASE_URL` to use another dedicated test
database whose name ends in `_test`. The integration tests clear accounts and snapshots
in that database. They cover authentication, profile updates, static asset isolation,
legacy state repair, concurrent revision conflicts, reset backups, load posting, matching,
and role checks. `npm run test:legacy` runs the former Node test suite.

### Accounts

Development demo usernames accept `cargobid` on first sign-in, including `rakesh`, `vikram`,
and `admin`. Override `DEMO_PASSWORD` before their first sign-in if needed. New accounts need
a unique username and a password of 10–128 characters. On the first authenticated session,
the browser seed is uploaded if the database has no saved application state. Later sessions
load saved state from PostgreSQL.

---

## The 5-minute demo script

Everything below is pre-seeded and works end to end with zero code edits.

1. **Land & sign in.** Open `index.html` → **Sign in** → on the sign-in page, sign in as the
   shipper **Rakesh Sharma · Sharma Steel Traders (Jaipur)** — username **`rakesh`**, password
   **`cargobid`** (or click the **“Start here”** row to auto-fill the form, then **Sign in**).
2. **Post a load.** New load → **Jaipur → Delhi**, 18 t **TMT steel bars**, **open body** trailer,
   pickup tomorrow, **open reverse auction**, close in ~6 h. Publish.
3. **Watch the reach.** Publishing reports *“Notified N transporters within 50 km of Jaipur”*
   and shows the **SMS preview** carriers receive.
4. **Let the auction run.** Open the **⚡ Demo** console → set sim speed to **5×** →
   **Inject bids**. Bids stream in and the leading price keeps getting undercut.
5. **Trust beats price.** On the load page, sort bids by **Best value** — a slightly dearer
   **verified** carrier with high reliability outranks the rock-bottom bid from the flaky one.
6. **Counter-offer.** Counter the top bid (e.g. *“₹8,000 works if you can do a morning pickup.”*).
   The simulated carrier responds.
7. **Award → track → deliver.** Award the load → a **trip** is created. Bump sim speed to **20×**
   (or use **Advance trips**) and watch checkpoints move Picked-up → In-transit → **Delivered**.
8. **Review.** Leave the **3-vector review** (timeliness, handling, communication) and watch the
   carrier's reliability score move.
9. **Flip sides.** In the **⚡ Demo** console → **Sign in as** → **Vikram Singh · Singh Roadways**
   (the carrier marked “Start here”). The marketplace, live bids and trips now read from the
   carrier's point of view.
10. **Backhaul.** Switch to **Mohan Lal Gurjar · Gurjar Transport** (tagged **“Backhaul demo”** —
    his fleet is stranded in **Delhi**). Open **Return loads**: a Delhi → Jaipur run surfaces at a
    discount, with the dead-head kilometres and empty-run savings spelled out.

11. **Gate-to-Gate Tracking.** The driver arrives at the plant and the shipper shares a Gate-in OTP. The transporter enters this in `trips.html` to release the 70% advance. The truck moves and the `shipper/trips.html` map logs SIM pings.
12. **e-POD & Settlement.** The truck delivers. The driver gets an e-POD signature, uploads it, and enters the Gate-out OTP. The final 30% payout clears instantly from the Escrow ledger.
13. **Disputes & God Mode.** Switch to **admin (admin / cargobid)**. Check `admin/dashboard.html` to resolve disputes (e.g., demurrage/damage), manually splitting the frozen escrow payout.

### The money shot — no-login magic link + two tabs

This is the part worth showing live:

1. Sign in as a **transporter** and open the **notification bell**. The SMS-first operator
   **Pramod Jat · Marudhara Carriers** has a text: *“CargoBid: Jaipur → Delhi, 18 t steel …
   tap the link to bid.”*
2. That link opens **`bid.html`** — a branded, **login-free** bid page. The link itself
   identifies the carrier (a signed token in the URL), so Pramod can read the load and place a
   bid without ever creating an account. This is the low-friction on-ramp for the millions of
   operators who live on SMS/WhatsApp, not apps.
3. Now the **two-tab trick:** put the **shipper's load page** in one tab and the **`bid.html`**
   page in another. Place the bid in tab two — it appears **instantly** on the shipper's screen
   in tab one. (Cross-tab sync is real, via `BroadcastChannel`.) The hero load for this is
   **LD-1041** (Jaipur → Delhi, 18 t TMT steel, closing soon).

---

## The ⚡ Demo console

The floating **⚡ Demo** button (bottom-left, every page) is the director's chair:

- **Virtual clock** — pause or run time at **1× / 5× / 20× / 60×**. The whole app runs on this
  clock, so a 6-hour auction can close in seconds.
- **Auction** — pick an open load, then **Inject bids**, **Close bids**, **Award low** or
  **Award best value**.
- **Operations** — **Advance trips**, post a **New load**, **Verify docs**, or **Strand a carrier**
  (to set up the backhaul story).
- **Sign in as** — jump between any shipper or transporter instantly.
- **Event log** — a running feed of what the simulation is doing.
- **Reset & reseed** — back to the clean, deterministic seed.

---

## What's in the box (seed data)

- **7 shippers**, **15 transporters** (mixed verified state, fleets 2–46, reliability 41–97 —
  including two deliberately poor performers so the trust system visibly bites).
- **Trucks** with real-format registrations (`RJ14-GH-2201`) across open / container / reefer /
  trailer / tipper, in idle / on-trip / maintenance states.
- **12 loads** spanning every status (open · closed · awarded · in-transit · delivered), in both
  **open** and **blind (sealed)** auction modes.
- **Bids** with realistic undercut chains and counter-offer threads, **reviews** on delivered
  trips (so ratings aren't empty on first load), and **notifications** per user across
  **app / SMS / WhatsApp** channels.

### Handy personas & IDs

| Who | Account | Role | For |
|---|---|---|---|
| Rakesh Sharma | Sharma Steel Traders, Jaipur | Shipper | Main walkthrough (**Start here**) |
| Vikram Singh | Singh Roadways | Transporter | Carrier view, high reliability (**Start here**) |
| Mohan Lal Gurjar | Gurjar Transport | Transporter | **Backhaul demo** (stranded in Delhi) |
| Pramod Jat | Marudhara Carriers | Transporter | **SMS magic-link** bid (`bid.html`) |
| Lakhan Bishnoi | Bishnoi Speed Carriers | Transporter | The cheap-but-flaky bidder |
| — | **LD-1041** | Load | Hero: Jaipur → Delhi, 18 t TMT steel |

**Signing in:** every demo account uses its **first name (lowercase)** as the username — `rakesh`,
`vikram`, `mohan`, … — and the shared password **`cargobid`**. The sign-in page lists them all in
gray (click a row to auto-fill), and the complete table is in **`DEMO_LOGINS.txt`**. You can also
hop between accounts anytime from the **⚡ Demo** console → **Sign in as**.

---

## How it's built

- **No build step.** Plain HTML/CSS/JS. All behaviour hangs off one global, `CB`, assembled by
  classic `<script>` tags in a fixed order (`core → match → seed → sim → ui → console` + the
  page script). ES modules are avoided on purpose — they're blocked by CORS on `file://`.
- **Persistence:** PostgreSQL through Spring JDBC; `localStorage` is a browser cache for current UI
  behavior and the demo's working copy.
- **Realtime:** `BroadcastChannel('cargobid')` with a `storage`-event fallback, so two tabs stay
  in sync live.
- **Determinism:** a seeded PRNG and a virtual clock, so every run of the demo is reproducible.
- **Money** is integer rupees, formatted `₹` / `en-IN`. **IDs** are human-readable
  (`LD-1041`, `BID-8891`, `TRP-204`).

### Project layout

```
CargoBid/
├── index.html              Marketing landing page
├── login.html              Sign in / sign up form (demo logins shown on-page)
├── DEMO_LOGINS.txt          Every demo username + the shared password
├── bid.html                No-login magic-link bid page (from the SMS invite)
├── shipper/                Shipper app  (dashboard, marketplace, load, post, trips, …)
├── transporter/            Transporter app  (dashboard, marketplace, load, bids, fleet,
│                           trips, return-loads, …)
└── assets/
    ├── css/                base.css (design system) + app.css + marketing.css
    ├── js/                 core · match · seed · sim · ui · console · shell · reveal · marketing
    └── img/                Isometric SVG illustrations + logo
```

---

## Scope

**In scope:** matching, live reverse-auction & sealed bidding, trust/reliability scoring,
trip tracking, reviews, backhaul matching, secure payments (Escrow), API Firewalls (FASTag, E-Way Bill), WhatsApp onboarding, e-POD verification, and the Dispute Engine. Both sides fully playable, plus Admin God Mode.

**Out of scope (deliberately):** physical GPS hardware integration (simulated via SIM tracking) and real-money banking APIs (simulated via Escrow Ledger). This is a product demo of the marketplace mechanics and fintech layer, not a real banking gateway.
