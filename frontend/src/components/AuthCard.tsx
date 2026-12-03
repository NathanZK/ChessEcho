import React, { FormEvent } from 'react';

/**
 * The card /login and /register share (findings F159, F71): the page shell, the card, the ChessProbe mark and the
 * page title with its one-line description. The fields, messages and actions are the children.
 */
export function AuthCard({
  title,
  description,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-surface text-on-surface flex items-center justify-center px-4">
      <form noValidate onSubmit={onSubmit} className="w-full max-w-md space-y-5 rounded-2xl border border-outline-variant bg-surface-container-low p-8 shadow-2xl">
        <div>
          <div className="flex items-center space-x-2.5 mb-3 font-bold tracking-tight text-primary text-emphasis">
            <span className="w-7 h-7 rounded bg-surface-container-high border border-outline-variant flex items-center justify-center text-primary shadow-inner">
              <svg className="w-4 h-4 fill-current text-primary" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M19 22H5v-2h14v2m-1-4H6c-.5 0-.9-.3-1-.7-.4-1.7-.8-4.5 1-6.3 1.1-1.1 2.3-1.6 3-3.5.7-1.9.4-3.5 0-4.5-.1-.3 0-.6.2-.8.2-.2.5-.2.8-.1 1.7.7 3.5 2 4.5 4.4.4.9 1 1.5 1.5 2.5.5.9.8 2 .8 3.5 0 1.2-.5 2.1-1 2.8.5.5.8 1.1.9 1.7.2 1.3-.7 2.4-1.7 3M9.5 9c-.8 0-1.5.7-1.5 1.5s.7 1.5 1.5 1.5 1.5-.7 1.5-1.5S10.3 9 9.5 9z" />
              </svg>
            </span>
            <span className="font-sans font-extrabold tracking-wide text-primary">ChessProbe</span>
          </div>
          <h1 className="text-page font-bold text-on-surface">{title}</h1>
          <p className="mt-1 text-caption text-on-surface-variant">{description}</p>
        </div>
        {children}
      </form>
    </main>
  );
}

/** Shown while `GET /api/me` has not answered, so a signed-in user never sees the form flash. */
AuthCard.Checking = function AuthCardChecking() {
  return (
    <main className="min-h-screen bg-surface text-on-surface flex items-center justify-center px-4">
      <p role="status" className="text-caption text-on-surface-variant">Checking your session…</p>
    </main>
  );
};
