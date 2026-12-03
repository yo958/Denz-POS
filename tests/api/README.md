# API gate smoke test

```bash
npm run test:api     # = bash tests/api/run.sh
```

Starts the Firestore + Auth emulators in Docker, runs `next dev` on :3011 against them with a
throwaway service-account key (project `demo-denz`), then `smoke.mjs` checks every gated route
(no token / junk token / customer / anonymous / archived / staff / manager), OAuth `state`,
staff admin create + revoke, the reviews-key move, and `scripts/seed-staff-access.mjs`
(dry run + write). Needs Docker and ports 8080, 9099, 3011 free. Never touches `denz-pos`.
