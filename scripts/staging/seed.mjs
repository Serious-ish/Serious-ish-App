// Fills staging with the sample closed beta (RL-001): 50 members on every plan with photos,
// matches at each plan's deadline, unlocked and expired chats, and moderation cases.
//
//   pnpm staging:seed --project <staging ref>    staging (refuses production)
//   pnpm staging:seed --local                    the local stack, to try it out
//
// Running it again replaces the earlier sample: the 50 accounts keep their sign-in, everything
// else about them is rebuilt, so deadlines start fresh. Nothing outside the sample is touched,
// apart from reports a sample member filed or received.

import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import {
  MATCHES,
  PENDING_SWIPES,
  REPORTS,
  SIGN_IN_COUNT,
  SLA_HOURS,
  TEST_CODE,
  seedMembers,
  windowFor,
} from './fixtures.mjs';
import { HEIGHT, WIDTH, placeholderPhoto } from './placeholder-photo.mjs';
import { checkMarker, chooseTarget, connect, inBatches, literal } from './target.mjs';

const PHOTOS_PER_MEMBER = 2;
// Marks the accounts the seed made, so it never takes over anyone else's.
export const SAMPLE_TAG = 'rl-001';

// The same ID for the same member and slot on every run, so a re-run overwrites its own files.
export function stableId(...parts) {
  const hex = createHash('sha1')
    .update(['rl-001', ...parts].join(':'))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Everything the SQL needs, with real IDs and times worked out from `now`.
export function buildSample(ids, now = Date.now()) {
  const at = (hoursAgo) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const members = seedMembers().map((m) => {
    const id = ids[m.n];
    const born = new Date(now);
    born.setUTCFullYear(born.getUTCFullYear() - m.age);
    born.setUTCDate(born.getUTCDate() - m.birthday_offset_days);
    return {
      ...m,
      id,
      date_of_birth: born.toISOString().slice(0, 10),
      // Joined the beta over the last three weeks.
      created_at: at(24 * 21 - m.n * 9),
      plan_tier: m.plan === 'lapsed' ? 'spark' : m.tier,
      photos: Array.from({ length: PHOTOS_PER_MEMBER }, (_, slot) => {
        const photoId = stableId(id, slot + 1);
        return { id: photoId, position: slot + 1, path: `${id}/${photoId}.jpg` };
      }),
    };
  });
  const byN = (n) => members[n];

  const matches = MATCHES.map((match) => {
    const [low, high] = [byN(match.a), byN(match.b)].sort((x, y) => (x.id < y.id ? -1 : 1));
    const windowHours = windowFor(byN(match.a).tier, byN(match.b).tier);
    const expiresHoursAgo = match.hoursAgo - windowHours;
    const firstFrom = (member) => match.messages.find(([sender]) => sender === member.n);
    const lowFirst = firstFrom(low);
    const highFirst = firstFrom(high);
    const opened = lowFirst && highFirst ? Math.max(lowFirst[1], highFirst[1]) : null;
    const status = opened !== null ? 'chat_open' : expiresHoursAgo > 0 ? 'expired' : 'active';
    return {
      id: randomUUID(),
      key: `${match.a}-${match.b}`,
      low: low.id,
      high: high.id,
      window_hours: windowHours,
      created_at: at(match.hoursAgo),
      expires_at: at(expiresHoursAgo),
      status,
      superlike_by: match.superlikeBy === undefined ? null : byN(match.superlikeBy).id,
      low_first_message_at: lowFirst ? at(match.hoursAgo - lowFirst[1]) : null,
      high_first_message_at: highFirst ? at(match.hoursAgo - highFirst[1]) : null,
      chat_opened_at: opened === null ? null : at(match.hoursAgo - opened),
      messages: match.messages.map(([sender, after, body]) => ({
        id: randomUUID(),
        sender: byN(sender).id,
        sender_n: sender,
        body,
        created_at: at(match.hoursAgo - after),
      })),
    };
  });

  const swipes = [
    ...MATCHES.flatMap((match) => [
      {
        swiper: byN(match.a).id,
        target: byN(match.b).id,
        action: match.superlikeBy === match.a ? 'superlike' : 'like',
        created_at: at(match.hoursAgo + 3),
      },
      {
        swiper: byN(match.b).id,
        target: byN(match.a).id,
        action: match.superlikeBy === match.b ? 'superlike' : 'like',
        created_at: at(match.hoursAgo),
      },
    ]),
    ...PENDING_SWIPES.map((swipe, i) => ({
      swiper: byN(swipe.from).id,
      target: byN(swipe.to).id,
      action: swipe.action,
      created_at: at(1 + i * 2),
    })),
  ];

  const reports = REPORTS.map((report) => {
    let messageId = null;
    if (report.message) {
      const match = matches.find((m) => m.key === report.message.join('-'));
      messageId = match.messages.find((m) => m.sender_n === report.reported).id;
    }
    return {
      id: randomUUID(),
      reporter: byN(report.reporter).id,
      reported: byN(report.reported).id,
      message: messageId,
      reason: report.reason,
      urgency: report.urgency,
      status: report.status,
      created_at: at(report.hoursAgo),
      sla_due_at: at(report.hoursAgo - SLA_HOURS[report.urgency]),
      resolved_at: report.resolvedHoursAgo === undefined ? null : at(report.resolvedHoursAgo),
      hold: Boolean(report.hold),
    };
  });

  return { members, matches, swipes, reports };
}

const json = (value) => `$seed$${JSON.stringify(value)}$seed$::jsonb`;

// One transaction: clear the earlier sample, then build it again and take it live through the same
// checks as a real sign-up (adult, complete profile, confirmed phone and email).
export function seedSql({ members, matches, swipes, reports }) {
  return `
create temp table seed_member on commit drop as
select * from jsonb_to_recordset(${json(members)}) as x(
  id uuid, n int, first_name text, last_name text, date_of_birth date, gender text, seeking text[],
  tier public.plan_tier, plan_tier public.plan_tier, plan text, area text, lat float8, lng float8,
  intent text, job text, bio text, height_cm smallint, created_at timestamptz, photos jsonb);

-- The earlier sample. Rows that would block deleting a member go first; the rest cascade.
delete from public.appeals where member_id in (select id from seed_member);
delete from public.member_holds where member_id in (select id from seed_member);
delete from public.reports
 where reporter_id in (select id from seed_member) or reported_member_id in (select id from seed_member);
delete from public.support_requests where member_id in (select id from seed_member);
delete from public.data_exports where member_id in (select id from seed_member);
delete from public.deletion_requests where member_id in (select id from seed_member);
delete from public.consents where member_id in (select id from seed_member);
delete from public.verifications where member_id in (select id from seed_member);
delete from public.entitlements where member_id in (select id from seed_member);
delete from public.subscriptions where member_id in (select id from seed_member);
delete from public.members where id in (select id from seed_member);

insert into public.members (id, age_check_status, last_active_at, created_at)
select id, 'passed', now() - make_interval(mins => n * 17), created_at from seed_member;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select id, first_name, last_name, date_of_birth from seed_member;
insert into public.verifications (member_id, kind, vendor, status, estimated_age, decided_at)
select id, 'selfie_age', 'seed', 'passed', extract(year from age(date_of_birth)) + 2, created_at
from seed_member;
insert into public.consents (member_id, kind, document_version, accepted_at)
select id, kind, 'seed', created_at
from seed_member, unnest(array['terms', 'privacy']::public.consent_kind[]) kind;
insert into public.profiles (member_id, display_name, gender, area_label, relationship_intent,
  job_title, bio, height_cm, onboarding_step)
select id, first_name, gender, area, intent, job, bio, height_cm, 11 from seed_member;
insert into public.discovery_preferences (member_id, seeking_genders, age_min, age_max, max_distance_km)
select id, seeking, 18, 99, 50 from seed_member;
insert into public.member_locations (member_id, approx_point, source, accuracy_km)
select id, extensions.st_setsrid(extensions.st_makepoint(lng, lat), 4326)::extensions.geography,
  'selected_area', 1
from seed_member;
insert into public.member_interests (member_id, interest_id)
select m.id, i.id from seed_member m
cross join lateral (select id from public.interests where is_active
                     order by md5(m.id::text || id::text) limit 4) i;
insert into public.photos (id, member_id, storage_path, position, moderation_status,
  screening_provider, width_px, height_px)
select (p ->> 'id')::uuid, m.id, p ->> 'path', (p ->> 'position')::smallint, 'approved', 'seed',
  ${WIDTH}, ${HEIGHT}
from seed_member m, jsonb_array_elements(m.photos) p;

update public.members set status = 'active', went_live_at = s.created_at + interval '20 minutes'
from seed_member s where members.id = s.id;

-- Plans. Store sandbox stand-ins: an active plan, one in the store's grace period, one that ended.
insert into public.subscriptions (member_id, product_id, tier, term, store, original_transaction_id,
  status, period_start, current_period_end, will_renew)
select id, 'seed.' || plan_tier || '.month', plan_tier, 'month',
  (case when n % 2 = 0 then 'apple' else 'google' end)::public.store_kind, 'seed-rl001-' || id,
  (case plan when 'active' then 'active' when 'grace' then 'grace' else 'expired' end)::public.subscription_status,
  case plan when 'active' then now() - interval '10 days' when 'grace' then now() - interval '32 days'
            else now() - interval '60 days' end,
  case plan when 'active' then now() + interval '20 days' when 'grace' then now() - interval '2 days'
            else now() - interval '30 days' end,
  plan <> 'lapsed'
from seed_member where plan is not null;
insert into public.entitlements (member_id, tier, status, valid_until, source_subscription_id, last_synced_at)
select m.id, m.plan_tier,
  case m.plan when 'active' then 'active' when 'grace' then 'grace' else 'inactive' end,
  case m.plan when 'active' then now() + interval '20 days' when 'grace' then now() + interval '4 days'
              else now() - interval '30 days' end,
  s.id, now()
from seed_member m join public.subscriptions s on s.member_id = m.id;

insert into public.swipes (swiper_id, target_id, action, client_request_id, created_at)
select swiper, target, action, gen_random_uuid(), created_at
from jsonb_to_recordset(${json(swipes)}) as x(swiper uuid, target uuid, action public.swipe_action, created_at timestamptz);

create temp table seed_match on commit drop as
select * from jsonb_to_recordset(${json(matches)}) as x(
  id uuid, low uuid, high uuid, window_hours smallint, created_at timestamptz, expires_at timestamptz,
  status public.match_status, superlike_by uuid, low_first_message_at timestamptz,
  high_first_message_at timestamptz, chat_opened_at timestamptz, messages jsonb);
insert into public.matches (id, member_low_id, member_high_id, window_hours, expires_at,
  low_first_message_at, high_first_message_at, chat_opened_at, status, superlike_by, created_at)
select id, low, high, window_hours, expires_at, low_first_message_at, high_first_message_at,
  chat_opened_at, status, superlike_by, created_at
from seed_match;
-- Sample chats are history: some are in matches that have since expired, and each message keeps its
-- sample time. The match already carries its first-message times, so the window checks (FT-036) are
-- off for this insert only, inside this transaction.
alter table public.messages disable trigger messages_window;
alter table public.messages disable trigger messages_record_first;
insert into public.messages (id, match_id, sender_id, body, client_request_id, created_at)
select (msg ->> 'id')::uuid, m.id, (msg ->> 'sender')::uuid, msg ->> 'body', gen_random_uuid(),
  (msg ->> 'created_at')::timestamptz
from seed_match m, jsonb_array_elements(m.messages) msg;
alter table public.messages enable trigger messages_window;
alter table public.messages enable trigger messages_record_first;

create temp table seed_report on commit drop as
select * from jsonb_to_recordset(${json(reports)}) as x(
  id uuid, reporter uuid, reported uuid, message uuid, reason public.report_reason, urgency text,
  status public.report_status, created_at timestamptz, sla_due_at timestamptz,
  resolved_at timestamptz, hold boolean);
insert into public.reports (id, reporter_id, reported_member_id, reported_message_id, reason, urgency,
  status, sla_due_at, resolved_at, created_at)
select id, reporter, reported, message, reason, urgency, status, sla_due_at, resolved_at, created_at
from seed_report;
-- Urgent safety reports hold the reported member while the case is open.
insert into public.member_holds (member_id, report_id, reason, status, started_at)
select reported, id, reason::text, 'active', created_at from seed_report where hold;
update public.members set status = 'held' where id in (select reported from seed_report where hold);
`;
}

// Adds the sign-in accounts to staging's test phone numbers, keeping any that are there already.
export function mergeTestNumbers(current, phones, code = TEST_CODE) {
  const entries = new Map(
    String(current ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => entry.split('=').map((part) => part.trim())),
  );
  for (const phone of phones) entries.set(phone, code);
  return [...entries].map(([phone, value]) => `${phone}=${value}`).join(',');
}

async function main() {
  const started = Date.now();
  const target = chooseTarget(process.argv.slice(2));
  const connection = await connect(target);
  try {
    await checkMarker(connection);
    console.log(`Seeding the sample closed beta into ${target.name}.`);
    const people = seedMembers();

    // 1. Accounts: create the missing ones, keep the ones an earlier run made, and make sure phone
    //    and email are confirmed so the members can go live. An account on one of these numbers
    //    that the seed did not make belongs to someone else's test, so the seed stops untouched.
    const phones = people.map((m) => m.phone);
    const existing = await connection.read(
      `select id, phone, raw_user_meta_data ->> 'sample' as sample from auth.users
        where phone in (${phones.map(literal).join(', ')})`,
    );
    const foreign = existing.filter((row) => row.sample !== SAMPLE_TAG);
    if (foreign.length > 0) {
      throw new Error(
        'Stopping before any change: these numbers already have accounts the seed did not ' +
          `create: ${foreign.map((row) => `+${row.phone}`).join(', ')}.`,
      );
    }
    const idByPhone = new Map(existing.map((row) => [row.phone, row.id]));
    await inBatches(people, 10, async (m) => {
      const attributes = { email: m.email, email_confirm: true, phone_confirm: true };
      const known = idByPhone.get(m.phone);
      const { data, error } = known
        ? await connection.api.auth.admin.updateUserById(known, attributes)
        : await connection.api.auth.admin.createUser({
            ...attributes,
            phone: m.phone,
            user_metadata: { sample: SAMPLE_TAG },
          });
      if (error) throw new Error(`Account for ${m.phone}: ${error.message}`);
      idByPhone.set(m.phone, data.user.id);
    });
    const ids = people.map((m) => idByPhone.get(m.phone));
    console.log(`  accounts: ${existing.length} kept, ${people.length - existing.length} created`);

    // 2. Photos: placeholder cards straight into the shown-photos bucket, as approved photos.
    const sample = buildSample(ids);
    const files = sample.members.flatMap((m) =>
      m.photos.map((photo) => ({ ...photo, letter: m.first_name[0], n: m.n })),
    );
    await inBatches(files, 10, async (file) => {
      const { error } = await connection.api.storage
        .from('photos')
        .upload(file.path, placeholderPhoto(file.letter, file.n, file.position), {
          contentType: 'image/jpeg',
          upsert: true,
        });
      if (error) throw new Error(`Photo ${file.path}: ${error.message}`);
    });
    console.log(`  photos: ${files.length} uploaded`);

    // 3. Everything else, in one transaction behind the test-database guard.
    await connection.write(seedSql(sample));
    const holds = sample.reports.filter((r) => r.hold).length;
    console.log(
      `  data: ${sample.members.length} members, ${sample.matches.length} matches, ` +
        `${sample.reports.length} cases (${holds} with a hold)`,
    );

    // 4. Sign-in: staging needs its test numbers set; the local stack reads supabase/config.toml.
    const signIn = people.filter((m) => m.signIn);
    if (connection.testNumbers) {
      const { numbers, validUntil } = await connection.testNumbers.read();
      const merged = mergeTestNumbers(
        numbers,
        signIn.map((m) => m.phone),
      );
      // Keep the date already set; with none, or one already passed, the numbers work for 30 days.
      const until =
        validUntil && Date.parse(validUntil) > Date.now()
          ? validUntil
          : new Date(Date.now() + 30 * 86_400_000).toISOString();
      if (merged !== numbers || until !== validUntil) {
        await connection.testNumbers.write(merged, until);
      }
      console.log(`  test numbers work until ${until.slice(0, 10)}`);
    }
    console.log(`  sign in with code ${TEST_CODE} as:`);
    for (const m of sample.members.slice(0, SIGN_IN_COUNT)) {
      console.log(`    +${m.phone}  ${m.first_name} ${m.last_name}, ${m.gender}, ${m.tier}`);
    }
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  } finally {
    await connection.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
