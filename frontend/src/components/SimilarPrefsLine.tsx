import React, { useState } from 'react';
import { ANALYSIS_SIMILAR_COUNTS, type SimilarPrefs } from '@/utils/browserStores';
import { SIMILAR_LEVEL_LABELS, type SimilarLevel } from '@/utils/severityNames';

const SELECT = 'rounded-lg border border-outline-variant bg-surface-container-high px-2 py-1 text-on-surface';

export function CountSelect({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="flex items-center gap-2">
      <span>{label}</span>
      <select aria-label={label} className={SELECT} value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {ANALYSIS_SIMILAR_COUNTS.map((count) => (
          <option key={count} value={count}>{count}</option>
        ))}
      </select>
    </label>
  );
}

/** Above the game list: for which moves "Analyze" finds similar positions, and how many, with "Change" (F102). */
export function SimilarPrefsLine({ prefs, onChange }: { prefs: SimilarPrefs; onChange: (prefs: SimilarPrefs) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2 text-caption text-on-surface-variant">
      <p className="flex flex-wrap items-center gap-2">
        <span>{`Similar positions: ${SIMILAR_LEVEL_LABELS[prefs.level]} · ${prefs.structural} structural · ${prefs.dynamic} dynamic`}</span>
        <button type="button" aria-expanded={open} className="font-semibold text-primary underline cursor-pointer" onClick={() => setOpen((value) => !value)}>
          Change
        </button>
      </p>
      {open && (
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            <span>Find similar positions for</span>
            <select
              aria-label="Find similar positions for"
              className={SELECT}
              value={prefs.level}
              onChange={(event) => onChange({ ...prefs, level: event.target.value as SimilarLevel })}
            >
              {Object.entries(SIMILAR_LEVEL_LABELS).map(([level, label]) => (
                <option key={level} value={level}>{label}</option>
              ))}
            </select>
          </label>
          <CountSelect label="Structural results" value={prefs.structural} onChange={(structural) => onChange({ ...prefs, structural })} />
          <CountSelect label="Dynamic results" value={prefs.dynamic} onChange={(dynamic) => onChange({ ...prefs, dynamic })} />
        </div>
      )}
    </div>
  );
}
