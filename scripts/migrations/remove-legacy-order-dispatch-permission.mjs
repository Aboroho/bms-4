import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Retire the pre-granular orders.dispatch permission and its role grants.
 * Current delivery/return operations are represented by explicit permissions;
 * removing the stale grant prevents it lingering in role administration.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to remove the legacy order dispatch permission.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\//, '')),
  connectTimeout: 10_000,
});

try {
  const tables = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('Permission', 'RolePermission')`,
  );
  const existingTables = new Set(tables.map((table) => table.TABLE_NAME));
  if (!existingTables.has('Permission')) {
    console.log('Permission table does not exist yet; no legacy permission to remove.');
  } else {
    const permissions = await connection.query('SELECT id FROM `Permission` WHERE `key` = ?', ['orders.dispatch']);
    if (permissions.length === 0) {
      console.log('Legacy orders.dispatch permission is already absent.');
    } else {
      await connection.beginTransaction();
      try {
        if (existingTables.has('RolePermission')) {
          for (const permission of permissions) {
            await connection.query('DELETE FROM `RolePermission` WHERE `permissionId` = ?', [permission.id]);
          }
        }
        for (const permission of permissions) {
          await connection.query('DELETE FROM `Permission` WHERE `id` = ?', [permission.id]);
        }
        await connection.commit();
        console.log('Removed legacy orders.dispatch permission and all role grants.');
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    }
  }
} finally {
  await connection.end();
}
