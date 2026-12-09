import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";
import { isServerConfigured } from "@/lib/env";

export const dynamic = "force-dynamic";

const authHandlers = toNextJsHandler(auth);

function unavailable() {
  return Response.json(
    { message: "Authentication is unavailable until the server environment is configured." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

function handle(request: Request, handler: (request: Request) => Promise<Response>) {
  if (!isServerConfigured()) return Promise.resolve(unavailable());
  return handler(request);
}

export const GET = (request: Request) => handle(request, authHandlers.GET);
export const POST = (request: Request) => handle(request, authHandlers.POST);
