import React from 'react';

export interface PracticeWorkspaceProps {
  /** The line above the board: the way back, the title and the position in a queue. */
  header: React.ReactNode;
  /** The shared `EvalBar` beside the board. */
  evalBar: React.ReactNode;
  boardAttributes?: Record<`data-${string}`, string | undefined>;
  /** The board and its toolbar. */
  children: React.ReactNode;
  sidebar: React.ReactNode;
  /** The panel keeps the board's height and scrolls inside it, for content such as a long move list. */
  scrollSidebar?: boolean;
}

/** The one workspace of practice and game analysis: a large board on the left, a panel on the right (F108). */
export function PracticeWorkspace({ header, evalBar, boardAttributes, children, sidebar, scrollSidebar }: PracticeWorkspaceProps) {
  return (
    <div className="flex flex-col w-full">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-outline-variant w-full mb-4">
        {header}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full items-start">
        <div data-testid="practice-board-column" className="lg:col-span-8 2xl:col-span-9 flex flex-col items-center">
          <div className="flex items-start justify-center gap-3 w-full">
            <div className="hidden sm:flex flex-col items-center pt-1 shrink-0">
              <span className="text-caption font-bold text-on-surface-variant mb-1.5 uppercase tracking-wider">
                Eval
              </span>
              {evalBar}
            </div>

            <div data-testid="practice-board-area" {...boardAttributes} className="w-full max-w-[680px] shrink-0 flex flex-col space-y-2.5">
              {children}
            </div>
          </div>
        </div>

        {/* As tall as the board column, so the panel's box is the same whatever it holds. */}
        <div data-testid="practice-sidebar-panel" className="relative lg:col-span-4 2xl:col-span-3 lg:self-stretch w-full">
          <div className={`space-y-4 ${scrollSidebar ? 'lg:absolute lg:inset-0 lg:overflow-y-auto' : ''}`}>{sidebar}</div>
        </div>
      </div>
    </div>
  );
}
