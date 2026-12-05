'use client';

import React, { useEffect, useState } from 'react';

import { DEMO_MESSAGE, onDemoUnsupported } from './demoMode';

const REPOSITORY = 'https://github.com/NathanZK/ChessEcho';

/**
 * The static demo's notice (#890), on every page: the data is a made-up sample, and the full app is on GitHub. It
 * also explains, in a dialog, each action the demo cannot do (see `reportDemoUnsupported`); "Back" closes it, leaving
 * the visitor where they were, since the action itself did not happen.
 */
export function DemoNotice() {
  const [explaining, setExplaining] = useState(false);
  useEffect(() => onDemoUnsupported(() => setExplaining(true)), []);
  useEffect(() => {
    if (!explaining) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExplaining(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [explaining]);

  return (
    <>
      <div role="note" className="bg-primary-container px-4 py-2 text-center text-caption text-on-primary-container">
        Demo with sample data from made-up games: nothing you do here is saved.{' '}
        <a className="font-bold underline" href={REPOSITORY} target="_blank" rel="noopener noreferrer">
          Get ChessProbe on GitHub
        </a>
      </div>
      {explaining && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="demo-unsupported-title"
            className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl"
          >
            <h2 id="demo-unsupported-title" className="text-section font-bold text-white">Not in the demo</h2>
            <p className="text-body text-slate-300">{DEMO_MESSAGE}</p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setExplaining(false)}
                className="rounded-xl bg-primary px-4 py-2 text-caption font-bold text-on-primary-container"
              >
                Back
              </button>
              <a className="text-caption font-bold text-primary underline" href={REPOSITORY} target="_blank" rel="noopener noreferrer">
                Get the full app
              </a>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
