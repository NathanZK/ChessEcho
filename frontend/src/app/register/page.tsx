'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { AuthCard } from '@/components/AuthCard';
import { AuthAlert, PASSWORD_MIN_LENGTH, isPlausibleEmail, messageForFailure, type AuthMessage } from '@/components/AuthAlert';
import { register } from '@/services/api';
import { useAuthPage } from '@/hooks/useAuthPage';
import { authPageHref, DEFAULT_REGISTER_LANDING } from '@/utils/postAuthRedirect';

export default function RegisterPage() {
  const { nextPath, target, ready, bootError, router } = useAuthPage(DEFAULT_REGISTER_LANDING);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [message, setMessage] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!isPlausibleEmail(email)) {
      setMessage({ code: 'invalid-email' });
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      setMessage({ code: 'short-password' });
      return;
    }
    setBusy(true);
    const result = await register(email, password);
    if (result.status === 'authenticated') {
      router.push(target);
    } else {
      setMessage(messageForFailure(result));
      setBusy(false);
    }
  }

  if (!ready) return <AuthCard.Checking />;
  const shownMessage: AuthMessage | null = message ?? (bootError ? { code: 'other', text: bootError } : null);

  return (
    <AuthCard title="Create your ChessProbe account" description="Your password is used only for this sign-in." onSubmit={submit}>
      {shownMessage && <AuthAlert message={shownMessage} signInHref={authPageHref('/login', nextPath)} />}
      <label className="block text-caption font-medium text-on-surface">
        Email
        <input
          className="mt-1.5 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-on-surface font-sans text-body outline-none focus:border-primary transition"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <label className="block text-caption font-medium text-on-surface">
        Password
        <div className="relative mt-1.5">
          <input
            className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 pr-11 text-on-surface font-sans text-body outline-none focus:border-primary transition"
            type={passwordVisible ? 'text' : 'password'}
            autoComplete="new-password"
              minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button
            type="button"
            onClick={() => setPasswordVisible((visible) => !visible)}
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={passwordVisible}
            className="absolute inset-y-0 right-0 flex items-center rounded-r-lg px-3 text-outline hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            {passwordVisible ? <EyeOff aria-hidden="true" className="h-4 w-4" /> : <Eye aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>
        <span className="mt-1 block text-caption text-outline">Use at least {PASSWORD_MIN_LENGTH} characters.</span>
      </label>
      <button
        disabled={busy}
        className="w-full rounded-lg bg-primary-container hover:bg-primary text-on-primary-container px-4 py-2 font-bold text-caption transition shadow-sm disabled:opacity-50 cursor-pointer"
      >
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      <p className="text-center text-caption text-on-surface-variant">
        Already registered? <Link className="text-primary hover:underline" href={authPageHref('/login', nextPath)}>Sign in</Link>
      </p>
    </AuthCard>
  );
}
