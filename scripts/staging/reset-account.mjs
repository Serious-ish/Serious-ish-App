// Puts a test account back to the start of sign-up (RL-001), so the same phone number can walk
// through sign-up again.
//
//   pnpm staging:reset-account --project <staging ref> --phone 16475550150
//   pnpm staging:reset-account --local --phone 14165550101
//
// Kept: the account and its phone sign-in. Wiped: name, email, date of birth, age check, profile,
// photos, swipes, matches and chats, plan, usage, reports and holds. Only numbers from the
// 555-01xx block kept for fiction can be reset, so a real person's account never can.
// On the phone, delete and reinstall the app too: it keeps a few sign-up answers of its own.

import { pathToFileURL } from 'node:url';

import { checkMarker, chooseTarget, connect, literal } from './target.mjs';

// 555-0100 to 555-0199 in any North American area code, as Supabase stores it (no plus sign).
export const isFictionalNumber = (phone) => /^1\d{3}55501\d{2}$/.test(phone);

export function normalizePhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 10 ? `1${digits}` : digits;
}

// One transaction: remove the member and everything that hangs off them, drop the email sign-in,
// then add the member back as a fresh sign-up.
export function resetSql(userId) {
  const id = literal(userId);
  return `
delete from public.appeals where member_id = ${id};
delete from public.member_holds where member_id = ${id};
delete from public.reports where reporter_id = ${id} or reported_member_id = ${id};
delete from public.support_requests where member_id = ${id};
delete from public.data_exports where member_id = ${id};
delete from public.deletion_requests where member_id = ${id};
delete from public.consents where member_id = ${id};
delete from public.verifications where member_id = ${id};
delete from public.entitlements where member_id = ${id};
delete from public.subscriptions where member_id = ${id};
delete from public.members where id = ${id};
-- Email is a sign-up step (FT-016), so it goes too; the phone sign-in stays.
delete from auth.identities where user_id = ${id} and provider = 'email';
update auth.users set email = null, email_confirmed_at = null, email_change = '',
  email_change_token_new = '', email_change_confirm_status = 0
 where id = ${id};
insert into public.members (id) values (${id});
`;
}

async function removeFiles(api, bucket, folder) {
  const { data, error } = await api.storage.from(bucket).list(folder, { limit: 100 });
  if (error) throw new Error(`Listing ${bucket}/${folder}: ${error.message}`);
  if (data.length === 0) return 0;
  const { error: removeError } = await api.storage
    .from(bucket)
    .remove(data.map((file) => `${folder}/${file.name}`));
  if (removeError) throw new Error(`Removing ${bucket}/${folder}: ${removeError.message}`);
  return data.length;
}

async function main() {
  const argv = process.argv.slice(2);
  const target = chooseTarget(argv);
  const at = argv.indexOf('--phone');
  const phone = normalizePhone(at === -1 ? '' : argv[at + 1]);
  if (!isFictionalNumber(phone)) {
    throw new Error('Give --phone a test number from the 555-01xx block, for example 16475550150.');
  }
  const connection = await connect(target);
  try {
    await checkMarker(connection);
    const [user] = await connection.read(
      `select id from auth.users where phone = ${literal(phone)}`,
    );
    if (!user) throw new Error(`No account in ${target.name} uses +${phone}.`);
    await connection.write(resetSql(user.id));
    let removed = 0;
    for (const bucket of ['photos', 'photos-intake']) {
      removed += await removeFiles(connection.api, bucket, user.id);
    }
    console.log(`Reset +${phone} in ${target.name}: back to the start of sign-up.`);
    console.log(`  photo files removed: ${removed}`);
    console.log('  On the phone, delete and reinstall the app before signing in again.');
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
