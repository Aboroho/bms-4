import { config } from 'dotenv';

config({ path: '.env.test' });
config({ path: '.env' });

// Test-only key; production deployments must provide a separately generated key.
process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY ??= '7c91e54a0d2b638f4a1c9e73b508d62a7f3e91c4b60d825a1e7f439c02b56d8a';
process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY ??= 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
// OAuth redirect URIs derive from the public base URL; tests need a stable one.
process.env.PUBLIC_BASE_URL ??= 'https://bms.test.example.com';

// The setup script can safely direct Vitest at an isolated named test database
// while retaining the credentials and host from .env.test.
if (process.env.TEST_DB_NAME && process.env.DATABASE_URL) {
  const testUrl = new URL(process.env.DATABASE_URL);
  testUrl.pathname = `/${process.env.TEST_DB_NAME}`;
  process.env.DATABASE_URL = testUrl.toString();
}

// Integration tests mutate data: guard against accidentally pointing at a
// database that is not explicitly named as a test database.
if (process.env.DATABASE_URL && !/test/i.test(new URL(process.env.DATABASE_URL).pathname) && process.env.ALLOW_DEV_DB_TESTS !== '1') {
  throw new Error(
    'tests: DATABASE_URL does not look like a test database. Set .env.test or ALLOW_DEV_DB_TESTS=1 deliberately.',
  );
}
