import "dotenv/config";

import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "@prisma/client";
import { PERMISSIONS } from "../src/lib/permissions/keys";

function databaseOptions(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL must include a database name.");
  return {
    host: url.hostname || "127.0.0.1",
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username || "root"),
    password: decodeURIComponent(url.password || ""),
    database,
    connectionLimit: Number(url.searchParams.get("connection_limit") || 5),
    connectTimeout: Number(url.searchParams.get("connect_timeout") || 5000),
  };
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const secret = process.env.BETTER_AUTH_SECRET;
  const adminName = process.env.ADMIN_NAME?.trim();
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to seed the administrator.");
  if (!secret || secret.length < 32) throw new Error("Set a unique BETTER_AUTH_SECRET with at least 32 characters before seeding.");
  if (!adminName || !adminEmail || !adminPassword) throw new Error("Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD in .env before seeding.");
  if (adminPassword.length < 12 || adminPassword.length > 128) throw new Error("ADMIN_PASSWORD must be between 12 and 128 characters.");

  const prisma = new PrismaClient({ adapter: new PrismaMariaDb(databaseOptions(databaseUrl)) });

  try {
    const role = await prisma.role.upsert({
      where: { name: "Administrator" },
      update: { description: "Full access to all business stores and modules.", isSystem: true, isAdministrator: true },
      create: { name: "Administrator", description: "Full access to all business stores and modules.", isSystem: true, isAdministrator: true },
      select: { id: true },
    });

    await prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      await tx.rolePermission.createMany({ data: PERMISSIONS.map((key) => ({ roleId: role.id, key })) });

      const user = await tx.user.upsert({
        where: { email: adminEmail },
        update: { name: adminName, isActive: true, roleId: role.id },
        create: { name: adminName, email: adminEmail, emailVerified: true, isActive: true, roleId: role.id },
        select: { id: true },
      });
      const credentialAccount = await tx.account.findUnique({
        where: { providerId_accountId: { providerId: "credential", accountId: user.id } },
        select: { id: true, password: true },
      });
      if (!credentialAccount) {
        await tx.account.create({
          data: { accountId: user.id, providerId: "credential", userId: user.id, password: await hashPassword(adminPassword) },
        });
      } else if (!credentialAccount.password) {
        await tx.account.update({ where: { id: credentialAccount.id }, data: { password: await hashPassword(adminPassword) } });
      }

      const businessName = process.env.BUSINESS_NAME?.trim();
      await tx.generalSettings.upsert({
        where: { id: 1 },
        update: businessName ? { businessName } : {},
        create: { id: 1, ...(businessName ? { businessName } : {}) },
      });
    });

    console.info(`Administrator account is ready for ${adminEmail}. Existing credentials were left unchanged.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Database seed failed:", error);
  process.exitCode = 1;
});
