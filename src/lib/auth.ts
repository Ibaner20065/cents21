import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { getAdminPhoneAllowlist, getAuthSecrets } from "./env";
import { getSupabaseAdmin } from "./supabase";

export const SESSION_COOKIE_NAME = "cent_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

export type UserRole = "admin" | "viewer";

export interface SessionPayload {
  userId: string;
  phoneNumber: string;
  role: UserRole;
}

function getJwtKey(): Uint8Array {
  const { sessionSecret } = getAuthSecrets();
  return new TextEncoder().encode(sessionSecret);
}

export async function createSessionToken(payload: {
  userId: string;
  phoneNumber: string;
}): Promise<string> {
  return new SignJWT({ phone: payload.phoneNumber })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(getJwtKey());
}

export async function verifySessionToken(
  token: string
): Promise<{ userId: string; phoneNumber: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtKey(), {
      algorithms: ["HS256"],
    });
    if (
      typeof payload.sub !== "string" ||
      typeof payload.phone !== "string"
    ) {
      return null;
    }
    return { userId: payload.sub, phoneNumber: payload.phone };
  } catch {
    return null;
  }
}

export function getSessionCookieOptions() {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

function extractCookieFromHeader(
  cookieHeader: string | null,
  name: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

/**
 * Verifies the HTTP-only session cookie and confirms the user is still active
 * in the authorized_users table.
 */
export async function getAuthenticatedUser(
  request?: Request
): Promise<SessionPayload | null> {
  let token: string | undefined | null;
  if (request) {
    token = extractCookieFromHeader(
      request.headers.get("cookie"),
      SESSION_COOKIE_NAME
    );
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  }
  if (!token) return null;

  const decoded = await verifySessionToken(token);
  if (!decoded) return null;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("authorized_users")
    .select("id, phone_number, is_active, role")
    .eq("id", decoded.userId)
    .eq("phone_number", decoded.phoneNumber)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  const role: UserRole = data.role === "admin" ? "admin" : "viewer";
  return {
    userId: data.id as string,
    phoneNumber: data.phone_number as string,
    role,
  };
}

/**
 * Checks whether an authenticated user has privileged operator permissions
 * via ADMIN_PHONE_NUMBERS allowlist (when set) or database admin role.
 */
export function isPrivilegedAdmin(user: SessionPayload): boolean {
  const allowlist = getAdminPhoneAllowlist();
  if (allowlist) {
    return allowlist.includes(user.phoneNumber);
  }
  return user.role === "admin";
}

/**
 * Constant-time secret verification for cron endpoints.
 */
export function verifySecretHeader(
  provided: string | null,
  expected: string
): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Validates same-origin browser requests for CSRF protection on state-changing routes.
 */
export function isValidSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host =
    request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) return false;
  try {
    const originUrl = new URL(origin);
    return originUrl.host === host;
  } catch {
    return false;
  }
}
