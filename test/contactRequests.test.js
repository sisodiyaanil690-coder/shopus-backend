const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const { ObjectId } = require("mongodb");

const records = [];
const matchesValue = (actual, expected) => {
  if (expected instanceof RegExp) return expected.test(actual || "");
  if (expected && typeof expected === "object" && !(expected instanceof Date)) {
    if (expected.$gte && actual < expected.$gte) return false;
    if (expected.$lt && actual >= expected.$lt) return false;
    return true;
  }
  return actual instanceof ObjectId || expected instanceof ObjectId
    ? String(actual) === String(expected)
    : actual === expected;
};
const matches = (document, query) =>
  Object.entries(query).every(([key, expected]) => {
    if (key === "$or") return expected.some((part) => matches(document, part));
    return matchesValue(document[key], expected);
  });

const contactsCollection = {
  createIndex: async () => "index",
  insertOne: async (document) => {
    const saved = { ...document, _id: new ObjectId() };
    records.push(saved);
    return { insertedId: saved._id };
  },
  findOne: async (query) => records.find((record) => matches(record, query)) || null,
  find(query) {
    let rows = records.filter((record) => matches(record, query));
    let offset = 0;
    let limit = rows.length;
    return {
      sort(sortFields) {
        rows = [...rows].sort((left, right) => {
          for (const [field, direction] of Object.entries(sortFields)) {
            const comparison =
              left[field] > right[field] ? 1 : left[field] < right[field] ? -1 : 0;
            if (comparison) return comparison * direction;
          }
          return 0;
        });
        return this;
      },
      skip(value) {
        offset = value;
        return this;
      },
      limit(value) {
        limit = value;
        return this;
      },
      toArray: async () => rows.slice(offset, offset + limit),
    };
  },
  countDocuments: async (query) => records.filter((record) => matches(record, query)).length,
  updateOne: async (query, update) => {
    const record = records.find((item) => matches(item, query));
    if (!record) return { matchedCount: 0 };
    Object.assign(record, update.$set);
    return { matchedCount: 1 };
  },
  deleteOne: async (query) => {
    const index = records.findIndex((record) => matches(record, query));
    if (index < 0) return { deletedCount: 0 };
    records.splice(index, 1);
    return { deletedCount: 1 };
  },
};

const configPath = require.resolve("../src/config/mongodb");
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: {
    MongodbData: async () => ({
      collection: (name) => {
        assert.equal(name, "ContactRequests");
        return contactsCollection;
      },
    }),
  },
};

const express = require("express");
const { CONTACT_REQUEST_STATUSES, validateContactRequest } =
  require("../src/models/ContactRequest.model");
const {
  CreateContactRequest,
  DeleteContactRequest,
  GetContactRequest,
  GetContactRequests,
  UpdateContactRequestStatus,
} = require("../src/controllers/contact.controllers");
const publicContactRoutes = require("../src/routes/contact.routes");
const adminContactRoutes = require("../src/routes/adminContacts.routes");

const sampleRequest = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: "6354218997",
  subject: "Order question",
  message: "Please help me with my order.",
};
const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

let server;
let origin;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/contact", publicContactRoutes);
  app.use("/api/admin/contacts", adminContactRoutes);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
beforeEach(() => records.splice(0, records.length));

test("validates required fields, Indian mobile format, and whitespace-only messages", () => {
  const invalid = validateContactRequest({
    ...sampleRequest,
    email: "not-an-email",
    phone: "12345",
    message: "   ",
  });
  assert.equal(invalid.isValid, false);
  assert.ok(invalid.errors.email);
  assert.ok(invalid.errors.phone);
  assert.ok(invalid.errors.message);

  const valid = validateContactRequest({
    ...sampleRequest,
    phone: "+91 6354218997",
    name: "  Ada Lovelace  ",
  });
  assert.equal(valid.isValid, true);
  assert.equal(valid.data.name, "Ada Lovelace");
});

test("public contact endpoint persists the request and returns no customer details", async () => {
  const response = await fetch(`${origin}/api/contact`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(sampleRequest),
  });
  const result = await response.json();

  assert.equal(response.status, 201);
  assert.equal(result.success, true);
  assert.ok(result.requestId);
  assert.equal(result.contact, undefined);
  assert.equal(records.length, 1);
  assert.equal(records[0].name, sampleRequest.name);
  assert.equal(records[0].status, "New");
  assert.ok(records[0].createdAt instanceof Date);
  assert.ok(records[0].updatedAt instanceof Date);
});

test("public contact endpoint rejects invalid values without writing", async () => {
  const response = await fetch(`${origin}/api/contact`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...sampleRequest, phone: "123", message: " " }),
  });
  const result = await response.json();

  assert.equal(response.status, 400);
  assert.equal(result.success, false);
  assert.ok(result.errors.phone);
  assert.ok(result.errors.message);
  assert.equal(records.length, 0);
});

test("admin contact endpoints reject requests without an authenticated admin", async () => {
  const response = await fetch(`${origin}/api/admin/contacts`);
  assert.equal(response.status, 401);
});

test("admin list searches all contact fields, paginates, and filters status and date", async () => {
  records.push(
    {
      ...sampleRequest,
      _id: new ObjectId(),
      name: "Ada Lovelace",
      subject: "Question about returns",
      status: "In Progress",
      createdAt: new Date("2026-03-05T10:00:00.000Z"),
    },
    {
      ...sampleRequest,
      _id: new ObjectId(),
      name: "Grace Hopper",
      email: "grace@example.com",
      phone: "9876543210",
      subject: "Delivery update",
      status: "New",
      createdAt: new Date("2026-03-06T10:00:00.000Z"),
    },
  );
  const response = makeResponse();
  await GetContactRequests(
    {
      query: {
        q: "ada.*",
        status: "In Progress",
        startDate: "2026-03-05",
        endDate: "2026-03-05",
        page: "1",
        limit: "1",
      },
    },
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.contacts.length, 0);

  await GetContactRequests(
    {
      query: {
        q: "ada",
        status: "In Progress",
        startDate: "2026-03-05",
        endDate: "2026-03-05",
        page: "1",
        limit: "1",
      },
    },
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.contacts.length, 1);
  assert.equal(response.body.pagination.total, 1);
});

test("admin status updates accept only supported values and persist", async () => {
  const id = new ObjectId();
  records.push({
    ...sampleRequest,
    _id: id,
    status: "New",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const invalidResponse = makeResponse();
  await UpdateContactRequestStatus(
    { params: { id: String(id) }, body: { status: "ignored" } },
    invalidResponse,
  );
  assert.equal(invalidResponse.statusCode, 400);

  const response = makeResponse();
  await UpdateContactRequestStatus(
    { params: { id: String(id) }, body: { status: "Resolved" } },
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.contact.status, "Resolved");
  assert.ok(CONTACT_REQUEST_STATUSES.includes(response.body.contact.status));
});

test("admin details validate IDs, return saved data, and delete requests", async () => {
  const id = new ObjectId();
  records.push({
    ...sampleRequest,
    _id: id,
    status: "New",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const invalidResponse = makeResponse();
  await GetContactRequest({ params: { id: "invalid" } }, invalidResponse);
  assert.equal(invalidResponse.statusCode, 400);

  const detailResponse = makeResponse();
  await GetContactRequest({ params: { id: String(id) } }, detailResponse);
  assert.equal(detailResponse.statusCode, 200);
  assert.equal(detailResponse.body.contact.email, sampleRequest.email);

  const deleteResponse = makeResponse();
  await DeleteContactRequest({ params: { id: String(id) } }, deleteResponse);
  assert.equal(deleteResponse.statusCode, 200);
  assert.equal(records.length, 0);
});
