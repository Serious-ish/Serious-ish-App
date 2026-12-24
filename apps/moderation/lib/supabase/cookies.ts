// Signing in and reading cases happen on the server only, so no script in the browser can read
// the session.
export const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
});
