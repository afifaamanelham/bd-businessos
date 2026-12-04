import type { Permission, Role } from '@bd/shared';

export interface AuthContext {
  sessionId: string;
  userId: string;
  businessId: string | null;
  role: Role | null;
  membershipActive: boolean | null;
  csrfToken: string;
  name: string;
  phone: string;
  preferredLocale: 'bn' | 'en';
  /** Raw cookie value. Needed to switch shop. Never log this. */
  token: string;
}

export interface Actor {
  userId: string;
  businessId: string;
  role: Role;
  ip: string | null;
}

declare global {
  // Express types are augmented so routes can read the signed-in shop.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      permissions?: Permission[];
    }
  }
}

export {};
