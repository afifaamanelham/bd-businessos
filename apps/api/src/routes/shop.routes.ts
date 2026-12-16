import { Router } from 'express';
import { z } from 'zod';
import {
  categorySchema,
  createMemberSchema,
  createProductSchema,
  createReturnSchema,
  createSaleSchema,
  customerSchema,
  receivePaymentSchema,
  settingsSchema,
  stockAdjustSchema,
  updateCustomerSchema,
  updateMemberSchema,
  updateProductSchema,
  updateVariantSchema,
  hasPermission,
  isRealDateKey,
  uuidSchema,
} from '@bd/shared';
import { AppError } from '../errors.js';
import { asyncRoute, validateBody } from '../http.js';
import { actorFrom, requireBusiness, requirePermission } from '../middleware/security.js';
import { readBusiness } from '../services/auth.service.js';
import * as catalog from '../services/catalog.service.js';
import * as customers from '../services/customer.service.js';
import * as members from '../services/member.service.js';
import * as reports from '../services/report.service.js';
import * as sales from '../services/sale.service.js';
import * as stock from '../services/stock.service.js';
import { config } from '../config.js';

const productListQuery = z.object({
  q: z.string().max(200).optional(),
  categoryId: uuidSchema.optional(),
  active: z.enum(['0', '1']).optional(),
});

const HIDDEN_MONEY_KEYS = new Set([
  'costPricePoisha',
  'averageCostPoisha',
  'unitCostPoisha',
  'grossProfitPoisha',
]);

/** Cashiers can sell without learning what the shop paid. */
function omitRestrictedMoney(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitRestrictedMoney);
  if (value instanceof Date || value === null || typeof value !== 'object') return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (HIDDEN_MONEY_KEYS.has(key)) continue;
    copy[key] = omitRestrictedMoney(item);
  }
  return copy;
}

export function shopRouter(): Router {
  const router = Router();
  router.use(requireBusiness);
  router.use((req, res, next) => {
    if (req.auth?.role && hasPermission(req.auth.role, 'costs.view')) {
      next();
      return;
    }
    const send = res.json.bind(res);
    res.json = (body) => send(omitRestrictedMoney(body));
    next();
  });
  router.param('id', (req, _res, next, value) => {
    if (!uuidSchema.safeParse(value).success) {
      next(new AppError(400, 'VALIDATION', 'That id is not valid.'));
      return;
    }
    void req;
    next();
  });

  router.get('/dashboard', requirePermission('dashboard.view'), asyncRoute(async (req, res) => {
    res.json(await reports.dashboard(actorFrom(req)));
  }));

  router.get('/summary', requirePermission('reports.view'), asyncRoute(async (req, res) => {
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    if (date !== undefined && !isRealDateKey(date)) {
      throw new AppError(400, 'VALIDATION', 'Use a real date like 2026-12-04.');
    }
    const today = new Date();
    const fallback = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(today);
    res.json(await reports.dailySummary(actorFrom(req), date ?? fallback));
  }));

  router.get('/settings', asyncRoute(async (req, res) => {
    const actor = actorFrom(req);
    res.json({ business: await readBusiness(actor.businessId, actor.userId) });
  }));

  router.patch(
    '/settings',
    requirePermission('settings.manage'),
    validateBody(settingsSchema),
    asyncRoute(async (req, res) => {
      res.json({ business: await reports.updateSettings(actorFrom(req), req.body) });
    }),
  );

  router.get('/categories', requirePermission('products.view'), asyncRoute(async (req, res) => {
    res.json({ categories: await catalog.listCategories(actorFrom(req)) });
  }));
  router.post(
    '/categories',
    requirePermission('products.manage'),
    validateBody(categorySchema),
    asyncRoute(async (req, res) => {
      res.status(201).json({ category: await catalog.createCategory(actorFrom(req), req.body) });
    }),
  );

  router.get('/products', requirePermission('products.view'), asyncRoute(async (req, res) => {
    const parsed = productListQuery.safeParse({
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      active: typeof req.query.active === 'string' ? req.query.active : undefined,
    });
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION', 'Please check the form and try again.', parsed.error.flatten());
    }
    res.json({ products: await catalog.listProducts(actorFrom(req), parsed.data) });
  }));
  router.post(
    '/products',
    requirePermission('products.manage'),
    validateBody(createProductSchema),
    asyncRoute(async (req, res) => {
      res.status(201).json({ product: await catalog.createProduct(actorFrom(req), req.body) });
    }),
  );
  router.get('/products/:id', requirePermission('products.view'), asyncRoute(async (req, res) => {
    res.json({ product: await catalog.getProduct(actorFrom(req), req.params.id) });
  }));
  router.patch(
    '/products/:id',
    requirePermission('products.manage'),
    validateBody(updateProductSchema),
    asyncRoute(async (req, res) => {
      res.json({ product: await catalog.updateProduct(actorFrom(req), req.params.id, req.body) });
    }),
  );
  router.post('/products/:id/archive', requirePermission('products.manage'), asyncRoute(async (req, res) => {
    await catalog.archiveProduct(actorFrom(req), req.params.id);
    res.status(204).end();
  }));
  router.patch(
    '/variants/:id',
    requirePermission('products.manage'),
    validateBody(updateVariantSchema),
    asyncRoute(async (req, res) => {
      res.json({ variant: await catalog.updateVariant(actorFrom(req), req.params.id, req.body) });
    }),
  );
  router.get('/variants', requirePermission('products.view'), asyncRoute(async (req, res) => {
    const parsed = z.object({ q: z.string().max(200) }).safeParse({
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION', 'Please check the form and try again.', parsed.error.flatten());
    }
    res.json({ variants: await catalog.searchVariants(actorFrom(req), parsed.data.q) });
  }));

  router.get('/inventory/low-stock', requirePermission('inventory.view'), asyncRoute(async (req, res) => {
    res.json({ variants: await stock.lowStock(actorFrom(req)) });
  }));
  router.get('/variants/:id/stock', requirePermission('inventory.view'), asyncRoute(async (req, res) => {
    res.json(await stock.stockHistory(actorFrom(req), req.params.id));
  }));
  router.post(
    '/inventory/adjustments',
    requirePermission('inventory.adjust'),
    validateBody(stockAdjustSchema),
    asyncRoute(async (req, res) => {
      const result = await stock.adjustStock(actorFrom(req), req.body);
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );

  router.get('/sales', requirePermission('sales.view'), asyncRoute(async (req, res) => {
    res.json({ sales: await sales.listSales(actorFrom(req)) });
  }));
  router.post(
    '/sales',
    requirePermission('sales.create'),
    validateBody(createSaleSchema),
    asyncRoute(async (req, res) => {
      const result = await sales.createSale(actorFrom(req), req.body);
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );
  router.get('/sales/:id', requirePermission('sales.view'), asyncRoute(async (req, res) => {
    res.json({ sale: await sales.getSale(actorFrom(req), req.params.id) });
  }));
  router.post(
    '/sales/:id/returns',
    requirePermission('sales.return'),
    validateBody(createReturnSchema),
    asyncRoute(async (req, res) => {
      res.status(201).json({ sale: await sales.createReturn(actorFrom(req), req.params.id, req.body) });
    }),
  );

  router.get('/customers', requirePermission('customers.view'), asyncRoute(async (req, res) => {
    const dues = req.query.dues;
    if (dues !== undefined && dues !== '0' && dues !== '1') {
      throw new AppError(400, 'VALIDATION', 'Please check the form and try again.');
    }
    res.json({ customers: await customers.listCustomers(actorFrom(req), dues === '1') });
  }));
  router.post(
    '/customers',
    requirePermission('customers.manage'),
    validateBody(customerSchema),
    asyncRoute(async (req, res) => {
      res.status(201).json({ customer: await customers.createCustomer(actorFrom(req), req.body) });
    }),
  );
  router.get('/customers/:id', requirePermission('customers.view'), asyncRoute(async (req, res) => {
    res.json(await customers.getCustomer(actorFrom(req), req.params.id));
  }));
  router.patch(
    '/customers/:id',
    requirePermission('customers.manage'),
    validateBody(updateCustomerSchema),
    asyncRoute(async (req, res) => {
      res.json({ customer: await customers.updateCustomer(actorFrom(req), req.params.id, req.body) });
    }),
  );
  router.post(
    '/customers/:id/payments',
    requirePermission('payments.receive'),
    validateBody(receivePaymentSchema),
    asyncRoute(async (req, res) => {
      res.status(201).json(await customers.receivePayment(actorFrom(req), req.params.id, req.body));
    }),
  );

  router.get('/members', requirePermission('members.view'), asyncRoute(async (req, res) => {
    res.json({ members: await members.listMembers(actorFrom(req)) });
  }));
  router.post(
    '/members',
    requirePermission('members.manage'),
    validateBody(createMemberSchema),
    asyncRoute(async (req, res) => {
      res.status(201).json(await members.addMember(actorFrom(req), req.body));
    }),
  );
  router.patch(
    '/members/:id',
    requirePermission('members.manage'),
    validateBody(updateMemberSchema),
    asyncRoute(async (req, res) => {
      res.json({ member: await members.updateMember(actorFrom(req), req.params.id, req.body) });
    }),
  );
  router.post(
    '/members/:id/reset-password',
    requirePermission('members.resetPassword'),
    asyncRoute(async (req, res) => {
      res.status(201).json(await members.issuePasswordReset(actorFrom(req), req.params.id, config.webOrigin));
    }),
  );

  router.get('/audit', requirePermission('audit.view'), asyncRoute(async (req, res) => {
    res.json({ entries: await reports.listAudit(actorFrom(req)) });
  }));

  return router;
}
