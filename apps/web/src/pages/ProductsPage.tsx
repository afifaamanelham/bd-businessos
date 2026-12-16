import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useCan } from '../auth.js';
import { Button, Field, Panel, Status, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { money, num } from '../lib/format.js';
import { takaToPoisha } from '../lib/money.js';
import { STOCK_QUERY_OPTIONS } from '../lib/stock.js';
import { errorText, localName } from '../lib/text.js';

interface Variant {
  id: string;
  size: string;
  colour: string;
  sku: string;
  quantityOnHand: number;
  sellingPricePoisha: number;
  reorderLevel: number;
}
interface Product {
  id: string;
  name: string;
  nameBn: string | null;
  brand: string | null;
  basePricePoisha: number;
  variants: Variant[];
  category: { id: string; name: string; nameBn: string | null } | null;
}
interface Category {
  id: string;
  name: string;
  nameBn: string | null;
}

export function ProductsPage() {
  const { t, i18n } = useTranslation();
  const canManage = useCan('products.manage');
  const [q, setQ] = useState('');
  const query = useQuery({
    queryKey: ['products', q],
    queryFn: () => api<{ products: Product[] }>(`/api/products?q=${encodeURIComponent(q)}`),
    ...STOCK_QUERY_OPTIONS,
  });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('products.title')}</h1>
        {canManage ? (
          <Link to="/products/new">
            <Button type="button">{t('products.new')}</Button>
          </Link>
        ) : null}
      </div>
      <input className={inputClass} placeholder={t('common.search')} value={q} onChange={(event) => setQ(event.target.value)} />
      {!query.data ? (
        <Status
          state={query.isError ? 'error' : 'loading'}
          loading={t('common.loading')}
          error={t('common.error')}
          empty={t('common.empty')}
          retry={t('common.retry')}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.products.length === 0 ? (
        <p className="text-slate-500">{t('common.empty')}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {query.data.products.map((product) => (
            <Link key={product.id} to={`/products/${product.id}`} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
              <p className="font-semibold">{localName(i18n.language, product.name, product.nameBn)}</p>
              <p className="text-sm text-slate-500">
                {product.category ? localName(i18n.language, product.category.name, product.category.nameBn) : ''}{' '}
                · {num(product.variants.length, i18n.language)} {t('products.variants')}
              </p>
              <p className="mt-2">{money(product.basePricePoisha, i18n.language)}</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProductFormPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<{ categories: Category[] }>('/api/categories'),
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const price = takaToPoisha(String(form.get('price') ?? ''));
    const cost = takaToPoisha(String(form.get('cost') ?? '0'));
    if (price === null || cost === null) {
      setError(t('errors.VALIDATION'));
      return;
    }
    setError('');
    try {
      const categoryName = String(form.get('newCategory') ?? '').trim();
      let categoryId = String(form.get('categoryId') ?? '') || null;
      if (categoryName) {
        const created = await api<{ category: Category }>('/api/categories', {
          method: 'POST',
          body: JSON.stringify({
            name: categoryName,
            nameBn: String(form.get('newCategoryBn') ?? '') || undefined,
          }),
        });
        categoryId = created.category.id;
      }
      await api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          nameBn: String(form.get('nameBn') ?? '') || undefined,
          brand: String(form.get('brand') ?? '') || undefined,
          description: String(form.get('description') ?? '') || undefined,
          categoryId,
          basePricePoisha: price,
          defaultCostPoisha: cost,
          defaultReorderLevel: Number(form.get('reorder') ?? 0),
          sizes: String(form.get('sizes') ?? '')
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
          colours: String(form.get('colours') ?? '')
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      navigate('/products');
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <Panel title={t('products.new')}>
      <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => void onSubmit(event)}>
        <Field label={t('products.name')}>
          <input className={inputClass} name="name" required />
        </Field>
        <Field label={t('products.nameBn')}>
          <input className={inputClass} name="nameBn" />
        </Field>
        <Field label={t('products.brand')}>
          <input className={inputClass} name="brand" />
        </Field>
        <Field label={t('products.category')}>
          <select className={inputClass} name="categoryId" defaultValue="">
            <option value="" />
            {(categories.data?.categories ?? []).map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('products.categoryName')}>
          <input className={inputClass} name="newCategory" />
        </Field>
        <Field label={t('products.categoryNameBn')}>
          <input className={inputClass} name="newCategoryBn" />
        </Field>
        <Field label={t('products.price')}>
          <input className={inputClass} name="price" required inputMode="decimal" />
        </Field>
        <Field label={t('products.cost')}>
          <input className={inputClass} name="cost" required inputMode="decimal" defaultValue="0" />
        </Field>
        <Field label={t('products.sizes')}>
          <input className={inputClass} name="sizes" required placeholder="S, M, L" />
        </Field>
        <Field label={t('products.colours')}>
          <input className={inputClass} name="colours" required placeholder="Red, Blue" />
        </Field>
        <Field label={t('products.reorder')}>
          <input className={inputClass} name="reorder" type="number" min={0} defaultValue={2} />
        </Field>
        <Field label={t('products.description')}>
          <textarea className={inputClass} name="description" rows={3} />
        </Field>
        <p className="text-sm text-slate-500 md:col-span-2">{t('products.reorderHelp')}</p>
        {error ? <p className="text-sm text-red-700 md:col-span-2">{error}</p> : null}
        <Button type="submit">{t('common.save')}</Button>
      </form>
    </Panel>
  );
}

export function ProductDetailPage() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation();
  const canManage = useCan('products.manage');
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['product', id],
    queryFn: () => api<{ product: Product }>(`/api/products/${id}`),
    ...STOCK_QUERY_OPTIONS,
  });
  if (!query.data) {
    return (
      <Status
        state={query.isError ? 'error' : 'loading'}
        loading={t('common.loading')}
        error={t('common.error')}
        empty={t('common.empty')}
        retry={t('common.retry')}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const product = query.data.product;
  return (
    <div className="space-y-4">
      <Link className="text-sm text-blue-700 underline" to="/products">
        {t('common.back')}
      </Link>
      <h1 className="text-2xl font-semibold">{localName(i18n.language, product.name, product.nameBn)}</h1>
      <Panel title={t('products.variants')}>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-slate-500">
              <th>{t('invoice.size')}</th>
              <th>{t('invoice.colour')}</th>
              <th>{t('products.sku')}</th>
              <th>{t('inventory.onHand')}</th>
              <th>{t('invoice.rate')}</th>
            </tr>
          </thead>
          <tbody>
            {product.variants.map((variant) => (
              <tr key={variant.id} className="border-t">
                <td className="py-2">{variant.size}</td>
                <td>{variant.colour}</td>
                <td>{variant.sku}</td>
                <td>{num(variant.quantityOnHand, i18n.language)}</td>
                <td>{money(variant.sellingPricePoisha, i18n.language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      {canManage ? (
        <Button
          tone="danger"
          type="button"
          onClick={() => {
            void api(`/api/products/${product.id}/archive`, { method: 'POST' }).then(async () => {
              await queryClient.invalidateQueries({ queryKey: ['products'] });
              window.location.assign('/products');
            });
          }}
        >
          {t('products.archive')}
        </Button>
      ) : null}
    </div>
  );
}
