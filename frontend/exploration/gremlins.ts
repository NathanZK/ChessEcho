import path from 'node:path';
import type { Runner } from './explore';

/*
 * The Gremlins.js runner (#967). Gremlins chooses and dispatches the events; the harness only records them, keeps them
 * inside the scope (`__explore.excluded`) and counts every attempt, including those that found no target.
 *
 * Profiles: `default` is Gremlins' own clicker (any pixel, 15 event types); `controls` aims the same seeded clicker at
 * a visible enabled control and sends click 3 : dblclick 1. Both use clicker 70 / form filler 20 / scroller 10.
 * Gremlins' red click markers are turned off: each is a 40 px element on top of the page for one second without
 * `pointer-events: none`, so a later click at the same spot landed on the marker instead of the control.
 */

const LIBRARY = path.join(__dirname, '../node_modules/gremlins.js/dist/gremlins.min.js');
export const DELAY_MS = 25;

export function gremlinsRunner(profile: string): Runner {
  return {
    name: `gremlins-${profile}`,
    async burst(page, burst) {
      if (!(await page.evaluate(() => 'gremlins' in window))) await page.addScriptTag({ path: LIBRARY });
      return page.evaluate(runBurst, { seed: burst.seed, nb: burst.nb, profile, delay: DELAY_MS, index: burst.index });
    },
  };
}

/** Runs in the browser. */
async function runBurst({ seed, nb, profile, delay, index }: { seed: number; nb: number; profile: string; delay: number; index: number }): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Gremlins and harness browser globals
  const w = window as any;
  const g = w.gremlins;
  const ex = w.__explore;
  // Each entry names its burst, so one that reaches the harness late is still filed (and replayed) in this burst.
  const record = (entry: object) => void w.__exploreRecord(JSON.stringify({ burst: index, ...entry }));
  const randomizer = new w.Chance(seed);
  let pending: unknown;
  let candidates: number | undefined;
  let acted = false;
  let made = 0;
  const allowed = (el: Element) => {
    if (ex.excluded(el)) return false;
    pending = ex.target(el);
    return true;
  };
  const positionSelector = () => {
    const rects = [...document.querySelectorAll(ex.CONTROL)]
      .filter((el) => !(el as HTMLButtonElement).disabled)
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight);
    candidates = rects.length;
    if (!rects.length) return [randomizer.natural({ max: innerWidth - 1 }), randomizer.natural({ max: innerHeight - 1 })];
    const r = randomizer.pickone(rects);
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  const aimed = profile === 'controls' ? { positionSelector, clickTypes: ['click', 'click', 'click', 'dblclick'] } : {};
  // Only a species' action line records an entry; any other log line (a Gremlins warning or error) is not an action.
  const log = (...args: unknown[]) => {
    const species = String(args[1]).trim();
    if (species === 'clicker') record({ kind: 'pointer', type: args[2], x: args[4], y: args[5], target: pending, candidates });
    else if (species === 'formFiller') record({ kind: 'fill', target: pending, value: String(args[3]), result: String((args[5] as HTMLInputElement).value ?? '') });
    else if (species === 'scroller') record({ kind: 'scroll', x: args[3], y: args[4] });
    else return;
    acted = true;
  };
  // An attempt that finds no target, or throws, logs no action; it is still an attempt, so it is recorded as a miss.
  const counted = (name: string, species: (deps: unknown) => () => void) => (deps: unknown) => {
    const act = species(deps);
    return () => {
      made += 1;
      acted = false;
      try {
        act();
      } finally {
        if (!acted) record({ kind: 'miss', species: name });
      }
    };
  };
  const horde = g.createHorde({
    randomizer,
    species: [
      counted('clicker', g.species.clicker({ log: true, canClick: allowed, showAction: null, ...aimed })),
      counted('formFiller', g.species.formFiller({ log: true, canFillElement: allowed, showAction: null })),
      counted('scroller', g.species.scroller({ log: true, showAction: null })),
    ],
    mogwais: [],
    strategies: [g.strategies.distribution({ distribution: [0.7, 0.2, 0.1], delay, nb })],
    logger: { log, info: log, warn: log, error: log },
    window,
  });
  await horde.unleash();
  return made;
}
