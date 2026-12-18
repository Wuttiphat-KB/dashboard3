'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { canOperate, isAccountRole, type AccountRole } from '@/lib/roles';

export type SessionRole = AccountRole;   // 'admin' | 'cs' — see lib/roles.ts

interface SessionAccess {
  username: string | null;
  role: SessionRole | null;
  /** true for admin — kept as `canEdit` because many pages already use it (Config, Settings, Users, Audit) */
  canEdit: boolean;
  isAdmin: boolean;
  /** admin + cs: on-site action buttons (ack alerts / meter findings, ZeroTier join, Vector relay reset) */
  canOperate: boolean;
  loading: boolean;
}

const EMPTY: SessionAccess = { username: null, role: null, canEdit: false, isAdmin: false, canOperate: false, loading: true };
const SessionContext = createContext<SessionAccess>(EMPTY);

export function useSessionAccess() {
  return useContext(SessionContext);
}

export default function SessionProvider({ children }: { children: React.ReactNode }) {
  const [access, setAccess] = useState<SessionAccess>(EMPTY);
  useEffect(() => {
    let active = true;
    let kicked = false;
    const check = (initial: boolean) => {
      fetch('/api/auth/session', { cache: 'no-store' })
        .then(async res => {
          // Session no longer valid (user deleted / disabled / role changed / built-in admin retired) → back to login.
          if (res.status === 401 && !initial && !kicked && !window.location.pathname.startsWith('/login')) {
            kicked = true;
            await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
            window.location.href = '/login';
            return undefined;
          }
          return res.ok ? res.json() : null;
        })
        .then(session => {
          if (!active || session === undefined) return;
          const role = isAccountRole(session?.role) ? session.role : null;
          const isAdmin = role === 'admin';
          setAccess({
            username: session?.username ?? null,
            role,
            canEdit: isAdmin, isAdmin, canOperate: canOperate(role), loading: false,
          });
        })
        .catch(() => {
          if (active && initial) setAccess({ ...EMPTY, loading: false });
        });
    };
    check(false);
    const timer = setInterval(() => check(false), 30_000);
    const onFocus = () => check(false);
    window.addEventListener('focus', onFocus);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, []);
  return <SessionContext.Provider value={access}>{children}</SessionContext.Provider>;
}
