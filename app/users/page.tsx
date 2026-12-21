'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSessionAccess } from '@/components/SessionProvider';
import { ROLE_LABEL, type AccountRole } from '@/lib/roles';

type Role = AccountRole;   // 'admin' | 'cs'

interface User {
  username: string;
  role: Role;
  displayName?: string;
  disabled?: boolean;
  createdAt?: string;
  createdBy?: string;
  lastLoginAt?: string;
}

interface Customer { name: string; stationCount: number; registered?: boolean; createdAt?: string; createdBy?: string }

interface FormState {
  mode: 'create' | 'edit';
  username: string;
  displayName: string;
  role: Role;
  password: string;
  disabled: boolean;
}

const EMPTY_FORM: FormState = { mode: 'create', username: '', displayName: '', role: 'cs', password: '', disabled: false };

// Keep in step with lib/roles.ts (OPERATOR_APIS) and proxy.ts.
const PERMISSIONS: { label: string; admin: boolean; cs: boolean }[] = [
  { label: 'View every station, alerts, maps, overview pages',            admin: true, cs: true },
  { label: 'Energy Usage / Peak Hours + Export CSV',                      admin: true, cs: true },
  { label: 'Manager Log / OCPP Log (view, download pcap)',                admin: true, cs: true },
  { label: 'Acknowledge alerts and meter findings',                       admin: true, cs: true },
  { label: 'ZeroTier join, Vector Reset relay',                           admin: true, cs: true },
  { label: 'Station Config: Display Name, ZeroTier, ChargeBox ID',        admin: true, cs: true },
  { label: 'Station Config: everything else (add, delete, topics…) / Settings', admin: true, cs: false },
  { label: 'Users & Roles / Audit Log',                                   admin: true, cs: false },
];

function fmtDate(v?: string) {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('en-GB', { timeZone: 'Asia/Bangkok', hour12: false });
}

export default function UsersPage() {
  const { isAdmin, loading: sessionLoading, username: me } = useSessionAccess();
  const [users, setUsers] = useState<User[] | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [builtInAdmin, setBuiltInAdmin] = useState('');
  const [minPw, setMinPw] = useState(8);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'users' | 'customers'>('users');
  const [newCustomer, setNewCustomer] = useState('');
  const [custSaving, setCustSaving] = useState(false);
  const [custError, setCustError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetch('/api/users', { cache: 'no-store' })
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`); return j; })
      .then(j => { setUsers(j.users); setCustomers(j.customers || []); setBuiltInAdmin(j.builtInAdmin || ''); setMinPw(j.minPasswordLength || 8); })
      .catch(err => setError(err.message));
  }, []);

  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (users || []).filter(u => !q || [u.username, u.displayName, u.role].some(v => v?.toLowerCase().includes(q)));
  }, [users, search]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setFormError(null);
    try {
      const body: any = form.mode === 'create'
        ? { role: form.role }
        : { role: form.role, disabled: form.disabled };
      if (form.password) body.password = form.password;
      const res = form.mode === 'create'
        ? await fetch('/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, username: form.username }) })
        : await fetch(`/api/users/${encodeURIComponent(form.username)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setForm(null);
      load();
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(u: User) {
    if (!window.confirm(`Delete user "${u.username}"? This cannot be undone.`)) return;
    const res = await fetch(`/api/users/${encodeURIComponent(u.username)}`, { method: 'DELETE' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setError(j?.error || `HTTP ${res.status}`); return; }
    load();
  }

  async function toggleDisabled(u: User) {
    const res = await fetch(`/api/users/${encodeURIComponent(u.username)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disabled: !u.disabled }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setError(j?.error || `HTTP ${res.status}`); return; }
    load();
  }

  async function addCustomer(nameRaw: string) {
    const name = nameRaw.trim();
    if (!name) return;
    setCustSaving(true);
    setCustError(null);
    try {
      const res = await fetch('/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setNewCustomer('');
      load();
    } catch (err: any) {
      setCustError(err.message);
    } finally {
      setCustSaving(false);
    }
  }

  async function renameCustomer(c: Customer, toRaw: string) {
    const to = toRaw.trim();
    if (!to || to === c.name) { setRenaming(null); return; }
    const affected = c.stationCount
      ? `\n\nThis also updates ${c.stationCount} station(s).`
      : '';
    if (!window.confirm(`Rename customer "${c.name}" to "${to}"?${affected}`)) return;
    setCustSaving(true);
    setCustError(null);
    try {
      const res = await fetch(`/api/customers/${encodeURIComponent(c.name)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: to }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setRenaming(null);
      load();
    } catch (err: any) {
      setCustError(err.message);
    } finally {
      setCustSaving(false);
    }
  }

  async function removeCustomer(c: Customer) {
    const used = c.stationCount
      ? `\n\nStill used by ${c.stationCount} station(s) — they keep this name; it is only removed from the list.`
      : '';
    if (!window.confirm(`Remove customer "${c.name}" from the list?${used}`)) return;
    setCustError(null);
    const res = await fetch(`/api/customers/${encodeURIComponent(c.name)}`, { method: 'DELETE' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setCustError(j?.error || `HTTP ${res.status}`); return; }
    load();
  }

  if (sessionLoading) return <div className="card" style={{ padding: '2rem', textAlign: 'center' }}><span className="spinner" /></div>;
  if (!isAdmin) return <div className="card">This page is available to administrators only.</div>;

  const label = { fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em' };
  const th = { padding: '8px 10px', fontWeight: 600, textAlign: 'left' as const, whiteSpace: 'nowrap' as const };
  const td = { padding: '8px 10px', verticalAlign: 'top' as const };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: '1.25rem' }}>
        <div>
          <h1 className="section-title" style={{ fontSize: 18 }}>Users &amp; Roles</h1>
          <p className="section-subtitle">Accounts that can sign in to the dashboard and their role (Admin or CS). Every account sees all stations.</p>
        </div>
        {tab === 'users' && (
          <button className="btn btn-primary" onClick={() => { setFormError(null); setForm({ ...EMPTY_FORM }); }}>
            + Add user
          </button>
        )}
      </div>

      <div className="tabs" style={{ marginBottom: '1rem' }}>
        <button className={`tab ${tab === 'users' ? 'tab-active' : ''}`} onClick={() => setTab('users')}>
          Users{users ? ` (${users.length + 1})` : ''}
        </button>
        <button className={`tab ${tab === 'customers' ? 'tab-active' : ''}`} onClick={() => setTab('customers')}>
          Customers ({customers.length})
        </button>
      </div>

      {error && (
        <div className="card" style={{ padding: '0.875rem 1rem', borderColor: 'var(--error)', color: 'var(--error-text)', marginBottom: '1rem', fontSize: 12 }}>
          {error}
        </div>
      )}

      {tab === 'customers' && (
        <div className="card">
          <div className="card-header"><span className="card-title">Customers</span></div>
          <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '0 0 0.75rem' }}>
            Customer names to pick in Station Config → Customer. This is station information only —
            it does not limit who can see a station.
          </p>
          <form onSubmit={e => { e.preventDefault(); addCustomer(newCustomer); }}
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <input className="input" required maxLength={200} value={newCustomer} placeholder="Customer name"
              onChange={e => setNewCustomer(e.target.value)} style={{ flex: '1 1 220px', maxWidth: 360 }} />
            <button type="submit" className="btn btn-primary" disabled={custSaving || !newCustomer.trim()}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {custSaving && <span className="spinner" style={{ width: 12, height: 12 }} />}
              + Add customer
            </button>
          </form>
          {custError && <div style={{ color: 'var(--error-text)', fontSize: 12, marginBottom: '0.75rem' }}>{custError}</div>}
          {!users && !error && <div style={{ padding: '2rem', textAlign: 'center' }}><span className="spinner" /></div>}
          {users && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>
                    <th style={th}>Customer</th>
                    <th style={th}>Stations</th>
                    <th style={th}>Added</th>
                    <th style={{ ...th, textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map(c => (
                    <tr key={c.name} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={td}>
                        {renaming?.from === c.name ? (
                          <form onSubmit={e => { e.preventDefault(); renameCustomer(c, renaming.to); }} style={{ display: 'flex', gap: 6 }}>
                            <input className="input" autoFocus required maxLength={200} value={renaming.to}
                              onChange={e => setRenaming({ from: c.name, to: e.target.value })}
                              onKeyDown={e => { if (e.key === 'Escape') setRenaming(null); }}
                              style={{ padding: '4px 8px', fontSize: 12, minWidth: 160 }} />
                            <button type="submit" className="btn btn-primary btn-sm" disabled={custSaving || !renaming.to.trim()}>Save</button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRenaming(null)} disabled={custSaving}>Cancel</button>
                          </form>
                        ) : c.name}
                      </td>
                      <td style={td}>{c.stationCount}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>
                        {c.registered ? <>{fmtDate(c.createdAt)}{c.createdBy && <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>by {c.createdBy}</div>}</>
                          : <span style={{ fontSize: 11, color: 'var(--warn-text)' }}>Found on stations only</span>}
                      </td>
                      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {renaming?.from !== c.name && (
                          <><button className="btn btn-secondary btn-sm" disabled={custSaving}
                            onClick={() => { setCustError(null); setRenaming({ from: c.name, to: c.name }); }}>Edit</button>{' '}</>
                        )}
                        {c.registered
                          ? <button className="btn btn-danger btn-sm" onClick={() => removeCustomer(c)}>Remove</button>
                          : <button className="btn btn-secondary btn-sm" disabled={custSaving} onClick={() => addCustomer(c.name)}>Add to list</button>}
                      </td>
                    </tr>
                  ))}
                  {customers.length === 0 && (
                    <tr><td colSpan={4} style={{ ...td, textAlign: 'center', color: 'var(--text-muted)', padding: '1.5rem' }}>
                      No customers yet — add one above.
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (<>
      {/* Role permission matrix */}
      <div className="card" style={{ marginBottom: '1rem' }}>
        <div className="card-header"><span className="card-title">Role permissions</span></div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>
                <th style={th}>Permission</th>
                <th style={{ ...th, textAlign: 'center' }}>Admin</th>
                <th style={{ ...th, textAlign: 'center' }}>CS</th>
              </tr>
            </thead>
            <tbody>
              {PERMISSIONS.map(p => (
                <tr key={p.label} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={td}>{p.label}</td>
                  <td style={{ ...td, textAlign: 'center', color: 'var(--ok-text)' }}>✓</td>
                  <td style={{ ...td, textAlign: 'center', color: p.cs ? 'var(--ok-text)' : 'var(--text-muted)' }}>
                    {p.cs ? '✓' : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Users table */}
      <div className="card">
        <div className="card-header" style={{ gap: 12, flexWrap: 'wrap' }}>
          <span className="card-title">Users {users ? `(${users.length + 1})` : ''}</span>
          <input className="input" placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)}
            style={{ maxWidth: 220, padding: '4px 8px', fontSize: 11 }} />
        </div>
        {!users && !error && <div style={{ padding: '2rem', textAlign: 'center' }}><span className="spinner" /></div>}
        {users && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>
                  <th style={th}>Username</th>
                  <th style={th}>Role</th>
                  <th style={th}>Status</th>
                  <th style={th}>Last login</th>
                  <th style={th}>Created</th>
                  <th style={{ ...th, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {builtInAdmin && !search && (
                  <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={td}><span style={{ fontFamily: 'monospace' }}>{builtInAdmin}</span>
                      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>built-in (.env.local)</div></td>
                    <td style={td}><span className="badge badge-info">Admin</span></td>
                    <td style={td}><span className="badge badge-ok">Active</span></td>
                    <td style={{ ...td, color: 'var(--text-muted)' }}>—</td>
                    <td style={{ ...td, color: 'var(--text-muted)' }}>—</td>
                    <td style={{ ...td, textAlign: 'right', color: 'var(--text-muted)', fontSize: 11 }}>change in .env.local</td>
                  </tr>
                )}
                {shown.map(u => (
                  <tr key={u.username} style={{ borderBottom: '1px solid var(--border-subtle)', opacity: u.disabled ? 0.6 : 1 }}>
                    <td style={td}>
                      <span style={{ fontFamily: 'monospace' }}>{u.username}</span>
                      {u.username === me && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}> (you)</span>}
                      {u.displayName && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{u.displayName}</div>}
                    </td>
                    <td style={td}><span className={`badge ${u.role === 'admin' ? 'badge-info' : 'badge-ok'}`}>{ROLE_LABEL[u.role] ?? u.role}</span></td>
                    <td style={td}><span className={`badge ${u.disabled ? 'badge-error' : 'badge-ok'}`}>{u.disabled ? 'Disabled' : 'Active'}</span></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmtDate(u.lastLoginAt)}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmtDate(u.createdAt)}{u.createdBy && <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>by {u.createdBy}</div>}</td>
                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => {
                        setFormError(null);
                        setForm({ mode: 'edit', username: u.username, displayName: u.displayName || '', role: u.role, password: '', disabled: !!u.disabled });
                      }}>Edit</button>{' '}
                      {u.username !== me && (
                        <>
                          <button className="btn btn-secondary btn-sm" onClick={() => toggleDisabled(u)}>{u.disabled ? 'Enable' : 'Disable'}</button>{' '}
                          <button className="btn btn-danger btn-sm" onClick={() => remove(u)}>Delete</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: 'var(--text-muted)', padding: '1.5rem' }}>
                    No users yet — click “+ Add user” to create one.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      </>)}

      {/* Create / edit dialog */}
      {form && (
        <div role="dialog" aria-modal="true" onClick={() => !saving && setForm(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <form className="card" onClick={e => e.stopPropagation()} onSubmit={submit}
            style={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12, padding: '1.25rem' }}>
            <div className="card-title" style={{ fontSize: 14 }}>{form.mode === 'create' ? 'Add user' : `Edit ${form.username}`}</div>

            {form.mode === 'create' && (
              <div>
                <label className="input-label">Username</label>
                <input className="input" required autoFocus value={form.username} autoComplete="off"
                  onChange={e => setForm({ ...form, username: e.target.value })} placeholder="e.g. pt.operator"
                  style={{ fontFamily: 'monospace' }} />
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>3–64 characters: letters, digits, spaces, . _ @ - (stored lowercase)</div>
              </div>
            )}

            {form.mode === 'edit' && (
              <div>
                <label className="input-label">Username</label>
                <input className="input" value={form.username} readOnly disabled style={{ fontFamily: 'monospace' }} />
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>Username cannot be changed</div>
              </div>
            )}


            <div>
              <label className="input-label">{form.mode === 'create' ? 'Password' : 'New password (leave blank to keep)'}</label>
              <input className="input" type="password" autoComplete="new-password" minLength={form.mode === 'create' || form.password ? minPw : undefined}
                required={form.mode === 'create'} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>At least {minPw} characters</div>
            </div>

            <div>
              <label className="input-label">Role</label>
              <select className="input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value as Role })}>
                <option value="cs">CS — Customer Service: all stations + on-site buttons</option>
                <option value="admin">Admin — full access</option>
              </select>
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>
                {form.role === 'cs'
                  ? 'Sees every station; can acknowledge alerts / meter findings, join ZeroTier, Reset relay (Vector) and edit the Display Name, ZeroTier and ChargeBox ID in Station Config. Nothing else in Config; no Settings, Users or Audit Log.'
                  : 'Everything, including Station Config, Settings, Users & Roles and Audit Log.'}
              </div>
            </div>

            {form.mode === 'edit' && form.username !== me && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                <input type="checkbox" checked={form.disabled} onChange={e => setForm({ ...form, disabled: e.target.checked })} />
                Disabled (cannot sign in; active sessions end within ~30 s)
              </label>
            )}

            {formError && <div style={{ color: 'var(--error-text)', fontSize: 12 }}>{formError}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn btn-secondary" onClick={() => setForm(null)} disabled={saving}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {saving && <span className="spinner" style={{ width: 12, height: 12 }} />}
                {form.mode === 'create' ? 'Create user' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
