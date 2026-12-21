/**
 * Dashboard account roles — shared by the server, the Edge proxy and browser code
 * (no Node or env imports here).
 *
 * admin — everything: all stations, Station Config, Settings, Users & Roles, Audit Log.
 * cs    — Customer Service: sees every station and tab, and may press the on-site
 *         action buttons (acknowledge alerts / meter anomalies, ZeroTier connect,
 *         Vector relay reset). In Station Config cs may change only the ZeroTier field,
 *         the ChargeBox ID and the Display Name (/api/stations/network). No Settings, Users & Roles or Audit Log.
 *
 * The old 'customer' role (read-only, limited to station.customer.name) was removed
 * on 2026-12-17; tokens and user records that still say 'customer' are rejected.
 */
export type AccountRole = 'admin' | 'cs';
export const ACCOUNT_ROLES: AccountRole[] = ['admin', 'cs'];

export const ROLE_LABEL: Record<AccountRole, string> = { admin: 'Admin', cs: 'CS' };
export const ROLE_TITLE: Record<AccountRole, string> = { admin: 'Administrator', cs: 'Customer Service' };

export function isAccountRole(value: unknown): value is AccountRole {
  return ACCOUNT_ROLES.includes(value as AccountRole);
}

/** May press the on-site action buttons (admin and cs). */
export function canOperate(role: unknown): boolean {
  return role === 'admin' || role === 'cs';
}

/**
 * Write APIs a cs account may call. The proxy lets exactly these through for cs;
 * each route also checks requireOperator itself. Everything else that writes is admin only.
 */
export const OPERATOR_APIS: { path: string; methods: string[] }[] = [
  { path: '/api/alerts',            methods: ['PATCH'] },  // acknowledge alerts
  { path: '/api/meter-anomalies',   methods: ['POST'] },   // acknowledge a meter finding
  { path: '/api/zerotier',          methods: ['POST'] },   // join the station's ZeroTier network
  { path: '/api/vsecc-relay-reset', methods: ['POST'] },   // Vector: Reset relay (EdgeBox)
  { path: '/api/stations/network',  methods: ['POST'] },   // Station Config: ZeroTier, ChargeBox ID, Display Name only
];

/** Admin pages a cs account may open too (the page itself limits what cs can change). */
export const OPERATOR_PAGES = ['/config'];

export function isOperatorPage(pathname: string): boolean {
  return OPERATOR_PAGES.some(p => pathname === p || pathname.startsWith(p + '/'));
}

export function isOperatorApi(pathname: string, method: string): boolean {
  return OPERATOR_APIS.some(api => api.path === pathname && api.methods.includes(method.toUpperCase()));
}
