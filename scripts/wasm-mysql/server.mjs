/**
 * A MySQL classic-protocol server whose storage engine is MariaDB compiled to
 * WebAssembly. Prisma's mariadb driver connects over TCP exactly as it would to
 * any MySQL server; nothing about the client or the app changes.
 */
import net from 'node:net';
import crypto from 'node:crypto';
import {
  CLIENT, COM, SERVER_CAPABILITIES, SERVER_STATUS,
  okBody, eofBody, errBody, columnDefinition, packet, parseHandshakeResponse,
  lengthEncodedInt,
} from './packets.mjs';

const CHARSET_UTF8MB4_GENERAL = 45;

/** Map engine errors to protocol errors, keeping MySQL error numbers intact. */
function errorFor(err) {
  const message = err.message ?? String(err);
  let sqlState = 'HY000';
  if (err.errno === 1062) sqlState = '23000';
  else if (err.errno === 1048 || err.errno === 1216 || err.errno === 1217 || err.errno === 1451 || err.errno === 1452) sqlState = '23000';
  else if (err.errno === 1064) sqlState = '42000';
  else if (err.errno === 1044 || err.errno === 1045 || err.errno === 1142 || err.errno === 1227) sqlState = '42000';
  else if (err.errno === 1046) sqlState = '3D000';
  else if (err.errno === 1146) sqlState = '42S02';
  else if (err.errno === 1054) sqlState = '42S22';
  return { errno: err.errno || 1105, sqlState, message };
}

class Session {
  constructor(socket, engine, server) {
    this.socket = socket;
    this.engine = engine;
    this.server = server;
    this.sequence = 0;
    this.capabilities = 0;
    this.handle = null;
    this.database = null;
    this.statusFlags = SERVER_STATUS.AUTOCOMMIT;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.salt = crypto.randomBytes(20);
    this.threadId = server.nextThreadId++;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', () => this.destroy());
    socket.on('close', () => this.destroy());
  }

  /* ------------------------------------------------------------- transport */

  write(payload, sequence = this.sequence++) {
    if (this.closed) return;
    this.socket.write(packet(sequence, payload));
  }

  writeError(err) {
    const { errno, sqlState, message } = errorFor(err);
    this.write(errBody(errno, sqlState, message));
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    if (this.handle) {
      this.engine.release(this.handle);
      this.handle = null;
    }
    if (!this.socket.destroyed) this.socket.destroy();
  }

  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUIntLE(0, 3);
      if (this.buffer.length < length + 4) return;
      const sequence = this.buffer[3];
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      this.sequence = (sequence + 1) & 0xff;
      try {
        this.onPacket(payload);
      } catch (err) {
        this.server.log(`session error: ${err?.stack ?? err}`);
        if (!this.closed) this.writeError({ errno: 1105, message: String(err?.message ?? err) });
      }
    }
  }

  /* -------------------------------------------------------------- protocol */

  start() {
    this.write(this.greeting(), 0);
  }

  greeting() {
    const salt = Buffer.concat([this.salt, Buffer.from([0])]);
    return Buffer.concat([
      Buffer.from([0x0a]),                                  // protocol version 10
      Buffer.from(this.engine.serverVersion(), 'utf8'),
      Buffer.from([0]),
      Buffer.from([this.threadId & 0xff, (this.threadId >> 8) & 0xff, (this.threadId >> 16) & 0xff, (this.threadId >> 24) & 0xff]),
      salt.subarray(0, 8),                                  // scramble part 1
      Buffer.from([0]),                                     // filler
      Buffer.from([SERVER_CAPABILITIES & 0xff, (SERVER_CAPABILITIES >> 8) & 0xff]),
      Buffer.from([CHARSET_UTF8MB4_GENERAL]),
      Buffer.from([0x02, 0x00]),                            // status: autocommit
      Buffer.from([(SERVER_CAPABILITIES >> 16) & 0xff, (SERVER_CAPABILITIES >> 24) & 0xff]),
      Buffer.from([21]),                                    // auth plugin data length
      Buffer.alloc(10),                                     // reserved
      salt.subarray(8, 21),                                 // scramble part 2
      Buffer.from([0]),
      Buffer.from('mysql_native_password', 'utf8'),
      Buffer.from([0]),
    ]);
  }

  onPacket(payload) {
    if (!this.capabilities) {
      const response = parseHandshakeResponse(payload);
      this.capabilities = response.capabilities;
      if (response.database) this.database = response.database;
      this.handle = this.engine.acquire();
      // `--skip-grant-tables` means no credentials are checked; still send OK.
      this.write(okBody({ status: this.statusFlags }));
      if (this.database) {
        const use = this.engine.execute(this.handle, `use \`${this.database.replace(/`/g, '``')}\``);
        if (use.error) this.server.log(`initial database ${this.database}: ${use.error.message}`);
      }
      return;
    }

    const command = payload[0];
    switch (command) {
      case COM.QUIT:
        this.destroy();
        break;
      case COM.PING:
        this.write(okBody({ status: this.statusFlags }));
        break;
      case COM.INIT_DB: {
        const name = payload.toString('utf8', 1);
        const result = this.engine.execute(this.handle, `use \`${name.replace(/`/g, '``')}\``);
        if (result.error) this.writeError(result.error);
        else { this.database = name; this.write(okBody({ status: this.statusFlags })); }
        break;
      }
      case COM.QUERY:
        if (!this.handle) this.handle = this.engine.acquire();
        this.query(payload.toString('utf8', 1));
        break;
      case COM.RESET_CONNECTION:
        this.write(okBody({ status: SERVER_STATUS.AUTOCOMMIT }));
        break;
      case COM.SET_OPTION:
        this.write(eofBody({ status: this.statusFlags }));
        break;
      case COM.STATISTICS:
        this.write(Buffer.from(`Uptime: 0  Threads: 1  Questions: 0  Slow queries: 0  Opens: 0  Flush tables: 1  Open tables: 0  Queries per second avg: 0.000`, 'utf8'));
        break;
      default:
        this.writeError({ errno: 1047, message: `Unknown command ${command}` });
    }
  }

  query(sql) {
    const statements = this.splitStatements(sql);
    for (let i = 0; i < statements.length; i += 1) {
      const statement = statements[i].trim();
      if (!statement) continue;
      const result = this.run(statement);
      if (result === 'done') continue;
      const isLast = i === statements.length - 1;
      if (!isLast) this.server.log(`multiple statements: ${sql}`);
      break;
    }
  }

  /** Split on semicolons outside quotes/comments (Prisma `db push` may batch). */
  splitStatements(sql) {
    const out = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < sql.length; i += 1) {
      const ch = sql[i];
      if (quote) {
        current += ch;
        if (ch === '\\' && quote !== '`') { current += sql[i + 1] ?? ''; i += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; current += ch; continue; }
      if (ch === ';') { out.push(current); current = ''; continue; }
      current += ch;
    }
    if (current.trim()) out.push(current);
    return out;
  }

  run(sql) {
    if (!this.handle) this.handle = this.engine.acquire();
    // Prisma's adapter opens transactions with SET TRANSACTION ... and only
    // relies on server status flags for START TRANSACTION. Issue an explicit
    // BEGIN so the engine is actually in a transaction block (future engines
    // with transactional tables depend on it).
    if (/^\s*start\s+transaction\b/i.test(sql)) {
      this.engine.execute(this.handle, 'begin', this.database ?? undefined);
    }
    const result = this.engine.execute(this.handle, sql, this.database ?? undefined);
    if (result.error) {
      this.writeError(result.error);
      return 'error';
    }
    if (result.type === 'ok') {
      if (/^\s*start\s+transaction/i.test(sql)) this.statusFlags |= SERVER_STATUS.IN_TRANS;
      if (/^\s*(commit|rollback)\b/i.test(sql)) this.statusFlags &= ~SERVER_STATUS.IN_TRANS;
      this.write(okBody({
        affectedRows: Number(result.affectedRows ?? 0),
        insertId: Number(result.insertId ?? 0),
        status: this.statusFlags,
      }));
      return 'ok';
    }
    // Column count
    this.write(Buffer.from([result.columns.length]));
    for (const column of result.columns) this.write(columnDefinition(column));
    this.write(eofBody({ status: this.statusFlags }));
    for (const row of result.rows) {
      const cells = row.map((value) => {
        if (value === null) return Buffer.from([0xfb]);
        const buf = Buffer.from(value, 'utf8');
        const len = Buffer.allocUnsafe(1);
        if (buf.length < 0xfb) { len[0] = buf.length; return Buffer.concat([len, buf]); }
        return Buffer.concat([lengthEncodedInt(buf.length), buf]);
      });
      this.write(Buffer.concat(cells));
    }
    this.write(eofBody({ status: this.statusFlags }));
    return 'rows';
  }
}

export async function createServer({ engine, port = 3306, host = '0.0.0.0', log = () => {} }) {
  const server = {
    engine,
    log,
    nextThreadId: 1,
    sessions: new Set(),
    tcp: null,
    listening: false,
    port,
  };

  server.listen = () => new Promise((resolve, reject) => {
    const tcp = net.createServer((socket) => {
      const session = new Session(socket, engine, server);
      server.sessions.add(session);
      socket.on('close', () => server.sessions.delete(session));
      session.start();
    });
    tcp.on('error', reject);
    tcp.listen(port, host, () => {
      server.tcp = tcp;
      server.listening = true;
      log(`listening on ${host}:${port}`);
      resolve(server);
    });
  });

  server.close = () => new Promise((resolve) => {
    for (const session of server.sessions) session.destroy();
    server.sessions.clear();
    if (!server.tcp) return resolve();
    server.tcp.close(() => resolve());
  });

  await server.listen();
  return server;
}
