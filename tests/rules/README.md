# Firestore rules tests

```bash
bash tests/rules/run.sh
```

Runs `rules.test.mjs` against the Firestore emulator inside Docker (the emulator needs Java 21).
Covers website customer, anonymous, unauthenticated and deactivated users vs staff and managers,
plus website-order create/list rules. Uses a `demo-` project id, so it never touches `denz-pos`.
To check the suite catches the old holes: `git show main:firestore.rules > tests/rules/.old.rules`
then `RULES_FILE=/repo/tests/rules/.old.rules bash tests/rules/run.sh` (should fail ~23 tests).
