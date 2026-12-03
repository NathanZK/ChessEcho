import React from 'react';
import Link from 'next/link';
import type { AuthResult } from '@/services/api';

export const PASSWORD_MIN_LENGTH = 8;

export type AuthMessage =
  | { code: 'invalid-email' | 'short-password' | 'email-in-use' | 'invalid-credentials' | 'rate-limited' }
  | { code: 'other'; text: string };

/** A deliberately loose shape check; the server holds the real rule. */
export const isPlausibleEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/**
 * The plain message for a sign-in or registration that did not succeed. The server's own field wording
 * (`details`) is never passed on.
 */
export function messageForFailure(result: Exclude<AuthResult, { status: 'authenticated' }>): AuthMessage {
  if (result.status === 'unauthenticated') return { code: 'invalid-credentials' };
  switch (result.kind) {
    case 'conflict':
      return { code: 'email-in-use' };
    case 'rate-limited':
      return { code: 'rate-limited' };
    case 'validation':
      return { code: result.field === 'email' ? 'invalid-email' : 'short-password' };
    case 'server':
      return { code: 'other', text: 'Something went wrong. Please try again.' };
    default:
      return { code: 'other', text: result.error || 'Unable to reach ChessProbe. Please try again.' };
  }
}

const TEXT: Record<Exclude<AuthMessage['code'], 'other' | 'email-in-use'>, string> = {
  'invalid-email': 'Enter a valid email address.',
  'short-password': `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  'invalid-credentials': 'Invalid email or password.',
  'rate-limited': 'Too many attempts. Wait a few minutes and try again.',
};

/** The one alert /login and /register share, in the page's own style. */
export function AuthAlert({ message, signInHref }: { message: AuthMessage; signInHref: string }) {
  return (
    <p role="alert" className="rounded-lg border border-error-container bg-error-container/20 p-3 text-caption text-error">
      {message.code === 'email-in-use' ? (
        <>
          That email is already registered. <Link className="underline" href={signInHref}>Sign in</Link> instead.
        </>
      ) : message.code === 'other' ? (
        message.text
      ) : (
        TEXT[message.code]
      )}
    </p>
  );
}
