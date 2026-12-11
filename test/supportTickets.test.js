const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const fs = require("node:fs/promises");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { ObjectId } = require("mongodb");
const { storageDirectory } = require("../src/middlewares/supportUpload.middleware");

process.env.JWT_SECRETKEY = "support-ticket-tests";
process.env.JWT_ISSUER = "shopus-api";
process.env.JWT_AUDIENCE = "shopus-client";
process.env.PORT = "0";

const data = {
  SupportTickets: [],
  TicketMessages: [],
  TicketHistory: [],
  users: [],
  Orders: [],
  Products: [],
  GoogleGmailTokens: [],
  ContactRequests: [],
  AuthSessions: [],
};
const authCookieName = "shopus_session";

const valueAt = (object, key) =>
  key.split(".").reduce((value, part) => {
    if (Array.isArray(value)) return value.flatMap((item) => item?.[part]);
    return value?.[part];
  }, object);

const same = (left, right) => {
  if (left instanceof ObjectId || right instanceof ObjectId) {
    return String(left) === String(right);
  }
  if (left instanceof Date || right instanceof Date) {
    return new Date(left).getTime() === new Date(right).getTime();
  }
  return left === right;
};

const matchesValue = (actual, expected) => {
  if (expected instanceof RegExp) {
    return (Array.isArray(actual) ? actual : [actual]).some(
      (value) => typeof value === "string" && expected.test(value),
    );
  }
  if (expected && typeof expected === "object" && !(expected instanceof ObjectId) && !(expected instanceof Date)) {
    if (Object.hasOwn(expected, "$in")) {
      return expected.$in.some((value) =>
        Array.isArray(actual)
          ? actual.some((item) => same(item, value))
          : same(actual, value),
      );
    }
    if (Object.hasOwn(expected, "$ne")) return !same(actual, expected.$ne);
    if (Object.hasOwn(expected, "$eq")) return same(actual, expected.$eq);
    if (Object.hasOwn(expected, "$exists")) {
      return expected.$exists ? actual !== undefined : actual === undefined;
    }
    if (Object.hasOwn(expected, "$gt")) {
      return actual > expected.$gt;
    }
  }
  return Array.isArray(actual)
    ? actual.some((value) => same(value, expected))
    : same(actual, expected);
};

const matches = (document, query = {}) =>
  Object.entries(query).every(([key, expected]) => {
    if (key === "$or") return expected.some((part) => matches(document, part));
    if (key === "$and") return expected.every((part) => matches(document, part));
    return matchesValue(valueAt(document, key), expected);
  });

const projectDocument = (document, projection) => {
  if (!projection) return document;
  const result = {};
  for (const [key, value] of Object.entries(projection)) {
    if (value === 1) result[key] = valueAt(document, key);
    else if (typeof value === "string" && value.startsWith("$")) {
      result[key] = valueAt(document, value.slice(1));
    } else if (value && typeof value === "object") {
      result[key] = projectDocument(document, value);
    }
  }
  if (!Object.hasOwn(projection, "_id") && document._id) result._id = document._id;
  return result;
};

const evaluate = (expression, document) => {
  if (typeof expression === "string" && expression.startsWith("$")) {
    return valueAt(document, expression.slice(1));
  }
  if (Array.isArray(expression)) {
    return expression.map((item) => evaluate(item, document));
  }
  if (expression && typeof expression === "object") {
    if (expression.$eq) {
      const [left, right] = expression.$eq.map((item) =>
        evaluate(item, document),
      );
      return same(left, right);
    }
    if (expression.$cond) {
      const [condition, whenTrue, whenFalse] = expression.$cond;
      return evaluate(condition, document)
        ? evaluate(whenTrue, document)
        : evaluate(whenFalse, document);
    }
    if (expression.$convert) {
      const converted = Number(evaluate(expression.$convert.input, document));
      return Number.isFinite(converted)
        ? converted
        : evaluate(expression.$convert.onError ?? expression.$convert.onNull, document);
    }
  }
  return expression;
};

const runPipeline = (input, pipeline, allCollections) => {
  let documents = [...input];
  for (const stage of pipeline) {
    if (stage.$match) documents = documents.filter((item) => matches(item, stage.$match));
    if (stage.$lookup) {
      const { from, localField, foreignField, as } = stage.$lookup;
      documents = documents.map((item) => ({
        ...item,
        [as]: allCollections[from].filter((foreign) =>
          same(valueAt(item, localField), valueAt(foreign, foreignField)),
        ),
      }));
    }
    if (stage.$unwind) {
      const field = stage.$unwind.path.slice(1);
      documents = documents.flatMap((item) => {
        const values = item[field];
        if (!values?.length) {
          return stage.$unwind.preserveNullAndEmptyArrays
            ? [{ ...item, [field]: null }]
            : [];
        }
        return values.map((value) => ({ ...item, [field]: value }));
      });
    }
    if (stage.$sort) {
      const sortFields = Object.entries(stage.$sort);
      documents.sort((left, right) => {
        for (const [field, direction] of sortFields) {
          const difference =
            (left[field] > right[field] ? 1 : left[field] < right[field] ? -1 : 0) *
            direction;
          if (difference) return difference;
        }
        return 0;
      });
    }
    if (stage.$skip !== undefined) documents = documents.slice(stage.$skip);
    if (stage.$limit !== undefined) documents = documents.slice(0, stage.$limit);
    if (stage.$project) {
      documents = documents.map((item) => projectDocument(item, stage.$project));
    }
    if (stage.$count) documents = documents.length ? [{ [stage.$count]: documents.length }] : [];
    if (stage.$facet) {
      const facets = {};
      for (const [name, stages] of Object.entries(stage.$facet)) {
        facets[name] = runPipeline(documents, stages, allCollections);
      }
      documents = [facets];
    }
    if (stage.$group) {
      const groups = new Map();
      for (const item of documents) {
        const id = evaluate(stage.$group._id, item);
        const key = id === null ? "null" : `${typeof id}:${String(id)}`;
        if (!groups.has(key)) {
          const group = { _id: id };
          for (const field of Object.keys(stage.$group)) {
            if (field !== "_id") group[field] = 0;
          }
          groups.set(key, group);
        }
        const group = groups.get(key);
        for (const [field, expression] of Object.entries(stage.$group)) {
          if (field !== "_id") {
            group[field] += Number(evaluate(expression.$sum, item) || 0);
          }
        }
      }
      documents = Array.from(groups.values());
    }
  }
  return documents;
};

const createDb = () => ({
  collection(name) {
    const records = data[name];
    return {
      createIndex: async () => name,
      insertOne: async (document) => {
        const insertedId = document._id || new ObjectId();
        records.push({ ...document, _id: insertedId });
        return { acknowledged: true, insertedId };
      },
      insertMany: async (documents) => {
        const insertedIds = {};
        documents.forEach((document, index) => {
          const insertedId = document._id || new ObjectId();
          records.push({ ...document, _id: insertedId });
          insertedIds[index] = insertedId;
        });
        return { acknowledged: true, insertedIds };
      },
      findOne: async (query, options) => {
        const found = records.find((item) => matches(item, query));
        return found ? projectDocument(found, options?.projection) : null;
      },
      find(query, options) {
        let results = records.filter((item) => matches(item, query));
        results = results.map((item) => projectDocument(item, options?.projection));
        const cursor = {
          sort(spec) {
            const [[field, direction]] = Object.entries(spec);
            results.sort(
              (left, right) =>
                (left[field] > right[field] ? 1 : left[field] < right[field] ? -1 : 0) *
                direction,
            );
            return cursor;
          },
          skip(count) {
            results = results.slice(count);
            return cursor;
          },
          limit(count) {
            results = results.slice(0, count);
            return cursor;
          },
          toArray: async () => results,
        };
        return cursor;
      },
      countDocuments: async (query) => records.filter((item) => matches(item, query)).length,
      updateOne: async (query, update) => {
        const document = records.find((item) => matches(item, query));
        if (!document) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(document, update.$set || {});
        for (const [field, value] of Object.entries(update.$inc || {})) {
          document[field] = Number(document[field] || 0) + value;
        }
        for (const [field, value] of Object.entries(update.$push || {})) {
          document[field] ||= [];
          document[field].push(value);
        }
        for (const [field, value] of Object.entries(update.$addToSet || {})) {
          const additions = value.$each || [value];
          document[field] ||= [];
          for (const addition of additions) {
            if (!document[field].some((item) => same(item, addition))) {
              document[field].push(addition);
            }
          }
        }
        for (const [field, value] of Object.entries(update.$pull || {})) {
          document[field] = (document[field] || []).filter(
            (item) => !value.$in.some((candidate) => same(item, candidate)),
          );
        }
        return { matchedCount: 1, modifiedCount: 1 };
      },
      updateMany: async (query, update) => {
        const matched = records.filter((item) => matches(item, query));
        matched.forEach((document) => {
          Object.assign(document, update.$set || {});
          for (const [field, value] of Object.entries(update.$inc || {})) {
            document[field] = Number(document[field] || 0) + value;
          }
        });
        return { matchedCount: matched.length, modifiedCount: matched.length };
      },
      deleteOne: async (query) => {
        const index = records.findIndex((item) => matches(item, query));
        if (index >= 0) records.splice(index, 1);
        return { deletedCount: index >= 0 ? 1 : 0 };
      },
      deleteMany: async (query) => {
        const beforeLength = records.length;
        data[name] = records.filter((item) => !matches(item, query));
        records.splice(0, records.length, ...data[name]);
        return { deletedCount: beforeLength - records.length };
      },
      aggregate: (pipeline) => ({
        toArray: async () => runPipeline(records, pipeline, data),
      }),
    };
  },
});

const mockDb = createDb();
const configPath = require.resolve("../src/config/mongodb");
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: { MongodbData: async () => mockDb },
};

const app = require("../src/app");
const server = app.listen(0);
let baseUrl;

const customerA = new ObjectId();
const customerB = new ObjectId();
const adminId = new ObjectId();
const sellerId = new ObjectId();
const sellerBId = new ObjectId();
const disabledId = new ObjectId();
const deletedId = new ObjectId();
data.users.push(
  { _id: customerA, username: "Customer A", email: "a@example.test", role: "user" },
  { _id: customerB, username: "Customer B", email: "b@example.test", role: "user" },
  { _id: adminId, username: "Shop Admin", email: "admin@example.test", role: "admin" },
  { _id: sellerId, username: "Shop Seller", email: "seller@example.test", role: "seller" },
);

const tokenFor = (id) => {
  const sessionId = `test-session-${id.toHexString()}`;
  const csrfToken = `csrf-${id.toHexString()}`;
  data.AuthSessions.push({
    _id: sessionId,
    userId: id.toHexString(),
    authVersion: 0,
    csrfToken,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return jwt.sign(
    { sub: id.toHexString(), sid: sessionId },
    process.env.JWT_SECRETKEY,
    {
      algorithm: "HS256",
      expiresIn: "1h",
      issuer: process.env.JWT_ISSUER,
      audience: process.env.JWT_AUDIENCE,
    },
  );
};
let tokens;

const request = (
  route,
  { token, method = "GET", body, form, csrfToken, origin = "http://localhost:3000" } = {},
) => {
  const headers = origin ? { Origin: origin } : {};
  if (token) {
    headers.Cookie = `${authCookieName}=${token}`;
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      const sessionId = jwt.decode(token)?.sid;
      const session = data.AuthSessions.find((item) => item._id === sessionId);
      if (csrfToken !== false) {
        headers["X-CSRF-Token"] = csrfToken || session?.csrfToken || "";
      }
    }
  }
  let requestBody = body;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify(body);
  } else if (form) {
    requestBody = form;
  }
  return fetch(`${baseUrl}${route}`, { method, headers, body: requestBody });
};

const authTokenFromResponse = (response) => {
  const cookie = response.headers.get("set-cookie") || "";
  const prefix = `${authCookieName}=`;
  const cookiePair = cookie.split(";")[0];
  assert.ok(cookiePair.startsWith(prefix), "login response must set the auth cookie");
  return decodeURIComponent(cookiePair.slice(prefix.length));
};

before(async () => {
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  for (const records of Object.values(data)) records.splice(0, records.length);
  data.users.push(
    { _id: customerA, username: "Customer A", email: "a@example.test", role: "user", authVersion: 0 },
    { _id: customerB, username: "Customer B", email: "b@example.test", role: "user", authVersion: 0 },
    { _id: adminId, username: "Shop Admin", email: "admin@example.test", role: "admin", authVersion: 0 },
    { _id: sellerId, username: "Shop Seller", email: "seller@example.test", role: "seller", authVersion: 0 },
  );
  tokens = {
    a: tokenFor(customerA),
    b: tokenFor(customerB),
    admin: tokenFor(adminId),
    seller: tokenFor(sellerId),
  };
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  const keys = data.TicketMessages.flatMap((message) =>
    (message.attachments || []).map((attachment) => attachment.storageKey),
  );
  await Promise.all(
    keys.map((key) =>
      fs.unlink(require("node:path").join(storageDirectory, key)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      }),
    ),
  );
});

test("customer ownership, admin scope, internal notes, status, filters and analytics", async () => {
  const create = async (token, subject, userId) =>
    request("/api/support/tickets", {
      token,
      method: "POST",
      body: {
        subject,
        description: `${subject} details`,
        category: "Order Issue",
        priority: "medium",
        userId,
        status: "closed",
        senderRole: "admin",
      },
    });

  const [createdA, createdB] = await Promise.all([
    create(tokens.a, "Customer A order", customerB.toHexString()),
    create(tokens.b, "Customer B payment"),
  ]);
  assert.equal(createdA.status, 201);
  assert.equal(createdB.status, 201);
  const ticketA = (await createdA.json()).ticket;
  const ticketB = (await createdB.json()).ticket;
  assert.match(ticketA.ticketNumber, /^TKT-[A-F0-9]{24}$/);
  assert.equal(ticketA.status, "open");
  assert.equal(String(ticketA.userId), customerA.toHexString());
  const otherCustomersOrder = new ObjectId();
  data.Orders.push({ _id: otherCustomersOrder, userId: customerB });
  const foreignOrderTicket = await request("/api/support/tickets", {
    token: tokens.a,
    method: "POST",
    body: {
      subject: "Foreign order test",
      description: "This order belongs to another customer.",
      category: "Order Issue",
      priority: "low",
      orderId: otherCustomersOrder.toHexString(),
    },
  });
  assert.equal(foreignOrderTicket.status, 404);

  const forbiddenDetails = await request(
    `/api/support/tickets/${ticketB._id}`,
    { token: tokens.a },
  );
  assert.equal(forbiddenDetails.status, 404);

  const adminList = await request("/api/admin/support/tickets?page=1&limit=1", {
    token: tokens.admin,
  });
  assert.equal(adminList.status, 200);
  const customerAdminList = await request("/api/admin/support/tickets", {
    token: tokens.a,
  });
  assert.equal(customerAdminList.status, 403);
  const page = await adminList.json();
  assert.equal(page.pagination.total, 2);
  assert.equal(page.tickets.length, 1);
  const adminAll = await request("/api/admin/support/tickets?q=customer", {
    token: tokens.admin,
  });
  assert.equal((await adminAll.json()).tickets.length, 2);
  const searchByEmail = await request(
    "/api/admin/support/tickets?q=a%40example.test",
    { token: tokens.admin },
  );
  assert.equal((await searchByEmail.json()).tickets[0].customer.email, "a@example.test");

  const replyResponse = await request(
    `/api/admin/support/tickets/${ticketA._id}/reply`,
    {
      token: tokens.admin,
      method: "POST",
      body: { message: "We are looking into this." },
    },
  );
  assert.equal(replyResponse.status, 404);
  const customerMessageResponse = await request(
    `/api/support/tickets/${ticketA._id}/messages`,
    {
      token: tokens.a,
      method: "POST",
      body: { message: "I have an update." },
    },
  );
  assert.equal(customerMessageResponse.status, 404);
  const noteResponse = await request(
    `/api/admin/support/tickets/${ticketA._id}/internal-note`,
    {
      token: tokens.admin,
      method: "POST",
      body: { message: "Internal investigation detail." },
    },
  );
  assert.equal(noteResponse.status, 201);

  const customerDetails = await request(
    `/api/support/tickets/${ticketA._id}`,
    { token: tokens.a },
  );
  const customerConversation = await customerDetails.json();
  assert.equal(customerDetails.status, 200);
  assert.equal(customerConversation.messages.length, 1);
  assert.equal(customerConversation.messages[0].message, "Customer A order details");
  assert.ok(!customerConversation.messages.some((item) => item.message.includes("Internal investigation")));
  assert.ok(!customerConversation.history.some((item) => item.action === "internal_note_added"));

  const adminDetails = await request(
    `/api/admin/support/tickets/${ticketA._id}`,
    { token: tokens.admin },
  );
  const adminConversation = await adminDetails.json();
  assert.ok(adminConversation.messages.some((item) => item.isInternal));
  assert.equal(adminConversation.customer.email, "a@example.test");
  assert.ok(
    adminConversation.messages.every((item) =>
      item.attachments.every((attachment) => !("storageKey" in attachment)),
    ),
  );
  const customerActivity = await request("/api/support/activity", {
    token: tokens.a,
  });
  assert.equal((await customerActivity.json()).activity.length, 0);
  const adminActivity = await request("/api/admin/support/activity", {
    token: tokens.admin,
  });
  const adminActivityData = await adminActivity.json();
  assert.ok(adminActivityData.activity.length > 0);
  assert.ok(
    adminActivityData.activity.some(
      (item) => item.actorRole === "admin" && item.action === "internal_note_added",
    ),
  );

  const customerStatusChange = await request(
    `/api/admin/support/tickets/${ticketA._id}/status`,
    { token: tokens.a, method: "PATCH", body: { status: "closed" } },
  );
  assert.equal(customerStatusChange.status, 403);

  const updateStatus = await request(
    `/api/admin/support/tickets/${ticketA._id}/status`,
    { token: tokens.admin, method: "PATCH", body: { status: "resolved" } },
  );
  assert.equal(updateStatus.status, 200);
  assert.equal((await updateStatus.json()).ticket.status, "resolved");
  const blockedReply = await request(
    `/api/support/tickets/${ticketA._id}/messages`,
    {
      token: tokens.a,
      method: "POST",
      body: { message: "I should reopen before replying." },
    },
  );
  assert.equal(blockedReply.status, 404);
  const updatePriority = await request(
    `/api/admin/support/tickets/${ticketA._id}/priority`,
    { token: tokens.admin, method: "PATCH", body: { priority: "urgent" } },
  );
  assert.equal(updatePriority.status, 200);

  const reopened = await request(
    `/api/support/tickets/${ticketA._id}/reopen`,
    { token: tokens.a, method: "POST" },
  );
  assert.equal(reopened.status, 200);
  assert.equal((await reopened.json()).ticket.status, "reopened");
  const historyEvents = data.TicketHistory.filter(
    (event) => String(event.ticketId) === String(ticketA._id),
  );
  assert.ok(historyEvents.some((event) => event.action === "created"));
  assert.ok(historyEvents.some((event) => event.action === "message_added"));
  assert.ok(
    historyEvents.every(
      (event) => event.action !== "message_added" || event.changedByRole === "user",
    ),
  );
  assert.ok(historyEvents.some((event) => event.action === "status_changed"));
  assert.ok(historyEvents.some((event) => event.action === "priority_changed"));
  assert.ok(historyEvents.some((event) => event.action === "reopened"));

  const filtered = await request(
    "/api/support/my-tickets?status=reopened&q=Customer%20A&page=1&limit=1",
    { token: tokens.a },
  );
  const filteredResult = await filtered.json();
  assert.equal(filteredResult.pagination.total, 1);
  assert.equal(filteredResult.tickets[0].ticketNumber, ticketA.ticketNumber);

  const analyticsResponse = await request("/api/admin/support/analytics", {
    token: tokens.admin,
  });
  const analytics = (await analyticsResponse.json()).analytics;
  assert.equal(analytics.total, 2);
  assert.equal(analytics.reopened, 1);
  assert.equal(analytics.urgent, 1);
  assert.deepEqual(analytics.statuses, [
    { name: "open", count: 1 },
    { name: "reopened", count: 1 },
  ]);
  assert.deepEqual(analytics.priorities, [
    { name: "medium", count: 1 },
    { name: "urgent", count: 1 },
  ]);
  assert.deepEqual(analytics.categories, [
    { name: "Order Issue", count: 2 },
  ]);

  const closed = await request(
    `/api/admin/support/tickets/${ticketB._id}/status`,
    { token: tokens.admin, method: "PATCH", body: { status: "closed" } },
  );
  const closedTicket = (await closed.json()).ticket;
  assert.equal(closedTicket.status, "closed");
  assert.ok(closedTicket.closedAt);
  const customerReopenClosed = await request(
    `/api/support/tickets/${ticketB._id}/reopen`,
    { token: tokens.b, method: "POST" },
  );
  assert.equal(customerReopenClosed.status, 409);
  const adminReplyToClosed = await request(
    `/api/admin/support/tickets/${ticketB._id}/reply`,
    {
      token: tokens.admin,
      method: "POST",
      body: { message: "Following up on this closed ticket." },
    },
  );
  assert.equal(adminReplyToClosed.status, 404);
});

test("admin commerce APIs report live inventory, orders, seller products, and status history", async () => {
  data.Products.splice(0, data.Products.length);
  data.Orders.splice(0, data.Orders.length);
  data.ContactRequests.splice(0, data.ContactRequests.length);
  data.ContactRequests.push(
    { status: "New" },
    { status: "In Progress" },
    { status: "Resolved" },
    { status: "Closed" },
  );
  const sellerProductId = new ObjectId();
  data.Products.push(
    { _id: new ObjectId(), name: "Low stock item", qty: 3, isAvailable: "true", sellerId },
    { _id: new ObjectId(), name: "Sold out item", qty: 0 },
    { _id: sellerProductId, name: "In stock item", qty: 12 },
    { _id: new ObjectId(), name: "Disabled item", qty: 3, isAvailable: false },
  );
  const paidOrderId = new ObjectId();
  const pendingOrderId = new ObjectId();
  data.Orders.push(
    {
      _id: paidOrderId,
      userId: customerA,
      orderStatus: "Placed",
      paymentStatus: "Paid",
      paymentMethod: "Razorpay",
      grandTotal: 125,
      address: { name: "Customer A", phone: "555-0101" },
      items: [{ name: "Low stock item", quantity: 1, price: 125 }],
      createdAt: new Date("2025-01-02T00:00:00.000Z"),
    },
    {
      _id: pendingOrderId,
      userId: customerB,
      orderStatus: "Refund Requested",
      paymentStatus: "Pending",
      grandTotal: 40,
      address: { name: "Customer B", phone: "555-0102" },
      items: [],
      createdAt: new Date("2025-01-03T00:00:00.000Z"),
    },
  );

  const dashboardResponse = await request("/api/admin/commerce/dashboard", {
    token: tokens.admin,
  });
  assert.equal(dashboardResponse.status, 200);
  const dashboard = (await dashboardResponse.json()).stats;
  assert.deepEqual(dashboard.products, {
    total: 4,
    available: 2,
    outOfStock: 2,
    lowStock: 1,
    lowStockThreshold: 5,
  });
  assert.deepEqual(dashboard.users, { total: 2, admins: 1, sellers: 1 });
  assert.equal(dashboard.orders.total, 2);
  assert.equal(dashboard.orders.pending, 2);
  assert.equal(dashboard.orders.completed, 0);
  assert.equal(dashboard.orders.revenue, 125);
  assert.deepEqual(dashboard.contactRequests, {
    total: 4,
    new: 1,
    inProgress: 1,
    resolved: 1,
  });

  const forbiddenOrders = await request("/api/admin/commerce/orders", {
    token: tokens.a,
  });
  assert.equal(forbiddenOrders.status, 403);
  const orderList = await request("/api/admin/commerce/orders?page=1&limit=1", {
    token: tokens.admin,
  });
  assert.equal(orderList.status, 200);
  const page = await orderList.json();
  assert.equal(page.pagination.total, 2);
  assert.equal(page.orders.length, 1);
  assert.equal(page.orders[0].customerEmail, "b@example.test");
  assert.equal("password" in page.orders[0], false);

  const orderDetails = await request(
    `/api/admin/commerce/orders/${paidOrderId.toHexString()}`,
    { token: tokens.admin },
  );
  assert.equal(orderDetails.status, 200);
  const details = await orderDetails.json();
  assert.equal(details.customer.email, "a@example.test");
  assert.equal("password" in details.customer, false);

  const invalidStatus = await request(
    `/api/admin/commerce/orders/${paidOrderId.toHexString()}/status`,
    { token: tokens.admin, method: "PATCH", body: { status: "Refunded" } },
  );
  assert.equal(invalidStatus.status, 400);
  const statusUpdate = await request(
    `/api/admin/commerce/orders/${paidOrderId.toHexString()}/status`,
    {
      token: tokens.admin,
      method: "PATCH",
      body: { status: "Processing", note: "Preparing order" },
    },
  );
  assert.equal(statusUpdate.status, 200);
  const updated = (await statusUpdate.json()).order;
  assert.equal(updated.orderStatus, "Processing");
  assert.equal(updated.paymentStatus, "Paid");
  assert.equal(updated.history[0].note, "Preparing order");

  const sellerProducts = await request(
    `/api/admin/commerce/sellers/${sellerId.toHexString()}/products`,
    { token: tokens.admin },
  );
  assert.equal(sellerProducts.status, 200);
  assert.equal((await sellerProducts.json()).products.length, 1);
  const forbiddenSellerProducts = await request(
    `/api/admin/commerce/sellers/${sellerId.toHexString()}/products`,
    { token: tokens.a },
  );
  assert.equal(forbiddenSellerProducts.status, 403);

  const adminProductCreate = await request("/api/products/productsinsert", {
    token: tokens.admin,
    method: "POST",
    body: {
      name: "Admin-owned listing",
      category: new ObjectId().toHexString(),
      brand: new ObjectId().toHexString(),
      price: 15,
      qty: 4,
      description: "Created by the administrator.",
      imgurl: "https://example.test/product.png",
    },
  });
  assert.equal(adminProductCreate.status, 200);
  assert.equal(data.Products[data.Products.length - 1].sellerId, undefined);
  assert.equal(data.Products[data.Products.length - 1].isAvailable, true);
});

test("Gmail management APIs are admin-only and never return stored token credentials", async () => {
  data.GoogleGmailTokens.splice(0, data.GoogleGmailTokens.length);
  data.GoogleGmailTokens.push({
    userId: adminId.toHexString(),
    email: "admin@example.test",
    refreshToken: "private-refresh-token",
    accessToken: "private-access-token",
  });

  for (const [method, route, body] of [
    ["GET", "/api/ai/gmail/connect"],
    ["GET", "/api/ai/gmail/status"],
    ["DELETE", "/api/ai/gmail/disconnect"],
    ["POST", "/api/ai/gmail/send-report", { reportType: "orders" }],
    ["GET", "/api/admin/email/gmail/status"],
    ["GET", "/api/admin/email/recipients"],
  ]) {
    const response = await request(route, { token: tokens.a, method, body });
    assert.equal(response.status, 403);
  }

  const statusResponse = await request("/api/ai/gmail/status", {
    token: tokens.admin,
  });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.connected, true);
  assert.equal(status.email, "admin@example.test");
  assert.equal("refreshToken" in status, false);
  assert.equal("accessToken" in status, false);

  const adminEmailStatus = await request("/api/admin/email/gmail/status", {
    token: tokens.admin,
  });
  assert.equal(adminEmailStatus.status, 200);

  const customerState = jwt.sign(
    { sub: customerA.toHexString(), purpose: "gmail_oauth" },
    process.env.JWT_SECRETKEY,
    { expiresIn: "1m" },
  );
  const callback = await fetch(
    `${baseUrl}/api/ai/gmail/callback?state=${encodeURIComponent(customerState)}&code=unused`,
    { redirect: "manual" },
  );
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get("location"), /email-management\?gmail=error$/);
});

test("protected image uploads are available only to ticket owner and admins", async () => {
  const form = new FormData();
  form.append("subject", "Image attachment test");
  form.append("description", "A valid PNG screenshot is attached.");
  form.append("category", "Product Issue");
  form.append("priority", "low");
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x00,
  ]);
  form.append("attachments", new Blob([png], { type: "image/png" }), "screen.png");
  const created = await request("/api/support/tickets", {
    token: tokens.a,
    method: "POST",
    form,
  });
  assert.equal(created.status, 201);
  const ticket = (await created.json()).ticket;
  const attachmentId = ticket.attachments[0];
  assert.ok(attachmentId);
  const ticketDetails = await request(
    `/api/support/tickets/${ticket._id}`,
    { token: tokens.a },
  );
  const customerMessages = (await ticketDetails.json()).messages;
  assert.ok(customerMessages[0].attachments[0].attachmentId);
  assert.ok(!("storageKey" in customerMessages[0].attachments[0]));

  const unauthorized = await request(
    `/api/support/tickets/${ticket._id}/attachments/${attachmentId}`,
    { token: tokens.b },
  );
  assert.equal(unauthorized.status, 404);

  const authorized = await request(
    `/api/support/tickets/${ticket._id}/attachments/${attachmentId}`,
    { token: tokens.a },
  );
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await authorized.arrayBuffer()), png);

  const adminDownload = await request(
    `/api/admin/support/tickets/${ticket._id}/attachments/${attachmentId}`,
    { token: tokens.admin },
  );
  assert.equal(adminDownload.status, 200);
});

test("authentication, role authorization, and validation are enforced", async () => {
  const unauthenticated = await request("/api/support/my-tickets");
  assert.equal(unauthenticated.status, 401);

  const wrongRole = await request("/api/admin/support/tickets", {
    token: tokens.a,
  });
  assert.equal(wrongRole.status, 403);

  const invalidTicket = await request("/api/support/tickets/not-an-object-id", {
    token: tokens.a,
  });
  assert.equal(invalidTicket.status, 400);

  const badFilter = await request("/api/admin/support/tickets?priority=%24where", {
    token: tokens.admin,
  });
  assert.equal(badFilter.status, 400);
});

test("attachment type, signature, and size are validated", async () => {
  const unsupported = new FormData();
  unsupported.append("subject", "Unsupported file");
  unsupported.append("description", "This should not be accepted.");
  unsupported.append("category", "Product Issue");
  unsupported.append("priority", "low");
  unsupported.append(
    "attachments",
    new Blob(["not an image"], { type: "text/plain" }),
    "note.txt",
  );
  const unsupportedResponse = await request("/api/support/tickets", {
    token: tokens.a,
    method: "POST",
    form: unsupported,
  });
  assert.equal(unsupportedResponse.status, 400);

  const invalidImage = new FormData();
  invalidImage.append("subject", "Invalid image");
  invalidImage.append("description", "The image signature is invalid.");
  invalidImage.append("category", "Product Issue");
  invalidImage.append("priority", "low");
  invalidImage.append(
    "attachments",
    new Blob(["not really a png"], { type: "image/png" }),
    "fake.png",
  );
  const invalidImageResponse = await request("/api/support/tickets", {
    token: tokens.a,
    method: "POST",
    form: invalidImage,
  });
  assert.equal(invalidImageResponse.status, 400);

  const oversized = new FormData();
  oversized.append("subject", "Oversized image");
  oversized.append("description", "This file exceeds the configured limit.");
  oversized.append("category", "Product Issue");
  oversized.append("priority", "low");
  oversized.append(
    "attachments",
    new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/png" }),
    "large.png",
  );
  const oversizedResponse = await request("/api/support/tickets", {
    token: tokens.a,
    method: "POST",
    form: oversized,
  });
  assert.equal(oversizedResponse.status, 413);
});

test("JWTs are session-backed, copied cookies retain only their database identity, and logout revokes the session", async () => {
  const customer = data.users.find((user) => String(user._id) === customerA.toHexString());
  customer.password = await bcrypt.hash("initial-password", 10);

  const login = await request("/api/auth/login", {
    method: "POST",
    body: { email: customer.email, password: "initial-password" },
  });
  assert.equal(login.status, 200);
  const loginData = await login.json();
  const loginToken = authTokenFromResponse(login);
  const loginCookie = login.headers.get("set-cookie");
  assert.match(loginCookie, /HttpOnly/i);
  assert.equal("token" in loginData, false);
  assert.equal("localStorage" in loginData, false);
  assert.equal("sessionStorage" in loginData, false);
  assert.ok(loginData.csrfToken);
  const claims = jwt.verify(loginToken, process.env.JWT_SECRETKEY, {
    issuer: process.env.JWT_ISSUER,
    audience: process.env.JWT_AUDIENCE,
  });
  assert.equal(claims.sub, customerA.toHexString());
  assert.ok(claims.sid);
  assert.ok(claims.exp > claims.iat);
  assert.equal("role" in claims, false);
  const cookieExpiry = loginCookie.match(/Expires=([^;]+)/i)?.[1];
  assert.ok(cookieExpiry);
  assert.equal(Date.parse(cookieExpiry), claims.exp * 1000);

  const sessionResponse = await request("/api/auth/session", { token: loginToken });
  assert.equal(sessionResponse.status, 200);
  assert.ok((await sessionResponse.json()).csrfToken);
  const browserA = await request("/api/auth/profile", { token: loginToken });
  const browserBWithCopiedCookie = await request("/api/auth/profile", { token: loginToken });
  assert.equal(browserA.status, 200);
  assert.equal(browserBWithCopiedCookie.status, 200);
  assert.equal((await browserA.json()).user._id, customerA.toHexString());
  assert.equal((await browserBWithCopiedCookie.json()).user._id, customerA.toHexString());

  const missingCsrf = await request("/api/auth/logout", {
    token: loginToken,
    method: "POST",
    csrfToken: false,
  });
  assert.equal(missingCsrf.status, 403);
  const invalidCsrf = await request("/api/auth/logout", {
    token: loginToken,
    method: "POST",
    csrfToken: "invalid-token",
  });
  assert.equal(invalidCsrf.status, 403);
  const invalidOrigin = await request("/api/auth/logout", {
    token: loginToken,
    method: "POST",
    origin: "https://untrusted.example",
  });
  assert.equal(invalidOrigin.status, 403);

  const [header, , signature] = loginToken.split(".");
  const tamperedPayload = Buffer.from(JSON.stringify({
    ...claims,
    sub: customerB.toHexString(),
  })).toString("base64url");
  const tamperedToken = `${header}.${tamperedPayload}.${signature}`;
  const tampered = await request("/api/auth/profile", { token: tamperedToken });
  assert.equal(tampered.status, 401);

  for (const claimsOptions of [
    { issuer: "unexpected-issuer", audience: process.env.JWT_AUDIENCE },
    { issuer: process.env.JWT_ISSUER, audience: "unexpected-audience" },
  ]) {
    const mismatchedClaims = jwt.sign(
      { sub: customerA.toHexString(), sid: claims.sid },
      process.env.JWT_SECRETKEY,
      {
        algorithm: "HS256",
        expiresIn: "1h",
        ...claimsOptions,
      },
    );
    const rejectedClaims = await request("/api/auth/profile", {
      token: mismatchedClaims,
    });
    assert.equal(rejectedClaims.status, 401);
  }

  const expiredToken = jwt.sign(
    { sub: customerA.toHexString(), sid: claims.sid },
    process.env.JWT_SECRETKEY,
    {
      algorithm: "HS256",
      expiresIn: -1,
      issuer: process.env.JWT_ISSUER,
      audience: process.env.JWT_AUDIENCE,
    },
  );
  const expired = await request("/api/auth/profile", { token: expiredToken });
  assert.equal(expired.status, 401);

  const logout = await request("/api/auth/logout", {
    token: loginToken,
    method: "POST",
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /shopus_session=;/);
  const afterLogout = await request("/api/auth/profile", { token: loginToken });
  assert.equal(afterLogout.status, 401);
});

test("password changes invalidate every account session", async () => {
  const customer = data.users.find((user) => String(user._id) === customerA.toHexString());
  const login = async (password) => {
    const response = await request("/api/auth/login", {
      method: "POST",
      body: { email: customer.email, password },
    });
    assert.equal(response.status, 200);
    return authTokenFromResponse(response);
  };
  const firstSession = await login("initial-password");
  const secondSession = await login("initial-password");

  const changed = await request("/api/users/changepassword", {
    token: firstSession,
    method: "POST",
    body: {
      oldPassword: "initial-password",
      newPassword: "replacement-password",
      confirmPassword: "replacement-password",
    },
  });
  assert.equal(changed.status, 200);
  assert.equal(customer.authVersion, 1);
  for (const token of [firstSession, secondSession, tokens.a]) {
    const response = await request("/api/auth/profile", { token });
    assert.equal(response.status, 401);
  }
  assert.ok(data.AuthSessions
    .filter((session) => session.userId === customerA.toHexString())
    .every((session) => session.revocationReason === "password_changed" || session.revocationReason === "logout"));
});

test("database roles, seller ownership, account disablement, and deletion are enforced", async () => {
  data.users.push(
    { _id: sellerBId, username: "Shop Seller B", email: "seller-b@example.test", role: "seller", authVersion: 0 },
    { _id: disabledId, username: "Disabled Customer", email: "disabled@example.test", role: "user", isActive: true, authVersion: 0 },
    { _id: deletedId, username: "Deleted Customer", email: "deleted@example.test", role: "user", authVersion: 0 },
  );
  const sellerBToken = tokenFor(sellerBId);
  const disabledToken = tokenFor(disabledId);
  const deletedToken = tokenFor(deletedId);

  const roleClaimTampering = jwt.sign(
    {
      sub: customerB.toHexString(),
      sid: jwt.decode(tokens.b).sid,
      role: "admin",
    },
    process.env.JWT_SECRETKEY,
    {
      algorithm: "HS256",
      expiresIn: "1h",
      issuer: "shopus-api",
      audience: "shopus-client",
    },
  );
  const forgedAdminAccess = await request("/api/admin/users", {
    token: roleClaimTampering,
  });
  assert.equal(forgedAdminAccess.status, 403);

  const normalUserAdminAccess = await request("/api/admin/users", {
    token: tokens.b,
  });
  assert.equal(normalUserAdminAccess.status, 403);
  const selfDisable = await request(`/api/admin/users/${adminId.toHexString()}/active`, {
    token: tokens.admin,
    method: "PATCH",
    body: { isActive: false },
  });
  assert.equal(selfDisable.status, 400);

  const foreignProductId = new ObjectId();
  data.Products.push({
    _id: foreignProductId,
    sellerId,
    name: "Seller A product",
    qty: 3,
    price: 20,
    isAvailable: true,
  });
  const foreignProductUpdate = await request("/api/products/updateproduct", {
    token: sellerBToken,
    method: "PUT",
    body: { _id: foreignProductId.toHexString(), name: "Unauthorized edit" },
  });
  assert.equal(foreignProductUpdate.status, 403);
  assert.equal(data.Products.find((product) => same(product._id, foreignProductId)).name, "Seller A product");

  const disabled = await request(`/api/admin/users/${disabledId.toHexString()}/active`, {
    token: tokens.admin,
    method: "PATCH",
    body: { isActive: false },
  });
  assert.equal(disabled.status, 200);
  const disabledSessionRequest = await request("/api/auth/profile", {
    token: disabledToken,
  });
  assert.equal(disabledSessionRequest.status, 401);
  const reenabled = await request(`/api/admin/users/${disabledId.toHexString()}/active`, {
    token: tokens.admin,
    method: "PATCH",
    body: { isActive: true },
  });
  assert.equal(reenabled.status, 200);
  const oldSessionAfterReenable = await request("/api/auth/profile", {
    token: disabledToken,
  });
  assert.equal(oldSessionAfterReenable.status, 401);

  data.users.splice(
    data.users.findIndex((user) => String(user._id) === deletedId.toHexString()),
    1,
  );
  const deletedAccountRequest = await request("/api/auth/profile", {
    token: deletedToken,
  });
  assert.equal(deletedAccountRequest.status, 401);
});
