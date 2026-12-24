// The only file that reads environment values.
function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set; see apps/moderation/.env.example`);
  return value;
}

// NEXT_PUBLIC_ names are written out in full because Next.js replaces them at build time.
export const supabaseUrl = () =>
  required('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL);
export const supabaseKey = () =>
  required(
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
export const sessionCookieName = () => process.env.SESSION_COOKIE_NAME || 'serious-ish-staff';
