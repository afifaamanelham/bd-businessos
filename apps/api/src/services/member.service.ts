import { currentSessionHash, withTenant } from '@bd/db';
import { DomainError, canResetPassword, type Role } from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
import { dbMessageIncludes, isUniqueViolation } from '../lib/db-error.js';
import { hashPassword } from '../lib/password.js';
import { randomToken, sha256, temporaryPassword } from '../lib/tokens.js';
import type { Actor } from '../types.js';

export async function listMembers(actor: Actor) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    // Load memberships and people separately. A hidden user row must not
    // crash the whole list (Prisma treats a required relation as an error).
    const rows = await tx.membership.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    const users = await tx.user.findMany({
      where: { id: { in: rows.map((row) => row.userId) }, deletedAt: null },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return rows.flatMap((row) => {
      const user = byId.get(row.userId);
      if (!user) return [];
      return [
        {
          id: row.id,
          userId: row.userId,
          name: user.name,
          phone: user.phone,
          email: user.email,
          role: row.role,
          active: row.active,
        },
      ];
    });
  });
}

/**
 * Add a person to the shop.
 * If they already have an account, we only add membership and do not change
 * their password. A new person gets a temporary password shown once.
 */
export async function addMember(
  actor: Actor,
  input: { name: string; phone: string; email?: string; role: Role; temporaryPassword?: string },
) {
  const generated = input.temporaryPassword ?? temporaryPassword();
  const passwordHash = await hashPassword(generated);

  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      const sessionHash = currentSessionHash();
      const rows = await tx.$queryRaw<Array<{ user_id: string; created: boolean }>>`
        SELECT * FROM app_private.create_user_for_owner(
          ${sessionHash},
          ${input.phone},
          ${input.email ?? ''},
          ${input.name},
          ${passwordHash}
        )
      `;
      const row = rows[0];
      if (!row) throw new DomainError('MEMBER', 'Could not add that person.');

      const existing = await tx.membership.findFirst({
        where: { userId: row.user_id },
      });
      if (existing && existing.deletedAt === null && existing.active) {
        throw new DomainError('ALREADY_MEMBER', 'This person is already in the shop.');
      }
      let membershipId = existing?.id;
      if (existing) {
        await tx.membership.updateMany({
          where: { id: existing.id },
          data: { role: input.role, active: true, deletedAt: null },
        });
      } else {
        const createdMembership = await tx.membership.create({
          data: {
            businessId: actor.businessId,
            userId: row.user_id,
            role: input.role,
            active: true,
          },
        });
        membershipId = createdMembership.id;
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'MEMBER_CHANGE',
        entityType: 'membership',
        entityId: row.user_id,
        after: { role: input.role, created: row.created },
        ip: actor.ip,
      });

      return {
        userId: row.user_id,
        membershipId,
        created: row.created,
        temporaryPassword: row.created ? generated : null,
      };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (dbMessageIncludes(error, 'forbidden')) {
      throw new DomainError('FORBIDDEN', 'Only the owner can add staff.', 403);
    }
    if (isUniqueViolation(error)) {
      throw new DomainError('ALREADY_MEMBER', 'This person is already in the shop.');
    }
    throw error;
  }
}

export async function updateMember(
  actor: Actor,
  membershipId: string,
  input: { role?: Role; active?: boolean },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { id: membershipId, deletedAt: null },
    });
    if (!membership) throw new DomainError('NOT_FOUND', 'That staff member was not found.', 404);

    const nextRole = input.role ?? membership.role;
    const nextActive = input.active ?? membership.active;
    if (membership.userId === actor.userId && nextActive === false) {
      throw new DomainError('LAST_OWNER', 'You cannot turn off your own access.');
    }
    if (membership.role === 'OWNER' && (nextRole !== 'OWNER' || !nextActive)) {
      const otherOwners = await tx.membership.count({
        where: {
          role: 'OWNER',
          active: true,
          deletedAt: null,
          NOT: { id: membership.id },
        },
      });
      if (otherOwners === 0) {
        throw new DomainError('LAST_OWNER', 'The shop needs at least one active owner.');
      }
    }

    await tx.membership.updateMany({
      where: { id: membership.id },
      data: { role: nextRole, active: nextActive },
    });
    // Sessions open on this shop end. A session open on another shop stays.
    // If this was their last active shop, every session is deleted.
    if (!nextActive) {
      const sessionHash = currentSessionHash();
      await tx.$queryRaw`
        SELECT app_private.revoke_shop_access(
          ${sessionHash},
          CAST(${membership.userId} AS uuid),
          CAST(${actor.businessId} AS uuid)
        )
      `;
    }
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'MEMBER_CHANGE',
      entityType: 'membership',
      entityId: membership.id,
      before: { role: membership.role, active: membership.active },
      after: { role: nextRole, active: nextActive },
      ip: actor.ip,
    });
    return { id: membership.id, role: nextRole, active: nextActive };
  });
}

/** One-time link, valid for 30 minutes. The raw token is returned once and stored only as a hash. */
export async function issuePasswordReset(actor: Actor, membershipId: string, origin: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { id: membershipId, deletedAt: null },
      include: { user: true },
    });
    if (!membership) throw new DomainError('NOT_FOUND', 'That staff member was not found.', 404);
    if (!canResetPassword(actor.role, membership.role)) {
      throw new DomainError('FORBIDDEN', 'You cannot reset that password.', 403);
    }

    const token = randomToken();
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const sessionHash = currentSessionHash();
    await tx.$queryRaw`
      SELECT app_private.issue_password_reset(
        ${sessionHash},
        CAST(${membership.userId} AS uuid),
        CAST(${actor.businessId} AS uuid),
        ${sha256(token)},
        ${expiresAt}
      )
    `;
    await tx.$queryRaw`
      SELECT app_private.revoke_member_sessions(
        ${sessionHash},
        CAST(${membership.userId} AS uuid),
        CAST(${actor.businessId} AS uuid)
      )
    `;
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'PASSWORD_RESET_ISSUED',
      entityType: 'user',
      entityId: membership.userId,
      after: { expiresAt: expiresAt.toISOString() },
      ip: actor.ip,
    });

    return {
      resetUrl: `${origin}/reset-password?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
      name: membership.user.name,
    };
  });
}
