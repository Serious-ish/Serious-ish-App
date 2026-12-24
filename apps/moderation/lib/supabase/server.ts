import 'server-only';

import type { Database } from '@serious-ish/shared';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { connection } from 'next/server';

import { sessionCookieName, supabaseKey, supabaseUrl } from '../env';
import { cookieOptions } from './cookies';

// The reviewer's own session and the public key; there is no other key here (TRD 7.5).
export async function staffClient() {
  // Only ever for a real visit: Next.js may render pages ahead of one, and opening a case is logged.
  await connection();
  const jar = await cookies();
  return createServerClient<Database>(supabaseUrl(), supabaseKey(), {
    cookieOptions: { name: sessionCookieName(), ...cookieOptions() },
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (all) => {
        try {
          for (const { name, value, options } of all) jar.set(name, value, options);
        } catch {
          // A page cannot set cookies while it renders; proxy.ts has already refreshed them.
        }
      },
    },
  });
}
