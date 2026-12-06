import { NextResponse } from "next/server";
import { isValidSameOriginRequest, SESSION_COOKIE_NAME } from "@/lib/auth";

export async function POST(request: Request) {
  if (!isValidSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
