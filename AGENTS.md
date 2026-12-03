<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Denz MCP

A local MCP server (`denz-mcp`) is available and connected. Use it to read and write live Firestore data instead of hardcoding values or guessing.

**Available tool groups:**

- `mcp__denz__menu_*` — menu items (food, drinks, etc.)
- `mcp__denz__rooms_*` — hotel rooms and seasonal pricing
- `mcp__denz__spaces_*` — coworking desks and private offices
- `mcp__denz__blog_*` — blog posts, categories, and tags

**When to use it:**
- Seeding UI with real data (prices, names, descriptions)
- Verifying what's actually stored before making changes
- Creating or updating content as part of a feature

**Source:** `/Users/00jdsimpson/Documents/CoDicts/Code/Denz MCP`

## Security (v1.13.0+)

- **Staff = `staff-access/{uid}`** (Admin SDK writes only; seeded by `scripts/seed-staff-access.mjs`, maintained by `POST /api/staff/access`). A Firebase login alone is NOT staff — website customers share this Firebase project.
- **Every new `app/api/**` route must start with** `const gate = await requireAccess(request, '<area>'); if (!gate.ok) return gate.response;` (`lib/server-auth.ts`). Add/choose the area and its role in `lib/access.ts`. Client calls use `authFetch()` from `lib/authFetch.ts`.
- New Firestore collections need a rule in `firestore.rules` using `isStaff()` for writes; never make `tabs`, `stays`, `staff`, `customers` public. `venue-settings/*` and `page-content` are **Admin SDK only** (secrets / manager-gated content) — reach them through API routes, never the client SDK. Staff logins bind only by `firebaseUid` or a verified email.
- Never trust prices/names in `website-orders`; use `webOrderLines()` (catalogue prices). Run `bash tests/rules/run.sh` and `npm run test:api` after changing rules or routes.
- Kitchen View (separate app, anonymous auth) is retired — use the POS `/kds` page.
