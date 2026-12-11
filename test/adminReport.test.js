const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const {
  generateReport,
  reportToCsv,
  calculateDateRange,
  validateReportFilters,
} = require("../src/services/adminReport.service");

const matches = (document, query = {}) => {
  for (const [key, condition] of Object.entries(query)) {
    if (key === "$or") {
      if (!condition.some((entry) => matches(document, entry))) return false;
      continue;
    }
    const value = document[key];
    if (condition && typeof condition === "object" && "$in" in condition) {
      if (!condition.$in.some((item) => String(item) === String(value))) return false;
    } else if (condition && typeof condition === "object" &&
      ["$gte", "$lt"].some((operator) => operator in condition)) {
      if (value == null) continue;
      const date = new Date(value).getTime();
      if ("$gte" in condition && date < condition.$gte.getTime()) return false;
      if ("$lt" in condition && date >= condition.$lt.getTime()) return false;
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
};

const fakeDb = (collections) => ({
  collection(name) {
    const documents = collections[name] || [];
    return {
      find(query = {}) {
        return {
          toArray: async () => documents.filter((document) => matches(document, query)),
        };
      },
      countDocuments: async (query = {}) =>
        documents.filter((document) => matches(document, query)).length,
    };
  },
});

test("report uses actual paid order amounts and includes transaction/refund details", async () => {
  const productId = new ObjectId();
  const customerId = new ObjectId();
  const paidOrderId = new ObjectId();
  const createdAt = new Date("2024-06-10T12:00:00.000Z");
  const db = fakeDb({
    Orders: [
      {
        _id: paidOrderId,
        userId: customerId,
        createdAt,
        items: [{ productId, name: "Widget", quantity: 2, price: 25, total: 50 }],
        grandTotal: 60,
        paymentMethod: "Razorpay",
        paymentStatus: "Paid",
        paymentId: "pay_actual_123",
        razorpayOrderId: "order_actual_456",
        orderStatus: "Delivered",
        refundAmount: 10,
        refundStatus: "Processed",
      },
      {
        _id: new ObjectId(),
        userId: customerId,
        createdAt,
        items: [{ productId, name: "Widget", quantity: 1, price: 25, total: 25 }],
        grandTotal: 30,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        orderStatus: "Placed",
      },
    ],
    Products: [{
      _id: productId,
      name: "Widget",
      qty: 4,
      isAvailable: true,
      category: new ObjectId(),
      brand: new ObjectId(),
    }],
    users: [{ _id: customerId, username: "customer", email: "customer@example.com", role: "user", createdAt }],
    PaymentOrders: [{
      _id: new ObjectId(),
      userId: customerId,
      createdAt,
      amount: 12500,
      status: "Created",
      paymentId: "attempt_pending",
      razorpayOrderId: "attempt_order",
    }],
    SupportTickets: [],
  });

  const report = await generateReport({
    db,
    dateRange: { preset: "custom", startDate: "2024-06-01", endDate: "2024-06-30" },
    sections: ["orders", "payments", "revenue", "products"],
    now: new Date("2024-06-15T12:00:00.000Z"),
  });

  assert.equal(report.summary.totalOrders, 2);
  assert.equal(report.summary.successfulPayments, 0);
  assert.equal(report.summary.revenue, 50);
  assert.equal(report.payments.pending, 2);
  assert.equal(report.payments.refunded, 1);
  assert.equal(report.revenue.gross, 60);
  assert.equal(report.revenue.refundedAmount, 10);
  assert.equal(report.payments.transactions[0].razorpayPaymentId, "pay_actual_123");
  assert.equal(report.payments.unlinkedAttempts[0].transactionId, "attempt_pending");
  assert.equal(report.payments.refunds[0].status, "Processed");
  assert.equal(report.products.lowStock, 1);

  const csv = reportToCsv(report);
  assert.match(csv, /Widget \| 2 \| 25 \| 50/);
  assert.match(csv, /pay_actual_123/);
  assert.match(csv, /Processed/);
});

test("sales details use order item snapshots and exclude cancelled and failed sales", async () => {
  const productId = new ObjectId();
  const categoryId = new ObjectId();
  const brandId = new ObjectId();
  const sellerId = new ObjectId();
  const customerId = new ObjectId();
  const firstOrderId = new ObjectId();
  const secondOrderId = new ObjectId();
  const createdAt = new Date("2024-06-10T12:00:00.000Z");
  const db = fakeDb({
    Orders: [
      {
        _id: firstOrderId,
        userId: String(customerId),
        createdAt,
        items: [
          { productId, name: "Snapshot Widget", imgurl: "https://shop.test/widget.png", sellerId, category: categoryId, brand: brandId, quantity: 2, price: 10, total: 20 },
          { productId, name: "Snapshot Widget", quantity: 1, price: 12, total: 12 },
        ],
        grandTotal: 32,
        paymentMethod: "Razorpay",
        paymentStatus: "Paid",
        orderStatus: "Delivered",
      },
      {
        _id: secondOrderId,
        userId: String(customerId),
        createdAt,
        items: [{ productId, name: "Snapshot Widget", quantity: 1, price: 11, total: 11 }],
        grandTotal: 11,
        paymentMethod: "COD",
        paymentStatus: "Paid",
        orderStatus: "Completed",
      },
      {
        _id: new ObjectId(),
        userId: String(customerId),
        createdAt,
        items: [{ productId, name: "Snapshot Widget", quantity: 9, price: 10, total: 90 }],
        grandTotal: 90,
        paymentStatus: "Paid",
        orderStatus: "Cancelled",
      },
      {
        _id: new ObjectId(),
        userId: String(customerId),
        createdAt,
        items: [{ productId, name: "Snapshot Widget", quantity: 8, price: 10, total: 80 }],
        grandTotal: 80,
        paymentStatus: "Failed",
        orderStatus: "Placed",
      },
      {
        _id: new ObjectId(),
        userId: String(customerId),
        createdAt,
        items: [{ productId, name: "Snapshot Widget", quantity: 7, price: 10, total: 70 }],
        grandTotal: 70,
        paymentStatus: "Paid",
        orderStatus: "Failed",
      },
    ],
    Products: [{
      _id: productId,
      name: "Current Product Name",
      imgurl: "https://shop.test/current.png",
      category: categoryId,
      brand: brandId,
      sellerId,
      qty: 100,
    }],
    category: [{ _id: categoryId, name: "Accessories" }],
    brand: [{ _id: brandId, name: "Example Brand" }],
    users: [
      { _id: customerId, username: "Actual Customer", email: "actual@example.com", role: "user" },
      { _id: sellerId, username: "Actual Seller", role: "seller" },
    ],
    PaymentOrders: [],
    SupportTickets: [],
  });

  const report = await generateReport({
    db,
    dateRange: { preset: "custom", startDate: "2024-06-01", endDate: "2024-06-30" },
    sections: ["orders", "products", "customers", "payments"],
    now: new Date("2024-06-15T12:00:00.000Z"),
  });

  assert.equal(report.products.productSales.length, 1);
  assert.equal(report.products.productSales[0].quantity, 4);
  assert.equal(report.products.productSales[0].revenue, 43);
  assert.equal(report.products.productSales[0].orderCount, 2);
  assert.equal(report.products.productSales[0].image, "https://shop.test/widget.png");
  assert.equal(report.products.productSales[0].category, "Accessories");
  assert.equal(report.products.productSales[0].brand, "Example Brand");
  assert.equal(report.products.productSales[0].sellerName, "Actual Seller");
  assert.equal(report.summary.totalProductsSold, 4);
  assert.equal(report.summary.totalOrders, 5);
  assert.equal(report.summary.totalCustomers, 1);
  assert.equal(report.summary.totalSalesAmount, 43);
  assert.equal(report.summary.successfulPayments, 2);
  assert.equal(report.payments.failed, 1);
  assert.equal(report.payments.pending, 0);
  assert.equal(report.orders.productPurchases.length, 6);
  assert.deepEqual(
    [...new Set(report.orders.productPurchases.map(({ paymentStatus }) => paymentStatus))].sort(),
    ["Failed", "Paid"],
  );
  assert.equal(report.orders.productPurchases[0].customerName, "Actual Customer");
  assert.equal(report.orders.productPurchases[0].customerEmail, "actual@example.com");
  assert.equal(report.orders.productPurchases[0].unitAmount, 10);
  assert.equal(report.orders.productPurchases[0].paymentMethod, "Razorpay");
  assert.match(reportToCsv(report), /actual@example\.com/);
});

test("item filters match order-line snapshots and preserve only matching product sales", async () => {
  const categoryId = new ObjectId();
  const selectedProductId = new ObjectId();
  const otherProductId = new ObjectId();
  const customerId = new ObjectId();
  const db = fakeDb({
    Orders: [{
      _id: new ObjectId(),
      userId: customerId,
      createdAt: new Date("2024-06-10T12:00:00.000Z"),
      items: [
        { productId: selectedProductId, name: "Selected", quantity: 2, price: 10, category: categoryId },
        { productId: otherProductId, name: "Other", quantity: 3, price: 20 },
      ],
      grandTotal: 80,
      paymentStatus: "Paid",
      paymentMethod: "COD",
      orderStatus: "Delivered",
    }],
    Products: [
      { _id: selectedProductId, name: "Selected", qty: 10, category: categoryId, isAvailable: true },
      { _id: otherProductId, name: "Other", qty: 10, category: new ObjectId(), isAvailable: true },
    ],
    users: [{ _id: customerId, username: "customer", role: "user" }],
    PaymentOrders: [],
    SupportTickets: [],
  });

  const report = await generateReport({
    db,
    dateRange: { preset: "custom", startDate: "2024-06-01", endDate: "2024-06-30" },
    sections: ["orders", "products"],
    filters: { categoryId: String(categoryId) },
    now: new Date("2024-06-15T12:00:00.000Z"),
  });

  assert.equal(report.orders.total, 1);
  assert.deepEqual(report.products.productSales.map(({ name }) => name), ["Selected"]);
  assert.deepEqual(report.products.inventory.map(({ name }) => name), ["Selected"]);
  assert.deepEqual(report.orders.productPurchases.map(({ productId }) => productId), [String(selectedProductId)]);
});

test("date range and filter validation reject malformed input", () => {
  assert.throws(
    () => calculateDateRange({ preset: "custom", startDate: "2024-02-30", endDate: "2024-03-01" }),
    { statusCode: 400 },
  );
  assert.throws(
    () => validateReportFilters({ status: "Paid" }),
    { statusCode: 400 },
  );
});

test("CSV export neutralizes formula-like text without changing numeric values", () => {
  const formulaValues = [
    "=1+1",
    "+1+1",
    "-1+1",
    "@SUM(A1:A2)",
    "\t=1+1",
    "\r=1+1",
    "  =1+1",
  ];
  const csv = reportToCsv({
    sellers: {
      sales: [
        Object.fromEntries(formulaValues.map((value, index) => [`field${index}`, value])),
        { numericNegative: -20 },
      ],
    },
  });

  for (const value of formulaValues) {
    assert.ok(csv.includes(`"'${value}"`));
  }
  assert.ok(csv.includes('"-20"'));
});
