import { redirect } from 'next/navigation';

/**
 * The Charging page was merged into Overview → Power Module (2026-12-14): every
 * head on the Power Module cards shows its charge state (and kW · SOC while
 * charging). Old links and bookmarks to /charging land there.
 * The data behind it (/api/charging, lib/charging.ts, useCharging) is still used
 * by the Overview KPIs, the fault API and the Vector cards.
 */
export default function ChargingPage() {
  redirect('/overview/powermodule');
}
