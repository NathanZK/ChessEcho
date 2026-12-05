import { recording } from './data/recording';
import { DEMO_MESSAGE, reportDemoUnsupported } from './demoMode';
import type { DemoRecording, RecordedRoute } from './recording';
import { demoKey, type DemoRouteName } from './routes';

type Counts = { solvedCount: number; failedCount: number; bestSolvedMs?: number | null };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Attempts are counted per position: by its stored id, or by its board and side to move when it has none. */
const fenKey = (fen: string): string => fen.split(' ').slice(0, 4).join(' ');

function unsupported(method: string, input: string): Response {
  // Named in the console so a walk of the demo can tell an unrecorded answer from a deliberate refusal.
  console.warn(`[demo] no recorded answer for ${method} ${input}`);
  reportDemoUnsupported();
  return json({ error: DEMO_MESSAGE, details: [DEMO_MESSAGE] }, 501);
}

/**
 * `fetch` for the static demo (#890): answers each API request from [data] and never touches the network.
 * - A recorded read answers with its body (`204` for a recorded `null`).
 * - Continuations answer `404`: none are recorded, so a puzzle ends after its first move.
 * - Training attempts and puzzle events are kept in memory for this visit only: attempt counts are the recorded
 *   ones plus this visit's attempts, and an event's receipt echoes its submission id.
 * - Anything else answers `501` with [DEMO_MESSAGE] as `error` and `details`, and reports it to the demo notice.
 */
export function createDemoFetch(data: DemoRecording): (input: string, init?: RequestInit) => Promise<Response> {
  const indexes = new Map<RecordedRoute<unknown>, Map<string, number>>();
  const attempts = new Map<string, Counts>();

  const recorded = <R extends RecordedRoute<unknown>>(route: R, key: string): { body: R['bodies'][number] } | null => {
    let index = indexes.get(route);
    if (!index) {
      index = new Map(route.keys.map((k, i) => [k, route.at[i]]));
      indexes.set(route, index);
    }
    const at = index.get(key);
    return at === undefined ? null : { body: route.bodies[at] };
  };

  const counts = (key: string, base: Counts | undefined): Counts => {
    const visit = attempts.get(key) ?? { solvedCount: 0, failedCount: 0 };
    const start = base ?? { solvedCount: 0, failedCount: 0 };
    return { ...start, solvedCount: start.solvedCount + visit.solvedCount, failedCount: start.failedCount + visit.failedCount };
  };

  type Request = { key: string; params: URLSearchParams; body: Record<string, unknown> };
  type Answer = (request: Request) => Response | null;

  const recordAttempt: Answer = ({ body }) => {
    const key = body.positionId ? `id:${body.positionId}` : `fen:${fenKey(String(body.fen ?? ''))}`;
    const visit = attempts.get(key) ?? { solvedCount: 0, failedCount: 0 };
    if (body.solved) visit.solvedCount += 1;
    else if (body.outcome !== 'CANCELLED') visit.failedCount += 1;
    attempts.set(key, visit);
    return json({ ...body, recordedAt: new Date().toISOString() });
  };

  const similar: Answer = ({ key, params }) => {
    const found = recorded(data.similar, key);
    if (!found) return null;
    const limit = Number(params.get('limit') ?? Infinity);
    return json({ ...found.body, results: found.body.results.slice(0, limit) });
  };

  /** The routes answered other than by their recorded body; null means not answerable. */
  const answers: Partial<Record<DemoRouteName, Answer>> = {
    continuation: () => json({ error: 'No continuation in the demo' }, 404),
    event: ({ body }) => json({ submissionId: body.submissionId }),
    attempt: recordAttempt,
    attemptCountById: ({ key }) => json(counts(`id:${key.split('/')[2]}`, recorded(data.attemptCountById, key)?.body)),
    attemptCountByFen: ({ key, params }) =>
      json(counts(`fen:${fenKey(params.get('fen') ?? '')}`, recorded(data.attemptCountByFen, key)?.body)),
    similar,
  };

  const recordedBody = (name: DemoRouteName, { key }: Request): Response | null => {
    const found = recorded(data[name as keyof DemoRecording] as RecordedRoute<unknown>, key);
    if (!found) return null;
    return found.body === null ? new Response(null, { status: 204 }) : json(found.body);
  };

  return async (input, init) => {
    const method = init?.method ?? 'GET';
    const match = demoKey(input, method);
    if (!match) return unsupported(method, input);
    const request: Request = {
      key: match.key,
      params: new URL(input, 'http://demo.invalid').searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : {},
    };
    const answer = answers[match.name] ?? ((r: Request) => recordedBody(match.name, r));
    return answer(request) ?? unsupported(method, input);
  };
}

/** The demo's `fetch`, over the committed recording. Loading this module also sets the dummy `XSRF-TOKEN` cookie the
 * state-changing calls read, so none of them asks a server for one. */
export const demoFetch = createDemoFetch(recording);

if (typeof document !== 'undefined') document.cookie = 'XSRF-TOKEN=demo; path=/';
