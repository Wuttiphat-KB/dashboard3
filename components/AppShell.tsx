'use client';

import { useState, useEffect, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import Sidebar from './Sidebar';
import { useWebSocket, WsMessage } from '@/lib/hooks/useWebSocket';
import { invalidateFleet, invalidateDashboard, invalidateCharging, pushLivePlc } from '@/lib/hooks/dataCache';

const SIDEBAR_W     = 220;
const SIDEBAR_W_COL = 52;
const MOBILE_BREAKPOINT = 768;

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAuthRoute = pathname === '/login';

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed,   setCollapsed]   = useState(false);
  const [theme,       setTheme]       = useState<'dark' | 'light'>('dark');
  const [isMobile,    setIsMobile]    = useState(false);

  // Track mobile breakpoint
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth <= MOBILE_BREAKPOINT);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  // Load saved theme on mount
  useEffect(() => {
    const saved = localStorage.getItem('ev-theme') as 'dark' | 'light' | null;
    const initial = saved ?? 'dark';
    setTheme(initial);
    document.documentElement.setAttribute('data-theme', initial);
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('ev-theme', next);
  };

  // WebSocket bridge — invalidate caches when realtime events arrive
  const onWsMessage = useCallback((msg: WsMessage) => {
    // Data-affecting events trigger cache refresh (throttled inside dataCache)
    const dataTypes = ['heartbeat', 'meter', 'powerModule', 'plc', 'temperature', 'fanRpm', 'scriptHb', 'alert'];
    if (dataTypes.includes(msg.type)) {
      invalidateFleet();
      if (msg.stationId) invalidateDashboard(msg.stationId);
    }
    // Station page open on this station: show the new PLC values at once.
    if (msg.type === 'plc' && msg.stationId) pushLivePlc(msg.stationId, msg.data);
    // Charging page (no-op unless it's open): new PLC values or a station going offline.
    if (msg.type === 'plc' || msg.type === 'heartbeat') invalidateCharging();
  }, []);
  useWebSocket(onWsMessage);

  // On mobile, sidebar is overlay → main content has no left margin
  const sideW = isMobile ? 0 : (collapsed ? SIDEBAR_W_COL : SIDEBAR_W);

  // /login renders standalone — no sidebar / topbar.
  // Hooks above this line still run so the order is stable across navigations.
  if (isAuthRoute) {
    return <>{children}</>;
  }

  return (
    <div className="app-layout">
      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(c => !c)}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <div className="main-content" style={{ marginLeft: sideW }}>
        {/* Mobile topbar */}
        <div className="topbar">
          <button
            onClick={() => setSidebarOpen(o => !o)}
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-primary)', fontSize: 20, padding: 4,
              display: 'flex', alignItems: 'center',
            }}
            aria-label="Toggle menu"
          >
            ☰
          </button>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>EV Monitor</span>
        </div>

        <div className="page-container">
          {children}
        </div>
      </div>
    </div>
  );
}
