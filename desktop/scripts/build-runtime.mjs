// Builds the trimmed Java runtime the packaged app ships, into build/stage/runtime, with the JDK at JAVA_HOME.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const MODULES =
  'java.base,java.sql,java.naming,java.management,java.instrument,java.xml,java.logging,java.security.jgss,' +
  'java.net.http,java.desktop,jdk.unsupported,jdk.crypto.ec,jdk.management,java.compiler,java.rmi,java.scripting,' +
  'java.transaction.xa,java.prefs,jdk.charsets,jdk.zipfs';

function fail(message) {
  console.error(`build-runtime: ${message}`);
  process.exit(1);
}

const javaHome = process.env.JAVA_HOME;
if (!javaHome) fail('JAVA_HOME is not set. Point it at a JDK 21 or newer.');
const jlink = join(javaHome, 'bin', process.platform === 'win32' ? 'jlink.exe' : 'jlink');
if (!existsSync(jlink)) fail(`no jlink under JAVA_HOME (${javaHome}). It must be a full JDK 21 or newer, not a JRE.`);
const version = execFileSync(jlink, ['--version'], { encoding: 'utf8' }).trim();
if (!(Number.parseInt(version, 10) >= 21)) fail(`jlink ${version} is too old. JAVA_HOME must be JDK 21 or newer.`);

const extra = process.env.CHESSPROBE_JLINK_EXTRA_MODULES;
const output = join(import.meta.dirname, '..', 'build', 'stage', 'runtime');
rmSync(output, { recursive: true, force: true }); // jlink refuses to write into an existing directory
execFileSync(
  jlink,
  ['--add-modules', extra ? `${MODULES},${extra}` : MODULES, '--strip-debug', '--no-header-files', '--no-man-pages', '--compress', 'zip-6', '--output', output],
  { stdio: 'inherit' },
);
console.log(`build-runtime: Java ${version} runtime written to ${output}`);
