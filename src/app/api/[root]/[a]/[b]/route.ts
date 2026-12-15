import { apiHandlers } from "@/lib/api/router";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = apiHandlers((p) => [p.root, p.a, p.b]);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PUT = handlers.PUT;
export const DELETE = handlers.DELETE;
