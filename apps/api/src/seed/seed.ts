import { randomUUID } from 'node:crypto';
import { authQuery, runWithSession, withTenant } from '@bd/db';
import { dhakaDayRange, dhakaParts } from '@bd/shared';
import type { Actor } from '../types.js';
import { registerOwner } from '../services/auth.service.js';
import { createCategory, createProduct } from '../services/catalog.service.js';
import { createCustomer, receivePayment } from '../services/customer.service.js';
import { addMember } from '../services/member.service.js';
import { updateSettings } from '../services/report.service.js';
import { createReturn, createSale } from '../services/sale.service.js';
import { adjustStock } from '../services/stock.service.js';
import { sha256 } from '../lib/tokens.js';
import { DEMO, DEMO_PASSWORD } from './accounts.js';

interface DemoProduct {
  name: string;
  nameBn: string;
  category: string;
  base: number;
  cost: number;
  sizes: string[];
  colours: string[];
  /** Small opening stock so the low-stock list has something to show. */
  low?: boolean;
}

const NOBANNO: DemoProduct[] = [
  { name: 'Jamdani Saree', nameBn: 'জামদানি শাড়ি', category: 'Saree', base: 850000, cost: 620000, sizes: ['Free'], colours: ['Red', 'Royal Blue', 'Green'] },
  { name: 'Silk Saree', nameBn: 'সিল্ক শাড়ি', category: 'Saree', base: 1250000, cost: 900000, sizes: ['Free'], colours: ['Maroon', 'Gold'] },
  { name: 'Cotton Saree', nameBn: 'সুতি শাড়ি', category: 'Saree', base: 320000, cost: 210000, sizes: ['Free'], colours: ['White', 'Black'] },
  { name: 'Lawn Salwar', nameBn: 'লন সালোয়ার', category: 'Salwar Kameez', base: 280000, cost: 170000, sizes: ['S', 'M', 'L'], colours: ['Pink', 'Navy'] },
  { name: 'Festive Salwar', nameBn: 'উৎসবের সালোয়ার', category: 'Salwar Kameez', base: 450000, cost: 290000, sizes: ['M', 'L', 'XL'], colours: ['Wine', 'Teal'] },
  { name: 'Cotton Three Piece', nameBn: 'সুতি থ্রি-পিস', category: 'Three-piece', base: 360000, cost: 220000, sizes: ['M', 'L'], colours: ['Yellow', 'Sky'] },
  { name: 'Embroidered Three Piece', nameBn: 'এমব্রয়ডারি থ্রি-পিস', category: 'Three-piece', base: 680000, cost: 450000, sizes: ['M', 'L'], colours: ['Purple'] },
  { name: 'Classic Panjabi', nameBn: 'ক্লাসিক পাঞ্জাবি', category: 'Panjabi', base: 180000, cost: 110000, sizes: ['M', 'L', 'XL'], colours: ['White', 'Cream'] },
  { name: 'Eid Panjabi', nameBn: 'ঈদ পাঞ্জাবি', category: 'Panjabi', base: 320000, cost: 200000, sizes: ['L', 'XL'], colours: ['Maroon'] },
  { name: 'Daily Kurti', nameBn: 'দৈনন্দিন কুর্তি', category: 'Kurti', base: 145000, cost: 80000, sizes: ['S', 'M', 'L'], colours: ['Black', 'Mustard'] },
  { name: 'Office Kurti', nameBn: 'অফিস কুর্তি', category: 'Kurti', base: 195000, cost: 110000, sizes: ['M', 'L'], colours: ['Olive', 'White'] },
  { name: 'Graphic T-shirt', nameBn: 'গ্রাফিক টি-শার্ট', category: 'T-shirt', base: 65000, cost: 35000, sizes: ['S', 'M', 'L', 'XL'], colours: ['Black', 'White'] },
  { name: 'Plain T-shirt', nameBn: 'প্লেইন টি-শার্ট', category: 'T-shirt', base: 45000, cost: 22000, sizes: ['M', 'L', 'XL'], colours: ['Navy', 'Grey'] },
  { name: 'Slim Jeans', nameBn: 'স্লিম জিন্স', category: 'Jeans', base: 185000, cost: 120000, sizes: ['30', '32', '34'], colours: ['Blue', 'Black'] },
  { name: 'Kids Frock', nameBn: 'শিশুদের ফ্রক', category: 'Kids', base: 95000, cost: 50000, sizes: ['2Y', '4Y', '6Y'], colours: ['Pink', 'Red'], low: true },
  { name: 'Kids Panjabi', nameBn: 'শিশুদের পাঞ্জাবি', category: 'Kids', base: 110000, cost: 60000, sizes: ['2Y', '4Y'], colours: ['Cream'] },
];

const RANGDHANU: DemoProduct[] = [
  { name: 'Tangail Saree', nameBn: 'টাঙ্গাইল শাড়ি', category: 'Saree', base: 540000, cost: 360000, sizes: ['Free'], colours: ['Red', 'Green'] },
  { name: 'Half Silk Saree', nameBn: 'হাফ সিল্ক শাড়ি', category: 'Saree', base: 420000, cost: 260000, sizes: ['Free'], colours: ['Navy', 'Pink'] },
  { name: 'Block Print Salwar', nameBn: 'ব্লক প্রিন্ট সালোয়ার', category: 'Salwar Kameez', base: 240000, cost: 150000, sizes: ['M', 'L'], colours: ['Orange', 'Green'] },
  { name: 'Party Three Piece', nameBn: 'পার্টি থ্রি-পিস', category: 'Three-piece', base: 760000, cost: 500000, sizes: ['M', 'L'], colours: ['Gold'] },
  { name: 'Cotton Panjabi', nameBn: 'সুতি পাঞ্জাবি', category: 'Panjabi', base: 160000, cost: 90000, sizes: ['M', 'L', 'XL'], colours: ['Blue', 'White'] },
  { name: 'A-line Kurti', nameBn: 'এ-লাইন কুর্তি', category: 'Kurti', base: 175000, cost: 100000, sizes: ['S', 'M', 'L'], colours: ['Maroon'] },
  { name: 'Polo Shirt', nameBn: 'পোলো শার্ট', category: 'T-shirt', base: 89000, cost: 48000, sizes: ['M', 'L', 'XL'], colours: ['White', 'Black'] },
  { name: 'Regular Jeans', nameBn: 'রেগুলার জিন্স', category: 'Jeans', base: 165000, cost: 100000, sizes: ['30', '32', '34'], colours: ['Indigo'] },
  { name: 'Kids Set', nameBn: 'শিশুদের সেট', category: 'Kids', base: 120000, cost: 70000, sizes: ['2Y', '4Y', '6Y'], colours: ['Yellow'], low: true },
];

const CATEGORIES: Array<[string, string]> = [
  ['Saree', 'শাড়ি'],
  ['Salwar Kameez', 'সালোয়ার কামিজ'],
  ['Three-piece', 'থ্রি-পিস'],
  ['Panjabi', 'পাঞ্জাবি'],
  ['Kurti', 'কুর্তি'],
  ['T-shirt', 'টি-শার্ট'],
  ['Jeans', 'জিন্স'],
  ['Kids', 'শিশুদের পোশাক'],
];

const CUSTOMER_NAMES = [
  'Rahima Khatun',
  'Sadia Islam',
  'Meherun Nesa',
  'Fatema Begum',
  'Nasreen Akter',
  'Sharmin Sultana',
  'Joya Ahmed',
  'Roksana Parvin',
  'Shahidul Islam',
  'Mitu Chowdhury',
  'Lamia Hassan',
  'Abdul Karim',
];

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function soldAt(daysAgo: number, hour: number): Date {
  const key = dhakaParts(new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)).dateKey;
  return new Date(dhakaDayRange(key).start.getTime() + hour * 60 * 60 * 1000);
}

interface ShelfItem {
  variantId: string;
  price: number;
  qty: number;
}

async function stockShop(input: {
  actor: Actor;
  products: DemoProduct[];
  sales: number;
  rng: () => number;
  customerNames: string[];
}): Promise<void> {
  const categoryIds = new Map<string, string>();
  for (const [name, nameBn] of CATEGORIES) {
    const category = await createCategory(input.actor, { name, nameBn });
    categoryIds.set(name, category.id);
  }

  const shelf: ShelfItem[] = [];
  for (const product of input.products) {
    const created = await createProduct(input.actor, {
      name: product.name,
      nameBn: product.nameBn,
      categoryId: categoryIds.get(product.category),
      basePricePoisha: product.base,
      sizes: product.sizes,
      colours: product.colours,
      defaultCostPoisha: product.cost,
      defaultReorderLevel: product.low ? 6 : 2,
    });
    const opening = product.low ? 2 : 14;
    for (const variant of created.variants) {
      await adjustStock(input.actor, {
        variantId: variant.id,
        type: 'OPENING',
        quantity: opening,
        unitCostPoisha: product.cost,
        reason: 'Opening stock for the demo shop',
        createdAt: soldAt(40, 10),
      });
      if (!product.low) {
        shelf.push({ variantId: variant.id, price: variant.sellingPricePoisha, qty: opening });
      }
    }
  }

  const customers = [];
  const phonePrefix = input.actor.businessId.charCodeAt(0) % 2 === 0 ? '5' : '6';
  for (let i = 0; i < input.customerNames.length; i += 1) {
    const name = input.customerNames[i] ?? 'Customer';
    customers.push(
      await createCustomer(input.actor, {
        name,
        phone: `+8801${phonePrefix}${String(10000000 + i).slice(0, 8)}`,
        address: i % 2 === 0 ? 'Dhaka' : 'Chattogram',
      }),
    );
  }

  const returnable: Array<{ saleId: string; saleItemId: string }> = [];
  let made = 0;
  let guard = 0;
  while (made < input.sales && guard < input.sales * 5) {
    guard += 1;
    const item = shelf[Math.floor(input.rng() * shelf.length)];
    if (!item || item.qty < 1) continue;
    const quantity = item.qty > 1 && input.rng() < 0.25 ? 2 : 1;
    if (item.qty < quantity) continue;
    const daysAgo = made < 4 ? 0 : 1 + Math.floor(input.rng() * 29);
    const hour = 10 + Math.floor(input.rng() * 8);
    const onCredit = made % 5 === 0;
    const customer = customers[made % customers.length];
    const line = item.price * quantity;
    const paid = onCredit ? Math.floor(line / 2) : line;
    const sale = await createSale(
      input.actor,
      {
        idempotencyKey: randomUUID(),
        customerId: onCredit ? customer?.id : null,
        items: [{ variantId: item.variantId, quantity }],
        paymentMethod: onCredit ? 'CASH' : input.rng() < 0.7 ? 'CASH' : input.rng() < 0.5 ? 'BKASH' : 'NAGAD',
        paidPoisha: paid,
      },
      { soldAt: soldAt(daysAgo, hour) },
    );
    item.qty -= quantity;
    made += 1;
    const saleItemId = sale.sale.items[0]?.id;
    if (quantity === 2 && saleItemId && returnable.length < 2) {
      returnable.push({ saleId: sale.sale.id, saleItemId });
    }
  }

  for (const item of returnable) {
    await createReturn(
      input.actor,
      item.saleId,
      { items: [{ saleItemId: item.saleItemId, quantity: 1 }], refundMethod: 'CASH', note: 'Customer return' },
      { returnedAt: soldAt(0, 18) },
    );
  }

  // Collect part of what is owed, so the due list is not only sales.
  for (const customer of customers.slice(0, 2)) {
    const fresh = await withTenant(input.actor.businessId, input.actor.userId, (tx) =>
      tx.customer.findFirst({ where: { id: customer.id, businessId: input.actor.businessId } }),
    );
    if (fresh && fresh.balancePoisha >= 10000) {
      const pay = Math.floor(fresh.balancePoisha / 2);
      if (pay > 0) {
        await receivePayment(input.actor, customer.id, {
          amountPoisha: pay,
          method: 'CASH',
          note: 'Collected at the counter',
        });
      }
    }
  }
}

export async function runSeed(): Promise<void> {
  const existing = await authQuery<{ user_id: string }>(
    `SELECT user_id FROM app_private.lookup_login($1)`,
    [DEMO.nobanno.ownerPhone],
  );
  if (existing.rows.length > 0) {
    console.log('Demo data is already loaded. Run pnpm db:reset if you want to load it again.');
    return;
  }

  const nobanno = await registerOwner({
    phone: DEMO.nobanno.ownerPhone,
    password: DEMO_PASSWORD,
    name: DEMO.nobanno.ownerName,
    businessName: DEMO.nobanno.businessName,
    recoveryCodes: [DEMO.nobanno.recoveryCode],
    ip: '127.0.0.1',
    userAgent: 'seed',
  });
  const nobannoActor: Actor = {
    userId: nobanno.user.id,
    businessId: nobanno.business.id,
    role: 'OWNER',
    ip: '127.0.0.1',
  };
  await runWithSession(
    {
      businessId: nobanno.business.id,
      userId: nobanno.user.id,
      sessionTokenHash: sha256(nobanno.token),
    },
    async () => {
  await updateSettings(nobannoActor, {
    city: DEMO.nobanno.city,
    address: DEMO.nobanno.address,
    phone: DEMO.nobanno.phone,
  });
  await addMember(nobannoActor, { ...DEMO.nobanno.manager, temporaryPassword: DEMO_PASSWORD });
  await addMember(nobannoActor, { ...DEMO.nobanno.staff, temporaryPassword: DEMO_PASSWORD });
  await addMember(nobannoActor, { ...DEMO.bothShops, temporaryPassword: DEMO_PASSWORD });
  await stockShop({
    actor: nobannoActor,
    products: NOBANNO,
    sales: 45,
    rng: mulberry32(20261204),
    customerNames: CUSTOMER_NAMES.slice(0, 8),
  });
    },
  );

  const rang = await registerOwner({
    phone: DEMO.rangdhanu.ownerPhone,
    password: DEMO_PASSWORD,
    name: DEMO.rangdhanu.ownerName,
    businessName: DEMO.rangdhanu.businessName,
    recoveryCodes: [DEMO.rangdhanu.recoveryCode],
    ip: '127.0.0.1',
    userAgent: 'seed',
  });
  const rangActor: Actor = {
    userId: rang.user.id,
    businessId: rang.business.id,
    role: 'OWNER',
    ip: '127.0.0.1',
  };
  await runWithSession(
    {
      businessId: rang.business.id,
      userId: rang.user.id,
      sessionTokenHash: sha256(rang.token),
    },
    async () => {
  await updateSettings(rangActor, {
    city: DEMO.rangdhanu.city,
    address: DEMO.rangdhanu.address,
    phone: DEMO.rangdhanu.phone,
  });
  await addMember(rangActor, { ...DEMO.rangdhanu.accountant, temporaryPassword: DEMO_PASSWORD });
  await addMember(rangActor, { ...DEMO.bothShops, temporaryPassword: DEMO_PASSWORD });
  await stockShop({
    actor: rangActor,
    products: RANGDHANU,
    sales: 15,
    rng: mulberry32(20261205),
    customerNames: CUSTOMER_NAMES.slice(4, 8),
  });
    },
  );
}
