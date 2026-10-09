import "@/server/modules";
import { dispatch } from "@/server/core/router";

// Every /api/v1/* request is handled by the in-app backend (the old NestJS API, now on MongoDB).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Hosted (Vercel) functions: room for an Excel import or the scheduled jobs; the Hobby plan allows up to 60 s.
export const maxDuration = 60;

type Ctx = { params: Promise<{ path: string[] }> };

const handle = async (req: Request, ctx: Ctx) => dispatch(req, (await ctx.params).path ?? []);

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
