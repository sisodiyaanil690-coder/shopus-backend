const jwt = require("jsonwebtoken");
const {
  JWT_ISSUER,
  JWT_AUDIENCE,
  JWT_SECRETS,
} = require("../config/auth");

const verifyAuthToken = (token) => {
  if (JWT_SECRETS.length === 0) {
    throw new Error("JWT_SECRETKEY is not configured");
  }

  let lastError;
  for (const secret of JWT_SECRETS) {
    try {
      const claims = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (
        typeof claims.sub !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(claims.sub) ||
        typeof claims.sid !== "string" ||
        !claims.sid
      ) {
        throw new jwt.JsonWebTokenError("Invalid authentication claims");
      }
      return claims;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
};

module.exports = { verifyAuthToken };
