import { randomBytes } from 'node:crypto';
import { withTenant } from '@bd/db';
import { DomainError } from '@bd/shared';
import { writeAudit } from '../lib/audit.js';
import { isUniqueViolation } from '../lib/db-error.js';
import type { Actor } from '../types.js';

interface VariantDraft {
  size: string;
  colour: string;
  sku?: string;
  barcode?: string | null;
  sellingPricePoisha: number;
  costPricePoisha: number;
  reorderLevel?: number;
}

function makeSku(name: string, size: string, colour: string): string {
  const part = (value: string, fallback: string) =>
    value.replace(/[^A-Za-z0-9]+/g, '').slice(0, 6).toUpperCase() || fallback;
  return `${part(name, 'ITEM')}-${part(size, 'SZ')}-${part(colour, 'CL')}-${randomBytes(2).toString('hex')}`.slice(
    0,
    40,
  );
}

function expandVariants(input: {
  name: string;
  basePricePoisha: number;
  defaultCostPoisha?: number;
  defaultReorderLevel?: number;
  sizes?: string[];
  colours?: string[];
  variants?: VariantDraft[];
}): VariantDraft[] {
  if (input.variants && input.variants.length > 0) return input.variants;
  const sizes = (input.sizes ?? []).map((value) => value.trim()).filter(Boolean);
  const colours = (input.colours ?? []).map((value) => value.trim()).filter(Boolean);
  if (sizes.length === 0 || colours.length === 0) {
    throw new DomainError('VARIANTS', 'Add sizes and colours, or enter each variant yourself.');
  }
  const drafts: VariantDraft[] = [];
  for (const size of sizes) {
    for (const colour of colours) {
      drafts.push({
        size,
        colour,
        sellingPricePoisha: input.basePricePoisha,
        costPricePoisha: input.defaultCostPoisha ?? 0,
        reorderLevel: input.defaultReorderLevel ?? 0,
      });
    }
  }
  if (drafts.length > 100) throw new DomainError('VARIANTS', 'That is too many variants at once.');
  return drafts;
}

const productInclude = {
  category: true,
  variants: { where: { deletedAt: null }, orderBy: { sku: 'asc' as const } },
};

export async function listCategories(actor: Actor) {
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.category.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' } }),
  );
}

export async function createCategory(actor: Actor, input: { name: string; nameBn?: string }) {
  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      const category = await tx.category.create({
        data: { businessId: actor.businessId, name: input.name, nameBn: input.nameBn ?? null },
      });
      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'CREATE',
        entityType: 'category',
        entityId: category.id,
        after: { name: category.name },
        ip: actor.ip,
      });
      return category;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainError('DUPLICATE', 'That category already exists.');
    throw error;
  }
}

export async function listProducts(
  actor: Actor,
  query: { q?: string; categoryId?: string; active?: string },
) {
  const q = query.q?.trim();
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.product.findMany({
      where: {
        deletedAt: null,
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.active === '1' ? { active: true } : {}),
        ...(query.active === '0' ? { active: false } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { nameBn: { contains: q, mode: 'insensitive' } },
                { brand: { contains: q, mode: 'insensitive' } },
                {
                  variants: {
                    some: {
                      deletedAt: null,
                      OR: [
                        { sku: { contains: q, mode: 'insensitive' } },
                        { barcode: { contains: q, mode: 'insensitive' } },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
      },
      include: productInclude,
      orderBy: { name: 'asc' },
      take: 100,
    }),
  );
}

export async function getProduct(actor: Actor, productId: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const product = await tx.product.findFirst({
      where: { id: productId, deletedAt: null },
      include: productInclude,
    });
    if (!product) throw new DomainError('NOT_FOUND', 'That product was not found.', 404);
    return product;
  });
}

export async function createProduct(
  actor: Actor,
  input: {
    name: string;
    nameBn?: string;
    categoryId?: string | null;
    brand?: string;
    description?: string;
    basePricePoisha: number;
    active?: boolean;
    sizes?: string[];
    colours?: string[];
    defaultCostPoisha?: number;
    defaultReorderLevel?: number;
    variants?: VariantDraft[];
  },
) {
  const drafts = expandVariants(input).map((draft) => ({
    ...draft,
    sku: draft.sku?.trim() || makeSku(input.name, draft.size, draft.colour),
    barcode: draft.barcode?.trim() || null,
    reorderLevel: draft.reorderLevel ?? 0,
  }));

  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      if (input.categoryId) {
        const category = await tx.category.findFirst({
          where: { id: input.categoryId, deletedAt: null },
        });
        if (!category) throw new DomainError('NOT_FOUND', 'That category was not found.', 404);
      }
      const product = await tx.product.create({
        data: {
          businessId: actor.businessId,
          name: input.name,
          nameBn: input.nameBn,
          categoryId: input.categoryId ?? null,
          brand: input.brand,
          description: input.description,
          basePricePoisha: input.basePricePoisha,
          active: input.active ?? true,
          variants: {
            create: drafts.map((draft) => ({
              businessId: actor.businessId,
              size: draft.size,
              colour: draft.colour,
              sku: draft.sku,
              barcode: draft.barcode,
              sellingPricePoisha: draft.sellingPricePoisha,
              costPricePoisha: draft.costPricePoisha,
              reorderLevel: draft.reorderLevel,
              quantityOnHand: 0,
              averageCostPoisha: draft.costPricePoisha,
            })),
          },
        },
        include: productInclude,
      });
      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'CREATE',
        entityType: 'product',
        entityId: product.id,
        after: { name: product.name, variants: product.variants.length },
        ip: actor.ip,
      });
      return product;
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (isUniqueViolation(error)) {
      throw new DomainError('DUPLICATE', 'A variant with that SKU, barcode, size, or colour already exists.');
    }
    throw error;
  }
}

export async function updateProduct(
  actor: Actor,
  productId: string,
  input: {
    name?: string;
    nameBn?: string | null;
    categoryId?: string | null;
    brand?: string | null;
    description?: string | null;
    basePricePoisha?: number;
    active?: boolean;
  },
) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const existing = await tx.product.findFirst({ where: { id: productId, deletedAt: null } });
    if (!existing) throw new DomainError('NOT_FOUND', 'That product was not found.', 404);
    await tx.product.updateMany({ where: { id: productId }, data: input });
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'UPDATE',
      entityType: 'product',
      entityId: productId,
      before: { name: existing.name, basePricePoisha: existing.basePricePoisha, active: existing.active },
      after: input,
      ip: actor.ip,
    });
    const product = await tx.product.findFirst({
      where: { id: productId, deletedAt: null },
      include: productInclude,
    });
    if (!product) throw new DomainError('NOT_FOUND', 'That product was not found.', 404);
    return product;
  });
}

export async function archiveProduct(actor: Actor, productId: string) {
  return withTenant(actor.businessId, actor.userId, async (tx) => {
    const existing = await tx.product.findFirst({ where: { id: productId, deletedAt: null } });
    if (!existing) throw new DomainError('NOT_FOUND', 'That product was not found.', 404);
    const now = new Date();
    await tx.product.updateMany({ where: { id: productId }, data: { deletedAt: now, active: false } });
    await tx.productVariant.updateMany({ where: { productId, deletedAt: null }, data: { deletedAt: now } });
    await writeAudit(tx, {
      businessId: actor.businessId,
      userId: actor.userId,
      action: 'DELETE',
      entityType: 'product',
      entityId: productId,
      before: { name: existing.name },
      ip: actor.ip,
    });
  });
}

export async function updateVariant(
  actor: Actor,
  variantId: string,
  input: {
    size?: string;
    colour?: string;
    sku?: string;
    barcode?: string | null;
    sellingPricePoisha?: number;
    costPricePoisha?: number;
    reorderLevel?: number;
  },
) {
  try {
    return await withTenant(actor.businessId, actor.userId, async (tx) => {
      const existing = await tx.productVariant.findFirst({
        where: { id: variantId, deletedAt: null },
      });
      if (!existing) throw new DomainError('NOT_FOUND', 'That variant was not found.', 404);
      await tx.productVariant.updateMany({ where: { id: variantId }, data: input });
      await writeAudit(tx, {
        businessId: actor.businessId,
        userId: actor.userId,
        action: 'UPDATE',
        entityType: 'variant',
        entityId: variantId,
        before: { sku: existing.sku, sellingPricePoisha: existing.sellingPricePoisha },
        after: input,
        ip: actor.ip,
      });
      return tx.productVariant.findFirst({ where: { id: variantId } });
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (isUniqueViolation(error)) throw new DomainError('DUPLICATE', 'That SKU or barcode is already used.');
    throw error;
  }
}

export async function searchVariants(actor: Actor, q: string) {
  const term = q.trim();
  return withTenant(actor.businessId, actor.userId, (tx) =>
    tx.productVariant.findMany({
      where: {
        deletedAt: null,
        product: { deletedAt: null, active: true },
        ...(term
          ? {
              OR: [
                { sku: { contains: term, mode: 'insensitive' } },
                { barcode: { equals: term, mode: 'insensitive' } },
                { size: { contains: term, mode: 'insensitive' } },
                { colour: { contains: term, mode: 'insensitive' } },
                { product: { name: { contains: term, mode: 'insensitive' } } },
                { product: { nameBn: { contains: term, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      include: { product: true },
      orderBy: { sku: 'asc' },
      take: 30,
    }),
  );
}
