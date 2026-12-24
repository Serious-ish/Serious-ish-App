# Serious-ish

The Serious-ish dating app for the Toronto pilot: an iOS and Android member app, a staff-only
moderation page and a Supabase backend, in one repository.

## Source order

When documents disagree, this order decides:

1. **PRD**: behaviour (what the product does)
2. **TRD**: architecture (how it is built)
3. **Security & Access**: safeguards (what must never happen)
4. **Frontend Specification**: visuals (how it looks)

## Repository layout

Folder names follow TRD section 3.1. The workspace (`pnpm-workspace.yaml`) lists `apps/*` and
`packages/*`.

| Folder                   | What it is                                                                |
| ------------------------ | ------------------------------------------------------------------------- |
| `apps/mobile`            | Member app: Expo SDK 58, React Native, TypeScript, Expo Router            |
| `apps/moderation`        | Staff moderation page: Next.js 16 on Vercel, desktop only                 |
| `packages/shared`        | Types, Zod rules and constants used by both apps                          |
| `packages/design-tokens` | `palette.ts`, the only place colour values may appear                     |
| `supabase`               | The backend as code: config, migrations, Edge Functions, seed data, tests |
| `scripts`                | Repository checks (public variable check, secret scan self-test)          |
| `.github/workflows`      | CI                                                                        |

## Getting started

### Prerequisites

- **Node.js 24** (24.3 or newer). The version is pinned in `.nvmrc`: run `nvm use`.
- **pnpm 10**, through Corepack: `corepack enable pnpm`. The exact version is pinned in
  `package.json`.
- **Docker Desktop** for the local backend. The **Supabase CLI** is a pinned dev dependency
  (`pnpm install` brings it); run it as `pnpm exec supabase`, not a global install, so everyone
  and CI use the same version.
- **gitleaks** to run the secret scan locally (`brew install gitleaks`).
- For the phone: Expo Go for the placeholder screens, and an Expo development build once native
  modules arrive (RevenueCat and the age-check camera flow need one).

### Install and run

```bash
pnpm install
```

Mobile app (opens the Expo dev server; press `i` for the iOS simulator or `a` for Android):

```bash
cp apps/mobile/.env.example apps/mobile/.env.local
pnpm mobile
```

Moderation page (http://localhost:3000):

```bash
cp apps/moderation/.env.example apps/moderation/.env.local
pnpm moderation
```

Local backend (needs Docker running; prints the local URL and keys):

```bash
pnpm db:start
```

Copy the local API URL and publishable key from `pnpm db:start` into the two `.env.local`
files. For local Edge Functions, copy `supabase/functions/.env.example` to
`supabase/functions/.env` and use vendor **sandbox** keys only.

### Database

The schema is the 37 tables from TRD 4, built by the dated files in `supabase/migrations`.
Every table has row level security on; signed-out requests can do nothing, members can only
read their own rows and allowed columns, and all writes go through database functions.

| Command            | What it does                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:start`    | Starts the local database and applies every migration                                                                       |
| `pnpm db:reset`    | Rebuilds the local database from scratch: migrations, then `supabase/seed.sql`                                              |
| `pnpm db:test`     | Runs the access-rule and audit tests in `supabase/tests` (pgTAP)                                                            |
| `pnpm db:test:api` | Runs the photo storage, duplicate-request and webhook contract tests against the running local stack (`supabase/tests/api`) |
| `pnpm db:types`    | Regenerates `packages/shared/src/types/database.generated.ts`                                                               |

### Photo storage

Photos live in two private buckets (FT-007). Members upload to `photos-intake`, one JPEG of at
most 1.5 MB per slot reserved with `create_photo_slot`, into their own folder only; they cannot
read, list, sign, overwrite or delete files. Photo screening (FT-023) strips location data and
copies an approved photo to `photos`. Display links come only from the `photo-links` Edge
Function, last 10 minutes and are given only for approved photos the caller may see:
`private.photo_visible_to` refuses unscreened photos, blocks either way, unmatches, deletions,
holds and inactive members.

A member can reserve at most 30 slots in any 24 hours (`photo_slots_per_day` in `app_config`;
founder decision, 1 December 2026). Removed photos still count, so uploading and removing in a
loop stops there. The 31st is refused with `PHOTO_SLOT_LIMIT`, which the app shows as G03.

The app's side is the photos step (FT-024, `apps/mobile/src/features/profile/photos.ts`). It
resizes each photo to 2048 px, saves it as a JPEG and removes its metadata, location included,
before anything is sent; the server strips it again. The stripper is one file,
`supabase/functions/_shared/jpeg-metadata.ts`, which `apps/mobile/metro.config.js` lets the app
bundle. A prepared photo is kept on the phone until it has arrived, so an interrupted upload can be
sent again to the same slot, even after a restart.

- **Order:** `reorder_photos` takes every current photo in its new order; position 1 is the card
  photo. An approved photo can only become the card if it shows one clear face, else
  `CARD_PHOTO_FACE`.
- **Removing:** `remove_photo` closes the gap. When the card photo goes, the next approved photo
  with one clear face takes its place; if there is none, position 1 stays empty for a new photo.
- **Minimum:** saving step 10 and going live both need two approved photos, one of them the card
  photo (`private.require_photos`). A live member cannot drop below that.

If `pnpm db:start` skips storage on a machine that was linked to a hosted project, delete
`supabase/.temp/storage-version`: it holds the hosted storage version, which is not published.

### Photo screening

Every new or replaced photo is screened with AWS Rekognition, in Canada (Central), before anyone
else can see it (FT-023).

**How it works:**

- Every 10 seconds, a database job checks for uploaded photos. If one is waiting, it wakes the
  `screen-photo` Edge Function (`private.dispatch_photo_screening`). The photo is `scanning`, and
  hidden even from its owner, until a decision is made.
- The function removes the photo's metadata and asks Rekognition for two things: moderation
  labels and faces. Its AWS key can do nothing else. It copies the cleaned photo into `photos`,
  then hands the results to the database.
- The database decides (`record_photo_screening`) using the `photo_screening` settings in
  `app_config`:
  - **Rejected anywhere:** a label in `blocked_labels`, or a label whose parent is listed,
    with at least `min_label_confidence`.
  - **Card photo (position 1):** needs exactly one clear face: confident, large enough, sharp
    enough and bright enough. Other people far in the background don't count.
- The reason a photo was rejected is in `photos.rejection_reason`, which the member can read:
  `explicit_content`, `no_clear_face`, `more_than_one_face` or `unreadable`. The app shows P07.
- Every decision is kept in `private.photo_screening_decisions`, with the settings it used.
  Staff decisions are in the audit log too.
- The faces found in every photo are kept, not only the card photo's. Moving a photo into
  position 1 later is checked with `private.photo_face_problem` (FT-024).

**When something goes wrong:**

- If Rekognition is down, the photo stays hidden and is tried again: 1, 2, 4 ... minutes apart,
  at most an hour, `max_attempts` times. Then it waits for a person.
- A member can ask, once, for a rejected photo to be looked at again
  (`request_photo_review`).
- A moderator decides waiting photos with `decide_photo_review`:
  - `approve`: a screened photo becomes visible;
  - `reject`: it stays hidden;
  - `retry`: screening starts again.

  The moderation page (FT-048) will call it.

**Settings** (`photo_screening` in `app_config`): they start cautious and are tuned in the beta.
The blocked categories and face limits are waiting for the founder's confirmation.

**Local:** without AWS keys, set `PHOTO_SCREENING_LOCAL=approve_all` and a
`PHOTO_SCREENING_SECRET` in `supabase/functions/.env`. `approve_all` approves every readable
photo, and the function refuses it anywhere but the local stack. To let the job call the served
function, store two values in the local database's Vault:

- `project_url`: `http://host.docker.internal:54321`
- `photo_screening_secret`: the same value as `PHOTO_SCREENING_SECRET`

Use `select vault.create_secret('<value>', '<name>');`.

**Setting up each environment (staging, then production):**

1. **AWS:** in the company's AWS account, create a user for this environment with only this
   policy, and an access key for it. Turn on a billing alert.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["rekognition:DetectModerationLabels", "rekognition:DetectFaces"],
         "Resource": "*",
         "Condition": { "StringEquals": { "aws:RequestedRegion": "ca-central-1" } }
       }
     ]
   }
   ```

2. **Function secrets:** set them with `pnpm exec supabase secrets set --remote=<ref>`:
   - `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`;
   - `AWS_REGION=ca-central-1`;
   - `PHOTO_SCREENING_SECRET`, at least 32 random characters.
3. Push the migration with `pnpm exec supabase db push --remote=<ref>`. Deploy with
   `pnpm exec supabase functions deploy screen-photo --remote=<ref>`.
4. **Vault:** in the SQL editor, store `photo_screening_secret` (the same value as
   `PHOTO_SCREENING_SECRET`) with `select vault.create_secret('<value>', '<name>');`.
   `project_url` is already there if ops alerts are set up. Until both exist, photos wait hidden.

### Server time and duplicate requests

The server's clock is the only one that counts (FT-006). Deadlines are stored in UTC and
checked in the database; the app draws countdowns with `serverNow()` and `timeLeftMs()` from
`apps/mobile/src/lib/serverClock.ts`, which every reply's `Date` header keeps in step (and
`syncServerClock()` sets to the millisecond through `server_time()`). Changing the phone's clock
or time zone never moves a countdown. Daily limits reset at midnight and weekly SuperLikes at
Monday midnight in `app_config.daily_quota_timezone` (America/Toronto), from
`private.quota_period`.

Every swipe and message carries a `client_request_id`, made once per tap with
`newRequestId()` and reused on each retry. A function that writes one starts with
`private.lock_request(member, request_id)`, then returns the stored result if that ID was
already used, so a double tap or a retry after a timeout acts once and charges one limit. The
pattern is written out at the top of `20261125000100_server_time_requests.sql`.

### Webhooks

RevenueCat and the age-check vendor call `revenuecat-webhook` and `verification-webhook`
(FT-010). Both run the one pipeline in `supabase/functions/_shared/webhook.ts`: prove the
sender first (RevenueCat's Authorization header must equal `REVENUECAT_WEBHOOK_AUTH`; the
vendor's `X-Signature` must be an HMAC of the body made within 5 minutes with
`VERIFICATION_WEBHOOK_SECRET`), then hand the event to `public.receive_webhook_event`. That
records each (provider, event ID) once, never applies an event more than a day old or older
than one already applied for the same member or session (it queues a state check in
`private.webhook_reconcile_requests` instead), and writes one audit entry per event. A
RevenueCat TRANSFER arrives once, about the receiving member; every other app user it names
(the member who lost the purchase) also gets a state check. If applying an event fails, the
event is kept as `failed` with its error code and its member gets a state check, rather than
being lost once the provider stops retrying (RevenueCat gives up after about 80 minutes). Supabase's
sign-in check is off for both functions, so a member's token never counts as proof. Bodies are
never logged or stored; the database keeps a SHA-256 fingerprint.

The vendor's signature format is a placeholder until the vendor contract (FD-002) confirms it;
only `_shared/webhook-providers.ts` changes then. What an age-check event changes arrives with
the age check (FT-019) in `private.apply_webhook_event`. A RevenueCat event never sets a plan
itself: see [Plans](#plans).

To deploy, in this order:

1. Set both secrets with `pnpm exec supabase secrets set --remote=<ref>`. Each needs at least
   32 random characters; for `REVENUECAT_WEBHOOK_AUTH`, not counting `Bearer `.
2. `pnpm exec supabase db push --remote=<ref>`.
3. `pnpm exec supabase functions deploy revenuecat-webhook verification-webhook --remote=<ref>`.

Locally, `supabase/functions/.env` needs test values for both.

### Plans

Spark and Elite are sold through the App Store and Google Play with RevenueCat (FT-056). The
store takes the payment; the server alone decides the plan, and only from RevenueCat's current
state:

1. The app logs in to RevenueCat with the member's ID (`src/lib/purchases.ts`, started from the
   session) using only the public SDK key.
2. After a verified webhook, `revenuecat-webhook` records the event as above, then fetches the
   current state of every member it names from RevenueCat's `GET /v1/subscribers/{id}` with
   `REVENUECAT_SECRET_API_KEY`, and saves it with `public.apply_store_state`
   (`supabase/functions/_shared/store-plan.ts`). If RevenueCat cannot be reached the webhook
   answers 500 and RevenueCat delivers it again; the retry is a duplicate to the database but
   the plan is fetched again.
3. After a purchase or restore the app calls `sync-plan`, which does the same check for the
   signed-in member only, so the plan unlocks without waiting for the webhook. Until the server
   confirms it the purchase shows as waiting.

`apply_store_state` keeps one entitlement per member (what every feature reads, through
`private.member_tier`) and the purchase history in `subscriptions`. An answer older than the
last one saved is ignored, a product that no longer appears is marked expired, and a refund ends
access only when the store ends the entitlement. Duplicates, late or out-of-order events and
transfers therefore all end in RevenueCat's current answer.

The six products use the same IDs in App Store Connect, Google Play and RevenueCat, with two
entitlements, `spark` and `elite`:

| Product         | Entitlement | Term     | Billing period | Shown per week (CAD) | Store price near (CAD) |
| --------------- | ----------- | -------- | -------------- | -------------------- | ---------------------- |
| `spark_week`    | `spark`     | 1 week   | `P1W`          | $14.99               | $14.99 exactly         |
| `spark_month`   | `spark`     | 1 month  | `P1M`          | $8.99                | $38.93                 |
| `spark_quarter` | `spark`     | 3 months | `P3M`          | $6.99                | $90.87                 |
| `elite_week`    | `elite`     | 1 week   | `P1W`          | $35.99               | $35.99 exactly         |
| `elite_month`   | `elite`     | 1 month  | `P1M`          | $15.99               | $69.24                 |
| `elite_quarter` | `elite`     | 3 months | `P3M`          | $10.99               | $142.87                |

The app shows the approved weekly price, and the total exactly as the store reports it (FT-057,
`loadPlanOptions`). A product is shown as "Not available right now" and can't be bought when it is
missing from the offering, its price is more than $1 from the one above (the 1-week price must
match), its billing period is different, or it has a trial or starter price. A store account that
pays in another currency sees a weekly price worked out from the store's price, with 4.33 weeks in a
month and 13 in three months, like the approved list. To change a price, change it in the store and
in `PRODUCTS` in `apps/mobile/src/lib/purchases.ts` together: an older app shows a product priced
for a newer one as not available.

Google products set up after February 2023 arrive as `<product>:<base plan>`; the part before the
colon is what counts. Put all six in one RevenueCat offering marked current.

Changing plan or term must replace the old subscription, not add a second one:

- App Store: put all six products in **one subscription group**, Elite above Spark, so the store
  swaps one for the other itself.
- Google Play: the app passes the member's current product as `oldProductIdentifier`
  (`buyPlan` in `src/lib/purchases.ts`).

Two RevenueCat project settings, decided 22 December 2026:

- **Sandbox testing access: open to everyone.** A sandbox purchase unlocks a plan like a real
  one. Only TestFlight, development builds and App Review can make sandbox purchases, never a
  store build bought by the public, and App Review needs it to work. Testers get plans for free.
- **Restore behaviour: transfer only if there are no active subscriptions.** A restore moves a
  purchase to the member signed in only when its current owner has no active plan, so two members
  sharing a store account cannot take each other's live plan. The server follows whatever
  RevenueCat decides, through the TRANSFER event, so changing this later is a setting, not code.

To set up an environment:

1. In RevenueCat, add the products and entitlements above, and a webhook to
   `https://<ref>.supabase.co/functions/v1/revenuecat-webhook` with the Authorization header set
   to the `REVENUECAT_WEBHOOK_AUTH` value.
2. Set `REVENUECAT_WEBHOOK_AUTH` and `REVENUECAT_SECRET_API_KEY` with
   `pnpm exec supabase secrets set --remote=<ref>`.
3. `pnpm exec supabase functions deploy revenuecat-webhook sync-plan reconcile-plans ops-alerts --remote=<ref>`.
   They share `_shared/store-plan.ts` and `_shared/ops-alerts.ts`, so after a change to either,
   redeploy every function that uses it: an `ops-alerts` older than its alert kinds drops a new
   kind's email as `bad_payload`.
4. Put the public SDK keys in `EXPO_PUBLIC_REVENUECAT_IOS_KEY` and
   `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` for the build. `react-native-purchases` is a native
   module, so purchases need a development build, not Expo Go.
5. For the state checks below, set `STORE_CHECKS_SECRET` (at least 32 random characters) with
   `pnpm exec supabase secrets set --remote=<ref>`, and put the same value in Vault:
   `select vault.create_secret('<value>', 'store_checks_secret');`. Until both exist, checks wait in
   the queue and nothing is lost.

**State checks (FT-058).** When the current state can't be saved straight away, the member gets a
check in `private.webhook_reconcile_requests`. This happens when RevenueCat can't be reached, when
an event arrives late or out of order, and for the other side of a transfer. Two jobs add more:

- `queue-renewal-checks`, every hour: paid access (the period, or grace after it) that ended with no
  renewal saved, so a lost renewal webhook doesn't cost anyone their plan for long.
- `queue-daily-checks`, once a day: every paid plan not saved in the last day, so a lost refund or
  revoke is found within a day rather than at the end of the period.

While a check is due, the `dispatch-store-checks` job wakes `reconcile-plans` every minute. It
fetches each member's state from RevenueCat and saves it with source `reconcile`, which closes the
check. A failed check waits 2, 4, 8 ... minutes, at most 6 hours. Once any check has failed 6 times
(about an hour), the owner gets one "Plan checks failing" email a day with how many members are
waiting, so a wrong key or an outage is one email.

Every plan change names the RevenueCat event that led to it in the audit log (`plan.changed`). A
change the app saved first, through `sync-plan`, has no event yet; the webhook that follows adds a
`plan.confirmed` entry naming its event.

None of this decides access. `private.member_tier` reads `valid_until`, so a plan whose period has
ended is Free to every paid-only check at once, whatever the app last read.

The tests never call RevenueCat. `supabase/tests/api/store-plans.test.ts` and
`plan-reconciliation.test.ts` give the code replies shaped like RevenueCat's, for both stores, and
run the rest against the local database: purchase and restore, pending purchases, cancellation,
billing retry, refunds, plan changes, duplicate and late events, and the state checks.

#### Testing plans in the store sandboxes

Run this once RevenueCat, the six products and both stores' test accounts are set up, on staging,
with a development build. It checks the same cases against the stores themselves (release check
RL-008). Apple's sandbox renews a month in about 5 minutes, for a limited number of renewals. Google's test
cards renew a month in 5 minutes, and its "slow" test card makes a purchase pending.

| Case          | Do                                                                                                                               | Then                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Purchase      | Buy Spark month                                                                                                                  | The app waits, then shows Spark. The audit log has `plan.changed` free to spark |
| Pending       | Google: buy with the "slow, declines" or "slow, approves" test card                                                              | Free until it's approved. Declined, it stays Free                               |
| Restore       | Delete the app, reinstall, sign in, Restore                                                                                      | Still Spark, and no second purchase                                             |
| Upgrade       | Spark to Elite                                                                                                                   | Elite at once. Spark shows expired                                              |
| Downgrade     | Elite to Spark                                                                                                                   | Elite until the period ends, then Spark                                         |
| Cancel        | Cancel in the store's subscription settings                                                                                      | Plan stays to the period end, shown as not renewing, then Free                  |
| Billing retry | Google: switch to "test card, always declines" before a renewal. Apple: turn on "Interrupt purchases" or expire the sandbox card | Grace while the store retries, then Free. Fixing the card brings the plan back  |
| Refund        | Apple: request a sandbox refund in StoreKit. Google: refund in Play Console with "Remove entitlement" off, then on               | Off: the plan stays to the end. On (and on Apple): Free at once                 |
| Transfer      | Restore on a second test member with the same store account, first member's plan cancelled                                       | The second member gains it, the first loses it                                  |
| Lost webhook  | Pause the webhook in RevenueCat across a renewal                                                                                 | Within the hour the renewal is saved with source `reconcile`                    |

After each case, confirm in the SQL editor that the member's plan matches what RevenueCat's
dashboard shows:
`select private.member_tier('<member id>'), status, valid_until from public.entitlements where member_id = '<member id>';`

### Staff access and alerts

The moderation page holds only the publishable key; staff reach cases through database
functions under their own session (FT-011, migration `20261126000300_staff_access.sql`). Every
staff call checks, in order:

1. An active staff account with the right role, read fresh on every call.
2. A second step with the authenticator app (`aal2`) passed within `staff_step_up_minutes`
   (15, SEC-02), read from the time Supabase Auth records in the session token. Otherwise
   `STAFF_MFA_REQUIRED` or `STAFF_STEP_UP_REQUIRED`, and the page asks for a fresh code.
3. That the case is assigned to the caller (`CASE_ASSIGNED_ELSEWHERE` otherwise). A moderator
   claims an unassigned case with `claim_case`; a case held by someone else moves only through
   `request_case_takeover` and an admin's `decide_case_takeover`.
4. An audit entry, written before anything is shown or changed. If it cannot be written the
   call fails with `AUDIT_UNAVAILABLE` and nothing is returned or changed.

The moderation page (FT-048) calls `case_queue`, `claim_case` and `case_for_review`; `decide_case`
follows with enforcement (FT-053).
A permanent ban is refused until enforcement with a second approver arrives (FT-053, SEC-07).

The page signs staff in on the server, with email and passphrase, then a code from an authenticator
app, and keeps the session in a cookie no script can read. A session ends eight hours after the
passphrase, or after 30 minutes without loading a page (SEC-02). Only the fields listed in
`apps/moderation/lib/evidence.ts` are ever sent to the browser, with phone numbers and emails
hidden; the reporting functions (FT-049) must save evidence in the shapes described there.

To add a staff member (an owner does this; there is no sign-up for staff):

1. Once per project, in Supabase under Authentication, Multi-Factor, turn on the authenticator app
   (TOTP). Leave phone off.
2. Under Authentication, Users, add a user with their work email, a long random passphrase and
   "Auto confirm". It must not be an email they use as a member.
3. In the SQL editor: `insert into public.staff (auth_user_id, role) values ('<user id>', 'moderator');`
4. Give them the passphrase in person or through a password manager, and have them sign in straight
   away: the first sign-in sets up their authenticator app, and nothing opens until it has.

If they lose the phone, check it is really them, then delete the row in `auth.mfa_factors` for that
user. Their next sign-in sets up a new app. When someone leaves, set `active` to `false`.

Break-glass (`start_break_glass`) gives an admin read-only access to one named case for at most
an hour, with an incident ID and a written reason, and queues an alert. A job runs every minute
and, while an alert is due, wakes the `ops-alerts` Edge Function, which emails the owner through
Resend: case, incident, staff account and end time only, never the reason or case contents.
A break-glass read of the case leaves out the evidence: the admin sees how many evidence items
there are and when each expires, never their contents (Security & Access 5.5; founder decision,
1 December 2026).

To deploy, in this order:

1. In Resend, verify the sending domain and create a send-only API key.
2. Set the function secrets with `pnpm exec supabase secrets set --remote=<ref>`:
   `RESEND_API_KEY`, `EMAIL_FROM`, `OPS_ALERT_EMAILS`, `MODERATION_BASE_URL`, and
   `OPS_ALERTS_SECRET` (at least 32 random characters).
3. `pnpm exec supabase db push --remote=<ref>`.
4. In the project's SQL editor, store the job's two values in Vault: `project_url` (the
   project's `https://<ref>.supabase.co`) and `ops_alerts_secret` (the same value as
   `OPS_ALERTS_SECRET`), with `select vault.create_secret('<value>', '<name>');`. Until both
   exist, alerts wait in the queue.
5. `pnpm exec supabase functions deploy ops-alerts --remote=<ref>`.

The moderation build fails if a Supabase secret key could reach it
(`scripts/check-moderation-build.mjs`, run at the end of `next build`, so on Vercel too).

### Report evidence

Report evidence (FT-047, migration `20261225000100_report_evidence_protection.sql`) is a
minimal snapshot saved with the report: a profile, an event, or the reported message with at
most ten around it. Nobody reads `report_evidence` directly. `private.capture_evidence` seals
each snapshot as soon as it is saved, and only `case_for_review` opens it, for the assigned
moderator, after the role, authenticator and audit checks above. A missing key or tampered row
fails the whole view with `EVIDENCE_KEY_UNAVAILABLE`, and no audit entry is left claiming
anything was shown.

How the key is handled (for the founder's sign-off, FD-004):

- **Custody.** Each environment has its own random 256-bit key, `evidence_key_v1`, which the
  migration creates inside Supabase Vault. Nobody types, sees or copies it, and it is not in
  the repository or in any secret store outside the project. Rows are sealed with AES-256
  (pgcrypto), with no compression. `report_evidence.key_version` records which key sealed each
  row. What this protects against: a database dump, a backup or a table read shows only sealed
  bytes. What it does not: anyone holding the project's owner login can open Vault, so that
  login stays with the founder and the two developers only (Security & Access 8.2).
- **Rotation.** As the database owner, in the SQL editor, run
  `select private.rotate_evidence_key();`. It creates the next key in Vault, re-seals every row
  and makes the new key current, all in one transaction. Keep the old key until the backups
  that used it have rolled off (about 35 days), then delete it from Vault. Rotate straight away
  if the owner login is ever exposed.
- **Recovery.** Restoring a backup into the same project restores the keys with it. Evidence
  cannot be moved to another project or opened without that project's Vault. If it is lost, the
  evidence is gone by design.
- **Wording.** Until the founder signs FD-004, nothing member-facing calls report evidence
  "encrypted" (FD-006).

How long it is kept, with the approved starting values in `app_config.evidence_retention_days`
(Security & Access 8.1):

- While a case is open or appealed, the evidence is never purged.
- After the latest decision, the strictest tier applies, and a later, milder decision never
  shortens it:
  - **90 days** for a dismissal.
  - **12 months** for a warning, removed content, a reinstatement, or any case that placed a
    hold.
  - **24 months** for a suspension, a ban, or any urgent case.
- An admin can keep a case's evidence past its date with `place_evidence_legal_hold` (incident
  ID and a written reason) and release it with `lift_evidence_legal_hold`. Both are audited.
- `purge-expired-evidence` runs daily at 04:17 UTC. It deletes evidence that has run out on a
  closed case with no legal hold. Each run is recorded in `private.evidence_purge_runs` with a
  count, or with a short code if it failed; a failed run deletes nothing and is retried the
  next day.

### Retention and deletion

The retention worker (FT-067, migration `20261228000100_retention_worker.sql`) erases data on
the approved schedule in Security & Access 8.1. The values live in `app_config.retention_days`:

| Data                      | Kept for                                                         |
| ------------------------- | ---------------------------------------------------------------- |
| A deleted account         | Hidden at once, erased within 30 days                            |
| Rejected or removed photo | 30 days from the decision, unless a person is still reviewing it |
| Chat after an unmatch     | 30 days, unless an open case points at one of its messages       |
| Private export file       | 7 days after it is provided; then the link stops working         |
| Report evidence           | Its own schedule and legal holds (above)                         |
| Backups                   | Roll off about 35 days after that, as the privacy notice says    |

How an account goes:

1. **Hidden at once.** `private.begin_account_deletion(member)` sets the account to `deleted`,
   signs it out everywhere, drops its push tokens, ends live matches and opens a
   `deletion_requests` row whose `purge_after` deadline is 30 days away. Delete account (FT-070)
   calls it after fresh proof.
2. **Erased when due.** `run-retention-purge` runs daily at 04:37 UTC and starts on a request two
   days before its deadline, so the files have time to go too. It erases the profile,
   photos, prompts, identity, location, likes, matches, chats, blocks, consents, age-check
   results, support requests, appeals and exports, and strips the sign-in record of its phone,
   email, password, name and every way to sign in. What stays is the bare account ID, so case
   and billing records still join; billing records are kept 6 years.
3. **Open cases wait.** If the member is reported in a case that is not resolved (by name, or
   through a message they sent), the request waits as `pending_hold` with the reason
   `open_case`, and goes on the first run after the case is resolved. A chat that an open case
   points at is kept, whoever is deleting. A message a report points at keeps its row, because
   the report needs it, with the text replaced by "Message erased"; the case's own copy is the
   sealed evidence.
4. **Files last.** Supabase blocks deleting a file from SQL, so photo and export files are
   queued and the `purge-files` function deletes them through the Storage API. The request says
   `purging` until the last file is gone, and only then `completed` with `purged_at`. It never
   claims an account is erased early.

When something fails, the step is rolled back and retried (accounts on the next daily run,
files with growing gaps, up to 8 tries). The first failure opens a staff task in
`private.retention_failures` and emails the owner once (`retention_failed`). All failing files
share one task, so a storage outage sends one email. The daily run also opens that task when a
file has used its 8 tries or has waited over a day (a crashed function or a missing secret),
so an account never sits in `purging` unnoticed. An admin lists
open tasks with `select * from retention_failures();` and retries one with
`select retry_retention_failure('<task id>');`, which is audited. Tasks, runs
(`private.retention_purge_runs`) and alerts hold IDs, counts and short codes only.

Setting it up on staging or production (once per environment, after the migration):

1. **Function secret:** `pnpm exec supabase secrets set --remote=<ref> RETENTION_PURGE_SECRET=<value>`,
   at least 32 random characters.
2. **Deploy:** `pnpm exec supabase functions deploy purge-files --remote=<ref>`.
3. **Vault:** in the SQL editor, store the same value as `retention_purge_secret` with
   `select vault.create_secret('<value>', 'retention_purge_secret');`. `project_url` is already
   there. Until both exist, files wait in the queue and their accounts stay `purging`.

Rules for database changes (TRD 3.2, Security 4):

- Never edit a migration that has been applied; add a new dated file.
- A new table ships in the same pull request as its row level security, its grants and tests.
  `supabase/tests/rls/00_inventory.test.sql` fails CI for any table without row level
  security, any table a signed-out request can touch, and any table members can write directly.
- After a schema change, run `pnpm db:types` and commit the regenerated file; CI checks it.

### Event hosts and booking links

Events (FT-061) reach members only while their host is approved, the host's agreement is in
force and the booking link has been checked. The database enforces this on every write to
`events`, so any staff tool that publishes (FT-062) gets the same rules.

- **Hosts.** An admin adds a host (`create_host`), records the agreement they signed and when it
  expires (`record_host_agreement`; the signed file goes in private storage at
  `host-agreements/<host id>/<file>`), and approves, pauses or rejects them with a reason
  (`decide_host`). Approval needs an agreement in force. `set_host_insurance` records whether a
  host needs cover and until when. A lapsed agreement or cover, a paused host, or a raised
  `host_agreement_version` in `app_config` (now `v1`, per FD-005) hides that host's events at once
  and blocks new publishing until it's fixed.
- **Sites.** Booking links must be HTTPS, with no password or odd port in them, and on a site an
  admin approved (`add_link_site('eventbrite.ca')` also covers its subdomains;
  `list_link_sites`, `remove_link_site`). Removing a site blocks the events linking to it.
- **Checks.** A new or changed link waits as `pending` until `check-event-links` opens it,
  without following redirects. A direct answer marks it `ok`. A redirect or a missing page blocks
  it at once; a site that doesn't answer is tried 5 times first (`event_link_max_attempts`). Every
  published upcoming event is checked again each night. A blocked link hides the event and emails
  staff through `ops-alerts`. Fix it with `set_event_link`, or open it again with
  `recheck_event_link`.
- **Audit.** Every host decision, agreement, site change, link change and check result is in the
  audit log.

There's no ticket, order, QR code or payment anywhere: the booking button only opens the
organiser's page (FT-065).

Setting it up on staging or production (once per environment, after the migration):

1. **Function secret:** `pnpm exec supabase secrets set --remote=<ref> EVENT_LINKS_SECRET=<value>`,
   at least 32 random characters.
2. **Deploy:** `pnpm exec supabase functions deploy check-event-links --remote=<ref>`.
3. **Vault:** in the SQL editor, `select vault.create_secret('<value>', 'event_links_secret');`
   with the same value. Until both exist, links stay pending, so nothing can be published.
4. **Sites:** an admin approves the organiser sites Parveen lists in FD-005.

### Phone sign-in

Members sign up and sign in with a +1 phone number and a six-digit text code (FT-013).

**How it works:**

- Supabase Auth makes its code, but doesn't text it. Its **Send SMS hook** posts each code to the
  `send-sms` Edge Function.
- `send-sms` asks the database whether this phone may get a code now
  (`public.claim_phone_code_send`). Then it texts a code of its own through Twilio, and keeps
  Supabase's sealed (see "Five tries per code" below).
- The app checks the code with the `verify-phone-code` Edge Function, which then has Supabase
  Auth start the session.
- A **Before User Created** hook (`private.hook_before_user_created`) refuses any number outside
  +1 before an account exists.
- The right code creates exactly one `members` row. The same number later signs in to that
  account.

**Approved limits** (Security & Access 2.4):

| Limit                                   | Where it's enforced                                    |
| --------------------------------------- | ------------------------------------------------------ |
| Codes are 6 digits and last 5 minutes   | Supabase project settings, and `verify-phone-code`     |
| 5 tries per code, then a new code       | `verify-phone-code` (`public.check_phone_code`)        |
| 60 seconds between codes                | Supabase, and again in `send-sms`                      |
| At most 5 codes per phone per hour      | `send-sms`; the numbers live in `app_config`           |
| 20 wrong codes per network per hour     | `verify-phone-code`; `phone_code_checks` in app_config |
| 10 wrong codes per app install per hour | `verify-phone-code`; `phone_code_checks` in app_config |
| +1 numbers only                         | Both hooks                                             |

Every send and refusal is logged in `private.phone_code_sends` by account ID and outcome only,
never the number or the code.

**Retention:** a phone sign-up whose code was never entered is deleted after 7 days by a daily
job (`private.prune_unconfirmed_sign_ups`, 03:41 UTC). Only sign-ups with no member row, no
confirmed email and no Google or Apple sign-in are deleted. The founder approved this on
1 December 2026; it belongs in the Security & Access 8.1 retention schedule.

**Five tries per code** (FT-016). Supabase Auth checks its own codes with no per-code limit, and
anyone can call its verify endpoint directly. So the member never gets Supabase's code:

- `send-sms` makes a second random code and texts that. It stores a keyed hash of it, and
  Supabase's code sealed with AES-GCM, in `private.phone_codes`. The key is `PHONE_CODE_KEY`, an
  Edge Function secret the database never sees.
- `verify-phone-code` sends the typed code's hash to `public.check_phone_code`. A wrong code
  counts; the fifth ends the code, and the member asks for a new one (A06). A code works once and
  for 5 minutes.
- Only a right code unseals Supabase's, which the function hands to Supabase Auth's verify
  endpoint with a secret API key and the member's address (`Sb-Forwarded-For`), so Supabase's
  per-address limits count the member, not the function. The session goes back to the app.
- Wrong codes are also counted per network address and per app install (a random ID the app keeps
  in the secure store), as SHA-256 hashes only, for a day (`private.phone_code_misses`). The
  install ID only slows abuse: deleting the app makes a new one.
- A wrong code and a number with no account get the same reply.
- When texts across all numbers reach `sends_alert_per_hour` (100) in an hour, an `sms_spike`
  alert emails the owner, at most once an hour.

Supabase's test numbers never get a text, so they have no code of ours. `verify-phone-code`
passes their code straight to Supabase only when they're in `PHONE_TEST_NUMBERS`, which is set
locally and on staging and **never in production**. A wrong test code counts against the network
and app install like any other; a right one doesn't (`public.forgive_phone_code_miss`), so testers
aren't stopped after a few sign-ins.

A Google or Apple account adding its phone gets its code the same way, for the new number
(`phone_change`), and must send its own session with the check.

**Local:**

- `supabase/config.toml` turns phone sign-in and both hooks on.
- The fictional numbers +1 416 555 0101 to 0110 always take the code `123456`, and no text is
  sent. List them in `PHONE_TEST_NUMBERS` in `supabase/functions/.env` (digits, comma-separated).
- Set `PHONE_CODE_KEY` in `supabase/functions/.env` to `openssl rand -base64 32`.
- `SEND_SMS_HOOK_SECRET` must be in both `supabase/.env` and `supabase/functions/.env`, with the
  same `v1,whsec_...` value. Run `supabase functions serve` so the hook can reach `send-sms`.

**Setting up each environment (staging, then production):**

1. **Twilio:**
   - Create a Messaging Service with a sender that can text Canada and the US. Check Canadian
     sender rules with Twilio.
   - Limit Messaging geographic permissions to Canada and the US.
   - Turn on SMS pumping protection.
2. **Function secrets:**
   - Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID`.
   - In the dashboard, go to **Authentication > Hooks > Send SMS**, choose HTTPS, enter
     `https://<project-ref>.supabase.co/functions/v1/send-sms` and generate a secret. Leave the
     hook off for now.
   - Set that secret as `SEND_SMS_HOOK_SECRET`.
   - Set `PHONE_CODE_KEY` to a new `openssl rand -base64 32` for each environment.
   - Staging only: set `PHONE_TEST_NUMBERS` to the test numbers set in the dashboard. Never in
     production.
3. Push the migration with `supabase db push --remote=<ref>`. Deploy both functions with
   `supabase functions deploy send-sms verify-phone-code --remote=<ref>`. Deploy them together:
   once `send-sms` texts its own codes, only `verify-phone-code` can check them, and an app build
   older than FT-016 part two can't sign in by phone.
4. **Hooks:**
   - Turn the Send SMS hook on.
   - Add the **Before User Created** hook: Postgres, function
     `private.hook_before_user_created`.
5. **Phone sign-in** (**Authentication > Sign In / Providers > Phone**):
   - Turn phone on and turn **phone confirmations** on. Without confirmations, Supabase marks a
     number confirmed as soon as a code is asked for.
   - Set **SMS OTP expiry** to `300` seconds and **SMS OTP length** to `6`.
6. **Rate limits:** under **Authentication > Rate Limits**, raise "SMS sent per hour" above the
   default 30 before launch. That limit covers the whole project. Leave "token verifications" at
   30 per 5 minutes. Under **IP Address Forwarding**, turn on `Sb-Forwarded-For`, so the limits
   count each member's own address when `verify-phone-code` calls Supabase Auth.

### Name and email

After the phone step, members give their first and last name and confirm an email with a six-digit
code (FT-014).

**How it works:**

- `public.save_my_name` saves the name into `member_identity`, which no member or staff role can
  read directly. A member reads back only their own name, through `public.my_sign_up_details`.
- The name is trimmed, and a blank, emoji-only or over-50-character name is refused (P01).
- The date of birth is asked next, at the top of profile step 1, "The basics" (FT-017), through
  `public.save_my_date_of_birth`. The server refuses an impossible, future or pre-1900 date (V02),
  works out the age on today's date in Toronto and locks the date. Members read back only their
  age. A wrong date is corrected through support.
- Under 18, the member's age check is set to `blocked`: the app shows the block screen (V01) on
  every launch, and no profile row can be created and no member can go live without a date of
  birth that is 18 or over, whatever code tries.
- The email is changed and confirmed through Supabase Auth's email change: Supabase emails the code
  (through Resend) and checks it. Codes are 6 digits, last 5 minutes and work once, with 60 seconds
  between sends.
- A member cannot go live (pending to active) without a confirmed phone and a confirmed email.
- The 11 profile steps (FT-022) save one at a time through `public.save_my_profile_step`, in order,
  each checked against fixed answer lists. A member who stops resumes at the first unfinished step.
  Location is rounded to two decimal places (about 1 km) and named after the nearest Toronto
  neighbourhood within 25 km; a point further out is refused. Without location access the member is
  placed in the wider Toronto area. A member cannot go live without finishing all 11 steps.
  Photos (step 10) needs two approved photos (see Photo storage). Prompts and
  the bio (step 11) are optional.
- Prompts and bio (FT-025) save through `public.save_my_prompts`: up to three answers of 150
  characters and a bio of 300. Text with an email address, a link, a phone number or a term in
  `private.blocked_terms` is refused, so an answer that is stored is already approved. The app's
  limits are in `apps/mobile/src/features/profile/prompts.ts`. To retire a question, set
  `prompts.is_active` to false; members who answered it keep it.

**Local:** codes land in the local mail catcher (Mailpit) at http://127.0.0.1:54324.

**Setting up each environment:**

1. **Resend SMTP:** in **Authentication > Emails > SMTP Settings**, turn on custom SMTP:
   - host `smtp.resend.com`, port `465`, user `resend`;
   - password: a Resend API key with sending access limited to `mail.serious-ish.com`, one key
     per environment;
   - sender `codes@mail.serious-ish.com`, sender name `Serious-ish`.

   `mail.serious-ish.com` is verified in Resend (US region) with its DKIM and sending records in
   GoDaddy. Click and open tracking stay off. The root domain's DMARC record covers it.

2. **Email code settings** (**Authentication > Sign In / Providers > Email**):
   - **Email OTP Expiration** `300` seconds and **Email OTP Length** `6`;
   - **Secure email change** on.
3. **Template:** paste `supabase/templates/email_change.html` into the **Change email address**
   template (**Source** view), with the subject `Your Serious-ish email code`. Supabase sends
   this template because a member who signed up by phone adds their email as an email change.
4. **Rate limits:** under **Authentication > Rate Limits**, set "Emails sent per hour" to suit the
   launch (custom SMTP lifts the default of 2).
5. Push the migration with `supabase db push --remote=<ref>`.

### Account linking and sessions

Who can get into an account, and for how long (FT-016, Security & Access 2.3 and 2.4).

**Google and Apple never join an existing account on their own.** Supabase Auth links a new
Google or Apple sign-in to any account with the same email, and that can't be turned off. A
trigger on `auth.identities` (`private.guard_sign_in_link`) refuses the link for a member or staff
account, so the sign-in fails without saying an account exists, and the app shows A13. A member
adds Google or Apple only from inside the app: `public.allow_sign_in_link` needs a phone code
entered in the last 10 minutes, and opens a 5-minute window for one link. A brand-new account
signing up with Google goes through as before; it stays pending until the phone and email steps
pass.

**Signing out works at once.** Signing out, on one phone or everywhere, deletes the session.
Every Data API request checks that its token's session still exists
(`request_guard.check_request`, PostgREST's pre-request), and so does the photo upload rule. A
token for a deleted session gets `401 SESSION_REVOKED` on its next request, not when it runs out.

**At most 10 new accounts an hour from one network address.** The Before User Created hook counts
them in `private.sign_up_networks`, which keeps a SHA-256 hash of the address and the time, never
the address, for a day (`private.prune_sign_up_networks`, hourly). Private and loopback addresses
aren't counted, so local development is never limited. The limit is `sign_ups_per_network_per_hour`
in `app_config`.

**Codes:** five tries per code and the limits per network and app install are under "Phone
sign-in" above (FT-016 part two).

**Known gap: a signed-in Google or Apple account can learn whether a number has an account.**
Adding a phone (`updateUser({ phone })`) gets `phone_exists` back from Supabase Auth for a number
that already has one, before any code is sent, and no hook can change that reply. The app shows
nothing that gives this away, and Supabase limits those requests per network address (30 per
5 minutes). Agreed on 2 December 2026 to document rather than redesign Yash's add-phone flow.

**Setting up each environment:**

1. Under **Authentication > Sign In / Providers > Email**, turn **off** "Enable magic links and
   email OTP" (email sign-in). Members sign in with their phone; with email sign-in off, a code in
   a session is always a phone code. Then check that adding an email (FT-014) still sends its
   code.
2. Push the migration with `supabase db push --remote=<ref>`.

### Changing the phone or email

Profile > Edit Contact information (FT-066, PRD H2, Security & Access 2.4 and 2.5). The member
enters a code sent to the phone or email already on the account, then has 10 minutes, on that phone
only, to change either one. A new phone or email replaces the old one only when the code sent to it
is right. The old one then gets a notice, and every other session of the account is signed out.
Each change is on the audit log (`member.contact_changed`), without the old or new value.

The `change-contact` Edge Function sends and checks every code, and the database decides
(`public.claim_contact_code` and `public.check_contact_code`):

- Codes are six digits, last 5 minutes and work once. Five tries per code, a minute between codes
  to one place, and five codes an hour per member and per number or address. Wrong codes also count
  towards the network and app install limits under "Phone sign-in".
- `private.contact_codes` keeps a keyed hash of each code, never the code, and is emptied after a
  day (`private.prune_contact_codes`, hourly).
- A number or email on another account is refused before any code is sent, and again when the code
  is entered. A sign-up that never proved its number doesn't hold it.

**Nothing else can change them.** Supabase Auth would let a signed-in session swap the number with
one code to the new one. A trigger on `auth.users` (`private.guard_contact_change`) refuses that for
members, and refuses edits in the Supabase dashboard too. If support has to make a change, run this
in the SQL editor, in one transaction, after checking who is asking:

```sql
begin;
select set_config('serious_ish.changing_contact', '<member id>', true);
update auth.users set phone = '<digits, starting with 1>' where id = '<member id>';
commit;
```

**Setting up each environment:** run the migration, then
`supabase functions deploy change-contact --remote=<ref>`. It uses secrets that are already set (see
"Environment variables"); `EMAIL_FROM` is the sender members see.

### Google and Apple sign-in

Welcome offers Apple (iPhone only) and Google beside the phone (FT-015, DEC-01).

- **A new Google or Apple account isn't a member yet.** The member row is made when a phone is
  confirmed, so the app sends the account to add its phone on the same phone and code screens.
  Name, email and the rest follow as for a phone sign-up.
- **A number that already has an account.** The unfinished sign-up drops itself
  (`public.discard_my_unfinished_sign_in`), and a code goes to that number as for any sign-in.
  Nothing on screen says the number is known.
- **Adding Google or Apple to an account.** Right after a phone code, the app offers once to add
  the Google or Apple sign-in that couldn't be used on its own.
- **Removing sign-in methods.** Manual linking also lets anyone signed in remove a sign-in
  method. A trigger refuses removing a member's or staff phone or email one
  (`SIGN_IN_METHOD_REQUIRED`), since that would clear the confirmed number.

**Setting up each environment** (none of this is in the repository):

1. **Google Cloud:** a web client, an iOS client, and an Android client for each signing key.
   Put the web and iOS client IDs in `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` and
   `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`.
2. **Apple Developer:** turn on Sign in with Apple for each bundle ID.
3. **Supabase, Authentication > Sign In / Providers:**
   - **Google:** every client ID, web first. Turn on "Skip nonce check", because Google's iPhone
     library adds a nonce the app can't see.
   - **Apple:** the bundle IDs as client IDs. Turn on its "email optional" setting
     (`email_optional`). The app asks Apple for the name only, so a hidden-email relay address
     never stands in for the member's email (edge case A03), and the email comes from the email
     step.
4. **Supabase:** turn on "Allow manual linking". Locally it's `enable_manual_linking` in
   `config.toml`.
5. **A development build** (`eas build --profile development`). Google's library isn't in
   Expo Go, so the Google button is hidden there.

### Analytics and crash reports

The app sends product analytics to PostHog and crash reports to Sentry (FT-012). The rules are
in `apps/mobile/src/lib/analytics.ts` and `apps/mobile/src/lib/sentry.ts`.

**Where the data is stored (for the privacy notice):** both services use their **US region**
(FE-09, approved by the founder on 2 November 2026). PostHog is reached at
`https://us.i.posthog.com` and Sentry at `*.ingest.us.sentry.io`. The app refuses to start
with an address in any other region.

**Analytics:**

- Only the 19 events in the PRD's list are sent. A test fails if the app tracks anything else
  or if the list here stops matching the PRD.
- Each event carries only fixed values, such as `plan: elite` or a public event listing's ID,
  never free text.
- PostHog's automatic capture, session replay, surveys, feature flags and person profiles are
  all off.
- Events are tied to a random ID for the install, never to the member, and the ID changes at
  sign-out. There is no `identify()` call (confirmed by the founder on 1 December 2026).
- Device names and IP-based location are removed.
- If PostHog is unreachable, events wait and are retried. The app never waits for them.

**Crash reports:**

- User details, request bodies, headers, cookies, query strings and console output are removed.
- Any email, phone number, date, coordinates or token in an error message is replaced with a
  marker.
- Screenshots and the view hierarchy are never attached.
- A crash shows error G08 with a short reference (`Reference A1B2C3D4`). Support finds the report
  by searching Sentry for `ref:A1B2C3D4`.

**Setting up each environment (staging and production):**

1. Create a PostHog organization in the **US** region, with one project per environment.
2. In each PostHog project:
   - turn on "Discard client IP data";
   - turn off autocapture, heatmaps and session replay.
3. Create a Sentry organization in the **US** region, with one React Native project per
   environment.
4. In each Sentry project, turn on "Prevent storing of IP addresses" and data scrubbing (on by
   default).
5. Set `EXPO_PUBLIC_POSTHOG_KEY`, `EXPO_PUBLIC_POSTHOG_HOST` and `EXPO_PUBLIC_SENTRY_DSN` as EAS
   environment variables for that environment.

Development builds leave them empty and send nothing.

### Checks

Everything CI runs, in one command:

```bash
pnpm check
```

Or one at a time: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`,
`pnpm test:scripts`, `pnpm check:public-env`, `pnpm check:secret-scan`.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`:

| Job                                | What it does                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Type-check, lint, format and tests | TypeScript strict, ESLint, Prettier, Jest, and the public variable check                                     |
| Secret scan                        | gitleaks over the full history and working tree, plus a self-test proving it catches every required key type |
| Database tests                     | Applies every migration to an empty database, runs the pgTAP tests and the linter, checks generated types    |
| Pull request title                 | The title follows the commit format below (commitlint)                                                       |
| Dependency review                  | Fails a pull request that adds a dependency with a known high-severity vulnerability                         |

`main` is protected: a pull request cannot merge until every job passes.

### Branches, commits and merging

- Branch from `main` and name the branch with its Jira key, for example `feat/SI-34-phone-sign-in`,
  so Jira links the branch, commits and pull request to the issue.
- Pull requests are **squash-merged**: each one becomes a single commit on `main`, and the pull
  request title becomes its subject line.
- Commit messages and pull request titles follow Conventional Commits (`commitlint.config.mjs`):

```
<type>(<scope>): <summary in imperative mood, 72 characters at most>

<body: what changed and why>

Refs: SI-<n>
```

Types: `feat`, `fix`, `chore`, `ci`, `docs`, `refactor`, `test`, `build`, `perf`, `revert`.
Scopes: `mobile`, `moderation`, `shared`, `design-tokens`, `supabase`, `ci`, `repo`, `deps`.

Check a message locally with `printf 'feat(mobile): add welcome screen' | pnpm exec commitlint`.

### The secret scan

`.gitleaks.toml` extends gitleaks' built-in rules with the services we use. It fails if any of
these appear in the code: a Supabase secret key, a Twilio key or account SID, a Resend key, a
RevenueCat secret key, an AWS key, or an age-check vendor key. It also fails if a secret-looking
value is assigned to any `EXPO_PUBLIC_` or `NEXT_PUBLIC_` variable.

`scripts/check-public-env.mjs` fails if any `EXPO_PUBLIC_` or `NEXT_PUBLIC_` name is used that
is not on the approved list below. Adding a public variable means adding it to that script and to
this README in the same pull request.

If a secret is ever committed, treat it as leaked: **replace it first**, then clean the history.

## Environments

Three environments, each with its own Supabase project, keys and build profile. Keys are never
shared between environments.

| Environment | Backend                                     | Mobile build profile (`eas.json`) | Moderation page            | Vendor mode                               |
| ----------- | ------------------------------------------- | --------------------------------- | -------------------------- | ----------------------------------------- |
| Development | Supabase running locally (`pnpm db:start`)  | `development`                     | `pnpm moderation` locally  | Sandbox keys; no real members or payments |
| Staging     | Its own Supabase project, Canada (Central)  | `staging`                         | Vercel preview environment | Store sandbox; vendor test mode           |
| Production  | The live Supabase project, Canada (Central) | `production`                      | Vercel production          | Live; deployed only from `main` by CI     |

Production keys live only in the secret stores: EAS environment variables, Vercel environment
variables, Supabase Edge Function secrets and GitHub Actions environment secrets. They are never
in a file, a chat message or a screenshot.

### Where each environment lives

| Service                          | Staging                                                                                | Production                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Supabase (org `Serious-ish`)     | `serious-ish-staging` (`zlxekbykyfkdnrmpsjvq`), Canada (Central)                       | `serious-ish-production` (`owqljrsfycuuqwhzglix`), Canada (Central)     |
| Expo (org `serious-ish`)         | Project `@serious-ish/serious-ish`, EAS environment `preview`                          | Same project, EAS environment `production`                              |
| GitHub Actions                   | Environment `staging`                                                                  | Environment `production` (deployable from `main` only)                  |
| Vercel (team `Serious-ish Team`) | Project `serious-ish-moderation`, **Preview** deployments (every branch except `main`) | Same project, **Production**: https://serious-ish-moderation.vercel.app |

The Supabase URL and publishable key for each environment are set as EAS environment variables
(`eas env:list --environment preview` or `production`) and Vercel environment variables
(`vercel env ls`). For local development, copy the values from `pnpm db:start` into
`.env.local` files as described above.

The moderation page builds on Node 24 (`engines` in `apps/moderation/package.json`) and runs its
server code in Vercel's Montréal region, `yul1` (`apps/moderation/vercel.json`, decision TRD-04).
Preview deployments have no fixed `SITE_URL`; the page will fall back to the deployment's own
address when staff sign-in arrives (FT-011).

### Staging data

Two tools fill staging with a sample closed beta and reset test accounts (RL-001). They sign in
with your Supabase CLI login (`pnpm exec supabase login`), so no database password is needed.

```bash
pnpm staging:seed --project zlxekbykyfkdnrmpsjvq
pnpm staging:reset-account --project zlxekbykyfkdnrmpsjvq --phone 16475550150
```

Both also take `--local` instead of `--project`, to try them on the local stack.

**The sample** (`scripts/staging/fixtures.mjs`) is 50 invented members, 25 women and 25 men:

- **Plans:** 30 Free, 12 Spark and 8 Elite, including a Spark plan in the store's grace period and
  a Free member whose Spark plan has ended.
- **Matches:** live deadlines for each plan (24 hours, 48 hours, 7 days), chats that one side has
  started, unlocked chats, expired matches, and likes waiting on the sign-in accounts.
- **Cases:** new, in-review and resolved reports, one of them about a message, and two urgent
  reports that hold the reported member.
- **Photos:** placeholder cards with the member's initial, already approved.

The first six members are test numbers with the code `123456`, one woman and one man on each plan.
The seed prints them when it finishes and adds them to staging's test numbers (Authentication,
SMS) alongside any already there.

Running the seed again rebuilds the sample, so its deadlines start fresh. It finishes in seconds.

**The reset** keeps the account and its phone sign-in, and wipes everything else, the email
included, so the number can walk through sign-up again. It only accepts numbers from the fictional
555-01xx block. On the phone, delete and reinstall the app too.

**Production is refused three ways.** Its project ref is refused by name, only refs listed in
`scripts/staging/target.mjs` are accepted, and every batch of changes starts by checking the
database's own marker in the same transaction. Staging is marked once, by running this in its SQL
Editor:

```sql
comment on database postgres is 'serious-ish:staging';
```

The local stack is marked by `supabase/seed.sql` on every `pnpm db:reset`. Production is never
marked, so a batch that somehow reached it would stop before changing anything.

## Environment variables

Every value the code reads from outside itself. `.env.example` files list the names with empty
values; real values never enter the repository.

**Public** values are shipped inside the app or the browser and anyone can read them. **Secret**
values must only ever exist in the stores named below.

Owners: **Adi** (Developer A: backend, integrations), **Yashdeep** (Developer B: mobile and
moderation screens), **Parveen** (founder: owns every business account).

### Mobile app (`apps/mobile/.env.example`)

Read only through `apps/mobile/src/config/env.ts`.

| Variable                               | Public / Secret | Owner | Where the real value lives    | What it is                                               |
| -------------------------------------- | --------------- | ----- | ----------------------------- | -------------------------------------------------------- |
| `EXPO_PUBLIC_APP_ENV`                  | Public          | Adi   | Set by each EAS build profile | `development`, `staging` or `production`                 |
| `EXPO_PUBLIC_SUPABASE_URL`             | Public          | Adi   | EAS environment variables     | That environment's Supabase project address              |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public          | Adi   | EAS environment variables     | Supabase publishable key; database rules decide access   |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY`       | Public          | Adi   | EAS environment variables     | RevenueCat public SDK key for the App Store              |
| `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY`   | Public          | Adi   | EAS environment variables     | RevenueCat public SDK key for Google Play                |
| `EXPO_PUBLIC_POSTHOG_KEY`              | Public          | Adi   | EAS environment variables     | PostHog project key (US region)                          |
| `EXPO_PUBLIC_POSTHOG_HOST`             | Public          | Adi   | EAS environment variables     | PostHog US cloud address                                 |
| `EXPO_PUBLIC_SENTRY_DSN`               | Public          | Adi   | EAS environment variables     | Where crash reports are sent (US region)                 |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`     | Public          | Adi   | EAS environment variables     | Google sign-in web client; Supabase checks tokens for it |
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`     | Public          | Adi   | EAS environment variables     | Google sign-in iOS client; also the app's return scheme  |

### Moderation page (`apps/moderation/.env.example`)

The page never holds a Supabase secret key. Staff read through narrow database functions under
their own two-step login.

| Variable                               | Public / Secret | Owner    | Where the real value lives     | What it is                                 |
| -------------------------------------- | --------------- | -------- | ------------------------------ | ------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`             | Public          | Adi      | Vercel environment variables   | Supabase project address                   |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public          | Adi      | Vercel environment variables   | Supabase publishable key                   |
| `NEXT_PUBLIC_SENTRY_DSN`               | Public          | Adi      | Vercel environment variables   | Where error reports are sent               |
| `SESSION_COOKIE_NAME`                  | Public          | Yashdeep | Vercel environment variables   | Staff sign-in cookie name, per environment |
| `SITE_URL`                             | Public          | Yashdeep | Vercel environment variables   | The page's own address, per environment    |
| `SENTRY_AUTH_TOKEN`                    | Secret          | Adi      | Vercel and GitHub secrets only | Uploads readable error traces at build     |

### Edge Functions (`supabase/functions/.env.example`)

All secret. Set per project with `pnpm exec supabase secrets set --remote=<ref>`; they exist only on
Supabase's servers.

| Variable                       | Public / Secret             | Owner   | Used by                                                          | What it is                                        |
| ------------------------------ | --------------------------- | ------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| `SUPABASE_SECRET_KEY`          | Secret                      | Adi     | Functions writing protected tables                               | Supabase secret key; bypasses every rule          |
| `VERIFICATION_VENDOR_API_KEY`  | Secret                      | Adi     | `start-verification`                                             | Age-check vendor key                              |
| `VERIFICATION_WEBHOOK_SECRET`  | Secret                      | Adi     | `verification-webhook`                                           | Proves a result really came from the vendor       |
| `VERIFICATION_TEMPLATE_ID`     | Secret                      | Adi     | `start-verification`                                             | The vendor's selfie-age and ID-fallback flow      |
| `REVENUECAT_WEBHOOK_AUTH`      | Secret                      | Adi     | `revenuecat-webhook`                                             | Long random value RevenueCat sends in a header    |
| `REVENUECAT_SECRET_API_KEY`    | Secret                      | Adi     | `revenuecat-webhook`, `sync-plan`, `reconcile-plans`             | Server key for subscriber lookups                 |
| `STORE_CHECKS_SECRET`          | Secret                      | Adi     | `reconcile-plans`                                                | Proves the caller is the database's plan checker  |
| `AWS_ACCESS_KEY_ID`            | Secret                      | Adi     | `screen-photo`                                                   | Narrow AWS user: Rekognition only                 |
| `AWS_SECRET_ACCESS_KEY`        | Secret                      | Adi     | `screen-photo`                                                   | Its secret                                        |
| `AWS_REGION`                   | Secret store, not sensitive | Adi     | `screen-photo`                                                   | `ca-central-1`                                    |
| `PHOTO_SCREENING_SECRET`       | Secret                      | Adi     | `screen-photo`                                                   | Proves the caller is the database's screening job |
| `PHOTO_SCREENING_LOCAL`        | Local only                  | Adi     | `supabase/functions/.env`                                        | `approve_all` approves without AWS; local only    |
| `RESEND_API_KEY`               | Secret                      | Adi     | `notify-report`, `daily-summary`, `ops-alerts`, `change-contact` | Send-only email key                               |
| `EMAIL_FROM`                   | Secret store, not sensitive | Adi     | `notify-report`, `daily-summary`, `ops-alerts`, `change-contact` | Verified sender address                           |
| `MODERATOR_ALERT_EMAILS`       | Secret                      | Parveen | `notify-report`, `daily-summary`                                 | Reviewer and backup reviewer addresses            |
| `MODERATION_BASE_URL`          | Secret store, not sensitive | Adi     | `notify-report`, `daily-summary`, `ops-alerts`                   | Moderation page address for email links           |
| `OPS_ALERT_EMAILS`             | Secret                      | Parveen | `ops-alerts`                                                     | Owner addresses for break-glass alerts            |
| `OPS_ALERTS_SECRET`            | Secret                      | Adi     | `ops-alerts`                                                     | Proves the caller is the database's alert job     |
| `RETENTION_PURGE_SECRET`       | Secret                      | Adi     | `purge-files`                                                    | Proves the caller is the database's purge job     |
| `EVENT_LINKS_SECRET`           | Secret                      | Adi     | `check-event-links`                                              | Proves the caller is the database's link checker  |
| `SEND_SMS_HOOK_SECRET`         | Secret                      | Adi     | `send-sms`                                                       | Proves the caller is Supabase Auth's SMS hook     |
| `PHONE_CODE_KEY`               | Secret                      | Adi     | `send-sms`, `verify-phone-code`, `change-contact`                | Hashes our codes and seals Supabase's             |
| `PHONE_TEST_NUMBERS`           | Local and staging only      | Adi     | `verify-phone-code`, `change-contact`                            | Supabase test numbers; never set in production    |
| `TWILIO_ACCOUNT_SID`           | Secret                      | Adi     | `send-sms`, `change-contact`                                     | Twilio account that texts sign-in codes           |
| `TWILIO_AUTH_TOKEN`            | Secret                      | Adi     | `send-sms`, `change-contact`                                     | Twilio API token                                  |
| `TWILIO_MESSAGING_SERVICE_SID` | Secret                      | Adi     | `send-sms`, `change-contact`                                     | Twilio Messaging Service that picks the sender    |
| `EXPO_ACCESS_TOKEN`            | Secret                      | Adi     | `send-push`                                                      | Needed if Expo push security is on                |
| `EVIDENCE_KEY_REF`             | Secret                      | Adi     | Report and case-view paths                                       | Reference to the evidence protection key (TRD-03) |
| `AGE_PASS_THRESHOLD`           | Secret store, not sensitive | Adi     | `verification-webhook`                                           | Default 21; live value in `app_config`            |
| `AGE_REVIEW_FLOOR`             | Secret store, not sensitive | Adi     | `verification-webhook`                                           | Default 18; live value in `app_config`            |

### Supabase dashboard settings (not variables)

Entered in each Supabase project's dashboard, never in the repository: the phone sign-in
settings and both Auth hooks (see "Phone sign-in"); Resend SMTP details (Auth email); Google
and Apple sign-in client IDs and the Apple key; and the `pg_cron` scheduling key, kept in Vault.

### CI and build (GitHub and Expo)

| Variable                                                          | Public / Secret | Owner   | Where it lives                                      | What it is                                    |
| ----------------------------------------------------------------- | --------------- | ------- | --------------------------------------------------- | --------------------------------------------- |
| `EXPO_TOKEN`                                                      | Secret          | Adi     | GitHub Actions secrets                              | Lets CI start EAS builds and updates          |
| `SUPABASE_ACCESS_TOKEN`                                           | Secret          | Adi     | GitHub Actions environment secrets, per environment | Lets CI apply migrations and deploy functions |
| `SUPABASE_DB_PASSWORD`                                            | Secret          | Adi     | GitHub Actions environment secrets, per environment | Database password for migrations              |
| `SUPABASE_PROJECT_REF_STAGING`, `SUPABASE_PROJECT_REF_PRODUCTION` | Public          | Adi     | GitHub Actions variables                            | Which Supabase project to deploy to           |
| `SENTRY_AUTH_TOKEN`                                               | Secret          | Adi     | EAS secrets and GitHub secrets                      | Uploads readable crash traces                 |
| Apple and Google signing and upload credentials                   | Secret          | Parveen | EAS credentials store                               | Store signing keys                            |

Production secrets in GitHub sit in the `production` environment, which only `main` can deploy
from, so a pull request from a branch cannot read them.
