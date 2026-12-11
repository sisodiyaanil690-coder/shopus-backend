const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { test } = require("node:test");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { ObjectId } = require("mongodb");

const mongoUri = process.env.MONGODB_TEST_URI;
const databaseName = process.env.MONGODB_TEST_DB_NAME;
if (Boolean(mongoUri) !== Boolean(databaseName)) {
  throw new Error("Set both MONGODB_TEST_URI and MONGODB_TEST_DB_NAME to run MongoDB integration tests");
}
if (databaseName && !/^shopus_auth_test_[a-z0-9_]+$/.test(databaseName)) {
  throw new Error("MONGODB_TEST_DB_NAME must use the isolated shopus_auth_test_ prefix");
}

if (mongoUri) {
  let parsedUri;
  try {
    parsedUri = new URL(mongoUri);
  } catch {
    throw new Error("MONGODB_TEST_URI must be a valid MongoDB connection URI");
  }
  if (!["mongodb:", "mongodb+srv:"].includes(parsedUri.protocol)) {
    throw new Error("MONGODB_TEST_URI must use mongodb:// or mongodb+srv://");
  }

  process.env.NODE_ENV = "test";
  process.env.URL = mongoUri;
  process.env.JWT_SECRETKEY = randomBytes(48).toString("base64url");
  delete process.env.JWT_SECRETKEY_PREVIOUS;
  process.env.JWT_ISSUER = "shopus-api";
  process.env.JWT_AUDIENCE = "shopus-client";
  process.env.CORS_ORIGINS = "http://localhost:3000";
  process.env.AUTH_COOKIE_SAME_SITE = "lax";
}

test(
  "authentication, CSRF, revocation, ownership and role checks use real MongoDB records",
  { skip: mongoUri ? false : "Set MONGODB_TEST_URI and an isolated MONGODB_TEST_DB_NAME to run" },
  async () => {
    const { MongodbData, CloseMongoConnection } = require("../src/config/mongodb");
    const app = require("../src/app");
    const db = await MongodbData();
    let server;

    try {
      await db.dropDatabase();
      const users = db.collection("users");
      const password = "starting-password";
      const passwordHash = await bcrypt.hash(password, 10);
      const userA = {
        _id: new ObjectId(),
        username: "Integration User A",
        email: "integration-a@example.test",
        phone: "1000000001",
        password: passwordHash,
        profile: "user-a.png",
        role: "user",
        isActive: true,
        authVersion: 0,
      };
      const userB = {
        _id: new ObjectId(),
        username: "Integration User B",
        email: "integration-b@example.test",
        phone: "1000000002",
        password: passwordHash,
        profile: "user-b.png",
        role: "user",
        isActive: true,
        authVersion: 0,
      };
      const deletedUser = {
        _id: new ObjectId(),
        username: "Deleted Integration User",
        email: "integration-deleted@example.test",
        phone: "1000000003",
        password: passwordHash,
        profile: "deleted.png",
        role: "user",
        isActive: true,
        authVersion: 0,
      };
      const sellerA = {
        _id: new ObjectId(),
        username: "Integration Seller A",
        email: "integration-seller-a@example.test",
        phone: "1000000004",
        password: passwordHash,
        profile: "seller-a.png",
        role: "seller",
        isActive: true,
        authVersion: 0,
      };
      const sellerB = {
        _id: new ObjectId(),
        username: "Integration Seller B",
        email: "integration-seller-b@example.test",
        phone: "1000000005",
        password: passwordHash,
        profile: "seller-b.png",
        role: "seller",
        isActive: true,
        authVersion: 0,
      };
      const admin = {
        _id: new ObjectId(),
        username: "Integration Admin",
        email: "integration-admin@example.test",
        phone: "1000000006",
        password: passwordHash,
        profile: "admin.png",
        role: "admin",
        isActive: true,
        authVersion: 0,
      };
      await users.insertMany([userA, userB, deletedUser, sellerA, sellerB, admin]);

      await new Promise((resolve, reject) => {
        server = app.listen(0, "127.0.0.1", resolve);
        server.once("error", reject);
      });
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const origin = "http://localhost:3000";
      const call = (path, {
        token,
        csrfToken,
        method = "GET",
        body,
        requestOrigin = origin,
      } = {}) => {
        const headers = {};
        if (requestOrigin) headers.Origin = requestOrigin;
        if (token) headers.Cookie = `shopus_session=${token}`;
        if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        return fetch(`${baseUrl}${path}`, {
          method,
          headers,
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
      };
      const login = async (user, loginPassword = password) => {
        const response = await call("/api/auth/login", {
          method: "POST",
          body: { email: user.email, password: loginPassword },
        });
        const data = await response.json();
        const cookie = response.headers.get("set-cookie") || "";
        const cookiePair = cookie.split(";")[0];
        assert.equal(response.status, 200);
        assert.match(cookie, /HttpOnly/i);
        assert.match(cookie, /Path=\/api/i);
        assert.ok(cookiePair.startsWith("shopus_session="));
        assert.equal(Object.hasOwn(data, "token"), false);
        return {
          data,
          token: cookiePair.slice("shopus_session=".length),
        };
      };

      const sessionA = await login(userA);
      assert.equal(sessionA.data.user._id, userA._id.toHexString());
      assert.ok(sessionA.data.csrfToken);
      const currentSession = await call("/api/auth/session", { token: sessionA.token });
      assert.equal(currentSession.status, 200);
      assert.equal((await currentSession.json()).user._id, userA._id.toHexString());

      const validProfile = await call("/api/auth/profile", { token: sessionA.token });
      assert.equal(validProfile.status, 200);
      assert.equal((await validProfile.json()).user._id, userA._id.toHexString());
      const copiedCookieProfile = await call("/api/auth/profile", { token: sessionA.token });
      assert.equal(copiedCookieProfile.status, 200);
      assert.equal((await copiedCookieProfile.json()).user._id, userA._id.toHexString());

      assert.equal((await call("/api/auth/profile")).status, 401);
      const [tokenHeader, tokenPayload, signature] = sessionA.token.split(".");
      const tamperedSignature = `${signature[0] === "a" ? "b" : "a"}${signature.slice(1)}`;
      const tamperedToken = `${tokenHeader}.${tokenPayload}.${tamperedSignature}`;
      assert.equal((await call("/api/auth/profile", { token: tamperedToken })).status, 401);
      const legacyToken = jwt.sign(
        { sub: userA._id.toHexString() },
        process.env.JWT_SECRETKEY,
        { issuer: process.env.JWT_ISSUER, audience: process.env.JWT_AUDIENCE },
      );
      assert.equal((await call("/api/auth/profile", { token: legacyToken })).status, 401);
      const expiredToken = jwt.sign(
        { sub: userA._id.toHexString(), sid: "expired-session" },
        process.env.JWT_SECRETKEY,
        {
          expiresIn: -1,
          issuer: process.env.JWT_ISSUER,
          audience: process.env.JWT_AUDIENCE,
        },
      );
      assert.equal((await call("/api/auth/profile", { token: expiredToken })).status, 401);
      const ownProfile = await call(
        `/api/user/profile?userId=${userB._id.toHexString()}`,
        { token: sessionA.token },
      );
      assert.equal((await ownProfile.json()).user._id, userA._id.toHexString());
      assert.equal(
        (await call("/api/auth/profile", {
          token: sessionA.token,
          requestOrigin: "https://untrusted.example",
        })).status,
        403,
      );

      const missingCsrf = await call("/api/auth/logout", {
        token: sessionA.token,
        method: "POST",
      });
      assert.equal(missingCsrf.status, 403);
      const invalidCsrf = await call("/api/auth/logout", {
        token: sessionA.token,
        csrfToken: "invalid-token",
        method: "POST",
      });
      assert.equal(invalidCsrf.status, 403);

      const revokedLogin = await login(userA);
      await db.collection("AuthSessions").updateOne(
        { _id: jwt.decode(revokedLogin.token).sid },
        { $set: { revokedAt: new Date(), revocationReason: "integration_test" } },
      );
      assert.equal(
        (await call("/api/auth/profile", { token: revokedLogin.token })).status,
        401,
      );

      const logoutLogin = await login(userA);
      const logout = await call("/api/auth/logout", {
        token: logoutLogin.token,
        csrfToken: logoutLogin.data.csrfToken,
        method: "POST",
      });
      assert.equal(logout.status, 200);
      assert.match(logout.headers.get("set-cookie"), /shopus_session=;/);
      assert.equal((await call("/api/auth/profile", { token: logoutLogin.token })).status, 401);

      const passwordSessionOne = await login(userA);
      const passwordSessionTwo = await login(userA);
      const passwordChange = await call("/api/user/changepassword", {
        token: passwordSessionOne.token,
        csrfToken: passwordSessionOne.data.csrfToken,
        method: "POST",
        body: {
          oldPassword: password,
          newPassword: "updated-password",
          confirmPassword: "updated-password",
        },
      });
      assert.equal(passwordChange.status, 200);
      assert.equal(
        (await call("/api/auth/profile", { token: passwordSessionOne.token })).status,
        401,
      );
      assert.equal(
        (await call("/api/auth/profile", { token: passwordSessionTwo.token })).status,
        401,
      );
      assert.equal((await login(userA, "updated-password")).data.user._id, userA._id.toHexString());

      const userSession = await login(userA, "updated-password");
      assert.equal(
        (await call("/api/admin/profile", { token: userSession.token })).status,
        403,
      );

      const deletedSession = await login(deletedUser);
      await users.deleteOne({ _id: deletedUser._id });
      assert.equal(
        (await call("/api/auth/profile", { token: deletedSession.token })).status,
        401,
      );

      const disabledSession = await login(userB);
      const adminSession = await login(admin);
      assert.equal((await call("/api/admin/profile", { token: adminSession.token })).status, 200);
      const disableAccount = await call(
        `/api/admin/users/${userB._id.toHexString()}/active`,
        {
          token: adminSession.token,
          csrfToken: adminSession.data.csrfToken,
          method: "PATCH",
          body: { isActive: false },
        },
      );
      assert.equal(disableAccount.status, 200);
      assert.equal(
        (await call("/api/auth/profile", { token: disabledSession.token })).status,
        401,
      );

      const sellerSessionA = await login(sellerA);
      const productId = new ObjectId();
      await db.collection("Products").insertOne({
        _id: productId,
        name: "Seller B protected product",
        sellerId: sellerB._id,
      });
      const crossSellerDelete = await call(
        `/api/products/seller/deleteproduct/${productId.toHexString()}`,
        {
          token: sellerSessionA.token,
          csrfToken: sellerSessionA.data.csrfToken,
          method: "DELETE",
        },
      );
      assert.equal(crossSellerDelete.status, 403);
      assert.ok(await db.collection("Products").findOne({ _id: productId }));
    } finally {
      if (server) {
        await new Promise((resolve, reject) =>
          server.close((error) => error ? reject(error) : resolve()),
        );
      }
      await CloseMongoConnection();
    }
  },
);
