import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MeProvider } from '../auth.js';
import i18n from '../i18n.js';
import { takaToPoisha } from '../lib/money.js';
import { LoginPage } from './AuthPages.js';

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

describe('password changed notice', () => {
  it('stays on the login screen when StrictMode mounts the page twice', async () => {
    await i18n.changeLanguage('en');
    sessionStorage.setItem('bdbos_password_changed', '1');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <MeProvider>
            <MemoryRouter>
              <LoginPage />
            </MemoryRouter>
          </MeProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
    expect(await screen.findByText('Your password was changed. Please sign in again.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    view.unmount();
    const again = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <StrictMode>
        <QueryClientProvider client={again}>
          <MeProvider>
            <MemoryRouter>
              <LoginPage />
            </MemoryRouter>
          </MeProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
    expect(screen.queryByText('Your password was changed. Please sign in again.')).toBeNull();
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
