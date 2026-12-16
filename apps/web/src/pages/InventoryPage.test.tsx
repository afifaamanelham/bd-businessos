import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '../auth.js';
import i18n from '../i18n.js';
import { InventoryPage } from './InventoryPage.js';
import { PosPage } from './PosPage.js';

const VARIANT_ID = '11111111-1111-4111-8111-111111111111';

interface FakeServer {
  stock: number;
  posts: Array<Record<string, unknown>>;
  /** Decides what each POST to /api/inventory/adjustments does. */
  onAdjust: (body: Record<string, unknown>, call: number) => Promise<Response>;
}

let server: FakeServer;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function variantRow() {
  return {
    id: VARIANT_ID,
    sku: 'TESTCO-S-RED-6377',
    size: 'S',
    colour: 'Red',
    sellingPricePoisha: 120000,
    quantityOnHand: server.stock,
    product: { name: 'Test Cotton Kurti', nameBn: null },
  };
}

/** Apply an adjustment the way the server does: once per key. */
const savedKeys = new Map<string, number>();
function applyOnce(body: Record<string, unknown>): Response {
  const key = String(body.idempotencyKey);
  if (savedKeys.has(key)) {
    return json({ movementId: 'm-1', variantId: VARIANT_ID, quantityOnHand: server.stock, replayed: true });
  }
  server.stock += Number(body.quantity);
  savedKeys.set(key, server.stock);
  return json({ movementId: 'm-1', variantId: VARIANT_ID, quantityOnHand: server.stock, replayed: false }, 201);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.setItem('bdbos_locale', 'en');
  savedKeys.clear();
  server = { stock: 2, posts: [], onAdjust: async (body) => applyOnce(body) };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/csrf') return json({ csrfToken: 'csrf-test' });
      if (url === '/api/auth/me') {
        return json({
          user: { id: 'u1', name: 'Owner', phone: '01700000000', preferredLocale: 'en' },
          business: null,
          businesses: [],
          permissions: ['inventory.view', 'inventory.adjust', 'sales.create', 'products.view'],
        });
      }
      if (url === '/api/inventory/low-stock') return json({ variants: [] });
      if (url.startsWith('/api/variants')) return json({ variants: [variantRow()] });
      if (url === '/api/customers') return json({ customers: [] });
      if (url === '/api/inventory/adjustments' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        server.posts.push(body);
        return server.onAdjust(body, server.posts.length);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPages(withPos = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MeProvider>
        <MemoryRouter>
          {withPos ? <PosPage /> : null}
          <InventoryPage />
        </MemoryRouter>
      </MeProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function fillPurchase(quantity = '5') {
  const search = await screen.findByPlaceholderText('Search by product name or SKU');
  await userEvent.type(search, 'TESTCO');
  const select = screen.getByRole('combobox', { name: 'Variants' });
  await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
  await userEvent.selectOptions(select, VARIANT_ID);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'PURCHASE_IN');
  await userEvent.type(screen.getByRole('spinbutton', { name: 'Quantity' }), quantity);
  await userEvent.clear(screen.getByRole('textbox', { name: 'Cost per piece' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Cost per piece' }), '800');
  await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Test stock purchase');
}

describe('stock adjustment form', () => {
  it('shows the product, variant, SKU and current stock, and blocks a negative purchase', async () => {
    renderPages();
    await fillPurchase('-3');
    const details = screen.getByLabelText('Selected variant');
    expect(within(details).getByText('Test Cotton Kurti')).toBeInTheDocument();
    expect(within(details).getByText('S / Red')).toBeInTheDocument();
    expect(within(details).getByText('TESTCO-S-RED-6377')).toBeInTheDocument();
    expect(screen.getByTestId('current-stock')).toHaveTextContent('2');
    expect(screen.getByText('Enter how many pieces came in. It must be more than 0.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Opening stock and purchases must be more than 0.');
    expect(server.posts).toHaveLength(0);
  });

  it('sends one request for many rapid Save clicks and shows Saving…', async () => {
    let release: () => void = () => undefined;
    server.onAdjust = (body) =>
      new Promise((resolve) => {
        release = () => resolve(applyOnce(body));
      });
    renderPages();
    await fillPurchase('5');
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!;
    // Submit events bypass the disabled button, so this tests the in-flight guard itself.
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.submit(form);
    const busy = await screen.findByRole('button', { name: 'Saving…' });
    expect(busy).toBeDisabled();
    fireEvent.submit(form);
    await waitFor(() => expect(server.posts).toHaveLength(1));
    release();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Stock updated. Test Cotton Kurti · S / Red now has 7 pieces.',
    );
    expect(server.posts).toHaveLength(1);
    expect(server.stock).toBe(7);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('keeps the same key when a failed request is retried, and uses a new key for the next change', async () => {
    server.onAdjust = async (body, call) => {
      if (call === 1) {
        // The server saved it, but the answer never arrived.
        applyOnce(body);
        throw new TypeError('Failed to fetch');
      }
      return applyOnce(body);
    };
    renderPages();
    await fillPurchase('5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
    expect(server.stock).toBe(7);

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('already saved');
    expect(server.posts).toHaveLength(2);
    expect(server.posts[1]!.idempotencyKey).toBe(server.posts[0]!.idempotencyKey);
    expect(server.stock).toBe(7);

    // A new adjustment, even with the same numbers, gets a new key.
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Quantity' }), '5');
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Test stock purchase');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.posts).toHaveLength(3));
    expect(server.posts[2]!.idempotencyKey).not.toBe(server.posts[0]!.idempotencyKey);
    expect(server.stock).toBe(12);
  });

  it('updates the Sell (POS) stock and the Stock page without a page refresh', async () => {
    const client = renderPages(true);
    expect(await screen.findByText('In stock: 2')).toBeInTheDocument();
    client.setQueryData(['dashboard'], { lowStock: [] });
    client.setQueryData(['products', ''], { products: [] });
    client.setQueryData(['product', 'p1'], { product: {} });

    await fillPurchase('5');
    expect(screen.getByTestId('current-stock')).toHaveTextContent('2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('In stock: 7')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('current-stock')).toHaveTextContent('7'));
    for (const key of [['dashboard'], ['products', ''], ['product', 'p1']]) {
      expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
  });

  it('shows a clear message when stock would go negative', async () => {
    server.onAdjust = async () =>
      json({ error: { code: 'STOCK_INSUFFICIENT', message: 'That would make the stock negative.' } }, 409);
    renderPages();
    const search = await screen.findByPlaceholderText('Search by product name or SKU');
    await userEvent.type(search, 'TESTCO');
    const select = screen.getByRole('combobox', { name: 'Variants' });
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
    await userEvent.selectOptions(select, VARIANT_ID);
    expect(screen.getByText(/A negative number/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Quantity' }), '-9');
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Count correction');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough stock. This would make the stock negative.');
    expect(server.stock).toBe(2);
  });
});
