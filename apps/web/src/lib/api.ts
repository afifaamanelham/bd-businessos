import { forceSignOut, isSignedOut } from './session.js';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let csrfToken: string | null = null;

export function rememberCsrf(token: string): void {
  csrfToken = token;
}

export function clearCsrf(): void {
  csrfToken = null;
}

function isPublicAuth(path: string, method: string): boolean {
  if (path === '/api/auth/csrf' && method === 'GET') return true;
  return (
    method === 'POST' &&
    (path === '/api/auth/login' ||
      path === '/api/auth/register' ||
      path === '/api/auth/recover' ||
      path === '/api/auth/reset-password')
  );
}

async function ensureCsrf(): Promise<string> {
  if (csrfToken) return csrfToken;
  const response = await fetch('/api/auth/csrf', { credentials: 'include' });
  const body = (await response.json()) as { csrfToken?: string };
  if (!response.ok || !body.csrfToken) {
    throw new ApiError(response.status, 'CSRF', 'Security check failed.');
  }
  csrfToken = body.csrfToken;
  return csrfToken;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  // After sign-out, shop requests must not start again. Logout itself may still run.
  if (isSignedOut() && path !== '/api/auth/logout' && !isPublicAuth(path, method)) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in.');
  }
  const headers = new Headers(options.headers);
  if (options.body) headers.set('content-type', 'application/json');
  if (method !== 'GET' && method !== 'HEAD') {
    headers.set('x-csrf-token', await ensureCsrf());
  }
  const response = await fetch(path, { ...options, headers, credentials: 'include' });
  if (options.signal?.aborted) {
    throw new DOMException('The request was cancelled.', 'AbortError');
  }
  if (response.status === 204) return undefined as T;
  const body = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };
  if (!response.ok) {
    if (response.status === 401 || body.error?.code === 'CSRF') clearCsrf();
    // A wrong password on the login form is a 401. That is not a dead session.
    if (response.status === 401 && !isPublicAuth(path, method) && !options.signal?.aborted) {
      forceSignOut();
    }
    throw new ApiError(
      response.status,
      body.error?.code ?? 'ERROR',
      body.error?.message ?? 'Request failed',
    );
  }
  return body as T;
}

/**
 * End the session on the server, then leave the shop.
 * After a refresh the in-memory token is gone, so this always loads a new one.
 * The shop stays on screen until the server answers 204.
 */
export async function signOut(): Promise<void> {
  csrfToken = null;
  const token = await ensureCsrf();
  const response = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'x-csrf-token': token },
  });
  if (response.status !== 204) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiError(
      response.status,
      body.error?.code ?? 'LOGOUT_FAILED',
      body.error?.message ?? 'Could not sign out.',
    );
  }
  forceSignOut();
}
