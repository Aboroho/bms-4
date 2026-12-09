import "server-only";

import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "@/lib/db";

export const auth = betterAuth({
  appName: "Sole & Carry BMS",
  // The temporary random secret is only used while setup is incomplete. Auth API
  // handlers return 503 until the real server configuration is present.
  secret: process.env.BETTER_AUTH_SECRET ?? randomBytes(32).toString("base64url"),
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  database: prismaAdapter(prisma, { provider: "mysql" }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: process.env.BMS_ALLOW_SIGNUP !== "true",
    requireEmailVerification: false,
    autoSignIn: false,
    minPasswordLength: 12,
    maxPasswordLength: 128,
  },
  session: {
    expiresIn: 60 * 60 * 12,
    updateAge: 60 * 15,
    cookieCache: { enabled: true, maxAge: 60 * 5 },
  },
  advanced: {
    cookiePrefix: "solecarry",
    useSecureCookies: process.env.NODE_ENV === "production",
  },
  rateLimit: { enabled: true, window: 60, max: 10 },
});
