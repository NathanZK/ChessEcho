// A stand-in for the ChessProbe backend, used by the shell's tests and development smoke runs.
// Usage: node fake-backend.mjs [ok|split-ready|no-status|silent|fatal|crash|ignore-stdin]
import { createServer } from 'node:http';

const mode = process.argv[2] ?? 'ok';
if (mode === 'fatal') {
  console.error('starting up');
  console.error('CHESSPROBE_FATAL: Another ChessProbe is already using this data directory.');
  process.exit(3);
}
if (mode === 'crash') {
  console.error('something unexpected');
  process.exit(1);
}

process.stdin.resume();
if (mode !== 'ignore-stdin') {
  process.stdin.on('end', () => {
    console.log('fake-backend: stdin closed, exiting');
    process.exit(0);
  });
}

// 'silent' never listens and never announces itself.
if (mode !== 'silent') {
  const port = Number(process.env.CHESSPROBE_DESKTOP_PORT);
  const cookie = `CHESSPROBE_LAUNCH=${process.env.CHESSPROBE_DESKTOP_LAUNCH_SECRET}`;
  const status = JSON.stringify({ ready: true, version: 'fake-1.0', engine: { available: false, message: 'fake engine' } });
  const page =
    '<!doctype html><title>Fake ChessProbe</title><h1>Fake ChessProbe</h1><script>' +
    "fetch('/api/desktop/status?from=page').then((r) => { document.title = 'page api ' + r.status; });</script>";
  let announced = false;
  const announce = () => {
    announced = true;
    process.stdout.write('CHESSPROBE_READY\n');
  };

  const server = createServer((req, res) => {
    const send = (code, type, body) => {
      console.log(`fake-backend: ${req.method} ${req.url} -> ${code}`);
      res.writeHead(code, { 'content-type': type }).end(body);
    };
    if (!req.url.startsWith('/api/')) return send(200, 'text/html', page);
    if (!announced) console.log('fake-backend: API request before READY');
    if (!(req.headers.cookie ?? '').split(/;\s*/).includes(cookie)) return send(401, 'text/plain', 'launch cookie required');
    if (mode === 'no-status') return send(503, 'text/plain', 'not now');
    send(200, 'application/json', status);
  });
  server.on('error', (error) => {
    console.error(`fake-backend: cannot listen on ${port}: ${error.code}`);
    process.exit(4);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`fake-backend: listening on ${port} (${mode})`);
    if (mode === 'split-ready') {
      // A line that merely contains the marker, then the real line cut in two with a Windows line ending.
      process.stdout.write('waiting, not CHESSPROBE_READY yet\nCHESSPROBE_');
      setTimeout(() => {
        process.stdout.write('READY\r');
        setTimeout(() => {
          announced = true;
          process.stdout.write('\n');
        }, 50);
      }, 150);
    } else {
      setTimeout(announce, 300);
    }
  });
}
