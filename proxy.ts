import { NextResponse, type NextRequest } from 'next/server';
import { verifyToken, SESSION_COOKIE } from './lib/auth';
import { canOperate, isOperatorApi, isOperatorPage } from './lib/roles';

/**
 * Site-wide auth gate.
 *   - Allows /login and login / logout endpoints through unauthenticated.
 *   - Allows static assets through (handled by `matcher` below).
 *   - For unauthenticated /api/* calls → 401 JSON.
 *   - For unauthenticated page navigations → redirect to /login with ?from=.
 *
 * Verifies signed sessions. Non-admin roles (cs) cannot open admin pages or admin APIs, and may
 * only call the write APIs listed in lib/roles OPERATOR_APIS (on-site actions). Endpoints also
 * enforce permissions independently before changing data.
 */
const ADMIN_PAGES = ['/config', '/settings', '/users', '/audit'];
const ADMIN_APIS  = ['/api/users', '/api/customers', '/api/audit', '/api/health'];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Public routes — never gated.
  if (
    pathname === '/login' ||
    pathname === '/api/auth/login' || pathname === '/api/auth/logout'
  ) {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifyToken(token);
  if (session) {
    if (session.role !== 'admin') {
      // Admin-only pages (each API also checks the role itself).
      if (ADMIN_PAGES.some(path => pathname === path || pathname.startsWith(path + '/'))
          && !(canOperate(session.role) && isOperatorPage(pathname))) {   // cs: /config (ZeroTier + CBID only)
        return NextResponse.redirect(new URL('/', req.url));
      }
      if (ADMIN_APIS.some(path => pathname === path || pathname.startsWith(path + '/'))) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
          && !(canOperate(session.role) && isOperatorApi(pathname, req.method))) {
        return NextResponse.json({ error: 'Admins only' }, { status: 403 });
      }
    }
    return NextResponse.next();
  }

  // Unauthenticated — branch on API vs page.
  if (pathname.startsWith('/api/')) {
    return new NextResponse(
      JSON.stringify({ error: 'Unauthorized' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const url = req.nextUrl.clone();
  url.pathname = '/login';
  if (pathname !== '/') url.searchParams.set('from', pathname);
  else url.searchParams.delete('from');
  return NextResponse.redirect(url);
}

// Skip static assets — matcher uses negative-lookahead on Next internals
// and a short allow-list of asset filenames in /public.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|icon\\.png|flexxfast-logo\\.png|.*\\.svg$).*)',
  ],
};
