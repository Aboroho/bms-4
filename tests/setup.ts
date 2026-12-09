import { config } from 'dotenv';

config({ path: '.env.test' });
config({ path: '.env' });

// Integration tests are destructive: guard against accidentally pointing at a
// database that is not the dedicated test database.
if (process.env.DATABASE_URL && !/test/i.test(process.env.DATABASE_URL) && process.env.ALLOW_DEV_DB_TESTS !== '1') {
  throw new Error(
    'tests: DATABASE_URL does not look like a test database. Set .env.test or ALLOW_DEV_DB_TESTS=1 deliberately.',
  );
}
