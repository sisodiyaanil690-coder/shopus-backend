const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const mongodbConfig = require("../src/config/mongodb");
const gmailDelivery = require("../src/services/gmailDelivery.service");
const reportService = require("../src/services/adminReport.service");

let db;
let submittedMessages;
const defaultReport = {
  period: { startDate: "2026-02-01", endDate: "2026-02-28" },
  timezone: "Asia/Kolkata",
  generatedAt: new Date("2026-03-05T05:00:00.000Z"),
  summary: {
    totalProductsSold: 0,
    totalOrders: 0,
    totalCustomers: 0,
    totalSalesAmount: 0,
  },
};
let generatedReport = defaultReport;
mongodbConfig.MongodbData = async () => db;
gmailDelivery.sendGmailMessage = async (message) => {
  submittedMessages.push(message);
  return {
    providerMessageId: "gmail-message-id",
    submittedAt: new Date("2026-02-01T10:00:00.000Z"),
    deliveryStatus: "unknown",
  };
};
reportService.generateReport = async () => generatedReport;
reportService.reportToCsv = () => "report\n";
const {
  saveReportSchedule,
  sendOrderHistoryEmail,
  runDueMonthlyReports,
  sendReportNow,
} = require("../src/controllers/adminEmail.controllers");

const makeDatabase = ({ admin, customer, order, schedule, recipient }) => {
  const documents = {
    EmailHistory: [],
    EmailReportSchedules: schedule ? [schedule] : [],
    MonthlyReportExecutions: [],
    EmailRecipients: recipient ? [recipient] : [],
  };
  if (order) documents.Orders = [order];
  if (admin || customer) documents.users = [admin, customer].filter(Boolean);

  const findUser = async (filter) => {
    const users = documents.users || [];
    if (filter.role) {
      return users.find((user) =>
        String(user._id) === String(filter._id) && user.role === filter.role,
      ) || null;
    }
    const ids = filter._id?.$in || [filter._id];
    return users.find((user) =>
      ids.some((id) => String(id) === String(user._id)),
    ) || null;
  };

  return {
    documents,
    collection(name) {
      const rows = documents[name] || (documents[name] = []);
      if (name === "users") return { findOne: findUser };
      return {
        findOne: async (filter) => rows.find((row) =>
          filter._id === "monthly"
            ? row._id === "monthly"
            : String(row._id) === String(filter._id),
        ) || null,
        insertOne: async (document) => {
          rows.push(document);
          return { acknowledged: true, insertedId: document._id };
        },
        updateOne: async (filter, update, options = {}) => {
          let row = rows.find((item) =>
            filter._id === "monthly"
              ? item._id === "monthly"
              : String(item._id) === String(filter._id),
          );
          if (!row && options.upsert) {
            row = { _id: filter._id, ...update.$setOnInsert };
            rows.push(row);
          }
          if (!row) return { modifiedCount: 0 };
          Object.assign(row, update.$set || {});
          return { modifiedCount: 1 };
        },
        find: () => ({
          sort() { return this; },
          limit() { return this; },
          toArray: async () => rows,
        }),
      };
    },
  };
};

const response = () => ({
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

test.beforeEach(() => {
  submittedMessages = [];
  generatedReport = defaultReport;
});

test("monthly schedule always includes the authenticated admin with no extra recipients", async () => {
  const adminId = new ObjectId();
  db = makeDatabase({
    admin: { _id: adminId, role: "admin", email: "signed-in-admin@example.com" },
  });
  const res = response();

  await saveReportSchedule(
    {
      user: { _id: adminId, role: "admin" },
      body: {
        recipientIds: [],
        sections: ["orders"],
        dayOfMonth: 1,
        time: "09:00",
      },
    },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    db.documents.EmailReportSchedules[0].recipients,
    ["signed-in-admin@example.com"],
  );
  assert.deepEqual(db.documents.EmailReportSchedules[0].recipientIds, []);
});

test("individual order email uses verified admin email and actual order/customer records", async () => {
  const adminId = new ObjectId();
  const customerId = new ObjectId();
  const orderId = new ObjectId();
  db = makeDatabase({
    admin: { _id: adminId, role: "admin", email: "signed-in-admin@example.com" },
    customer: { _id: customerId, role: "user", username: "A Customer", email: "buyer@example.com" },
    order: {
      _id: orderId,
      userId: customerId,
      createdAt: new Date("2026-01-15T12:00:00.000Z"),
      address: { name: "A Customer" },
      items: [{
        name: "<script>product</script>",
        quantity: 2,
        price: 125,
        total: 250,
      }],
      subtotal: 250,
      shippingCharge: 40,
      grandTotal: 290,
      paymentMethod: "COD",
      paymentStatus: "Pending",
      orderStatus: "Placed",
    },
  });
  const res = response();

  await sendOrderHistoryEmail(
    {
      user: { _id: adminId, role: "admin" },
      params: { orderId: String(orderId) },
      body: { recipient: "attacker@example.com" },
    },
    res,
  );

  assert.equal(res.statusCode, 202);
  assert.deepEqual(submittedMessages[0].recipients, ["signed-in-admin@example.com"]);
  assert.equal(submittedMessages[0].adminId, String(adminId));
  assert.match(submittedMessages[0].text, /buyer@example\.com/);
  assert.match(submittedMessages[0].text, /<script>product<\/script> × 2/);
  assert.match(submittedMessages[0].html, /&lt;script&gt;product&lt;\/script&gt;/);
  assert.match(submittedMessages[0].html, /<th[^>]*border:1px solid #cbd5e1/);
  assert.match(submittedMessages[0].html, /<td[^>]*border:1px solid #cbd5e1/);
  assert.equal(db.documents.EmailHistory[0].type, "order_history");
});

test("scheduled monthly report includes the schedule owner admin email", async () => {
  const adminId = new ObjectId();
  db = makeDatabase({
    admin: { _id: adminId, role: "admin", email: "signed-in-admin@example.com" },
    schedule: {
      _id: "monthly",
      enabled: true,
      dayOfMonth: 1,
      time: "09:00",
      updatedBy: String(adminId),
      recipients: ["reports@example.com"],
      sections: ["orders"],
    },
  });

  const result = await runDueMonthlyReports(new Date("2026-03-05T05:00:00.000Z"));

  assert.equal(result.executed, true);
  assert.deepEqual(submittedMessages[0].recipients, [
    "reports@example.com",
    "signed-in-admin@example.com",
  ]);
  assert.equal(db.documents.MonthlyReportExecutions[0].status, "submitted");
});

test("sales report email renders records as a styled HTML table", async () => {
  const adminId = new ObjectId();
  const recipientId = new ObjectId();
  db = makeDatabase({
    admin: { _id: adminId, role: "admin", email: "signed-in-admin@example.com" },
    recipient: {
      _id: recipientId,
      adminId: String(adminId),
      email: "reports@example.com",
    },
  });
  generatedReport = {
    period: { startDate: "2026-11-01", endDate: "2026-11-30" },
    timezone: "Asia/Kolkata",
    generatedAt: new Date("2026-12-01T05:00:00.000Z"),
    summary: {
      totalProductsSold: 2,
      totalOrders: 1,
      totalCustomers: 1,
      totalSalesAmount: 250,
    },
    orders: {
      total: 1,
      records: [{
        orderId: "order-actual",
        date: new Date("2026-11-15T10:00:00.000Z"),
        customer: "Actual Customer",
        customerEmail: "buyer@example.com",
        products: [{ name: "Canvas shoes", quantity: 2, amount: 250 }],
        status: "Delivered",
        paymentStatus: "Paid",
        paymentMethod: "COD",
        amount: 250,
      }],
      productPurchases: [],
    },
  };
  const res = response();

  await sendReportNow(
    {
      user: { _id: adminId, role: "admin" },
      body: {
        dateRange: { preset: "last_month" },
        sections: ["orders"],
        filters: {},
        recipientIds: [String(recipientId)],
      },
    },
    res,
  );

  assert.equal(res.statusCode, 202);
  assert.match(submittedMessages[0].html, /<table[^>]*border-collapse:collapse/);
  assert.match(submittedMessages[0].html, /<th[^>]*border:1px solid #cbd5e1/);
  assert.match(submittedMessages[0].html, /<td[^>]*border:1px solid #cbd5e1/);
  assert.match(submittedMessages[0].html, /Canvas shoes × 2/);
});
