// ─────────────────────────────────────────────────────────────────
// Who may call which POS API area — the ONE place to change roles.
// Server-side source of truth for a user's role is the Admin-only
// `staff-access/{uid}` doc (see lib/server-auth.ts), never the
// client-writable `staff` slice.
// ─────────────────────────────────────────────────────────────────

export type AccessRole = 'manager' | 'staff';

/** Firestore collection holding the staff allow-list (Admin SDK writes only). */
export const STAFF_ACCESS_COLLECTION = 'staff-access';

export interface StaffAccessDoc {
  role: AccessRole;
  staffId: string;
  name: string;
  email: string;
  active: boolean;
  updatedAt: string;
}

export const API_ACCESS = {
  // Manager-only
  gmail:      'manager',
  ads:        'manager',
  analytics:  'manager',
  gsc:        'manager',
  oauth:      'manager',   // Gmail / Ads connect + disconnect
  settings:   'manager',   // website config, OpenAI, Google Reviews config
  llms:       'manager',   // the llms.txt editor (page-content/llms)
  staffAdmin: 'manager',   // create / edit / archive staff logins

  // Any active staff
  blog:       'staff',
  pages:      'staff',
} as const satisfies Record<string, AccessRole>;

export type ApiArea = keyof typeof API_ACCESS;
