import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator, doc, getDoc } from 'firebase/firestore';
import { STAFF_ACCESS_COLLECTION } from './access';
import {
  getAuth, signInWithEmailAndPassword, signOut as fbSignOut,
  onAuthStateChanged,
  browserLocalPersistence, setPersistence, sendPasswordResetEmail, connectAuthEmulator,
} from 'firebase/auth';

const PROD_CONFIG = {
  apiKey: "AIzaSyBPlZwgurjfYWz7IocIoGCmlpIEFaYiMKo",
  authDomain: "denz-pos.firebaseapp.com",
  projectId: "denz-pos",
  storageBucket: "denz-pos.firebasestorage.app",
  messagingSenderId: "709054640574",
  appId: "1:709054640574:web:e323c7895c34bb4d8489ef",
};

// Local testing only: `NEXT_PUBLIC_USE_FIREBASE_EMULATORS=1 next dev` points the
// client at the Auth/Firestore emulators under a `demo-` project id, which can
// never reach the real denz-pos project. Never set in production builds.
const USE_EMULATORS = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS === '1';

export const firebaseConfig = USE_EMULATORS
  ? { ...PROD_CONFIG, apiKey: 'demo-key', authDomain: 'demo-denz.firebaseapp.com', projectId: 'demo-denz' }
  : PROD_CONFIG;

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

if (USE_EMULATORS) {
  try {
    const fsPort = Number(process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_PORT ?? 8080);
    const authPort = Number(process.env.NEXT_PUBLIC_AUTH_EMULATOR_PORT ?? 9099);
    connectFirestoreEmulator(db, '127.0.0.1', fsPort);
    connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
  } catch { /* already connected (hot reload) */ }
}

// Persist session in localStorage so it survives page reloads
if (typeof window !== 'undefined') {
  setPersistence(auth, browserLocalPersistence).catch(() => {});
}

/** Sign in with email + password. */
export function signIn(email: string, password: string) {
  return signInWithEmailAndPassword(auth, email, password);
}

/** Fully sign out the current Firebase user. */
export function signOut() {
  return fbSignOut(auth);
}

/** Subscribe to Firebase auth state changes. Returns an unsubscribe function. */
export function onAuthChanged(cb: (uid: string | null) => void) {
  return onAuthStateChanged(auth, u => cb(u?.uid ?? null));
}

/** Send a password reset email to the given address. */
export function sendPasswordReset(email: string) {
  return sendPasswordResetEmail(auth, email);
}

/**
 * Is this login on the staff allow-list? Under the locked-down rules a user can
 * read their own `staff-access/{uid}` doc: missing/inactive → not staff.
 * Under the OLD rules that read is denied → treat as staff (legacy behaviour).
 * Offline / other errors → true: the Firestore rules still protect the data,
 * and the offline-first store must keep working without a network.
 */
async function isAllowListed(uid: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, STAFF_ACCESS_COLLECTION, uid));
    return snap.exists() && snap.data()?.active === true;
  } catch {
    return true;
  }
}

/**
 * Resolves once a signed-in, ALLOW-LISTED user is present. The store waits on
 * this before connecting its Firestore listeners, so a non-staff login (e.g. a
 * website customer rejected by the LoginForm) never attaches listeners that
 * fail with permission-denied — which used to leave a later staff login on the
 * same page stuck until reload.
 */
export function ensureAuth(): Promise<void> {
  return new Promise(resolve => {
    let done = false;
    const unsub = onAuthStateChanged(auth, async user => {
      if (done || !user) return;
      if (await isAllowListed(user.uid)) {
        done = true;
        unsub();
        resolve();
      }
      // Not staff — keep listening; the next sign-in may be a staff login.
    });
  });
}
