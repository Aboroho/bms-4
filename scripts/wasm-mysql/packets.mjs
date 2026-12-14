/**
 * MySQL classic-protocol primitives (server side, text protocol only).
 * References: MySQL Internals "Client/Server Protocol".
 */

export const CLIENT = {
  LONG_PASSWORD: 0x1,
  FOUND_ROWS: 0x2,
  LONG_FLAG: 0x4,
  CONNECT_WITH_DB: 0x8,
  NO_SCHEMA: 0x10,
  COMPRESS: 0x20,
  ODBC: 0x40,
  LOCAL_FILES: 0x80,
  IGNORE_SPACE: 0x100,
  PROTOCOL_41: 0x200,
  INTERACTIVE: 0x400,
  SSL: 0x800,
  IGNORE_SIGPIPE: 0x1000,
  TRANSACTIONS: 0x2000,
  RESERVED: 0x4000,
  SECURE_CONNECTION: 0x8000,
  MULTI_STATEMENTS: 0x10000,
  MULTI_RESULTS: 0x20000,
  PS_MULTI_RESULTS: 0x40000,
  PLUGIN_AUTH: 0x80000,
  CONNECT_ATTRS: 0x100000,
  PLUGIN_AUTH_LENENC: 0x200000,
  CAN_HANDLE_EXPIRED: 0x400000,
  SESSION_TRACK: 0x800000,
  DEPRECATE_EOF: 0x1000000,
};

export const SERVER_STATUS = {
  IN_TRANS: 0x1,
  AUTOCOMMIT: 0x2,
  MORE_RESULTS: 0x8,
  NO_GOOD_INDEX: 0x10,
  NO_INDEX: 0x20,
  CURSOR_EXISTS: 0x40,
  LAST_ROW_SENT: 0x80,
  DB_DROPPED: 0x100,
  NO_BACKSLASH_ESCAPES: 0x200,
  METADATA_CHANGED: 0x400,
  QUERY_WAS_SLOW: 0x800,
  PS_OUT_PARAMS: 0x1000,
  IN_TRANS_READONLY: 0x2000,
  SESSION_STATE_CHANGED: 0x4000,
};

export const SERVER_CAPABILITIES =
  CLIENT.LONG_PASSWORD |
  CLIENT.FOUND_ROWS |
  CLIENT.LONG_FLAG |
  CLIENT.CONNECT_WITH_DB |
  CLIENT.NO_SCHEMA |
  CLIENT.PROTOCOL_41 |
  CLIENT.TRANSACTIONS |
  CLIENT.SECURE_CONNECTION |
  CLIENT.MULTI_STATEMENTS |
  CLIENT.MULTI_RESULTS |
  CLIENT.PS_MULTI_RESULTS |
  CLIENT.PLUGIN_AUTH |
  CLIENT.CONNECT_ATTRS |
  CLIENT.PLUGIN_AUTH_LENENC;

export const COM = {
  QUIT: 0x01,
  INIT_DB: 0x02,
  QUERY: 0x03,
  FIELD_LIST: 0x04,
  CREATE_DB: 0x05,
  DROP_DB: 0x06,
  REFRESH: 0x07,
  SHUTDOWN: 0x08,
  STATISTICS: 0x09,
  PROCESS_INFO: 0x0a,
  CONNECT: 0x0b,
  PROCESS_KILL: 0x0c,
  DEBUG: 0x0d,
  PING: 0x0e,
  TIME: 0x0f,
  DELAYED_INSERT: 0x10,
  CHANGE_USER: 0x11,
  BINLOG_DUMP: 0x12,
  TABLE_DUMP: 0x13,
  CONNECT_OUT: 0x14,
  REGISTER_SLAVE: 0x15,
  STMT_PREPARE: 0x16,
  STMT_EXECUTE: 0x17,
  STMT_SEND_LONG_DATA: 0x18,
  STMT_CLOSE: 0x19,
  STMT_RESET: 0x1a,
  SET_OPTION: 0x1b,
  STMT_FETCH: 0x1c,
  DAEMON: 0x1d,
  BINLOG_DUMP_GTID: 0x1e,
  RESET_CONNECTION: 0x1f,
};

export const MYSQL_TYPE = {
  DECIMAL: 0,
  TINY: 1,
  SHORT: 2,
  LONG: 3,
  FLOAT: 4,
  DOUBLE: 5,
  NULL: 6,
  TIMESTAMP: 7,
  LONGLONG: 8,
  INT24: 9,
  DATE: 10,
  TIME: 11,
  DATETIME: 12,
  YEAR: 13,
  NEWDATE: 14,
  VARCHAR: 15,
  BIT: 16,
  TIMESTAMP2: 17,
  DATETIME2: 18,
  TIME2: 19,
  JSON: 245,
  NEWDECIMAL: 246,
  ENUM: 247,
  SET: 248,
  TINY_BLOB: 249,
  MEDIUM_BLOB: 250,
  LONG_BLOB: 251,
  BLOB: 252,
  VAR_STRING: 253,
  STRING: 254,
  GEOMETRY: 255,
};

/* ------------------------------------------------------------------ encoding */

export function lengthEncodedInt(n) {
  if (n < 0xfb) {
    const b = Buffer.allocUnsafe(1);
    b[0] = n;
    return b;
  }
  if (n < 0x10000) {
    const b = Buffer.allocUnsafe(3);
    b[0] = 0xfc;
    b.writeUInt16LE(n, 1);
    return b;
  }
  if (n < 0x1000000) {
    const b = Buffer.allocUnsafe(4);
    b[0] = 0xfd;
    b.writeUIntBE(n, 1, 3);
    return b;
  }
  const b = Buffer.allocUnsafe(9);
  b[0] = 0xfe;
  b.writeBigUInt64LE(BigInt(n), 1);
  return b;
}

export function lengthEncodedString(value) {
  const buf = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return Buffer.concat([lengthEncodedInt(buf.length), buf]);
}

export function nulString(value) {
  return Buffer.concat([Buffer.from(value, 'utf8'), Buffer.from([0])]);
}

export function packet(sequenceId, payload) {
  const header = Buffer.allocUnsafe(4);
  header.writeUIntLE(payload.length, 0, 3);
  header[3] = sequenceId & 0xff;
  return Buffer.concat([header, payload]);
}

export const OK_PACKET = 0x00;
export const EOF_PACKET = 0xfe;
export const ERR_PACKET = 0xff;
export const LOCAL_INFILE = 0xfb;

export function okBody({ affectedRows = 0, insertId = 0, status = SERVER_STATUS.AUTOCOMMIT, warnings = 0, info = '' }) {
  const parts = [
    Buffer.from([OK_PACKET]),
    lengthEncodedInt(affectedRows),
    lengthEncodedInt(insertId),
    (() => { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(status, 0); return b; })(),
    (() => { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(warnings, 0); return b; })(),
  ];
  if (info) parts.push(Buffer.from(info, 'utf8'));
  return Buffer.concat(parts);
}

export function eofBody({ status = SERVER_STATUS.AUTOCOMMIT, warnings = 0 } = {}) {
  const b = Buffer.allocUnsafe(5);
  b[0] = EOF_PACKET;
  b.writeUInt16LE(warnings, 1);
  b.writeUInt16LE(status, 3);
  return b;
}

export function errBody(code, sqlState, message) {
  const prefix = Buffer.from([ERR_PACKET]);
  const codeBuf = Buffer.allocUnsafe(2);
  codeBuf.writeUInt16LE(code, 0);
  const state = Buffer.from(`#${sqlState}`, 'ascii');
  return Buffer.concat([prefix, codeBuf, state, Buffer.from(message, 'utf8')]);
}

/**
 * Column definition packet.
 * @param {{name: string, type: number, flags: number, charset: number, decimals: number, length: number}} column
 */
export function columnDefinition(column) {
  const parts = [
    lengthEncodedString('def'),            // catalog
    lengthEncodedString(''),               // schema
    lengthEncodedString(''),               // table
    lengthEncodedString(''),               // org_table
    lengthEncodedString(column.name),      // name
    lengthEncodedString(column.name),      // org_name
    Buffer.from([0x0c]),                   // length of fixed fields
  ];
  const fixed = Buffer.allocUnsafe(12);
  fixed.writeUInt16LE(column.charset ?? 63, 0);      // character set
  fixed.writeUInt32LE(column.length ?? 0, 2);        // column length
  fixed[6] = column.type;                            // column type
  fixed.writeUInt16LE(column.flags ?? 0, 7);         // flags
  fixed[9] = column.decimals ?? 0;                   // decimals
  fixed.writeUInt16LE(0, 10);                        // filler
  parts.push(fixed);
  return Buffer.concat(parts);
}

/** Parse the initial handshake response (client -> server). */
export function parseHandshakeResponse(payload) {
  const capabilities = payload.readUInt32LE(0);
  let pos = 4;
  const maxPacketSize = payload.readUInt32LE(pos); pos += 4;
  const charset = payload[pos]; pos += 1;
  pos += 23; // reserved
  const user = readNul(payload, pos); pos = user.next;
  let authResponse = Buffer.alloc(0);
  if (capabilities & CLIENT.PLUGIN_AUTH_LENENC) {
    const len = readLengthEncoded(payload, pos); pos = len.next;
    authResponse = payload.subarray(pos, pos + len.value); pos += len.value;
  } else if (capabilities & CLIENT.SECURE_CONNECTION) {
    const len = payload[pos]; pos += 1;
    authResponse = payload.subarray(pos, pos + len); pos += len;
  } else {
    const len = readNul(payload, pos); pos = len.next;
    authResponse = Buffer.from(len.value, 'utf8');
  }
  let database = null;
  if (capabilities & CLIENT.CONNECT_WITH_DB) {
    const db = readNul(payload, pos); pos = db.next;
    database = db.value;
  }
  let pluginName = null;
  if (capabilities & CLIENT.PLUGIN_AUTH) {
    const plugin = readNul(payload, pos); pos = plugin.next;
    pluginName = plugin.value;
  }
  return { capabilities, maxPacketSize, charset, user: user.value, authResponse, database, pluginName };
}

function readNul(buf, pos) {
  let end = pos;
  while (end < buf.length && buf[end] !== 0) end += 1;
  return { value: buf.toString('utf8', pos, end), next: end + 1 };
}

export function readLengthEncoded(buf, pos) {
  const first = buf[pos];
  if (first < 0xfb) return { value: first, next: pos + 1 };
  if (first === 0xfc) return { value: buf.readUInt16LE(pos + 1), next: pos + 3 };
  if (first === 0xfd) return { value: buf.readUIntBE(pos + 1, 3), next: pos + 4 };
  if (first === 0xfe) return { value: Number(buf.readBigUInt64LE(pos + 1)), next: pos + 9 };
  return { value: 0, next: pos + 1 };
}
