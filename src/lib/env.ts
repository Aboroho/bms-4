import "server-only";

export function isServerConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32 && process.env.BETTER_AUTH_URL);
}

export function getDatabaseSetupMessage(): string | null {
  if (!process.env.DATABASE_URL) return "DATABASE_URL is missing.";
  if (!process.env.BETTER_AUTH_SECRET || process.env.BETTER_AUTH_SECRET.length < 32) {
    return "BETTER_AUTH_SECRET must contain at least 32 characters.";
  }
  if (!process.env.BETTER_AUTH_URL) return "BETTER_AUTH_URL is missing.";
  return null;
}
