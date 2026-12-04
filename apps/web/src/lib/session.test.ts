import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, api } from './api.js';
import { allowSignIn, forceSignOut, isSignedOut, setSignOutAction } from './session.js';

afterEach(() => {
  allowSignIn();
});

describe('sign-out guard', () => {
  it('runs the sign-out action once', () => {
    let calls = 0;
    setSignOutAction(() => {
      calls += 1;
    });
    forceSignOut();
    forceSignOut();
    expect(calls).toBe(1);
    expect(isSignedOut()).toBe(true);
  });

  it('does not send another request after the first 401', async () => {
    let fetches = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    setSignOutAction(() => undefined);
    try {
      await expect(api('/api/products')).rejects.toBeInstanceOf(ApiError);
      await expect(api('/api/dashboard')).rejects.toBeInstanceOf(ApiError);
      expect(fetches).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
  });
});
