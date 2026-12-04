import React from 'react';

export interface StructuralAlphaControlProps {
  alpha: number;
  onAlphaChange: (value: number) => void;
}

const describe = (alpha: number) => {
  if (alpha >= 0.8) return 'Mostly pawn structure';
  return alpha <= 0.2 ? 'Mostly piece placement' : 'Balanced';
};

export const StructuralAlphaControl: React.FC<StructuralAlphaControlProps> = ({ alpha, onAlphaChange }) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between text-caption">
      <label htmlFor="alpha-slider" className="font-semibold text-on-surface">Match more on</label>
      <span className="text-on-surface-variant">{describe(alpha)}</span>
    </div>
    <input
      id="alpha-slider"
      type="range"
      min="0"
      max="1"
      step="0.05"
      value={alpha}
      aria-valuetext={describe(alpha)}
      onChange={(event) => onAlphaChange(parseFloat(event.target.value))}
      className="w-full accent-primary cursor-pointer"
    />
    <div className="flex justify-between text-caption text-on-surface-variant">
      <span>Piece placement</span>
      <span>Pawn structure</span>
    </div>
  </div>
);
