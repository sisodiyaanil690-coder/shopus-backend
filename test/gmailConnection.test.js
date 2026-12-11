const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { ObjectId } = require("mongodb");
const { google } = require("googleapis");
const mongodbConfig = require("../src/config/mongodb");

process.env.JWT_SECRETKEY = "gmail-connection-tests";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_REDIRECT_URI =
  "http://localhost:8000/api/admin/email/gmail/callback";
process.env.CORS_ORIGINS =
  "http://localhost:3000,http://localhost:3001,http://localhost:3100";

let db;
let tokenDocument;
let authorizationOptions;
mongodbConfig.MongodbData = async () => db;

const OriginalOAuth2 = google.auth.OAuth2;
const originalGoogleOauth2 = google.oauth2;
google.auth.OAuth2 = class FakeOAuth2 {
  generateAuthUrl(options) {
    authorizationOptions = options;
    return "https://accounts.google.test/oauth";
  }

  async getToken() {
    return {
      tokens: {
        access_token: "test-access-token",
        refresh_token: "test-refresh-token",
        expiry_date: Date.now() + 60_000,
      },
    };
  }

  setCredentials() {}
};
google.oauth2 = () => ({
  userinfo: {
    get: async () => ({ data: { email: "admin@gmail.com" } }),
  },
});

const { ConnectGmail, GmailCallback, GmailStatus } =
  require("../src/controllers/Gmail.controllers");

const makeDatabase = (admin) => ({
  collection(name) {
    if (name === "users") {
      return {
        findOne: async (query) =>
          String(query._id) === String(admin._id) &&
          query.role === admin.role
            ? admin
            : null,
      };
    }

    return {
      findOne: async (query) =>
        tokenDocument?.userId === query.userId ? tokenDocument : null,
      updateOne: async (_query, update) => {
        tokenDocument = { ...tokenDocument, ...update.$set };
        return { acknowledged: true };
      },
    };
  },
});

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  redirectUrl: null,
  status(statusCode) {
    this.statusCode = statusCode;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  redirect(url) {
    this.redirectUrl = url;
    return this;
  },
});

test.after(() => {
  google.auth.OAuth2 = OriginalOAuth2;
  google.oauth2 = originalGoogleOauth2;
});

test("Gmail OAuth returns to the requesting admin frontend and saves a usable token", async () => {
  const admin = { _id: new ObjectId(), role: "admin" };
  tokenDocument = null;
  db = makeDatabase(admin);

  const connectResponse = makeResponse();
  await ConnectGmail(
    {
      user: { _id: admin._id },
      get: () => "http://localhost:3001",
    },
    connectResponse,
  );

  assert.equal(connectResponse.statusCode, 200);
  const state = jwt.verify(
    authorizationOptions.state,
    process.env.JWT_SECRETKEY,
  );
  assert.equal(state.frontendOrigin, "http://localhost:3001");

  const callbackResponse = makeResponse();
  await GmailCallback(
    {
      query: {
        state: authorizationOptions.state,
        code: "test-authorization-code",
      },
    },
    callbackResponse,
  );

  assert.equal(
    callbackResponse.redirectUrl,
    "http://localhost:3001/email-management?gmail=connected",
  );
  assert.equal(tokenDocument.userId, String(admin._id));
  assert.equal(tokenDocument.refreshToken, "test-refresh-token");
  assert.equal(tokenDocument.email, "admin@gmail.com");

  const statusResponse = makeResponse();
  await GmailStatus({ user: { _id: admin._id } }, statusResponse);
  assert.equal(statusResponse.body.connected, true);
  assert.equal(statusResponse.body.email, "admin@gmail.com");
});

test("Gmail status treats token records without a refresh token as disconnected", async () => {
  const admin = { _id: new ObjectId(), role: "admin" };
  tokenDocument = {
    userId: String(admin._id),
    email: "admin@gmail.com",
    accessToken: "expired-access-token",
  };
  db = makeDatabase(admin);

  const response = makeResponse();
  await GmailStatus({ user: { _id: admin._id } }, response);

  assert.equal(response.body.connected, false);
  assert.equal(response.body.email, null);
});
