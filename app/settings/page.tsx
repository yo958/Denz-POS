'use client';

import { useEffect, useRef, useState } from 'react';
import { Save, Upload, Download, Trash2, KeyRound, UserPlus, AlertTriangle, Plus, Pencil, X, Phone, Mail, Image as ImageIcon, RefreshCw, Eye, EyeOff, Sparkles, Check, Sun, Moon, Monitor, Globe, EyeOff as SearchOff, Star, Tag, ChevronDown, ChevronUp, Link2 } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useSettings, useStaff, useCurrentStaff, useModifierGroups } from '@/lib/hooks/useStore';
import { getStore } from '@/lib/store/store';
import { downloadBackup, importBackupFromString } from '@/lib/store/backup';
import { hashPin, newSalt } from '@/lib/domain/auth';
import { sendPasswordReset } from '@/lib/firebase';
import { confirm } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { newId } from '@/lib/domain/id';
import type { DayOfWeek, GoogleReview, GoogleReviewSettings, ModifierGroup, ModifierOption, ReviewTag, Settings, SocialLink, Staff, StaffRole } from '@/lib/types';
import { authFetch } from '@/lib/authFetch';

/**
 * Sync a staff member's login to the server allow-list (staff-access).
 * `role` is sent ONLY when the manager explicitly changed it in the dialog —
 * the staff slice is client-writable, so a role found there (possibly
 * self-edited) is never propagated. Without `role` the server keeps the
 * existing allow-list role (new entries default to 'staff').
 */
async function syncStaffAccess(s: Staff, opts: { active: boolean; role?: Staff['role'] }): Promise<boolean> {
  const res = await authFetch('/api/staff/access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'update', staffId: s.id, name: s.name, email: s.contact?.email,
      uid: s.firebaseUid, active: opts.active,
      ...(opts.role ? { role: opts.role === 'manager' ? 'manager' : 'staff' } : {}),
    }),
  });
  if (res.ok) return true;
  const data = await res.json().catch(() => ({})) as { message?: string };
  toast.error(data.message ?? 'Could not update login access');
  return false;
}

export default function SettingsPage() {
  const settings = useSettings();
  const staff = useStaff();
  const me = useCurrentStaff();
  const fileRef = useRef<HTMLInputElement>(null);

  if (me?.role !== 'manager') {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground">
        <p className="text-sm">Manager access required.</p>
      </div>
    );
  }

  const [draft, setDraft] = useState<Settings>(settings);
  const [dirty, setDirty] = useState(false);
  const [editingStaff, setEditingStaff] = useState<Staff | null>(null);

  function update(patch: Partial<Settings>) {
    setDraft(prev => ({ ...prev, ...patch }));
    setDirty(true);
  }
  function updateVenue(patch: Partial<Settings['venue']>) {
    setDraft(prev => ({ ...prev, venue: { ...prev.venue, ...patch } }));
    setDirty(true);
  }
  function updateReceipt(patch: Partial<Settings['receipt']>) {
    setDraft(prev => ({ ...prev, receipt: { ...prev.receipt, ...patch } }));
    setDirty(true);
  }
  function updateDevice(patch: Partial<Settings['device']>) {
    setDraft(prev => ({ ...prev, device: { ...prev.device, ...patch } }));
    setDirty(true);
  }
  function updateHours(day: DayOfWeek, patch: Partial<{ open: string; close: string; closed: boolean }>) {
    const current = draft.venue.openingHours?.[day] ?? { open: '09:00', close: '22:00', closed: false };
    setDraft(prev => ({
      ...prev,
      venue: {
        ...prev.venue,
        openingHours: { ...prev.venue.openingHours, [day]: { ...current, ...patch } } as Required<typeof prev.venue>['openingHours'],
      },
    }));
    setDirty(true);
  }

  function save() {
    getStore().settings.set(() => draft);
    getStore().log('settings.update', 'Settings updated', me?.id);
    setDirty(false);
    toast.success('Settings saved');
  }

  /* ── Staff ─────────────────────────── */
  async function resetPin(s: Staff) {
    const pin = window.prompt(`New 4-digit PIN for ${s.name}:`);
    if (!pin || !/^\d{4}$/.test(pin)) { toast.error('PIN must be 4 digits'); return; }
    const ok = await confirm({
      title: `Reset PIN for ${s.name}?`,
      requireManagerPin: true,
      danger: true,
      confirmLabel: 'Reset',
    });
    if (!ok) return;
    const salt = newSalt();
    const hash = await hashPin(pin, salt);
    getStore().staff.set(prev => prev.map(x => x.id === s.id ? { ...x, pinSalt: salt, pinHash: hash } : x));
    getStore().log('staff.update', `PIN reset for ${s.name}`, me?.id);
    toast.success('PIN updated');
  }

  const [addingStaff, setAddingStaff] = useState(false);

  async function addStaff() { setAddingStaff(true); }

  async function resetPassword(s: Staff) {
    const email = s.contact?.email;
    if (!email) { toast.error('No email on file for this staff member.'); return; }
    const ok = await confirm({ title: `Send password reset to ${s.name}?`, message: email, confirmLabel: 'Send' });
    if (!ok) return;
    try {
      await sendPasswordReset(email);
      toast.success('Password reset email sent');
    } catch {
      toast.error('Failed to send reset email');
    }
  }

  async function archiveStaff(s: Staff) {
    if (s.id === me?.id) { toast.error("Can't archive yourself"); return; }
    const ok = await confirm({ title: `Archive ${s.name}?`, requireManagerPin: true, danger: true, confirmLabel: 'Archive' });
    if (!ok) return;
    if (!(await syncStaffAccess(s, { active: false }))) return;
    getStore().staff.set(prev => prev.map(x => x.id === s.id ? { ...x, archived: true } : x));
    getStore().log('staff.delete', s.name, me?.id);
    toast.success('Archived');
  }

  async function saveStaff(updated: Staff) {
    // Only a role change made in this dialog goes to the server allow-list.
    const roleChanged = editingStaff != null && updated.role !== editingStaff.role;
    if (!(await syncStaffAccess(updated, { active: !updated.archived, ...(roleChanged ? { role: updated.role } : {}) }))) return;
    getStore().staff.set(prev => prev.map(x => x.id === updated.id ? updated : x));
    getStore().log('staff.update', updated.name, me?.id);
    toast.success('Staff updated');
    setEditingStaff(null);
  }

  /* ── Backup ────────────────────────── */
  function handleExport() {
    downloadBackup();
    toast.success('Backup downloaded');
  }
  function handleImportClick() { fileRef.current?.click(); }
  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ok = await confirm({
      title: 'Replace all data?',
      message: 'This will overwrite all tabs, products, settings, and staff with the contents of the backup.',
      requireManagerPin: true, danger: true, confirmLabel: 'Restore',
    });
    if (!ok) return;
    const text = await file.text();
    const r = importBackupFromString(text);
    if (!r.ok) { toast.error(r.error); return; }
    toast.success('Backup restored');
  }
  async function handleWipe() {
    const ok = await confirm({
      title: 'Factory reset?',
      message: 'This deletes ALL local data and reseeds the demo. Cannot be undone. Export a backup first.',
      requireManagerPin: true, danger: true, confirmLabel: 'Wipe everything',
    });
    if (!ok) return;
    getStore().wipe();
    getStore().log('data.wipe', 'Factory reset');
    toast.success('Factory reset complete');
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <header className="flex items-center justify-between px-6 py-4 border-b border-border glass-strong">
        <div>
          <h1 className="text-lg font-semibold">Settings</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Venue, tax, staff, devices, and data</p>
        </div>
        {dirty && (
          <button onClick={save} className="flex items-center gap-1.5 h-9 px-4 rounded-xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer">
            <Save size={14} /> Save Changes
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">

        <AppearanceSection />

        <Section title="Venue">
          <Field label="Name"><input value={draft.venue.name} onChange={e => updateVenue({ name: e.target.value })} className={inputCls} /></Field>
          <Field label="Address"><input value={draft.venue.address} onChange={e => updateVenue({ address: e.target.value })} className={inputCls} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone"><input value={draft.venue.phone} onChange={e => updateVenue({ phone: e.target.value })} className={inputCls} /></Field>
            <Field label="ABN"><input value={draft.venue.abn} onChange={e => updateVenue({ abn: e.target.value })} className={inputCls} /></Field>
          </div>

          {/* Social links repeater */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Link2 size={12} /> Social Media Links
              </span>
              <button
                type="button"
                onClick={() => updateVenue({ socialLinks: [...(draft.venue.socialLinks ?? []), { platform: 'instagram', url: '' }] })}
                className="flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"
              >
                <Plus size={11} /> Add link
              </button>
            </div>
            {(draft.venue.socialLinks ?? []).length === 0 && (
              <p className="text-xs text-muted-foreground px-1">No social links yet — click Add link to get started. Links sync to the website footer.</p>
            )}
            <div className="space-y-2">
              {(draft.venue.socialLinks ?? []).map((link, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <select
                    value={link.platform}
                    onChange={e => {
                      const next = [...(draft.venue.socialLinks ?? [])];
                      next[idx] = { ...next[idx], platform: e.target.value as SocialLink['platform'] };
                      updateVenue({ socialLinks: next });
                    }}
                    className="h-10 px-2 rounded-xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring w-36 shrink-0"
                  >
                    <option value="instagram">Instagram</option>
                    <option value="facebook">Facebook</option>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">YouTube</option>
                    <option value="x">X / Twitter</option>
                    <option value="linkedin">LinkedIn</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="tripadvisor">TripAdvisor</option>
                    <option value="threads">Threads</option>
                    <option value="custom">Custom</option>
                  </select>
                  <input
                    type="url"
                    value={link.url}
                    onChange={e => {
                      const next = [...(draft.venue.socialLinks ?? [])];
                      next[idx] = { ...next[idx], url: e.target.value };
                      updateVenue({ socialLinks: next });
                    }}
                    placeholder={link.platform === 'whatsapp' ? 'https://wa.me/66812345678' : `https://${link.platform}.com/…`}
                    className={inputCls + ' flex-1'}
                  />
                  {link.platform === 'custom' && (
                    <input
                      type="text"
                      value={link.label ?? ''}
                      onChange={e => {
                        const next = [...(draft.venue.socialLinks ?? [])];
                        next[idx] = { ...next[idx], label: e.target.value };
                        updateVenue({ socialLinks: next });
                      }}
                      placeholder="Label"
                      className="h-10 px-3 rounded-xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring w-28 shrink-0"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const next = (draft.venue.socialLinks ?? []).filter((_, i) => i !== idx);
                      updateVenue({ socialLinks: next });
                    }}
                    className="flex items-center justify-center w-9 h-9 rounded-xl text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </Section>

        <Section title="Tax">
          <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-border bg-white/50 dark:bg-white/5 cursor-pointer">
            <span className="text-sm font-medium">Charge tax on sales</span>
            <input
              type="checkbox"
              checked={draft.taxEnabled !== false}
              onChange={e => update({ taxEnabled: e.target.checked })}
              className="w-4 h-4 accent-primary cursor-pointer"
            />
          </label>
          <div className={`grid grid-cols-2 gap-3 transition-opacity ${draft.taxEnabled === false ? 'opacity-50 pointer-events-none' : ''}`}>
            <Field label="Tax label"><input value={draft.taxLabel} onChange={e => update({ taxLabel: e.target.value })} className={inputCls} /></Field>
            <Field label="Tax rate (%)"><input type="number" min={0} max={100} step={0.1} value={(draft.taxRate * 100).toFixed(1)} onChange={e => update({ taxRate: Math.max(0, Math.min(1, parseFloat(e.target.value) / 100)) })} className={inputCls + ' tabular-nums'} /></Field>
          </div>
        </Section>

        <Section title="Currency">
          <Field label="Currency symbol">
            <input value={draft.currency} maxLength={3} onChange={e => update({ currency: e.target.value })} className={inputCls + ' max-w-[8rem]'} />
          </Field>
        </Section>

        <Section title="Business Hours">
          <Field label="Timezone">
            <select value={draft.venue.timezone ?? 'Asia/Bangkok'} onChange={e => updateVenue({ timezone: e.target.value })} className={inputCls}>
              <option value="Asia/Bangkok">Asia/Bangkok (UTC+7)</option>
              <option value="Asia/Singapore">Asia/Singapore (UTC+8)</option>
              <option value="Asia/Kuala_Lumpur">Asia/Kuala_Lumpur (UTC+8)</option>
              <option value="Asia/Jakarta">Asia/Jakarta (UTC+7)</option>
              <option value="Asia/Tokyo">Asia/Tokyo (UTC+9)</option>
              <option value="Asia/Seoul">Asia/Seoul (UTC+9)</option>
              <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
              <option value="Asia/Kolkata">Asia/Kolkata (UTC+5:30)</option>
              <option value="Asia/Dubai">Asia/Dubai (UTC+4)</option>
              <option value="Europe/London">Europe/London (UTC+0/+1)</option>
              <option value="Europe/Paris">Europe/Paris (UTC+1/+2)</option>
              <option value="Europe/Berlin">Europe/Berlin (UTC+1/+2)</option>
              <option value="Australia/Sydney">Australia/Sydney (UTC+10/+11)</option>
              <option value="America/New_York">America/New_York (UTC-5/-4)</option>
              <option value="America/Chicago">America/Chicago (UTC-6/-5)</option>
              <option value="America/Los_Angeles">America/Los_Angeles (UTC-8/-7)</option>
              <option value="UTC">UTC</option>
            </select>
          </Field>
          <div className="rounded-xl border border-border bg-white/50 dark:bg-white/3 divide-y divide-border">
            {((['monday','tuesday','wednesday','thursday','friday','saturday','sunday'] as DayOfWeek[])).map(day => {
              const h = draft.venue.openingHours?.[day] ?? { open: '10:00', close: '23:30', closed: false };
              return (
                <div key={day} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="w-24 text-sm font-medium capitalize shrink-0">{day}</span>
                  <div className={`flex items-center gap-2 flex-1 transition-opacity ${h.closed ? 'opacity-40 pointer-events-none' : ''}`}>
                    <input
                      type="time"
                      value={h.open}
                      onChange={e => updateHours(day, { open: e.target.value })}
                      className="h-8 px-2 rounded-lg text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring tabular-nums"
                    />
                    <span className="text-muted-foreground text-xs">–</span>
                    <input
                      type="time"
                      value={h.close}
                      onChange={e => updateHours(day, { close: e.target.value })}
                      className="h-8 px-2 rounded-lg text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => updateHours(day, { closed: !h.closed })}
                    className={`h-8 px-3 rounded-lg text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
                      h.closed
                        ? 'border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-900/10 text-rose-600 dark:text-rose-400'
                        : 'border-border bg-white/50 dark:bg-white/5 text-muted-foreground hover:bg-black/5 dark:hover:bg-white/8'
                    }`}
                  >
                    {h.closed ? 'Closed' : 'Open'}
                  </button>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">These hours sync to the website and are shown in the footer, contact page, and map.</p>
        </Section>

        <Section title="Receipt">
          <Field label="Header"><input value={draft.receipt.header} onChange={e => updateReceipt({ header: e.target.value })} className={inputCls} /></Field>
          <Field label="Footer"><input value={draft.receipt.footer} onChange={e => updateReceipt({ footer: e.target.value })} className={inputCls} /></Field>
        </Section>

        <Section title="Devices">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Idle auto-lock (minutes, 0 = never)">
              <input type="number" min={0} max={120} step={1} value={draft.device.idleLockMinutes} onChange={e => updateDevice({ idleLockMinutes: Math.max(0, parseInt(e.target.value, 10) || 0) })} className={inputCls + ' tabular-nums'} />
            </Field>
            <Field label="Kitchen ticket sound">
              <button type="button" onClick={() => updateDevice({ kdsSound: !draft.device.kdsSound })} className={`h-10 px-3 rounded-xl border border-border text-sm font-medium ${draft.device.kdsSound ? 'bg-emerald-100 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400' : 'bg-white/50 dark:bg-white/5 text-muted-foreground'}`}>
                {draft.device.kdsSound ? 'On' : 'Off'}
              </button>
            </Field>
          </div>
        </Section>

        <Section
          title="Staff"
          action={<button onClick={addStaff} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"><UserPlus size={12} /> Add</button>}
        >
          <div className="rounded-xl border border-border bg-white/50 dark:bg-white/3 divide-y divide-border">
            {staff.filter(s => !s.archived).map(s => (
              <div key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="flex items-center justify-center w-8 h-8 rounded-xl bg-primary/10 overflow-hidden">
                  {s.image
                    ? <img src={s.image} alt={s.name} className="w-full h-full object-cover" />
                    : <span className="text-primary text-xs font-bold">{s.initials}</span>
                  }
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium">{s.name}{s.id === me?.id && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-muted-foreground capitalize">{s.role}{s.contact?.phone && ` · ${s.contact.phone}`}</span>
                    {s.contact?.phone && (
                      <a href={`tel:${s.contact.phone}`} aria-label="Call" className="text-muted-foreground hover:text-primary transition-colors" onClick={e => e.stopPropagation()}>
                        <Phone size={11} />
                      </a>
                    )}
                    {s.contact?.email && (
                      <a href={`mailto:${s.contact.email}`} aria-label="Email" className="text-muted-foreground hover:text-primary transition-colors" onClick={e => e.stopPropagation()}>
                        <Mail size={11} />
                      </a>
                    )}
                  </div>
                </div>
                <button onClick={() => setEditingStaff(s)} aria-label={`Edit ${s.name}`} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer">
                  <Pencil size={13} />
                </button>
                <button onClick={() => resetPin(s)} title="Reset PIN" className="flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
                  <KeyRound size={11} /> PIN
                </button>
                {s.contact?.email && (
                  <button onClick={() => resetPassword(s)} title="Send password reset email" className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer">
                    <RefreshCw size={13} />
                  </button>
                )}
                {s.id !== me?.id && (
                  <button onClick={() => archiveStaff(s)} aria-label={`Archive ${s.name}`} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors cursor-pointer">
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
          {editingStaff && (
            <StaffEditDialog
              staff={editingStaff}
              onClose={() => setEditingStaff(null)}
              onSave={saveStaff}
            />
          )}
          {addingStaff && (
            <AddStaffDialog
              onClose={() => setAddingStaff(false)}
              onCreated={async (name, role, email, password, pin) => {
                const ok = await confirm({ title: 'Create staff member?', requireManagerPin: true, confirmLabel: 'Create' });
                if (!ok) return;
                // Login + allow-list entry are created server-side (Admin SDK, manager-only)
                const staffId = newId('staff');
                const res = await authFetch('/api/staff/access', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'create', staffId, name, email, password, role: role === 'manager' ? 'manager' : 'staff' }),
                });
                const data = await res.json().catch(() => ({})) as { uid?: string; message?: string };
                if (!res.ok || !data.uid) {
                  toast.error(data.message ?? 'Could not create the login');
                  return;
                }
                const firebaseUid = data.uid;
                const salt = newSalt();
                const hash = await hashPin(pin, salt);
                const initials = name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase();
                const newStaff: Staff = {
                  id: staffId, name, role, initials, pinHash: hash, pinSalt: salt,
                  contact: { email }, firebaseUid,
                };
                getStore().staff.set(prev => [...prev, newStaff]);
                getStore().log('staff.create', `${name} (${role})`, me?.id);
                toast.success(`${name} added`);
                setAddingStaff(false);
              }}
            />
          )}
        </Section>

        <ModifierGroupsSection />

        <WebsiteSection />

        <LlmsSection />

        <OpenAISection />

        <GoogleReviewsSection />

        <Section title="Data">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button onClick={handleExport} className="flex items-center justify-center gap-2 h-11 rounded-2xl border border-border bg-white/50 dark:bg-white/5 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
              <Download size={14} /> Export Backup
            </button>
            <button onClick={handleImportClick} className="flex items-center justify-center gap-2 h-11 rounded-2xl border border-border bg-white/50 dark:bg-white/5 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
              <Upload size={14} /> Restore Backup
            </button>
            <input ref={fileRef} type="file" accept=".json,application/json" onChange={handleImportFile} className="hidden" />
            <button onClick={handleWipe} className="flex items-center justify-center gap-2 h-11 rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-900/10 text-sm font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/20 cursor-pointer">
              <AlertTriangle size={14} /> Factory Reset
            </button>
          </div>
          <p className="text-xs text-muted-foreground">Backups are local-only JSON files. Keep one off-device.</p>
        </Section>

      </div>
    </div>
  );
}

const inputCls = 'w-full h-10 px-3 rounded-xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring';

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
      {children}
    </label>
  );
}

/* ── Staff Edit Dialog ─────────────────────────────────────── */

interface StaffEditDialogProps {
  staff: Staff;
  onClose: () => void;
  onSave: (s: Staff) => void;
}

function StaffEditDialog({ staff, onClose, onSave }: StaffEditDialogProps) {
  const [form, setForm] = useState<Staff>(staff);
  const imgRef = useRef<HTMLInputElement>(null);

  function handleImageFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setForm(f => ({ ...f, image: reader.result as string }));
    reader.readAsDataURL(file);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) { toast.error('Name required'); return; }
    const initials = name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase();
    onSave({ ...form, name, initials });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-sm glass-strong rounded-3xl p-6 shadow-2xl space-y-4">
        <h2 className="text-lg font-semibold">Edit staff</h2>

        {/* Photo */}
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => imgRef.current?.click()}
            className="relative w-16 h-16 rounded-2xl bg-primary/10 overflow-hidden flex items-center justify-center cursor-pointer hover:opacity-80 transition-opacity border border-border"
          >
            {form.image
              ? <img src={form.image} alt={form.name} className="w-full h-full object-cover" />
              : <span className="text-primary text-lg font-bold">{form.initials}</span>
            }
            <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 hover:opacity-100 transition-opacity rounded-2xl">
              <ImageIcon size={16} className="text-white" />
            </div>
          </button>
          <input ref={imgRef} type="file" accept="image/*" onChange={handleImageFile} className="hidden" />
          <div className="flex-1 space-y-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Photo</p>
            <p className="text-xs text-muted-foreground">Click photo to upload</p>
            {form.image && (
              <button type="button" onClick={() => setForm(f => ({ ...f, image: undefined }))} className="text-xs text-rose-500 hover:text-rose-600 cursor-pointer">Remove</button>
            )}
          </div>
        </div>

        <Field label="Name">
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} autoFocus className={inputCls} />
        </Field>

        <Field label="Role">
          <select value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value as StaffRole }))} className={inputCls}>
            <option value="manager">Manager</option>
            <option value="staff">Staff</option>
          </select>
        </Field>

        <Field label="Phone">
          <div className="relative">
            <Phone size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="tel"
              value={form.contact?.phone ?? ''}
              onChange={e => setForm(f => ({ ...f, contact: { ...f.contact, phone: e.target.value } }))}
              placeholder="+66 81 234 5678"
              className={inputCls + ' pl-8'}
            />
          </div>
        </Field>

        <Field label="Email">
          <div className="relative">
            <Mail size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="email"
              value={form.contact?.email ?? ''}
              onChange={e => setForm(f => ({ ...f, contact: { ...f.contact, email: e.target.value } }))}
              placeholder="name@example.com"
              className={inputCls + ' pl-8'}
            />
          </div>
        </Field>

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} className="flex-1 h-11 rounded-2xl text-sm font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 active:scale-95 transition-all cursor-pointer">Cancel</button>
          <button type="submit" className="flex-1 h-11 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer">Save</button>
        </div>
      </form>
    </div>
  );
}

/* ── Add Staff Dialog ──────────────────────────────────────── */

interface AddStaffDialogProps {
  onClose: () => void;
  onCreated: (name: string, role: StaffRole, email: string, password: string, pin: string) => Promise<void>;
}

function AddStaffDialog({ onClose, onCreated }: AddStaffDialogProps) {
  const [name, setName]         = useState('');
  const [role, setRole]         = useState<StaffRole>('staff');
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin]           = useState('');
  const [showPw, setShowPw]     = useState(false);
  const [busy, setBusy]         = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim())            { toast.error('Name required'); return; }
    if (!email.trim())           { toast.error('Email required'); return; }
    if (password.length < 6)     { toast.error('Password must be at least 6 characters'); return; }
    if (!/^\d{4}$/.test(pin))    { toast.error('PIN must be exactly 4 digits'); return; }
    setBusy(true);
    try {
      await onCreated(name.trim(), role, email.trim().toLowerCase(), password, pin);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-sm glass-strong rounded-3xl p-6 shadow-2xl space-y-4">
        <h2 className="text-lg font-semibold">Add staff member</h2>

        <Field label="Name">
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            autoFocus
            placeholder="Full name"
            className={inputCls}
          />
        </Field>

        <Field label="Role">
          <select value={role} onChange={e => setRole(e.target.value as StaffRole)} className={inputCls}>
            <option value="staff">Staff</option>
            <option value="manager">Manager</option>
          </select>
        </Field>

        <Field label="Email (Firebase login)">
          <div className="relative">
            <Mail size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="name@example.com"
              className={inputCls + ' pl-8'}
            />
          </div>
        </Field>

        <Field label="Initial password (min 6 chars)">
          <div className="relative">
            <input
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
              className={inputCls + ' pr-10'}
            />
            <button
              type="button"
              onClick={() => setShowPw(v => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              tabIndex={-1}
            >
              {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </Field>

        <Field label="4-digit PIN (idle lock)">
          <input
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="••••"
            autoComplete="new-password"
            className={inputCls + ' tracking-widest'}
          />
        </Field>

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 h-11 rounded-2xl text-sm font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 active:scale-95 transition-all cursor-pointer disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={busy} className="flex-1 h-11 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer disabled:opacity-60">
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ── Appearance ─────────────────────────────────────────────────── */

function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const options = [
    { value: 'light',  icon: Sun,     label: 'Light'  },
    { value: 'dark',   icon: Moon,    label: 'Dark'   },
    { value: 'system', icon: Monitor, label: 'System' },
  ] as const;

  return (
    <Section title="Appearance">
      <div className="flex items-center justify-between px-3 py-3 rounded-xl border border-border bg-white/50 dark:bg-white/5">
        <span className="text-sm text-muted-foreground">Theme</span>
        {mounted ? (
          <div className="flex items-center gap-1 p-1 rounded-xl bg-black/5 dark:bg-white/8">
            {options.map(({ value, icon: Icon, label }) => (
              <button
                key={value}
                onClick={() => setTheme(value)}
                title={label}
                className={`flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium transition-all duration-150 cursor-pointer ${
                  theme === value
                    ? 'bg-white dark:bg-white/15 text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon size={13} strokeWidth={2} />
                {label}
              </button>
            ))}
          </div>
        ) : (
          <div className="h-10 w-48 rounded-xl bg-black/5 dark:bg-white/8 animate-pulse" />
        )}
      </div>
    </Section>
  );
}

/* ── Website Settings ───────────────────────────────────────────── */

function WebsiteSection() {
  const [noindex, setNoindex] = useState(false);
  const [loaded, setLoaded]   = useState(false);
  const [busy, setBusy]       = useState(false);

  useEffect(() => {
    authFetch('/api/settings/website')
      .then(r => r.json())
      .then((d: { noindex?: boolean }) => { setNoindex(d.noindex ?? false); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, []);

  async function toggle() {
    const next = !noindex;
    setBusy(true);
    try {
      await authFetch('/api/settings/website', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noindex: next }),
      });
      setNoindex(next);
      toast.success(next ? 'Search engines discouraged from indexing' : 'Search engine indexing enabled');
    } catch {
      toast.error('Failed to save setting');
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  return (
    <Section title="Website">
      <div className="flex items-start gap-3 p-4 rounded-2xl border border-border bg-white/50 dark:bg-white/3">
        <div className={`flex items-center justify-center w-9 h-9 rounded-xl shrink-0 ${noindex ? 'bg-amber-100 dark:bg-amber-900/20' : 'bg-emerald-100 dark:bg-emerald-900/20'}`}>
          <Globe size={16} className={noindex ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'} strokeWidth={1.8} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground mb-0.5">Search Engine Visibility</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {noindex
              ? 'Search engines are discouraged from indexing the website. Enable this while the site is in development or before switching the domain.'
              : 'Search engines are allowed to index the website. Disable this before going live if the site is not ready.'}
          </p>
        </div>
        <button
          onClick={toggle}
          disabled={busy}
          className={`shrink-0 px-3 h-8 rounded-xl text-xs font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
            noindex
              ? 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-400 hover:bg-amber-100'
              : 'border-border bg-white/50 dark:bg-white/5 text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          {busy ? '...' : noindex ? 'Discouraged' : 'Visible'}
        </button>
      </div>
      {noindex && (
        <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
          <AlertTriangle size={12} />
          Robots meta tag set to noindex,nofollow across the entire website.
        </p>
      )}
    </Section>
  );
}

/* ── OpenAI Settings ────────────────────────────────────────────── */

const OPENAI_MODELS: { value: string; label: string; note: string }[] = [
  { value: 'gpt-4.1-mini', label: 'GPT-4.1 Mini',  note: 'Fast & affordable — recommended' },
  { value: 'gpt-4o-mini',  label: 'GPT-4o Mini',   note: 'Budget option' },
  { value: 'gpt-4.1',      label: 'GPT-4.1',        note: 'Best quality, higher cost' },
  { value: 'gpt-4o',       label: 'GPT-4o',          note: 'High quality (legacy)' },
];

function OpenAISection() {
  const [key, setKey]         = useState('');
  const [masked, setMasked]   = useState('');
  const [hasKey, setHasKey]   = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [model, setModel]     = useState('gpt-4.1-mini');
  const [busy, setBusy]       = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [loaded, setLoaded]   = useState(false);

  useEffect(() => {
    authFetch('/api/settings/openai')
      .then(r => r.json())
      .then((d: { hasKey?: boolean; masked?: string; model?: string }) => {
        setHasKey(d.hasKey ?? false);
        setMasked(d.masked ?? '');
        setModel(d.model ?? 'gpt-4.1-mini');
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  async function saveKey() {
    if (!key.trim()) { toast.error('Enter an API key'); return; }
    setBusy(true);
    try {
      const res = await authFetch('/api/settings/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: key.trim(), model }),
      });
      if (!res.ok) {
        const d = await res.json() as { message?: string };
        toast.error(d.message ?? 'Failed to save key'); return;
      }
      const m = key.length > 8 ? `${key.slice(0, 7)}...${key.slice(-4)}` : '****';
      setMasked(m);
      setHasKey(true);
      setKey('');
      setShowKey(false);
      toast.success('OpenAI key saved');
    } catch {
      toast.error('Failed to save key');
    } finally {
      setBusy(false);
    }
  }

  async function saveModel(newModel: string) {
    setModel(newModel);
    setModelBusy(true);
    try {
      await authFetch('/api/settings/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: newModel }),
      });
      toast.success('Model updated');
    } catch {
      toast.error('Failed to save model');
    } finally {
      setModelBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm('Remove OpenAI API key?')) return;
    await authFetch('/api/settings/openai', { method: 'DELETE' });
    setHasKey(false);
    setMasked('');
    setKey('');
    toast.success('Key removed');
  }

  if (!loaded) return null;

  return (
    <Section title="AI Settings">
      <p className="text-xs text-muted-foreground -mt-1">
        Used by the Google Ads page to generate keyword and copy recommendations.{' '}
        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground transition-colors">Get an API key →</a>
      </p>

      {/* API Key */}
      {hasKey ? (
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-border bg-white/50 dark:bg-white/5">
          <Sparkles size={14} className="text-violet-500 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium">OpenAI key configured</p>
            <p className="text-xs text-muted-foreground font-mono">{masked}</p>
          </div>
          <Check size={14} className="text-emerald-500 shrink-0" />
          <button onClick={() => void remove()} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 cursor-pointer">
            <Trash2 size={13} />
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Sparkles size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type={showKey ? 'text' : 'password'}
              value={key}
              onChange={e => setKey(e.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              className={inputCls + ' pl-8 pr-10'}
            />
            <button
              type="button"
              onClick={() => setShowKey(v => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
              tabIndex={-1}
            >
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <button
            onClick={() => void saveKey()}
            disabled={busy || !key.trim()}
            className="flex items-center gap-1.5 h-10 px-4 rounded-xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}

      {/* Model selector */}
      <Field label="Model">
        <div className="relative">
          <select
            value={model}
            disabled={modelBusy}
            onChange={e => void saveModel(e.target.value)}
            className={inputCls + ' pr-8 disabled:opacity-60'}
          >
            {OPENAI_MODELS.map(m => (
              <option key={m.value} value={m.value}>{m.label} — {m.note}</option>
            ))}
          </select>
          {modelBusy && (
            <RefreshCw size={13} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground pointer-events-none" />
          )}
        </div>
      </Field>
    </Section>
  );
}

/* ── Google Reviews ─────────────────────────────────────────── */

function proxyImg(url: string, size = 'w200'): string {
  if (!url || !url.includes('googleusercontent.com')) return url;
  const sized = /=[swh]\d/.test(url) ? url : `${url}=${size}`;
  return `/api/proxy-image?url=${encodeURIComponent(sized)}`;
}

const REVIEW_TAGS: { value: ReviewTag; label: string }[] = [
  { value: 'food',       label: 'Food & Café' },
  { value: 'coworking',  label: 'Coworking' },
  { value: 'rooms',      label: 'Rooms' },
  { value: 'general',    label: 'General' },
];

function StarRow({ rating }: { rating: number }) {
  return (
    <div className="flex gap-0.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <Star key={i} size={11} className={i < rating ? 'fill-amber-400 text-amber-400' : 'text-border'} />
      ))}
    </div>
  );
}

function GoogleReviewsSection() {
  const [cfg, setCfg] = useState<Partial<GoogleReviewSettings>>({
    maxReviews: 50, mediaOnly: true, minRating: 4, cacheTtlHours: 720, checkIntervalHours: 24,
  });
  const [apiKey, setApiKey]     = useState('');
  const [showKey, setShowKey]   = useState(false);
  const [hasKey, setHasKey]     = useState(false);
  const [maskedKey, setMaskedKey] = useState('');
  const [loaded, setLoaded]     = useState(false);
  const [saving, setSaving]     = useState(false);
  const [fetching, setFetching] = useState(false);
  const [reviews, setReviews]   = useState<GoogleReview[]>([]);
  const [showManager, setShowManager] = useState(false);
  const [tagPopover, setTagPopover]   = useState<string | null>(null);

  useEffect(() => {
    authFetch('/api/reviews/settings')
      .then(r => r.json())
      .then((d: Partial<GoogleReviewSettings> & { hasKey?: boolean; maskedKey?: string }) => {
        setHasKey(d.hasKey ?? false);
        setMaskedKey(d.maskedKey ?? '');
        setCfg({
          placeId: d.placeId ?? '',
          maxReviews: d.maxReviews ?? 50,
          mediaOnly: d.mediaOnly ?? true,
          minRating: d.minRating ?? 4,
          cacheTtlHours: d.cacheTtlHours ?? 720,
          checkIntervalHours: d.checkIntervalHours ?? 24,
          fetchedAt: d.fetchedAt ?? undefined,
          nextCheckAt: d.nextCheckAt ?? undefined,
          totalFetched: d.totalFetched ?? 0,
        });
        setReviews(d.reviews ?? []);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  async function saveSettings() {
    setSaving(true);
    try {
      await authFetch('/api/reviews/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          placeId: cfg.placeId,
          maxReviews: cfg.maxReviews,
          mediaOnly: cfg.mediaOnly,
          minRating: cfg.minRating,
          cacheTtlHours: cfg.cacheTtlHours,
          checkIntervalHours: cfg.checkIntervalHours,
        }),
      });
      if (apiKey.trim()) {
        const k = apiKey.trim();
        setMaskedKey(k.length > 8 ? `${k.slice(0, 4)}...${k.slice(-4)}` : '****');
        setHasKey(true);
        setApiKey('');
      }
      toast.success('Reviews settings saved');
    } catch {
      toast.error('Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  async function fetchNow() {
    if (!hasKey && !apiKey.trim()) { toast.error('Save your API key first'); return; }
    if (!cfg.placeId?.trim()) { toast.error('Enter a Google Place ID first'); return; }
    if (!hasKey && apiKey.trim()) await saveSettings();
    setFetching(true);
    try {
      const res = await authFetch('/api/reviews/fetch', { method: 'POST' });
      const d = await res.json() as { ok?: boolean; added?: number; total?: number; message?: string };
      if (!res.ok) { toast.error(d.message ?? 'Fetch failed'); return; }
      toast.success(`Fetched — ${d.added} new review${d.added !== 1 ? 's' : ''} added (${d.total} total)`);
      // Reload reviews
      const updated = await authFetch('/api/reviews/settings').then(r => r.json()) as { reviews?: GoogleReview[] };
      setReviews(updated.reviews ?? []);
    } catch {
      toast.error('Fetch failed');
    } finally {
      setFetching(false);
    }
  }

  async function updateReview(reviewId: string, patch: { visible?: boolean; tags?: ReviewTag[]; approved?: boolean }) {
    await authFetch('/api/reviews/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewId, ...patch }),
    });
    setReviews(prev => prev.map(r => r.reviewId === reviewId ? { ...r, ...patch } : r));
  }

  if (!loaded) return null;

  return (
    <Section title="Google Reviews">
      <p className="text-xs text-muted-foreground -mt-1">
        Pull reviews from Google via Outcraper API, cache them in Firestore, and display them on the website.{' '}
        <a href="https://app.outscraper.com/api-key" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground transition-colors">Get an API key →</a>
      </p>

      {/* API Key */}
      <Field label="Outcraper API Key">
        {hasKey ? (
          <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-border bg-white/50 dark:bg-white/5">
            <Star size={14} className="text-amber-500 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">API key configured</p>
              <p className="text-xs text-muted-foreground font-mono">{maskedKey}</p>
            </div>
            <Check size={14} className="text-emerald-500 shrink-0" />
            <button onClick={() => { setHasKey(false); setMaskedKey(''); }} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 cursor-pointer">
              <Pencil size={13} />
            </button>
          </div>
        ) : (
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder="Paste Outcraper API key"
              autoComplete="off"
              className={inputCls + ' pr-10'}
            />
            <button
              type="button"
              onClick={() => setShowKey(v => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              tabIndex={-1}
            >
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        )}
      </Field>

      {/* Place ID */}
      <Field label="Google Place ID">
        <input
          value={cfg.placeId ?? ''}
          onChange={e => setCfg(p => ({ ...p, placeId: e.target.value }))}
          placeholder="ChIJ..."
          className={inputCls}
        />
        <p className="text-[11px] text-muted-foreground mt-1">Find your Place ID at <a href="https://developers.google.com/maps/documentation/places/web-service/place-id" target="_blank" rel="noopener noreferrer" className="underline">Google's Place ID Finder →</a></p>
      </Field>

      {/* Fetch Rules */}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Max Reviews to Fetch">
          <input
            type="number"
            min={1} max={100}
            value={cfg.maxReviews ?? 50}
            onChange={e => setCfg(p => ({ ...p, maxReviews: Number(e.target.value) }))}
            className={inputCls}
          />
        </Field>
        <Field label="Minimum Star Rating">
          <select
            value={cfg.minRating ?? 4}
            onChange={e => setCfg(p => ({ ...p, minRating: Number(e.target.value) }))}
            className={inputCls}
          >
            {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} star{n !== 1 ? 's' : ''} & above</option>)}
          </select>
        </Field>
        <Field label="Check for New Reviews (hours)">
          <input
            type="number"
            min={1}
            value={cfg.checkIntervalHours ?? 24}
            onChange={e => setCfg(p => ({ ...p, checkIntervalHours: Number(e.target.value) }))}
            className={inputCls}
          />
        </Field>
        <Field label="Full Re-fetch Cache (hours)">
          <input
            type="number"
            min={1}
            value={cfg.cacheTtlHours ?? 720}
            onChange={e => setCfg(p => ({ ...p, cacheTtlHours: Number(e.target.value) }))}
            className={inputCls}
          />
        </Field>
      </div>

      {/* Media Only toggle */}
      <label className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-border bg-white/50 dark:bg-white/5 cursor-pointer">
        <input
          type="checkbox"
          checked={cfg.mediaOnly ?? true}
          onChange={e => setCfg(p => ({ ...p, mediaOnly: e.target.checked }))}
          className="w-4 h-4 accent-primary"
        />
        <div>
          <p className="text-sm font-medium">Media only</p>
          <p className="text-xs text-muted-foreground">Only store reviews that include photos</p>
        </div>
      </label>

      {/* Status */}
      {cfg.fetchedAt && (
        <div className="text-xs text-muted-foreground px-1">
          Last fetched: {new Date(cfg.fetchedAt).toLocaleString()} · {cfg.totalFetched ?? 0} reviews stored
          {cfg.nextCheckAt && <> · Next check: {new Date(cfg.nextCheckAt).toLocaleString()}</>}
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-2">
        <button
          onClick={() => void saveSettings()}
          disabled={saving}
          className="flex items-center gap-1.5 h-10 px-4 rounded-xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
        >
          {saving ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
          Save Settings
        </button>
        <button
          onClick={() => void fetchNow()}
          disabled={fetching}
          className="flex items-center gap-1.5 h-10 px-4 rounded-xl text-sm font-semibold border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 transition-all cursor-pointer"
        >
          {fetching ? <RefreshCw size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          Fetch Now
        </button>
      </div>

      {/* Reviews Manager */}
      {reviews.length > 0 && (
        <div className="border border-border rounded-2xl overflow-hidden">
          <button
            onClick={() => setShowManager(v => !v)}
            className="flex items-center justify-between w-full px-4 py-3 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Tag size={14} className="text-muted-foreground" />
              Manage Reviews ({reviews.length})
            </span>
            {showManager ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          {showManager && (
            <div className="border-t border-border">
              {/* Bulk actions */}
              <div className="flex gap-2 px-4 py-2 border-b border-border bg-black/3 dark:bg-white/3">
                <button onClick={() => void Promise.all(reviews.map(r => updateReview(r.reviewId, { visible: true })))} className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">Show all</button>
                <button onClick={() => void Promise.all(reviews.map(r => updateReview(r.reviewId, { visible: false })))} className="text-xs px-2.5 py-1 rounded-lg border border-border hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">Hide all</button>
              </div>

              <div className="divide-y divide-border max-h-[500px] overflow-y-auto">
                {reviews.map(review => (
                  <div key={review.reviewId} className="flex items-start gap-3 px-4 py-3">
                    {/* Photo thumbnail */}
                    {review.photos[0] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={proxyImg(review.photos[0])} alt="" className="w-14 h-10 object-cover rounded-lg shrink-0" />
                    ) : (
                      <div className="w-14 h-10 rounded-lg bg-black/10 dark:bg-white/10 shrink-0 flex items-center justify-center">
                        <ImageIcon size={14} className="text-muted-foreground" />
                      </div>
                    )}

                    {/* Content */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-0.5">
                        <StarRow rating={review.rating} />
                        <span className="text-xs font-medium truncate">{review.authorName}</span>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2">{review.text}</p>

                      {/* Tags */}
                      <div className="relative mt-1.5 flex flex-wrap gap-1">
                        {REVIEW_TAGS.map(t => (
                          <button
                            key={t.value}
                            onClick={() => {
                              const current = review.tags ?? [];
                              const next = current.includes(t.value)
                                ? current.filter(x => x !== t.value)
                                : [...current, t.value];
                              void updateReview(review.reviewId, { tags: next });
                            }}
                            className={`text-[10px] px-1.5 py-0.5 rounded-md border transition-colors cursor-pointer ${
                              review.tags?.includes(t.value)
                                ? 'bg-primary/10 border-primary/30 text-primary font-medium'
                                : 'border-border text-muted-foreground hover:border-primary/40'
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                        {tagPopover === review.reviewId && (
                          <div className="hidden" onClick={() => setTagPopover(null)} />
                        )}
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      {/* Visible toggle */}
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={review.visible}
                          onChange={e => void updateReview(review.reviewId, { visible: e.target.checked })}
                          className="w-3.5 h-3.5 accent-primary"
                        />
                        <span className="text-[11px] text-muted-foreground">Visible</span>
                      </label>
                      {/* Approved toggle */}
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={review.approved}
                          onChange={e => void updateReview(review.reviewId, { approved: e.target.checked })}
                          className="w-3.5 h-3.5 accent-primary"
                        />
                        <span className="text-[11px] text-muted-foreground">Approved</span>
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

/* ── LLMs / AI Context Files ────────────────────────────────── */

const LLMS_SHORT_DEFAULT = `# Denz — Coworking Café in Phuket, Thailand

> Denz is a modern coworking café in Kathu, Phuket, Thailand. We offer flexible hot desk and dedicated desk coworking, private offices, hotel-style accommodation rooms, a full café menu with Thai and international food, and equipment rentals — all in one place. Rated 5.0 stars on Google (150+ reviews). Open Monday to Friday, 10:00 AM – 11:30 PM.

## Key Information

- **Location:** Soi 4, Soi Khuanyang, Kathu, Pa Tong, Phuket 83120, Thailand
- **GPS:** 7.9044°N, 98.3181°E
- **WiFi:** 1 Gbps fibre (dual lines), included with all coworking packages
- **Open:** Monday – Friday, 10:00 AM – 11:30 PM (coworking); café and rooms available daily
- **Phone:** +66 63 917 7720
- **Google Rating:** 5.0 stars (150+ reviews)
- **Instagram:** @denzphuket
- **Facebook:** /denzphuket

## Key Pages

- [Home](https://denzphuket.com/): Overview of coworking, café, rooms and guides
- [Coworking in Phuket](https://denzphuket.com/coworking): Hot desks, dedicated desks, private offices — full pricing and packages from ฿200/day
- [Hotel Rooms](https://denzphuket.com/rooms): Comfortable rooms above the café with Patong Bay views and gigabit WiFi
- [Café Menu](https://denzphuket.com/menu): Full Thai & western food menu with pricing
- [Phuket Guides](https://denzphuket.com/guide): Travel and lifestyle guides for digital nomads and visitors in Phuket
- [Contact & Directions](https://denzphuket.com/contact): Address, map, and how to find Denz
- [Order Online](https://denzphuket.com/order): Order food and drinks for pickup

## Popular Guide Articles

- [Coworking Phuket Guide](https://denzphuket.com/guide/coworking-phuket): Ranked guide to all coworking spaces in Phuket
- [Best Time to Visit Phuket](https://denzphuket.com/guide/best-time-to-visit-phuket): Month-by-month weather and events guide
- [How to Work Remotely in Phuket](https://denzphuket.com/guide/how-to-work-remotely-in-phuket-thailand): Practical remote work guide for digital nomads

## Coworking

Flexible desk coworking in Phuket. Hot desks from ฿200/day (no-desk, café seating) or ฿300/day (standard hot desk). Dedicated desk reservations from ฿400/day. Private offices from ฿200/hour or ฿1,400/day. Weekly, monthly, 3-month, 6-month, and yearly passes available for all desk types. Equipment includes adjustable standing desks, external monitors (24", 27", 34", 49" ultrawide, dual-screen setups), Mac Mini rentals, printing (฿10/page), lockers, and ergonomic chairs.

## Rooms

Three accommodation rooms on-site, each with Patong Bay or mountain views and 1 Gbps WiFi:
- Room 1 — King Deluxe: Height-adjustable standing desk, ergonomic chair, 50" Smart TV, in-room safe, fridge, kettle
- Room 2 — Queen Standard: Work setup, business WiFi, Patong Bay views, direct café access
- Room 3 — Queen Deluxe: Largest room, premium finishings, sweeping bay views, standing desk, 50" Smart TV

All room stays include a complimentary daily hot desk pass at the café.

## Café

Full Thai and western food menu. Kitchen open 11:00 AM – 10:00 PM. Specialities include: cashew chicken, Pad Thai, Tom Yum, green curry, burgers, sandwiches, salads, specialty coffee, and smoothies. No outside food or drink.

## Amenities

1 Gbps fibre WiFi (dual lines) · Free coffee & tea · Free drinking water · Printing & scanning · Lockers · Standing desks · External monitors · Mac Mini rentals · Air conditioning · Panoramic Patong Bay views · 5 resident French Bulldogs · Podcast & video studio · On-site café & kitchen

## Unique Features

- 5 resident French Bulldogs (Denz is famous for them)
- Panoramic views of Patong Bay from both coworking area and terrace
- 1000/1000 Mbps gigabit business WiFi with backup line
- Private podcast and video studio available for hire
- One of the highest-rated coworking spaces in Phuket (5.0 stars, 150+ reviews)`;

const LLMS_FULL_DEFAULT = `# Denz — Full Business Profile

## Business Overview

Denz is a coworking café located in Kathu, Phuket, Thailand, on Patong Hill — between Patong Beach and Kathu town. The business serves digital nomads, remote workers, freelancers, entrepreneurs, and travellers who want a productive and comfortable workspace, good food, and a great atmosphere. Denz is one of the most highly rated coworking spaces on Phuket island, with a 5.0 star Google rating from over 150 reviews.

**Type:** Coworking café (hybrid: coworking space + café + guest rooms)
**Address:** Soi 4, Soi Khuanyang, Kathu, Pa Tong, Phuket 83120, Thailand
**GPS:** 7.9044°N, 98.3181°E
**Phone:** +66 63 917 7720
**Website:** https://denzphuket.com
**Instagram:** @denzphuket
**Facebook:** /denzphuket
**Google Maps:** https://maps.app.goo.gl/DvhWG46V5XLVdurTA

## Opening Hours

**Coworking & Café:** Monday – Friday, 10:00 AM – 11:30 PM
**Kitchen:** 11:00 AM – 10:00 PM
**Rooms:** Available daily (check-in by arrangement)
**Weekends:** Closed for coworking; available on request

## Google Rating

5.0 stars out of 5 — 150+ reviews on Google Maps

## Coworking Packages

### Hot Desk (No Desk — Café Seating)
Flexible café seating: window bar, balcony, sofas, dining tables. Ideal for writers, casual workers, and anyone who prefers moving around.
- Day: ฿200
- Week: ฿800
- Month: ฿2,500
- 3 months: ฿7,000
- 6 months: ฿12,500
- Year: ฿7,200

### Hot Desk (Standard Window Desk)
Window desk with ergonomic chair. Walk-in, first-come first-served.
- Day: ฿300
- Week: ฿1,200
- Month: ฿3,600
- 3 months: ฿10,800
- 6 months: ฿18,000
- Year: ฿30,000

Dedicated (reserved seat):
- Day: ฿400 | Week: ฿1,600 | Month: ฿4,800 | 3 months: ฿14,000

### Desk + 24" Monitor
Standard desk with 24-inch external monitor.
- Day: ฿400 (walk-in) / ฿500 (dedicated)
- Month: ฿6,000 (dedicated)

### Desk + Dual 24" Monitors
Standard desk with two 24-inch curved monitors side by side.
- Day: ฿450 (walk-in) / ฿550 (dedicated)
- Month: ฿6,600 (dedicated)

### Standup Desk + 27" Monitor
Height-adjustable sit-stand desk with 27-inch monitor.
- Day: ฿450 (walk-in) / ฿550 (dedicated)
- Month: ฿6,600 (dedicated)

### Standup Desk + 34" Ultrawide
Height-adjustable desk with 34-inch ultrawide curved monitor.
- Day: ฿500 (walk-in) / ฿600 (dedicated)
- Month: ฿7,200 (dedicated)

### Standup Desk + Dual 27" Monitors
Height-adjustable desk with two 27-inch wide-format monitors.
- Day: ฿500 (walk-in) / ฿600 (dedicated)
- Month: ฿7,200 (dedicated)

### Desk + 49" Ultrawide
Standard sitting desk with 49-inch ultrawide curved monitor.
- Day: ฿500 (walk-in) / ฿600 (dedicated)
- Month: ฿7,200 (dedicated)

### Private Office
Fully enclosed, air-conditioned private room for 1–4 people. Ideal for calls, confidential work, team meetings.
- Hour: ฿200
- Day: ฿1,400
- Week: ฿6,000
- Month: ฿23,000
- 3 months: ฿65,000
- 6 months: ฿125,000
- Year: ฿235,000

## Included with All Coworking Packages

- 1 Gbps fibre WiFi (dual lines, business-grade)
- Free coffee and tea
- Free drinking water
- Air conditioning
- Access to café menu (food charged separately)

## Additional Equipment

- Mac Mini rentals: 2 units available, bookable online
- Printing: ฿10 per page (black & white and colour)
- Lockers available
- Personal desk fans at all desk stations

## Podcast & Video Studio

Private soundproofed studio available for hire. Suitable for podcast recording, video content creation, online interviews. Contact for pricing and availability.

## Guest Rooms (WorkStay)

Three rooms available above the café, each with Patong Bay or mountain views.

### Room 1 — King Deluxe
Height-adjustable standing desk, ergonomic chair, 50" Smart TV with Netflix, in-room safe, fridge, kettle, Patong Bay views. Includes daily hot desk pass.

### Room 2 — Queen Standard
Private work setup, business-grade WiFi, Patong Bay views, direct café access. Includes daily hot desk pass.

### Room 3 — Queen Deluxe (Superior)
Largest room, premium finishings, sweeping Patong Bay sunset views, standing desk, 50" Smart TV, full café access. Includes daily hot desk pass.

All rooms include:
- 1000/1000 Mbps gigabit business WiFi (with backup line)
- Air conditioning
- Complimentary daily hot desk pass at the café (฿200/day value)

## Café Menu Highlights

**Thai food:** Pad Thai, Tom Yum soup, green curry, massaman curry, cashew chicken, Isaan dishes, som tam, mango sticky rice
**Western food:** Burgers (frequently cited as best burger in Patong), sandwiches, salads, bowls, wraps, roast chicken
**Coffee:** Specialty coffee with nut milk options (oat, almond), caramel, cinnamon, honey variations
**Drinks:** Smoothies, fresh juices, teas, soft drinks

Kitchen hours: 11:00 AM – 10:00 PM
No outside food or drink permitted.

## Notable Features

- **5 resident French Bulldogs** — Denz is famous for its friendly bulldogs and frequently mentioned in reviews
- **Panoramic Patong Bay views** from the coworking terrace and most seating areas
- **Business-grade dual-line internet** — 1000/1000 Mbps with automatic failover
- **Highest-rated coworking café in Phuket** — 5.0 stars on Google
- **Ergonomic workstations** — standing desks, external monitors from 24" to 49"
- **Private offices** for meetings and focused work

## Getting There

**From Patong Beach:** Head towards Kathu, go up the hill with the multiple bends, pass Wyndham Sea Pearl Resort on the left, descend the hill. At the bottom — just before it climbs again past the Patong City sign — look for Patong Rescue Center on your left. Turn right into Soi Khuanyang. Drive straight ahead past several smaller streets (Soi) and speed bumps. Denz is on the left, up Soi 4.

**From Kathu:** Head towards Patong, go up the sharp hill with multiple bends, pass the Patong City sign on the right, pass Pun Thao Kong Shrine at the top (locals beep 3 times). Descend toward Patong — look for Patong Rescue Center on your right. Turn left into Soi Khuanyang. Drive straight ahead past several Sois and speed bumps. Denz is on the left up Soi 4.

**Parking:** Available at the front and side of the building.

## Frequently Asked Questions

**How much does coworking cost?**
From ฿200/day for café seating (No Desk), ฿300/day for a standard hot desk, ฿400/day for a dedicated hot desk. Private office from ฿200/hour.

**What are the opening hours?**
Monday–Friday, 10:00 AM – 11:30 PM. Kitchen open 11:00 AM – 10:00 PM. Closed Saturdays and Sundays (available on request).

**Is WiFi fast enough for video calls?**
Yes. Denz runs dual 1000/1000 Mbps fibre lines with automatic failover. Widely considered to have the best coworking internet in Phuket.

**Can I bring my laptop?**
Yes. You can also rent a Mac Mini by the hour if needed.

**Are there external monitors?**
Yes — 10 external monitors available (24", 27", 34" ultrawide, 49" ultrawide, dual-screen setups). Some desk packages include monitors; others allow add-on rental.

**Can I just eat without coworking?**
Yes. Anyone can visit to eat and drink. If you plan to work during your visit, a coworking pass is required (from ฿200/day).

**Do you have parking?**
Yes, parking at the front and side of the building.

**Can I bring my pet?**
Check with staff. Denz has 5 resident French Bulldogs so the environment is pet-adjacent — ask ahead.

**Is there a podcast studio?**
Yes. A private studio is available for podcasting, video recording, and online interviews.

**Do rooms include WiFi?**
Yes. All rooms have 1000/1000 Mbps gigabit WiFi and a backup line.

**Do guests get free coworking?**
Yes. All room stays include a complimentary daily hot desk pass (value ฿200/day per person).

## About Denz

Denz was founded as a combined coworking and café concept to serve the growing community of digital nomads and remote workers on Phuket island. The name "Denz" reflects the dense, connected community of people who work from the space. The venue is known for its laid-back but productive atmosphere, its team of French Bulldogs, and consistently excellent food alongside one of the island's fastest internet connections.

## Contact

- **Website:** https://denzphuket.com
- **Phone:** +66 63 917 7720
- **Instagram:** https://instagram.com/denzphuket
- **Facebook:** https://facebook.com/denzphuket
- **Google Maps:** https://maps.app.goo.gl/DvhWG46V5XLVdurTA`;

function LlmsSection() {
  const [short, setShort] = useState('');
  const [full,  setFull]  = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    authFetch('/api/pages/llms')
      .then(r => r.json())
      .then((d: { short?: string; full?: string }) => {
        setShort(d.short || LLMS_SHORT_DEFAULT);
        setFull(d.full || LLMS_FULL_DEFAULT);
        setLoaded(true);
      })
      .catch(() => {
        setShort(LLMS_SHORT_DEFAULT);
        setFull(LLMS_FULL_DEFAULT);
        setLoaded(true);
      });
  }, []);

  async function save() {
    setSaving(true);
    try {
      const res = await authFetch('/api/pages/llms', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ short, full }),
      });
      if (!res.ok) throw new Error('save failed');
      toast.success('LLMs files saved');
    } catch {
      toast.error('Failed to save');
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return null;

  return (
    <Section title="LLMs / AI Context Files">
      <p className="text-xs text-muted-foreground -mt-1">
        Plain-text files served at <code className="font-mono">/llms.txt</code> and <code className="font-mono">/llms-full.txt</code> on the website. AI search engines use these to understand your business.
      </p>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">llms.txt <span className="text-xs font-normal text-muted-foreground">— concise summary</span></p>
            <span className="text-xs text-muted-foreground tabular-nums">{short.length} chars</span>
          </div>
          <textarea
            value={short}
            onChange={e => setShort(e.target.value)}
            rows={10}
            spellCheck={false}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">llms-full.txt <span className="text-xs font-normal text-muted-foreground">— full business profile</span></p>
            <span className="text-xs text-muted-foreground tabular-nums">{full.length} chars</span>
          </div>
          <textarea
            value={full}
            onChange={e => setFull(e.target.value)}
            rows={16}
            spellCheck={false}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          />
        </div>
        <button
          onClick={() => void save()}
          disabled={saving}
          className="flex items-center gap-1.5 h-10 px-4 rounded-xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
        >
          {saving ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
          Save LLMs Files
        </button>
      </div>
    </Section>
  );
}

/* ── Modifier Groups CRUD ──────────────────────────────────── */

function ModifierGroupsSection() {
  const groups = useModifierGroups();
  const [editing, setEditing] = useState<ModifierGroup | null>(null);
  const me = useCurrentStaff();

  function startNew() {
    setEditing({
      id: newId('mg'),
      name: '',
      type: 'single',
      required: false,
      options: [{ id: newId('mo'), name: '', priceDelta: 0 }],
    });
  }

  async function archive(g: ModifierGroup) {
    const ok = await confirm({
      title: `Archive “${g.name}”?`,
      message: 'Existing tabs will keep their existing modifiers, but new orders will not show this group.',
      confirmLabel: 'Archive',
      danger: true,
    });
    if (!ok) return;
    getStore().modifierGroups.set(prev => prev.map(x => x.id === g.id ? { ...x, archived: true } : x));
    getStore().log('modifier.delete', g.name, me?.id);
    toast.success('Group archived');
  }

  function unarchive(g: ModifierGroup) {
    getStore().modifierGroups.set(prev => prev.map(x => x.id === g.id ? { ...x, archived: false } : x));
    toast.success('Group restored');
  }

  return (
    <Section
      title="Modifier groups"
      action={
        <button onClick={startNew} className="flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
          <Plus size={12} /> Add group
        </button>
      }
    >
      <p className="text-xs text-muted-foreground -mt-1">Shared option lists (size, milk, extras…) you can attach to any product in Menu.</p>
      <div className="rounded-xl border border-border bg-white/50 dark:bg-white/3 divide-y divide-border">
        {groups.length === 0 && <p className="text-xs text-muted-foreground px-3 py-3">No groups yet.</p>}
        {groups.map(g => (
          <div key={g.id} className="flex items-center gap-3 px-3 py-2.5">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">
                {g.name || <span className="italic text-muted-foreground">Untitled</span>}
                {g.archived && <span className="ml-2 text-[10px] uppercase font-bold text-muted-foreground">archived</span>}
              </p>
              <p className="text-xs text-muted-foreground truncate">
                {g.type === 'single' ? `single${g.required ? ' · required' : ''}` : 'multi · optional'} · {g.options.filter(o => !o.archived).length} option{g.options.length === 1 ? '' : 's'}
              </p>
            </div>
            <button onClick={() => setEditing(g)} aria-label={`Edit ${g.name}`} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer">
              <Pencil size={13} />
            </button>
            {g.archived ? (
              <button onClick={() => unarchive(g)} className="h-8 px-2.5 rounded-lg text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
                Restore
              </button>
            ) : (
              <button onClick={() => archive(g)} aria-label={`Archive ${g.name}`} className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 cursor-pointer">
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
      </div>

      {editing && (
        <ModifierGroupDialog
          group={editing}
          onClose={() => setEditing(null)}
          onSave={(g) => {
            getStore().modifierGroups.set(prev => {
              const idx = prev.findIndex(x => x.id === g.id);
              if (idx === -1) return [...prev, g];
              const next = prev.slice();
              next[idx] = g;
              return next;
            });
            getStore().log(groups.some(x => x.id === g.id) ? 'modifier.update' : 'modifier.create', g.name, me?.id);
            toast.success('Group saved');
            setEditing(null);
          }}
        />
      )}
    </Section>
  );
}

interface ModifierGroupDialogProps {
  group: ModifierGroup;
  onClose: () => void;
  onSave: (g: ModifierGroup) => void;
}

function ModifierGroupDialog({ group, onClose, onSave }: ModifierGroupDialogProps) {
  const [form, setForm] = useState<ModifierGroup>(group);

  function patchOption(id: string, patch: Partial<ModifierOption>) {
    setForm(f => ({ ...f, options: f.options.map(o => o.id === id ? { ...o, ...patch } : o) }));
  }
  function addOption() {
    setForm(f => ({ ...f, options: [...f.options, { id: newId('mo'), name: '', priceDelta: 0 }] }));
  }
  function removeOption(id: string) {
    setForm(f => ({
      ...f,
      options: f.options.filter(o => o.id !== id),
      defaultOptionId: f.defaultOptionId === id ? undefined : f.defaultOptionId,
    }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Name required'); return; }
    const opts = form.options
      .map(o => ({ ...o, name: o.name.trim() }))
      .filter(o => o.name.length > 0);
    if (opts.length === 0) { toast.error('At least one option required'); return; }
    if (form.type === 'single' && form.required && !opts.some(o => o.id === form.defaultOptionId)) {
      // Fall back to first option as default if none chosen
      onSave({ ...form, name: form.name.trim(), options: opts, defaultOptionId: opts[0].id });
      return;
    }
    onSave({ ...form, name: form.name.trim(), options: opts });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-md glass-strong rounded-3xl p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-semibold">Modifier group</h2>

        <Field label="Name">
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} autoFocus className={inputCls} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <select
              value={form.type}
              onChange={e => setForm({ ...form, type: e.target.value as ModifierGroup['type'] })}
              className={inputCls}
            >
              <option value="single">Single (radio)</option>
              <option value="multi">Multi (checkbox)</option>
            </select>
          </Field>
          {form.type === 'single' && (
            <Field label="Required">
              <label className="flex items-center gap-2 h-10 px-3 rounded-xl border border-border bg-black/5 dark:bg-white/5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!form.required}
                  onChange={e => setForm({ ...form, required: e.target.checked })}
                  className="w-4 h-4 accent-primary"
                />
                <span className="text-sm">Customer must pick one</span>
              </label>
            </Field>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Options</span>
            <button type="button" onClick={addOption} className="flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
              <Plus size={11} /> Add option
            </button>
          </div>
          <div className="space-y-1.5">
            {form.options.map(o => (
              <div key={o.id} className="flex items-center gap-2">
                {form.type === 'single' && (
                  <input
                    type="radio"
                    name="default-opt"
                    aria-label="Default"
                    checked={form.defaultOptionId === o.id}
                    onChange={() => setForm({ ...form, defaultOptionId: o.id })}
                    className="w-4 h-4 accent-primary"
                  />
                )}
                <input
                  value={o.name}
                  onChange={e => patchOption(o.id, { name: e.target.value })}
                  placeholder="Option name"
                  className="flex-1 h-9 px-3 rounded-xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring"
                />
                <button
                  type="button"
                  onClick={() => removeOption(o.id)}
                  aria-label="Remove option"
                  className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 cursor-pointer"
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
          {form.type === 'single' && (
            <p className="text-[11px] text-muted-foreground">Tip: select the radio next to an option to make it the default.</p>
          )}
        </div>

        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 h-11 rounded-2xl text-sm font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 active:scale-95 transition-all cursor-pointer">Cancel</button>
          <button type="submit" className="flex-1 h-11 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer">Save</button>
        </div>
      </form>
    </div>
  );
}


