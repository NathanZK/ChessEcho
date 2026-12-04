import type { TabValue } from '@/utils/browserStores';

/** Each page's name as the header spells it; "Back to …" uses the same words (PO-DEC-21). */
export const TAB_NAMES: Record<TabValue, string> = {
  puzzles: 'Practice Puzzles',
  weaknesses: 'Weakness Library',
  'weakness-analysis': 'Exact-Position Analysis',
  'long-decisions': 'Decision Timing',
  'similar-positions': 'Similar Positions',
  import: 'Import Games',
  progress: 'Progress',
  'game-analysis': 'My Games',
};
