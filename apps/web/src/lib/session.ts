/**
 * One sign-out at a time.
 * A 401 used to clear the cache, which started the same queries again, which
 * 401'd again. The flag stops that after the first time.
 * Login calls allowSignIn() so the next visit can load the shop.
 */
let signedOut = false;
let action: (() => void) | null = null;
const listeners = new Set<() => void>();

export function isSignedOut(): boolean {
  return signedOut;
}

export function subscribeSignedOut(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Registered by the router so sign-out can drop cached data and leave the shop. */
export function setSignOutAction(next: () => void): void {
  action = next;
}

export function allowSignIn(): void {
  signedOut = false;
  for (const listener of listeners) listener();
}

export function forceSignOut(): void {
  if (signedOut) return;
  signedOut = true;
  for (const listener of listeners) listener();
  action?.();
}
