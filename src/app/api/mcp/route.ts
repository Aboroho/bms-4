import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import {
  authenticateMcpRequest,
  buildMcpServer,
  checkMcpRateLimit,
  toEnvelopeError,
} from '@/features/agent/server';

/**
 * BMS MCP endpoint (Streamable HTTP, stateless, JSON responses).
 *
 * Thin transport adapter only: service-key authentication (single-admin
 * agent model — no human identity assertions, no BMS agent user), central
 * capability enforcement inside the server factory, per-actor rate
 * limiting, then a fresh MCP server per request whose tools close over the
 * authenticated context and call BMS application services. No business
 * logic lives here, no session state is kept between requests, and pending
 * approvals live in PostgreSQL. Approval decisions are made by
 * administrators in the BMS approval interface, never through MCP.
 *
 * Endpoint: POST /api/mcp (GET/DELETE are answered by the transport).
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authErrorResponse(error: unknown): Response {
  const mapped = toEnvelopeError(error);
  return Response.json(
    {
      success: false,
      error: { code: mapped.code, message: mapped.message },
      request_id: null,
    },
    { status: mapped.status },
  );
}

async function handle(request: Request): Promise<Response> {
  let ctx;
  try {
    ctx = await authenticateMcpRequest(request.headers);
  } catch (error) {
    return authErrorResponse(error);
  }

  if (!checkMcpRateLimit(ctx.actor.id)) {
    return Response.json(
      {
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many MCP requests. Slow down and retry.' },
        request_id: ctx.correlationId,
      },
      { status: 429 },
    );
  }

  const server = buildMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
