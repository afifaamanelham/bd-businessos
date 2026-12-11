import request, { type Response, type Agent } from 'supertest';
import { sha256 } from '../src/lib/tokens.js';
import { createApp } from '../src/app.js';

export const app = createApp();

export function cookieHeader(res: Response): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((item) => item.split(';')[0] ?? '').filter(Boolean).join('; ');
}

export function sessionToken(res: Response): string {
  const header = cookieHeader(res);
  const match = header.match(/(?:^|;\s*)bdbos_session=([^;]+)/);
  const value = match?.[1];
  if (!value) throw new Error('missing session cookie');
  return decodeURIComponent(value);
}

export function sessionHash(res: Response): string {
  return sha256(sessionToken(res));
}

export function sessionMaxAge(res: Response): number | null {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const line = list.find((item) => item.startsWith('bdbos_session='));
  const match = line?.match(/Max-Age=(\d+)/i);
  return match?.[1] ? Number(match[1]) : null;
}

export async function csrfOf(agent: Agent): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  if (res.status !== 200) {
    throw new Error(`csrf failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.csrfToken as string;
}

export async function registerOwner(
  agent: Agent,
  csrf: string,
  input: { phone: string; businessName: string; name?: string; password?: string },
) {
  const res = await agent
    .post('/api/auth/register')
    .set('x-csrf-token', csrf)
    .send({
      phone: input.phone,
      password: input.password ?? 'DemoPass!123',
      name: input.name ?? 'Test Owner',
      businessName: input.businessName,
    });
  return res;
}

export async function login(agent: Agent, csrf: string, phone: string, password = 'DemoPass!123') {
  return agent.post('/api/auth/login').set('x-csrf-token', csrf).send({ phone, password });
}

export function authed(cookie: string, csrf: string) {
  return {
    get: (url: string) => request(app).get(url).set('Cookie', cookie),
    post: (url: string) =>
      request(app).post(url).set('Cookie', cookie).set('x-csrf-token', csrf),
    patch: (url: string) =>
      request(app).patch(url).set('Cookie', cookie).set('x-csrf-token', csrf),
  };
}
