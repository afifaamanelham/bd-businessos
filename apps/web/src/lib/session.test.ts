import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, api, signOut } from './api.js';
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

  it('loads a fresh csrf token and leaves only after logout returns 204', async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/auth/csrf')) {
        return new Response(JSON.stringify({ csrfToken: 'fresh-token' }), { status: 200 });
      }
      const header = new Headers(init?.headers).get('x-csrf-token');
      if (header !== 'fresh-token') {
        return new Response(JSON.stringify({ error: { code: 'CSRF', message: 'no' } }), { status: 403 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    let left = 0;
    setSignOutAction(() => {
      left += 1;
    });
    try {
      await signOut();
      expect(calls.some((url) => url.endsWith('/api/auth/csrf'))).toBe(true);
      expect(calls.some((url) => url.endsWith('/api/auth/logout'))).toBe(true);
      expect(left).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('stays signed in when logout is rejected', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/auth/csrf')) {
        return new Response(JSON.stringify({ csrfToken: 'fresh-token' }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: 'LOGOUT_FAILED', message: 'no' } }), { status: 500 });
    }) as typeof fetch;
    let left = 0;
    setSignOutAction(() => {
      left += 1;
    });
    try {
      await expect(signOut()).rejects.toBeInstanceOf(ApiError);
      expect(left).toBe(0);
      expect(isSignedOut()).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });
});
