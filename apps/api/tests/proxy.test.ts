import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { trustedClientAddress } from '../src/client-address.js';
import { csrfOf } from './helpers.js';

type App = ReturnType<typeof createApp>;

/**
 * The cookie jar drops the CSRF cookie when X-Forwarded-For is set, because
 * it treats that address as the host. Send the cookie on the request itself.
 */
async function postLogin(app: App, phone: string, headers: Record<string, string>) {
  const setup = request.agent(app);
  const token = await csrfOf(setup);
  let sent = request(app)
    .post('/api/auth/login')
    .set('x-csrf-token', token)
    .set('Cookie', `bdbos_anon_csrf=${token}`);
  for (const [name, value] of Object.entries(headers)) sent = sent.set(name, value);
  return sent.send({ phone, password: 'nope-nope' });
}

describe('client address', () => {
  it('ignores forwarded headers unless the process is on Render', () => {
    expect(
      trustedClientAddress({
        render: false,
        cfConnectingIp: '203.0.113.10',
        trueClientIp: '203.0.113.11',
        socketIp: '127.0.0.1',
      }),
    ).toBe('127.0.0.1');
    expect(
      trustedClientAddress({
        render: true,
        cfConnectingIp: '203.0.113.10',
        trueClientIp: '198.51.100.20',
        socketIp: '10.0.0.4',
      }),
    ).toBe('203.0.113.10');
    expect(
      trustedClientAddress({
        render: true,
        cfConnectingIp: 'not-an-ip',
        trueClientIp: '198.51.100.20',
        socketIp: '10.0.0.4',
      }),
    ).toBe('198.51.100.20');
    expect(
      trustedClientAddress({
        render: true,
        cfConnectingIp: '203.0.113.10, 198.51.100.20',
        socketIp: '10.0.0.4',
      }),
    ).toBe('10.0.0.4');
  });

  it('does not trust the proxy hop list', () => {
    expect(createApp().get('trust proxy')).toBe(false);
  });

  it('rate limits by the socket address when forwarded headers are spoofed', async () => {
    const previous = process.env.RENDER;
    delete process.env.RENDER;
    try {
      const limited = createApp({ loginRateMax: 1 });
      const headers = { 'X-Forwarded-For': '203.0.113.50', 'CF-Connecting-IP': '203.0.113.51' };
      const firstTry = await postLogin(limited, '01900000991', headers);
      expect(firstTry.status).toBe(401);
      const spoofed = await postLogin(limited, '01900000991', {
        'X-Forwarded-For': '198.51.100.8',
        'CF-Connecting-IP': '198.51.100.9',
      });
      expect(spoofed.status, JSON.stringify(spoofed.body)).toBe(429);
    } finally {
      if (previous === undefined) delete process.env.RENDER;
      else process.env.RENDER = previous;
    }
  });

  it('on Render, rate limits by Cloudflare client IP and ignores X-Forwarded-For', async () => {
    const previous = process.env.RENDER;
    process.env.RENDER = 'true';
    try {
      const limited = createApp({ loginRateMax: 1 });
      const once = (cf: string, forwarded: string) =>
        postLogin(limited, '01900000992', { 'CF-Connecting-IP': cf, 'X-Forwarded-For': forwarded });
      const first = await once('203.0.113.10', '198.51.100.1');
      expect(first.status, JSON.stringify(first.body)).toBe(401);
      expect((await once('203.0.113.10', '198.51.100.2')).status).toBe(429);
      expect((await once('203.0.113.11', '198.51.100.1')).status).toBe(401);
    } finally {
      if (previous === undefined) delete process.env.RENDER;
      else process.env.RENDER = previous;
    }
  });
});
