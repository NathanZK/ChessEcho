import { isDemo } from '@/demo/demoMode';

/**
 * Validates whether a candidate string is a supported, well-formed Chess.com game URL.
 * Returns true if the URL uses http/https, has chess.com or www.chess.com hostname,
 * and points to a supported game path (/game/live/, /game/daily/, /game/computer/).
 */
export function isValidChessComUrl(candidate: unknown): candidate is string {
  // The demo's sample games are made up, so it links to no Chess.com game (#890).
  if (isDemo) return false;
  if (typeof candidate !== 'string') {
    return false;
  }
  const trimmed = candidate.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'chess.com' && host !== 'www.chess.com') {
      return false;
    }
    return (
      url.pathname.startsWith('/game/live/') ||
      url.pathname.startsWith('/game/daily/') ||
      url.pathname.startsWith('/game/computer/')
    );
  } catch {
    return false;
  }
}

/**
 * Constructs an exact-ply Chess.com game URL with ?move={plyNumber}.
 * Returns null if the identifier/URL is unverified, malformed, or unsupported.
 *
 * @param platformGameId - Stored platform game ID (absolute URL or raw numeric ID)
 * @param plyNumber - Exact ply number in the game
 * @param timeControl - Optional time control string to distinguish daily from live games
 */
export function buildExactPlyChessComUrl(
  platformGameId: string,
  plyNumber: number,
  timeControl?: string | null
): string | null {
  // The demo's sample games are made up, so it links to no Chess.com game (#890).
  if (isDemo) return null;
  if (!platformGameId || typeof platformGameId !== 'string') {
    return null;
  }
  const trimmed = platformGameId.trim();
  if (!trimmed) {
    return null;
  }
  const ply = Math.max(0, plyNumber);

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    if (!isValidChessComUrl(trimmed)) {
      return null;
    }
    try {
      const url = new URL(trimmed);
      url.protocol = 'https:';
      url.searchParams.set('move', ply.toString());
      return url.toString();
    } catch {
      return null;
    }
  }

  if (/^\d+$/.test(trimmed)) {
    const isDaily = timeControl ? timeControl.toLowerCase().includes('daily') : false;
    const type = isDaily ? 'daily' : 'live';
    return `https://www.chess.com/game/${type}/${trimmed}?move=${ply}`;
  }

  return null;
}
