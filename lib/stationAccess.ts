import type { VerifiedSession } from './auth';
import { isAccountRole } from './roles';

export interface CustomerStation {
  customer?: { name?: string };
}

/**
 * admin and cs see every station. The per-customer limit (station.customer.name)
 * went away with the 'customer' role on 2026-12-17; station.customer is still
 * station data (Station Config), it just no longer decides who can see it.
 */
export function canViewStation(session: Pick<VerifiedSession, 'role'>, station: CustomerStation | null | undefined): boolean {
  return isAccountRole(session.role) && !!station;
}
