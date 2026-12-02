import React from 'react';

/**
 * The one page container every tab renders inside (findings F27, F71): at most 1536 px wide, centred, with 32 px of
 * side padding. Views must not set their own outer wrapper, page width or page padding. It is a flex column so the
 * Practice workspace can still fill the height of the window.
 */
export function PageContainer({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="page-container" className="mx-auto flex min-h-0 w-full max-w-[1536px] flex-1 flex-col px-8">
      {children}
    </div>
  );
}
