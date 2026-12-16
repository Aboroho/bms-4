#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { loadEnv } from './env.mjs';

loadEnv();
const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Usage: node scripts/with-env.mjs <command> [args...]');

const child = spawnSync(command, args, { stdio: 'inherit', env: process.env });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
