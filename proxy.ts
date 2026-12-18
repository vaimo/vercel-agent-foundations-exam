import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { ADMIN_COOKIE_NAME, ADMIN_PASSWORD } from "@/lib/admin-auth";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/admin/login")) {
    return NextResponse.next();
  }

  const cookie = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
  if (cookie === ADMIN_PASSWORD) {
    const response = NextResponse.next();
    if (request.method === "GET" && !pathname.startsWith("/api/admin")) {
      // Sessions signed in before the cookie moved to path "/" only send it
      // to /admin pages, so the admin API would answer 401 to every
      // question. On an admin page load, re-issue the cookie for "/" and
      // expire the old /admin one, so one cookie is left for sign-out to
      // clear. (GET only: never on the sign-out form post.)
      const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
      response.headers.append(
        "set-cookie",
        `${ADMIN_COOKIE_NAME}=; Path=/admin; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
      );
      response.headers.append(
        "set-cookie",
        `${ADMIN_COOKIE_NAME}=${encodeURIComponent(cookie)}; Path=/; Max-Age=${60 * 60 * 24}; HttpOnly; SameSite=Lax${secure}`,
      );
    }
    return response;
  }

  // The admin API answers 401 instead of redirecting to the sign-in page.
  if (pathname.startsWith("/api/admin")) {
    return NextResponse.json({ error: "Sign in to the admin area first." }, { status: 401 });
  }

  const url = request.nextUrl.clone();
  url.pathname = "/admin/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*"],
};
