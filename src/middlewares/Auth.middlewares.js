
const jwt = require("jsonwebtoken");
const {
    AUTH_COOKIE_NAME,
    clearAuthCookie,
} = require("../config/auth");
const {
    getAuthSessionContext,
    InvalidAuthSessionError,
} = require("../services/authSession.service");

const authenticateRequest = async (req, res, next, optional) => {
    const token = req.cookies?.[AUTH_COOKIE_NAME];
    if (!token) {
        if (req.headers.authorization) {
            return res.status(401).json({
                status: false,
                message: "Bearer-token authentication is no longer supported",
            });
        }
        if (optional) {
            req.user = null;
            return next();
        }
        return res.status(401).json({ status: false, message: "Authentication required" });
    }

    try {
        const context = req.authContext || await getAuthSessionContext(token);
        const { db, session, userId } = context;
        const user = await db.collection("users").findOne({ _id: userId });
        if (
            !user ||
            user.isActive === false ||
            Number(session.authVersion || 0) !== Number(user.authVersion || 0)
        ) {
            clearAuthCookie(res);
            return res.status(401).json({ status: false, message: "Account or session is no longer active" });
        }

        req.user = {
            _id: String(user._id),
            username: user.username,
            email: user.email,
            profile: user.profile,
            phone: user.phone,
            role: user.role,
        };
        req.authSessionId = context.claims.sid;
        req.authCsrfToken = session.csrfToken;
        return next();
    } catch (error) {
        if (
            error instanceof jwt.JsonWebTokenError ||
            error instanceof jwt.TokenExpiredError ||
            error instanceof jwt.NotBeforeError ||
            error instanceof InvalidAuthSessionError
        ) {
            clearAuthCookie(res);
            return res.status(401).json({ status: false, message: "Invalid or expired token" });
        }
        console.error("Authentication error:", error);
        return res.status(500).json({ status: false, message: "Authentication service unavailable" });
    }
};

const OptionalAuthenticate = (req, res, next) =>
    authenticateRequest(req, res, next, true);

const Authenticate = (req, res, next) =>
    authenticateRequest(req, res, next, false);

const Authorize = (...roles) => {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({
                status: false,
                message: "Forbidden: insufficient permissions"
            });
        }

        next();
    };
};

module.exports = {
    Authenticate,
    OptionalAuthenticate,
    Authorize
};
