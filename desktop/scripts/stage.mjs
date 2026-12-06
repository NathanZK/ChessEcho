// Assembles build/stage/ (backend jar, UI, engine, licences) for packaging. The Java runtime is built
// separately by build-runtime.mjs because it only changes with the JDK.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fetchEngine } from './fetch-engine.mjs';

const root = join(import.meta.dirname, '..');
const stage = join(root, 'build', 'stage');

function fail(message) {
  console.error(`stage: ${message}`);
  process.exit(1);
}

function emptyDir(name) {
  const dir = join(stage, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

const libs = join(root, '..', 'backend', 'build', 'libs');
const jars = existsSync(libs) ? readdirSync(libs).filter((file) => file.endsWith('.jar') && !file.endsWith('-plain.jar')) : [];
if (jars.length !== 1) fail(`expected exactly one backend jar in backend/build/libs, found ${jars.length}. Run "./gradlew bootJar" in backend/.`);
const ui = join(root, '..', 'frontend', 'out');
if (!existsSync(join(ui, 'index.html'))) fail('frontend/out/index.html not found. Build the frontend desktop export first.');

// Checked before anything is staged: the notices list the libraries inside the jar, which needs the JDK's jar tool.
const jarTool = join(process.env.JAVA_HOME ?? '', 'bin', process.platform === 'win32' ? 'jar.exe' : 'jar');
if (!existsSync(jarTool)) fail('no "jar" tool under JAVA_HOME. Point JAVA_HOME at a JDK 21 or newer, as for "npm run runtime".');

const stagedJar = join(emptyDir('backend'), 'chessprobe-backend.jar');
copyFileSync(join(libs, jars[0]), stagedJar);
const libraries = execFileSync(jarTool, ['tf', stagedJar], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split(/\r?\n/)
  .filter((entry) => /^BOOT-INF\/lib\/[^/]+\.jar$/.test(entry))
  .map((entry) => basename(entry))
  .sort();
if (libraries.length === 0) fail(`${jars[0]} has no BOOT-INF/lib/*.jar entries; it is not the Spring Boot jar that bootJar builds.`);
cpSync(ui, emptyDir('ui'), { recursive: true });

let engine;
try {
  engine = await fetchEngine(emptyDir('engine'));
} catch (error) {
  fail(error.message);
}

const licenses = emptyDir('licenses');
const notices =
  readFileSync(join(root, 'licenses', 'THIRD-PARTY-NOTICES.md'), 'utf8').replace('{{STOCKFISH_BUILD}}', engine) +
  `
## Java libraries inside the backend archive

The ${libraries.length} libraries below are bundled, unmodified, inside \`backend/chessprobe-backend.jar\` (under
\`BOOT-INF/lib/\`). Each ships its own licence inside its jar where its project provides one. A complete licence
audit of these libraries has not been done yet.

${libraries.map((name) => `- \`${name}\``).join('\n')}
`;
writeFileSync(join(licenses, 'THIRD-PARTY-NOTICES.md'), notices);
copyFileSync(join(root, 'licenses', 'Copying.txt'), join(licenses, 'Copying.txt'));

console.log(`stage: staged ${jars[0]}, the UI, the engine and licences into ${stage}`);
if (!existsSync(join(stage, 'runtime', 'bin'))) console.log('stage: no Java runtime staged yet; run "npm run runtime".');
