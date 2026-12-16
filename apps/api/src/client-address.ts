import net from 'node:net';

/**
 * Render sits behind Cloudflare. Cloudflare sets CF-Connecting-IP and
 * rejects a request that supplies its own. It also overwrites True-Client-IP.
 * X-Forwarded-For is appended to, so the left-most value is whatever the
 * caller wrote. This function never reads X-Forwarded-For.
 *
 * Off Render the socket address is the client. Trusting forwarded headers
 * there would let a caller pick their own rate-limit key.
 */
export function trustedClientAddress(input: {
  render: boolean;
  cfConnectingIp?: string | null;
  trueClientIp?: string | null;
  socketIp?: string | null;
}): string | null {
  if (input.render) {
    for (const candidate of [input.cfConnectingIp, input.trueClientIp]) {
      const value = candidate?.trim();
      if (value && net.isIP(value) !== 0) return value.slice(0, 80);
    }
  }
  const socketIp = input.socketIp?.trim();
  if (!socketIp) return null;
  return socketIp.slice(0, 80);
}

export function renderHostsThisProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RENDER === 'true';
}
