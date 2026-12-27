import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { sendEmail } from '@/lib/email';

const SMTP_ENV_KEYS = [
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_SECURE',
] as const;

let savedEnv: Record<string, string | undefined> = {};
let servers: net.Server[] = [];
let children: ChildProcess[] = [];
let tmpDirs: string[] = [];

function stashEnv() {
  savedEnv = Object.fromEntries(SMTP_ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv() {
  for (const key of SMTP_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

afterEach(async () => {
  restoreEnv();
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  servers = [];
  for (const child of children) child.kill('SIGKILL');
  children = [];
  for (const dir of tmpDirs) await fs.rm(dir, { recursive: true, force: true });
  tmpDirs = [];
});

/** Minimal line-buffered socket pusher for the fake SMTP servers. */
function lineReader(socket: net.Socket, onLine: (line: string) => void) {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      onLine(buffer.slice(0, index).trim());
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
    }
  });
}

describe('SMTP over plaintext', () => {
  it('refuses to send credentials when the server does not advertise STARTTLS', async () => {
    stashEnv();
    const received: string[] = [];
    const server = net.createServer((socket) => {
      socket.write('220 fake.example ESMTP ready\r\n');
      lineReader(socket, (line) => {
        received.push(line);
        if (line.startsWith('EHLO')) socket.write('250 fake.example greets\r\n');
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fake server did not bind');
    const port = String(address.port);

    process.env.EMAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = port;
    process.env.SMTP_USER = 'reset-user';
    process.env.SMTP_PASS = 's3cret-pass';
    process.env.EMAIL_FROM = 'no-reply@example.com';
    delete process.env.SMTP_SECURE;

    const result = await sendEmail({ to: 'rcpt@example.com', subject: 'Reset', text: 'hello' });

    expect(result).toEqual({ delivered: false, provider: 'smtp' });
    // The dialog stopped right after EHLO: no AUTH attempt, no credentials.
    expect(received).toEqual(['EHLO bms']);
    expect(received.join('\n')).not.toContain(Buffer.from('s3cret-pass').toString('base64'));
  });
});

describe('SMTP STARTTLS upgrade (end-to-end subprocess)', () => {
  it(
    'upgrades to TLS on port 587 and only then authenticates',
    async () => {
      stashEnv();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'smtp-starttls-'));
      tmpDirs.push(dir);
      const keyPath = path.join(dir, 'key.pem');
      const certPath = path.join(dir, 'cert.pem');
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048',
        '-keyout', keyPath, '-out', certPath,
        '-days', '2', '-nodes', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1',
      ], { stdio: 'ignore' });

      const resultPath = path.join(dir, 'result.json');
      const serverScript = [
        "import * as fs from 'node:fs';",
        "import * as net from 'node:net';",
        "import * as tls from 'node:tls';",
        `const key = fs.readFileSync(${JSON.stringify(keyPath)}, 'utf8');`,
        `const cert = fs.readFileSync(${JSON.stringify(certPath)}, 'utf8');`,
        `const resultPath = ${JSON.stringify(resultPath)};`,
        'const state = { plainLines: [], tlsLines: [], authUserB64: null, dataLines: [] };',
        'function attach(sock, encrypted) {',
        "  let buffer = '';",
        "  sock.setEncoding('utf8');",
        "  sock.on('data', (chunk) => {",
        '    buffer += chunk;',
        "    let i = buffer.indexOf('\\n');",
        '    while (i >= 0) {',
        '      const line = buffer.slice(0, i).trim();',
        '      buffer = buffer.slice(i + 1);',
        '      i = buffer.indexOf(\'\\n\');',
        '      handle(sock, line, encrypted);',
        '    }',
        '  });',
        '}',
        'function handle(sock, line, encrypted) {',
        '  (encrypted ? state.tlsLines : state.plainLines).push(line);',
        "  if (line.startsWith('EHLO')) {",
        "    sock.write(encrypted ? '250 localhost\\r\\n' : '250-localhost\\r\\n250-STARTTLS\\r\\n250 AUTH LOGIN\\r\\n');",
        "  } else if (line === 'STARTTLS') {",
        "    sock.write('220 2.0.0 Ready to start TLS\\r\\n');",
        '    sock.removeAllListeners(\'data\');',
        "    const tlsSock = new tls.TLSSocket(sock, { isServer: true, key, cert });",
        '    attach(tlsSock, true);',
        "  } else if (line === 'AUTH LOGIN') {",
        "    sock.write('334 VXNlcm5hbWU6\\r\\n');",
        "    state.expectUser = true;",
        "  } else if (state.expectUser) {",
        '    state.authUserB64 = line; state.expectUser = false;',
        "    sock.write('334 UGFzc3dvcmQ6\\r\\n');",
        "  } else if (state.expectPass) {",
        '    state.expectPass = false;',
        "    sock.write('235 2.7.0 Authentication successful\\r\\n');",
        "  } else if (line.startsWith('MAIL FROM')) {",
        "    sock.write('250 2.1.0 OK\\r\\n');",
        "  } else if (line.startsWith('RCPT TO')) {",
        "    sock.write('250 2.1.5 OK\\r\\n');",
        "  } else if (line === 'DATA') {",
        "    state.inData = true;",
        "    sock.write('354 End data with <CR><LF>.<CR><LF>\\r\\n');",
        "  } else if (state.inData) {",
        "    if (line === '.') { state.inData = false; sock.write('250 2.0.0 Queued\\r\\n'); }",
        '    else state.dataLines.push(line);',
        "  } else if (line === 'QUIT') {",
        "    fs.writeFileSync(resultPath, JSON.stringify(state));",
        "    sock.write('221 Bye\\r\\n', () => process.exit(0));",
        '  }',
        '  if (line && state.authUserB64 && !state.expectPass && !state.gotUser) { state.gotUser = true; state.expectPass = true; }',
        '}',
        'const server = net.createServer((sock) => {',
        "  sock.write('220 fake.example ESMTP ready\\r\\n');",
        '  attach(sock, false);',
        '});',
        "server.listen(0, '127.0.0.1', () => {",
        "  process.stdout.write('READY ' + server.address().port + '\\n');",
        '});',
      ].join('\n');
      const serverPath = path.join(dir, 'server.mjs');
      await fs.writeFile(serverPath, serverScript);

      const serverProc = spawn(process.execPath, [serverPath], { stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(serverProc);
      const port = await new Promise<number>((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error('fake SMTP server did not start')), 15000);
        serverProc.stdout.on('data', (chunk: string) => {
          out += chunk;
          const match = out.match(/READY (\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(Number(match[1]));
          }
        });
        serverProc.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`fake SMTP server exited with ${code}: ${out}`));
        });
      });

      const repoEmail = path.join(process.cwd(), 'src/lib/email/index.ts');
      const driverPath = path.join(dir, 'driver.mts');
      await fs.writeFile(
        driverPath,
        [
          `import { sendEmail } from ${JSON.stringify(repoEmail)};`,
          "const r = await sendEmail({ to: 'rcpt@example.com', subject: 'Password reset', text: 'Reset your password.' });",
          'process.stdout.write(JSON.stringify(r));',
        ].join('\n'),
      );

      const driver = spawn(process.execPath, ['--conditions=react-server', '--import', 'tsx', driverPath], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_EXTRA_CA_CERTS: certPath,
          EMAIL_PROVIDER: 'smtp',
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: String(port),
          SMTP_USER: 'reset-user',
          SMTP_PASS: 's3cret-pass',
          EMAIL_FROM: 'no-reply@example.com',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(driver);
      const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        let out = '';
        let err = '';
        const timer = setTimeout(() => {
          driver.kill('SIGKILL');
          reject(new Error(`SMTP client driver timed out. stdout=${out} stderr=${err}`));
        }, 45000);
        driver.stdout.on('data', (chunk: string) => { out += chunk; });
        driver.stderr.on('data', (chunk: string) => { err += chunk; });
        driver.once('exit', (exitCode) => {
          clearTimeout(timer);
          resolve({ code: exitCode, stdout: out, stderr: err });
        });
      });

      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout.trim())).toEqual({ delivered: true, provider: 'smtp' });

      const state = JSON.parse(await fs.readFile(resultPath, 'utf8')) as {
        plainLines: string[];
        tlsLines: string[];
        authUserB64: string | null;
        dataLines: string[];
      };
      // STARTTLS happened in plaintext; everything sensitive after it did not.
      expect(state.plainLines).toEqual(['EHLO bms', 'STARTTLS']);
      expect(state.plainLines.join('\n')).not.toContain('AUTH');
      expect(state.tlsLines).toContain('EHLO bms');
      expect(state.tlsLines).toContain('AUTH LOGIN');
      expect(Buffer.from(state.authUserB64 ?? '', 'base64').toString('utf8')).toBe('reset-user');
      expect(state.dataLines.join('\n')).toContain('Reset your password.');
    },
    120_000,
  );
});
