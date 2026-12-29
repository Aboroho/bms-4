// Feature server barrel — server-only entry point for the MCP agent
// integration (authentication, assertion verification, tool services, and
// the MCP server factory used by src/app/api/mcp/route.ts).
import 'server-only';

export * from './application/assertion';
export * from './application/auth';
export * from './application/errors';
export * from './infrastructure/mcp-server';
