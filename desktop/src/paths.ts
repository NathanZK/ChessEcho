import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const JVM_FLAGS = ['-Xms64m', '-Xmx768m', '-XX:+UseSerialGC', '-Dfile.encoding=UTF-8'];

export interface Resources {
  command: string;
  args: string[];
  uiDir: string;
  engine: string;
  /** Written by staging next to the engine; absent when a development override replaces the engine. */
  engineBuildIdFile?: string;
}

export interface ResourceContext {
  packaged: boolean;
  /** `process.resourcesPath` of the packaged app. */
  resourcesPath: string;
  /** `desktop/build/stage`, used when not packaged. */
  stageDir: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

/** Development only: a JSON array of strings that replaces the whole backend command. */
function devCommand(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === 'string')) {
    throw new Error('CHESSPROBE_DEV_BACKEND_COMMAND must be a JSON array of strings.');
  }
  return parsed as string[];
}

/** Packaged: everything under the app's resources. Development: the staged layout, each part overridable. */
export function resolveResources(ctx: ResourceContext): Resources {
  const root = ctx.packaged ? ctx.resourcesPath : ctx.stageDir;
  const exe = ctx.platform === 'win32' ? '.exe' : '';
  const dev = (name: string, fallback: string): string => (!ctx.packaged && ctx.env[name]) || fallback;

  const java = dev('CHESSPROBE_DEV_JAVA', join(root, 'runtime', 'bin', `java${exe}`));
  const jar = dev('CHESSPROBE_DEV_JAR', join(root, 'backend', 'chessprobe-backend.jar'));
  const override = dev('CHESSPROBE_DEV_BACKEND_COMMAND', '');
  const [command, ...args] = override ? devCommand(override) : [java, ...JVM_FLAGS, '-jar', jar];

  const stagedEngine = join(root, 'engine', `stockfish${exe}`);
  const engine = dev('CHESSPROBE_DEV_ENGINE', stagedEngine);
  return {
    command: command ?? java,
    args,
    uiDir: dev('CHESSPROBE_DEV_UI_DIR', join(root, 'ui')),
    engine,
    engineBuildIdFile: engine === stagedEngine ? join(root, 'engine', 'build-id.txt') : undefined,
  };
}

/** The staged engine's build id, or undefined when there is none (the backend then identifies the engine itself). */
export function readEngineBuildId(file: string | undefined): string | undefined {
  try {
    return (file && readFileSync(file, 'utf8').trim()) || undefined;
  } catch {
    return undefined;
  }
}

export interface DataDirContext {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Electron's `userData` path. */
  userData: string;
  home: string;
}

/**
 * Where the backend keeps the database. Local, non-roaming storage on every OS: Electron's `userData` is the
 * roaming profile on Windows, which may be redirected to a network share.
 */
export function dataDirFor(ctx: DataDirContext): string {
  const override = ctx.env.CHESSPROBE_DESKTOP_DATA_DIR;
  if (override) return resolve(override);
  if (ctx.platform === 'darwin') return ctx.userData;
  if (ctx.platform === 'win32') return ctx.env.LOCALAPPDATA ? join(ctx.env.LOCALAPPDATA, 'ChessProbe') : ctx.userData;
  const xdg = ctx.env.XDG_DATA_HOME;
  // The XDG specification says a relative value is invalid and must be ignored.
  return join(xdg && isAbsolute(xdg) ? xdg : join(ctx.home, '.local', 'share'), 'ChessProbe');
}
