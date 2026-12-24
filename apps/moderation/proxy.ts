import { createServerClient } from '@supabase/ssr';
import { NextResponse, userAgent, type NextRequest } from 'next/server';

import { accessOf, IDLE_MINUTES, safeNext, SEEN_COOKIE } from '@/lib/access/session';
import { sessionCookieName, supabaseKey, supabaseUrl } from '@/lib/env';
import { cookieOptions } from '@/lib/supabase/cookies';

// Runs before every page: without both sign-in steps, only /login loads (P04, P05).
export async function proxy(request: NextRequest) {
  // The layout only hides pages that are too narrow. A phone never fits one, so it must not load a
  // case either: that would log a view nobody had and send the evidence to the phone.
  if (userAgent(request).device.type === 'mobile')
    return NextResponse.rewrite(new URL('/phone', request.url));

  let response = NextResponse.next({ request });
  const supabase = createServerClient(supabaseUrl(), supabaseKey(), {
    cookieOptions: { name: sessionCookieName(), ...cookieOptions() },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (all) => {
        for (const { name, value } of all) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of all) response.cookies.set(name, value, options);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const access = accessOf(data?.claims, request.cookies.has(SEEN_COOKIE));
  if (access === 'ended') await supabase.auth.signOut({ scope: 'local' });

  const { pathname } = request.nextUrl;
  if (pathname !== '/login' && access !== 'open') {
    const login = request.nextUrl.clone();
    login.pathname = '/login';
    login.search = '';
    const next = safeNext(pathname);
    if (next !== '/queue') login.searchParams.set('next', next);
    if (access === 'ended') login.searchParams.set('ended', '1');
    const redirect = NextResponse.redirect(login, 303);
    // Carry over the cookies just refreshed or cleared.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  if (access === 'open') {
    response.cookies.set(SEEN_COOKIE, '1', { ...cookieOptions(), maxAge: IDLE_MINUTES * 60 });
  }
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
