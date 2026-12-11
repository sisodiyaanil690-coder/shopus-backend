const { timingSafeEqual } = require("node:crypto");
const { AUTH_COOKIE_NAME, clearAuthCookie } = require("../config/auth");
const { allowedOrigins } = require("../config/security");
const {
  getAuthSessionContext,
  InvalidAuthSessionError,
} = require("../services/authSession.service");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CSRF_EXEMPT_PATHS = new Set(["/api/auth/login", "/api/auth/signup"]);

const requestOrigin = (req) => {
  const origin = req.get("origin");
  if (origin) return origin;
  const referer = req.get("referer");
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return "";
  }
};

const CsrfProtection = async (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = requestOrigin(req);
  if (origin && !allowedOrigins.has(origin)) {
    return res.status(403).json({ success: false, message: "Request origin is not allowed" });
  }

  const sessionToken = req.cookies?.[AUTH_COOKIE_NAME];
  if (!sessionToken || CSRF_EXEMPT_PATHS.has(req.path)) {
    return next();
  }
  if (!origin) {
    return res.status(403).json({ success: false, message: "Origin or Referer header is required" });
  }

  try {
    const context = await getAuthSessionContext(sessionToken);
    const submittedToken = req.get("x-csrf-token");
    const expected = Buffer.from(context.session.csrfToken || "");
    const submitted = Buffer.from(submittedToken || "");
    if (
      expected.length === 0 ||
      expected.length !== submitted.length ||
      !timingSafeEqual(expected, submitted)
    ) {
      return res.status(403).json({ success: false, message: "Invalid or missing CSRF token" });
    }

    req.authContext = context;
    return next();
  } catch (error) {
    if (
      error.name === "JsonWebTokenError" ||
      error.name === "TokenExpiredError" ||
      error.name === "NotBeforeError" ||
      error instanceof InvalidAuthSessionError
    ) {
      clearAuthCookie(res);
      return res.status(401).json({ success: false, message: "Invalid or expired session" });
    }
    console.error("CSRF validation error:", error);
    return res.status(500).json({ success: false, message: "Unable to validate request security" });
  }
};

module.exports = { CsrfProtection };
