#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { loadEnv } from './env.mjs';

loadEnv();
const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Usage: node scripts/with-env.mjs <command> [args...]');

// The generated Prisma Client uses the client query engine, while CLI
// migrations use the classic native schema engine configured in prisma.config.ts.
if ((command === 'npx' && args[0] === 'prisma') || /(^|[\\/])prisma(?:\.exe)?$/.test(command)) {
  process.env.PRISMA_CLI_QUERY_ENGINE_TYPE ??= 'client';
}

const child = spawnSync(command, args, { stdio: 'inherit', env: process.env });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
