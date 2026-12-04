import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MeProvider } from '../auth.js';
import { takaToPoisha } from '../lib/money.js';
import { LoginPage } from './AuthPages.js';
import '../i18n.js';

function renderLogin() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MeProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </MeProvider>
    </QueryClientProvider>,
  );
}

describe('login screen', () => {
  it('starts in Bangla and can switch to English', async () => {
    localStorage.setItem('bdbos_locale', 'bn');
    renderLogin();
    expect(await screen.findByRole('heading', { name: 'প্রবেশ' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /ভাষা/ }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('takaToPoisha', () => {
  it('converts taka and paisa without floats', () => {
    expect(takaToPoisha('1500')).toBe(150000);
    expect(takaToPoisha('10.5')).toBe(1050);
    expect(takaToPoisha('10.50')).toBe(1050);
    expect(takaToPoisha('abc')).toBeNull();
  });
});
