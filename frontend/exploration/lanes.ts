import type { Page } from '@playwright/test';
import * as walks from '../journeys/happy/walks';
import type { Stage } from '../journeys/support/journeyEnv';
import type { Operation } from './operations';

/*
 * The lanes (#967). The first eleven are the first experiment's five routes and six checkpoints with its seeds; the
 * last starts where no cluster is built. `operations` are what the start view offers: a lane that starts none of them
 * is flagged. The stage of a checkpoint lane is the one its journey's own @real spec uses.
 */

type Common = { id: string; seed: number; stage: Stage; operations: Operation[] };
export type RouteLane = Common & { mode: 'route'; route: string };
export type CheckpointLane = Common & { mode: 'checkpoint'; journey: string; walk: (page: Page) => Promise<void>; checkpoint: string };
export type Lane = RouteLane | CheckpointLane;

const route = (id: string, path: string, stage: Stage, seed: number, operations: Operation[]): Lane => ({ id, mode: 'route', route: path, stage, seed, operations });
const at = (id: string, journey: string, walk: CheckpointLane['walk'], stage: Stage, checkpoint: string, seed: number, operations: Operation[]): Lane => ({
  id,
  mode: 'checkpoint',
  journey,
  walk,
  stage,
  checkpoint,
  seed,
  operations,
});

export const LANES: Lane[] = [
  route('route-weaknesses-42', '/#weaknesses', 'clustered', 42, ['cluster-build']),
  route('route-import-4001', '/#import', 'connected', 4001, ['import']),
  route('route-game-analysis-1001', '/#game-analysis', 'imported', 1001, ['game-analysis']),
  route('route-puzzles-3001', '/#puzzles', 'clustered', 3001, ['move']),
  route('route-weakness-analysis-2001', '/#weakness-analysis', 'analysed', 2001, ['account-analysis']),
  at('j05-import-configured-5101', 'J05', walks.walkImport, 'signedIn', 'import:configured', 5101, ['import']),
  at('j04-analysis-ready-5201', 'J04', walks.walkMyGames, 'imported', 'my-games:analysis-ready', 5201, ['game-analysis']),
  at('j01-variations-open-5301', 'J01', walks.walkLibrary, 'prepared', 'library:variations-open', 5301, []),
  at('j01-ranked-list-5302', 'J01', walks.walkLibrary, 'prepared', 'library:ranked-list', 5302, ['move']),
  at('j02-puzzle-ready-5401', 'J02', walks.walkPractice, 'clustered', 'practice:puzzle-ready', 5401, ['move']),
  at('j02-solved-5402', 'J02', walks.walkPractice, 'clustered', 'practice:solved', 5402, ['move']),
  at('j01-unbuilt-5300', 'J01', walks.walkLibrary, 'prepared', 'library:unbuilt', 5300, ['cluster-build']),
];
