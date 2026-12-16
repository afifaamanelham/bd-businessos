import { z } from 'zod';
import { normalizeBdPhone } from './phone.js';

export const localeSchema = z.enum(['bn', 'en']);
export const roleSchema = z.enum(['OWNER', 'MANAGER', 'STAFF', 'ACCOUNTANT']);
export const paymentMethodSchema = z.enum(['CASH', 'BKASH', 'NAGAD', 'CARD']);
export const uuidSchema = z.string().uuid();

export const bdPhoneSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const phone = normalizeBdPhone(value);
    if (!phone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter a valid Bangladeshi mobile number.',
      });
      return z.NEVER;
    }
    return phone;
  });

const optionalEmail = z
  .union([z.string().trim().email(), z.literal('')])
  .optional()
  .transform((value) => (value ? value : undefined));

const optionalBdPhone = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z
    .string()
    .trim()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const phone = normalizeBdPhone(value);
      if (!phone) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Enter a valid Bangladeshi mobile number.',
        });
        return z.NEVER;
      }
      return phone;
    }),
);

export const passwordSchema = z.string().min(8).max(128);

export const registerSchema = z.object({
  phone: bdPhoneSchema,
  password: passwordSchema,
  email: optionalEmail,
  name: z.string().trim().min(1).max(120),
  businessName: z.string().trim().min(1).max(160),
  preferredLocale: localeSchema.optional(),
});

export const loginSchema = z.object({
  phone: z.string().trim().min(1).max(30),
  password: z.string().min(1).max(128),
});

export const recoverSchema = z.object({
  phone: z.string().trim().min(1).max(30),
  recoveryCode: z.string().trim().min(4).max(80),
  newPassword: passwordSchema,
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(300),
  newPassword: passwordSchema,
});

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    preferredLocale: localeSchema.optional(),
    email: z.union([z.string().trim().email(), z.literal('')]).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: passwordSchema,
  })
  .strict();

export const switchBusinessSchema = z.object({
  businessId: uuidSchema,
});

export const createMemberSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: bdPhoneSchema,
  email: optionalEmail,
  role: roleSchema,
  temporaryPassword: passwordSchema.optional(),
});

export const updateMemberSchema = z
  .object({
    role: roleSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => value.role !== undefined || value.active !== undefined, {
    message: 'Nothing to update.',
  });

export const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  nameBn: z.string().trim().max(80).optional(),
});

export const variantInputSchema = z.object({
  size: z.string().trim().min(1).max(40),
  colour: z.string().trim().min(1).max(40),
  sku: z.string().trim().min(1).max(40).optional(),
  barcode: z.string().trim().max(64).nullable().optional(),
  sellingPricePoisha: z.number().int().nonnegative(),
  costPricePoisha: z.number().int().nonnegative(),
  reorderLevel: z.number().int().nonnegative().optional(),
});

export const createProductSchema = z.object({
  name: z.string().trim().min(1).max(160),
  nameBn: z.string().trim().max(160).optional(),
  categoryId: uuidSchema.nullable().optional(),
  brand: z.string().trim().max(80).optional(),
  description: z.string().trim().max(2000).optional(),
  basePricePoisha: z.number().int().nonnegative(),
  active: z.boolean().optional(),
  sizes: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  colours: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  defaultCostPoisha: z.number().int().nonnegative().optional(),
  defaultReorderLevel: z.number().int().nonnegative().optional(),
  variants: z.array(variantInputSchema).max(200).optional(),
});

export const updateProductSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    nameBn: z.string().trim().max(160).nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    brand: z.string().trim().max(80).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    basePricePoisha: z.number().int().nonnegative().optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

export const updateVariantSchema = z
  .object({
    size: z.string().trim().min(1).max(40).optional(),
    colour: z.string().trim().min(1).max(40).optional(),
    sku: z.string().trim().min(1).max(40).optional(),
    barcode: z.string().trim().max(64).nullable().optional(),
    sellingPricePoisha: z.number().int().nonnegative().optional(),
    costPricePoisha: z.number().int().nonnegative().optional(),
    reorderLevel: z.number().int().nonnegative().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

/** Largest number of pieces one stock entry may add or remove. */
export const STOCK_ADJUST_MAX_QUANTITY = 100000;

export const stockAdjustSchema = z
  .object({
    /** One key per adjustment. A retry with the same key and details does not add stock again. */
    idempotencyKey: uuidSchema,
    variantId: uuidSchema,
    type: z.enum(['OPENING', 'PURCHASE_IN', 'ADJUSTMENT']),
    /** Signed for ADJUSTMENT (+ in, − out). Must be positive for OPENING and PURCHASE_IN. */
    quantity: z
      .number()
      .int()
      .min(-STOCK_ADJUST_MAX_QUANTITY)
      .max(STOCK_ADJUST_MAX_QUANTITY)
      .refine((value) => value !== 0, { message: 'Quantity cannot be zero.' }),
    unitCostPoisha: z.number().int().nonnegative().optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine((value) => value.type === 'ADJUSTMENT' || value.quantity > 0, {
    message: 'Opening stock and purchases must be more than zero.',
    path: ['quantity'],
  })
  .refine((value) => value.type === 'ADJUSTMENT' || value.unitCostPoisha !== undefined, {
    message: 'Enter the cost for stock that is coming in.',
    path: ['unitCostPoisha'],
  });

export const createSaleSchema = z.object({
  idempotencyKey: uuidSchema,
  customerId: uuidSchema.nullable().optional(),
  items: z
    .array(
      z.object({
        variantId: uuidSchema,
        quantity: z.number().int().positive().max(10000),
        discountPoisha: z.number().int().nonnegative().optional(),
      }),
    )
    .min(1)
    .max(100),
  orderDiscountPoisha: z.number().int().nonnegative().optional(),
  paymentMethod: paymentMethodSchema,
  paidPoisha: z.number().int().nonnegative(),
  note: z.string().trim().max(500).optional(),
});

export const createReturnSchema = z.object({
  items: z
    .array(
      z.object({
        saleItemId: uuidSchema,
        quantity: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(100),
  refundMethod: paymentMethodSchema.optional(),
  note: z.string().trim().max(500).optional(),
});

export const customerSchema = z.object({
  name: z.string().trim().min(1).max(160),
  phone: optionalBdPhone,
  address: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const updateCustomerSchema = customerSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

export const receivePaymentSchema = z.object({
  amountPoisha: z.number().int().positive(),
  method: paymentMethodSchema,
  note: z.string().trim().max(500).optional(),
});

export const settingsSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    address: z.string().trim().max(300).nullable().optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    city: z.string().trim().max(80).nullable().optional(),
    blockNegativeStock: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });
