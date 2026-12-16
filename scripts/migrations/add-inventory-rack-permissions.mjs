import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import mariadb from 'mariadb';

/**
 * Adds the rack view/manage permissions to existing installations and grants
 * both to the seeded Store Manager role. Safe to rerun after Prisma db push.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to add inventory rack permissions.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
  connectTimeout: 10_000,
});

const rackPermissions = [
  { key: 'inventory.racks.view', label: 'View store rack locations & pending rack work' },
  { key: 'inventory.racks.manage', label: 'Manage rack locations and physical rack quantities' },
];

try {
  const rows = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('Permission', 'RolePermission', 'Role')`,
  );
  const tables = new Set(rows.map((row) => String(row.TABLE_NAME)));
  const missing = ['Permission', 'RolePermission', 'Role'].filter((table) => !tables.has(table));
  if (missing.length > 0) {
    throw new Error(`Required permission tables are missing (${missing.join(', ')}); run Prisma db push first.`);
  }

  await connection.beginTransaction();
  try {
    const permissionIds = new Map();
    for (const permission of rackPermissions) {
      await connection.query(
        `INSERT INTO \`Permission\` (id, \`key\`, label, \`group\`, adminOnly)
         VALUES (?, ?, ?, 'Inventory', 0)
         ON DUPLICATE KEY UPDATE label = VALUES(label), \`group\` = VALUES(\`group\`), adminOnly = VALUES(adminOnly)`,
        [randomUUID().replace(/-/g, ''), permission.key, permission.label],
      );
      const permissionRows = await connection.query(
        'SELECT id FROM `Permission` WHERE `key` = ? FOR UPDATE',
        [permission.key],
      );
      if (!permissionRows[0]) throw new Error(`Could not load permission ${permission.key} after insertion.`);
      permissionIds.set(permission.key, String(permissionRows[0].id));
    }

    const managers = await connection.query('SELECT id FROM `Role` WHERE name = ? FOR UPDATE', ['Store Manager']);
    if (managers[0]) {
      for (const permissionId of permissionIds.values()) {
        await connection.query(
          `INSERT INTO \`RolePermission\` (id, roleId, permissionId)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE roleId = VALUES(roleId)`,
          [randomUUID().replace(/-/g, ''), String(managers[0].id), permissionId],
        );
      }
    }
    await connection.commit();
    console.log(
      `Rack permissions are up to date${managers[0] ? ' and granted to the Store Manager role' : ''}.`,
    );
  } catch (error) {
    await connection.rollback();
    throw error;
  }
} finally {
  await connection.end();
}
