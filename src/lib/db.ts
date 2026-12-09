import "server-only";

import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";

function createAdapter(): PrismaMariaDb {
  const connectionString = process.env.DATABASE_URL ?? "mysql://localhost:3306/shoes_bags_bms";
  const url = new URL(connectionString);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  return new PrismaMariaDb({
    host: url.hostname || "127.0.0.1",
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username || "root"),
    password: decodeURIComponent(url.password || ""),
    database: database || "shoes_bags_bms",
    connectionLimit: Number(url.searchParams.get("connection_limit") || 10),
    connectTimeout: Number(url.searchParams.get("connect_timeout") || 5000),
  });
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient({
  adapter: createAdapter(),
  log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
});

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
