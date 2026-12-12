import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMe } from '../auth.js';
import { Button, Field, inputClass } from '../components/ui.js';
import { api, rememberCsrf } from '../lib/api.js';
import { errorText } from '../lib/text.js';

// StrictMode mounts, cleans up, and mounts again. Removing the flag inside
// useState runs on the first mount, so the second mount would miss it.
// Remember the flag here until the extra mount has finished.
let passwordChangedLatch = false;

function readPasswordChangedNotice(): boolean {
  if (sessionStorage.getItem('bdbos_password_changed') === '1') {
    sessionStorage.removeItem('bdbos_password_changed');
    passwordChangedLatch = true;
  }
  return passwordChangedLatch;
}

function LanguageButton() {
  const { i18n, t } = useTranslation();
  return (
    <button
      type="button"
      className="text-sm font-semibold text-brand-800"
      onClick={() => {
        const next = i18n.language.startsWith('en') ? 'bn' : 'en';
        localStorage.setItem('bdbos_locale', next);
        document.documentElement.lang = next;
        void i18n.changeLanguage(next);
      }}
    >
      {t('auth.language')}: {i18n.language.startsWith('en') ? 'English' : 'বাংলা'}
    </button>
  );
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-sea-900">{t('app.name')}</h1>
        <LanguageButton />
      </div>
      <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <h2 className="mb-4 text-xl font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refresh } = useMe();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [passwordChanged] = useState(readPasswordChangedNotice);
  useEffect(() => {
    if (!passwordChanged) return;
    const timer = window.setTimeout(() => {
      passwordChangedLatch = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [passwordChanged]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      const result = await api<{ csrfToken: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ phone: form.get('phone'), password: form.get('password') }),
      });
      rememberCsrf(result.csrfToken);
      await refresh();
      navigate('/');
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setPending(false);
    }
  }

  return (
    <Shell title={t('auth.login')}>
      {passwordChanged ? <p className="mb-3 text-sm text-brand-800">{t('auth.passwordChanged')}</p> : null}
      <form className="space-y-3" onSubmit={(event) => void onSubmit(event)}>
        <Field label={t('auth.phone')}>
          <input className={inputClass} name="phone" required autoComplete="username" />
        </Field>
        <Field label={t('auth.password')}>
          <input className={inputClass} name="password" type="password" required autoComplete="current-password" />
        </Field>
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        <Button type="submit" disabled={pending} className="w-full">
          {t('auth.submitLogin')}
        </Button>
      </form>
      <p className="mt-4 text-sm">
        <Link className="text-blue-700 underline" to="/register">
          {t('auth.noAccount')}
        </Link>
      </p>
      <p className="mt-2 text-sm">
        <Link className="text-blue-700 underline" to="/recover">
          {t('auth.forgot')}
        </Link>
      </p>
    </Shell>
  );
}

export function RegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refresh } = useMe();
  const [error, setError] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      const result = await api<{ csrfToken: string; recoveryCodes: string[] }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          phone: form.get('phone'),
          password: form.get('password'),
          name: form.get('name'),
          businessName: form.get('businessName'),
          email: form.get('email') || undefined,
          preferredLocale: localStorage.getItem('bdbos_locale') === 'en' ? 'en' : 'bn',
        }),
      });
      rememberCsrf(result.csrfToken);
      setCodes(result.recoveryCodes);
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  if (codes) {
    return (
      <Shell title={t('auth.saveCodes')}>
        <ul className="space-y-2 font-mono text-lg">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <Button
          className="mt-4 w-full"
          type="button"
          onClick={() => {
            void refresh().then(() => navigate('/'));
          }}
        >
          {t('auth.continue')}
        </Button>
      </Shell>
    );
  }

  return (
    <Shell title={t('auth.register')}>
      <form className="space-y-3" onSubmit={(event) => void onSubmit(event)}>
        <Field label={t('auth.name')}>
          <input className={inputClass} name="name" required />
        </Field>
        <Field label={t('auth.businessName')}>
          <input className={inputClass} name="businessName" required />
        </Field>
        <Field label={t('auth.phone')}>
          <input className={inputClass} name="phone" required />
        </Field>
        <Field label={t('auth.email')}>
          <input className={inputClass} name="email" type="email" />
        </Field>
        <Field label={t('auth.password')}>
          <input className={inputClass} name="password" type="password" required minLength={8} />
        </Field>
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        <Button type="submit" className="w-full">
          {t('auth.submitRegister')}
        </Button>
      </form>
      <p className="mt-4 text-sm">
        <Link className="text-blue-700 underline" to="/login">
          {t('auth.hasAccount')}
        </Link>
      </p>
    </Shell>
  );
}

export function RecoverPage() {
  const { t } = useTranslation();
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      await api('/api/auth/recover', {
        method: 'POST',
        body: JSON.stringify({
          phone: form.get('phone'),
          recoveryCode: form.get('code'),
          newPassword: form.get('password'),
        }),
      });
      setDone(true);
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <Shell title={t('auth.recover')}>
      {done ? (
        <Link className="text-blue-700 underline" to="/login">
          {t('auth.submitLogin')}
        </Link>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void onSubmit(event)}>
          <Field label={t('auth.phone')}>
            <input className={inputClass} name="phone" required />
          </Field>
          <Field label={t('auth.recoveryCode')}>
            <input className={inputClass} name="code" required />
          </Field>
          <Field label={t('auth.newPassword')}>
            <input className={inputClass} name="password" type="password" required minLength={8} />
          </Field>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <Button type="submit" className="w-full">
            {t('auth.recover')}
          </Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      await api('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: params.get('token'), newPassword: form.get('password') }),
      });
      setDone(true);
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <Shell title={t('auth.reset')}>
      {done ? (
        <Link className="text-blue-700 underline" to="/login">
          {t('auth.submitLogin')}
        </Link>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void onSubmit(event)}>
          <Field label={t('auth.newPassword')}>
            <input className={inputClass} name="password" type="password" required minLength={8} />
          </Field>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <Button type="submit">{t('common.save')}</Button>
        </form>
      )}
    </Shell>
  );
}
