// Basic auth for the control plane (admin UI + admin APIs).
// The gateway (/v1/*) uses team API keys instead, and the /api/eval/* test hooks use EVAL_HOOKS.
import { NextResponse, type NextRequest } from "next/server";

export function proxy(req: NextRequest) {
  const user = process.env.ADMIN_USER || "admin";
  const pass = process.env.ADMIN_PASSWORD || "tomato";
  const header = req.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    const [u, p] = atob(header.slice(6)).split(":");
    if (u === user && p === pass) return NextResponse.next();
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Tomato admin"' },
  });
}

export const config = {
  matcher: [
    "/admin/:path*",
    "/dashboard/:path*",
    "/prompts/:path*",
    "/agent/:path*",
    "/api/teams/:path*",
    "/api/prompts/:path*",
    "/api/evals/:path*",
    "/api/metrics/:path*",
    "/api/agent/:path*",
  ],
};
