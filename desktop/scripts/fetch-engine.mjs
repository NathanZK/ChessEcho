// Puts the Stockfish binary for the target platform into a directory (default: build/stage/engine).
// CHESSPROBE_ENGINE_BINARY=<file> copies a local binary; otherwise the official release asset pinned in
// engine.lock.json is downloaded and its SHA-256 verified before anything is extracted.
// Also writes build-id.txt beside it: the name under which the backend files this engine's analyses. It names the
// release, not the file's bytes, because signing the binary changes those without changing the engine.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');
export const lock = JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8'));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function pinnedArchive(asset) {
  const cached = join(root, 'build', 'cache', `${lock.tag}-${asset.name}`);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === asset.sha256) return bytes;
  }
  const url = `https://github.com/${lock.repository}/releases/download/${lock.tag}/${asset.name}`;
  console.log(`fetch-engine: downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}: ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== asset.sha256) throw new Error(`SHA-256 mismatch for ${asset.name}: expected ${asset.sha256}, got ${actual}`);
  mkdirSync(join(root, 'build', 'cache'), { recursive: true });
  writeFileSync(cached, bytes);
  return bytes;
}

/** Returns a one-line description of what was staged, for the third-party notices. */
export async function fetchEngine(
  destDir,
  platform = process.env.CHESSPROBE_TARGET_PLATFORM ?? process.platform,
  arch = process.env.CHESSPROBE_TARGET_ARCH ?? process.arch,
) {
  const dest = join(destDir, platform === 'win32' ? 'stockfish.exe' : 'stockfish');
  mkdirSync(destDir, { recursive: true });

  const local = process.env.CHESSPROBE_ENGINE_BINARY;
  if (local) {
    copyFileSync(local, dest);
    chmodSync(dest, 0o755);
    writeFileSync(join(destDir, 'build-id.txt'), `custom-${sha256(readFileSync(local)).slice(0, 16)}\n`);
    return `a Stockfish binary supplied by whoever built this package (the reference release is Stockfish ${lock.version}, tag \`${lock.tag}\`)`;
  }

  const asset = lock.assets[`${platform}-${arch}`];
  if (!asset?.name || !asset.sha256 || !asset.binary) {
    throw new Error(
      `engine.lock.json has no pinned, checksummed Stockfish asset for ${platform}-${arch}. ` +
        'Set CHESSPROBE_ENGINE_BINARY to a Stockfish binary for that platform.',
    );
  }
  const bytes = await pinnedArchive(asset);
  const work = mkdtempSync(join(tmpdir(), 'chessprobe-engine-'));
  try {
    const archive = join(work, asset.name);
    writeFileSync(archive, bytes);
    // shortcut: needs a tar that also reads zip (bsdtar: macOS, Windows 10+); to stage the Windows engine on Linux, add an unzip step.
    execFileSync('tar', ['-xf', archive, '-C', work]);
    copyFileSync(join(work, asset.binary), dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  chmodSync(dest, 0o755);
  writeFileSync(join(destDir, 'build-id.txt'), `${lock.tag}-${asset.sha256.slice(0, 16)}\n`);
  return `the official Stockfish ${lock.version} build, unmodified (release tag \`${lock.tag}\`, asset \`${asset.name}\`, SHA-256 \`${asset.sha256}\`)`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(`fetch-engine: staged ${await fetchEngine(join(root, 'build', 'stage', 'engine'))}`);
  } catch (error) {
    console.error(`fetch-engine: ${error.message}`);
    process.exit(1);
  }
}
