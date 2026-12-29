// Feature server barrel — server-only entry point for the MCP agent
// integration (service-key authentication, tool services, and the MCP
// server factory used by src/app/api/mcp/route.ts).
//
// Single-admin model: the endpoint authenticates one dedicated service
// API key. There are no human identity assertions and no BMS agent user.
import 'server-only';

export * from './domain/capabilities';
export * from './application/auth';
export * from './application/errors';
export * from './infrastructure/mcp-server';
