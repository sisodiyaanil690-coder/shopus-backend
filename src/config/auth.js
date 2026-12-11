require("dotenv").config();

const JWT_ISSUER = process.env.JWT_ISSUER || "shopus-api";
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || "shopus-client";
const SESSION_TTL_SECONDS = 4 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const AUTH_COOKIE_NAME = "shopus_session";
const isProduction = process.env.NODE_ENV === "production";
const sameSite = (process.env.AUTH_COOKIE_SAME_SITE || "lax").toLowerCase();
const cookieDomain = process.env.AUTH_COOKIE_DOMAIN || undefined;
const jwtSecrets = [
  process.env.JWT_SECRETKEY,
  process.env.JWT_SECRETKEY_PREVIOUS,
].filter(Boolean);

if (!["lax", "strict", "none"].includes(sameSite)) {
  throw new Error("AUTH_COOKIE_SAME_SITE must be lax, strict, or none");
}

if (cookieDomain && /[/:?#]/.test(cookieDomain)) {
  throw new Error("AUTH_COOKIE_DOMAIN must be a hostname without a scheme, port, or path");
}

if (isProduction) {
  if (!process.env.JWT_SECRETKEY || Buffer.byteLength(process.env.JWT_SECRETKEY) < 32) {
    throw new Error("Production JWT_SECRETKEY must contain at least 32 bytes");
  }
  if (
    process.env.JWT_SECRETKEY_PREVIOUS &&
    Buffer.byteLength(process.env.JWT_SECRETKEY_PREVIOUS) < 32
  ) {
    throw new Error("Production JWT_SECRETKEY_PREVIOUS must contain at least 32 bytes");
  }
  if (!process.env.AUTH_COOKIE_SAME_SITE) {
    throw new Error("Production AUTH_COOKIE_SAME_SITE must be explicitly configured");
  }
}

const authCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite,
  path: "/api",
  ...(cookieDomain && { domain: cookieDomain }),
};

const setAuthCookie = (res, token, expiresAt) => {
  res.cookie(AUTH_COOKIE_NAME, token, {
    ...authCookieOptions,
    expires: expiresAt,
  });
};

const clearAuthCookie = (res) => {
  res.clearCookie(AUTH_COOKIE_NAME, authCookieOptions);
};

module.exports = {
  JWT_ISSUER,
  JWT_AUDIENCE,
  SESSION_TTL_SECONDS,
  SESSION_TTL_MS,
  AUTH_COOKIE_NAME,
  AUTH_COOKIE_OPTIONS: authCookieOptions,
  setAuthCookie,
  clearAuthCookie,
  JWT_SECRETS: jwtSecrets,
  isProduction,
};
