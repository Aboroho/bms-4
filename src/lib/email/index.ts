import 'server-only';

/**
 * Outgoing email abstraction.
 *
 * BMS ships without a hard dependency on any specific provider: callers hand a
 * message to `sendEmail`, which dispatches through the configured provider.
 *
 *   EMAIL_PROVIDER=console  (default) — logs the message to the server log.
 *                                    Suitable for development/sandbox; the
 *                                    password-reset flow stays fully testable.
 *   EMAIL_PROVIDER=smtp              — sends via SMTP using the standard
 *                                    SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/
 *                                    EMAIL_FROM environment variables through
 *                                    a minimal SMTP client implemented with
 *                                    node:net/node:tls (no new dependencies).
 *                                    Port 587 upgrades via STARTTLS before
 *                                    AUTH; credentials are refused over
 *                                    plaintext when the server offers no
 *                                    STARTTLS (use SMTP_SECURE=1 / port 465
 *                                    implicit TLS there instead).
 *
 * Production deployments should configure SMTP credentials (or adapt this
 * single module to another provider) — nothing else in the codebase talks to
 * an email provider directly.
 */

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
};

export type EmailSendResult = { delivered: boolean; provider: string };

function emailFrom(): string {
  return process.env.EMAIL_FROM?.trim() || 'no-reply@bms.local';
}

export function emailProviderName(): string {
  return (process.env.EMAIL_PROVIDER?.trim().toLowerCase() || 'console');
}

/**
 * Sends one email. Never throws for delivery problems — callers decide how a
 * failed delivery is surfaced; failures are logged without message content
 * (reset links must not end up in logs from the error path).
 */
export async function sendEmail(message: EmailMessage): Promise<EmailSendResult> {
  const provider = emailProviderName();
  try {
    if (provider === 'smtp') {
      await sendViaSmtp(message);
      return { delivered: true, provider };
    }
    // console provider (default): visible in server logs for development.
    console.info(`[email:console] to=${message.to} subject=${JSON.stringify(message.subject)}\n${message.text}`);
    return { delivered: true, provider: 'console' };
  } catch (error) {
    console.error(`[email:${provider}] delivery failed:`, error instanceof Error ? error.name : 'UnknownError');
    return { delivered: false, provider };
  }
}

async function sendViaSmtp(message: EmailMessage): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) throw new Error('SMTP_HOST is required for the smtp email provider.');
  const port = Number(process.env.SMTP_PORT ?? '587');
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS ?? '';
  const secure = process.env.SMTP_SECURE === '1' || port === 465;
  const { connect } = await import('node:tls');
  const net = await import('node:net');

  // `socket` is swapped for the TLS socket after a STARTTLS upgrade; every
  // helper below reads the current binding, so the dialog continues over
  // the encrypted connection transparently.
  let socket: import('node:net').Socket = secure
    ? connect({ host, port, servername: host }, () => undefined)
    : net.createConnection({ host, port });
  socket.setTimeout(15000);
  socket.setEncoding('utf8');

  let buffer = '';
  const reader = async (): Promise<string> => {
    while (!buffer.includes('\n')) {
      await new Promise<void>((resolve, reject) => {
        const current = socket;
        const onData = (chunk: string) => { buffer += chunk; cleanup(); resolve(); };
        const onError = (error: Error) => { cleanup(); reject(error); };
        const onTimeout = () => { cleanup(); reject(new Error('SMTP timeout')); };
        function cleanup() { current.off('data', onData); current.off('error', onError); current.off('timeout', onTimeout); }
        current.on('data', onData); current.on('error', onError); current.on('timeout', onTimeout);
      });
    }
    // One line at a time: replies may arrive coalesced in a single chunk,
    // and multi-line replies (EHLO extensions) are parsed line by line.
    const index = buffer.indexOf('\n');
    const line = buffer.slice(0, index + 1);
    buffer = buffer.slice(index + 1);
    return line;
  };
  /**
   * Reads one SMTP reply, joining `250-…` continuation lines until the
   * final `250 …` line. Returns the full reply text (EHLO extensions are
   * inspected from it).
   */
  const readReply = async (expectedCode: string): Promise<string> => {
    let text = '';
    for (;;) {
      const line = await reader();
      text += line;
      if (!/^\d{3}-/.test(line)) break;
    }
    if (!text.startsWith(expectedCode)) throw new Error(`SMTP expected ${expectedCode}`);
    return text;
  };
  const expect = async (code: string) => {
    await readReply(code);
  };
  const send = (line: string) => socket.write(`${line}\r\n`);

  try {
    await expect('220');
    send(`EHLO bms`);
    const ehloReply = await readReply('250');
    if (!secure) {
      const advertisesStarttls = /(?:^|\n)250[ -]STARTTLS(?:\s|$)/i.test(ehloReply);
      if (advertisesStarttls) {
        // RFC 3207 upgrade: STARTTLS, then wrap the *same* socket in TLS
        // and restart the dialog (fresh EHLO) over the encrypted channel.
        // Credentials are only ever sent after this point.
        send('STARTTLS');
        await expect('220');
        buffer = '';
        socket.setTimeout(0);
        socket.removeAllListeners('data');
        const tlsSocket = connect({ socket, servername: host });
        socket = tlsSocket;
        tlsSocket.setEncoding('utf8');
        tlsSocket.setTimeout(15000);
        await new Promise<void>((resolve, reject) => {
          tlsSocket.once('secureConnect', resolve);
          tlsSocket.once('error', reject);
        });
        send(`EHLO bms`);
        await readReply('250');
      } else if (user) {
        // Fail closed: never put credentials on a plaintext connection.
        throw new Error('SMTP server does not advertise STARTTLS; refusing to send credentials over plaintext. Use a port-587 STARTTLS server or SMTP_SECURE=1 with port 465.');
      }
      // No credentials configured: an unauthenticated plaintext relay
      // (for example a local postmaster) remains the operator's explicit
      // choice, exactly as before.
    }
    if (user) {
      send('AUTH LOGIN');
      await expect('334');
      send(Buffer.from(user, 'utf8').toString('base64'));
      await expect('334');
      send(Buffer.from(pass, 'utf8').toString('base64'));
      await expect('235');
    }
    send(`MAIL FROM:<${emailFrom()}>`);
    await expect('250');
    send(`RCPT TO:<${message.to}>`);
    await expect('250');
    send('DATA');
    await expect('354');
    const body = [
      `From: ${emailFrom()}`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      message.text.replace(/\r?\n\./g, '\n..'),
      '.',
    ].join('\r\n');
    socket.write(`${body}\r\n`);
    await expect('250');
    send('QUIT');
  } finally {
    socket.destroy();
  }
}
