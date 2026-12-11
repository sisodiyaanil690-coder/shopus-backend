const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const { verifyAuthToken } = require("../utils/authToken");

class InvalidAuthSessionError extends Error {
  constructor() {
    super("Invalid or expired session");
    this.name = "InvalidAuthSessionError";
  }
}

const getAuthSessionContext = async (token) => {
  const claims = verifyAuthToken(token);
  const db = await MongodbData();
  const session = await db.collection("AuthSessions").findOne({
    _id: claims.sid,
    userId: claims.sub,
    expiresAt: { $gt: new Date() },
    revokedAt: { $exists: false },
  });
  if (!session) throw new InvalidAuthSessionError();

  return {
    claims,
    db,
    session,
    userId: new ObjectId(claims.sub),
  };
};

module.exports = { getAuthSessionContext, InvalidAuthSessionError };
