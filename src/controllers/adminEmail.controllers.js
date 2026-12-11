const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const { sendGmailMessage } = require("../services/gmailDelivery.service");
const {
  TIME_ZONE,
  REPORT_SECTIONS,
  calculateDateRange,
  normalizeSections,
  validateReportFilters,
  generateReport,
  getReportFilterOptions,
  reportToCsv,
} = require("../services/adminReport.service");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_SCHEDULE = {
  enabled: false,
  dayOfMonth: 1,
  time: "09:00",
  timezone: TIME_ZONE,
  recipients: [],
  sections: ["all"],
};

const toAdminId = (req) => {
  const value = req.user?._id || req.user?.id;
  return value && ObjectId.isValid(String(value)) ? String(value) : null;
};

const safeError = (error, fallback = "The request could not be completed.") => {
  if (error?.statusCode && error.statusCode < 500) return error.message;
  return fallback;
};

const respondError = (res, error, fallback) => {
  const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
  if (status >= 500) {
    console.error("Admin email operation failed:", {
      code: error?.providerCode || error?.code || null,
      outcome: error?.outcome || null,
    });
  }
  return res.status(status).json({
    success: false,
    message: safeError(error, fallback),
    ...(error?.emailHistoryId ? { emailHistoryId: error.emailHistoryId } : {}),
  });
};

const validateEmail = (value) => {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
};

const validateEmailList = (values, { allowSingle = false } = {}) => {
  if (!Array.isArray(values) || values.length === 0 || values.length > 20) {
    const error = new Error("Select between 1 and 20 email recipients.");
    error.statusCode = 400;
    throw error;
  }
  const emails = values.map(validateEmail);
  if (emails.some((email) => !email)) {
    const error = new Error("One or more recipient email addresses are invalid.");
    error.statusCode = 400;
    throw error;
  }
  const unique = [...new Set(emails.map((email) => email.toLowerCase()))];
  if (!allowSingle && unique.length !== emails.length) {
    const error = new Error("Remove duplicate email recipients.");
    error.statusCode = 400;
    throw error;
  }
  return unique;
};

const validateText = (value, { label, required = false, max = 5000 } = {}) => {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") {
    const error = new Error(`${label} must be text.`);
    error.statusCode = 400;
    throw error;
  }
  const text = value.trim();
  if ((required && !text) || text.length > max) {
    const error = new Error(`${label} is required and must be no more than ${max} characters.`);
    error.statusCode = 400;
    throw error;
  }
  return text;
};

const validateRecipientIds = (input) => {
  if (!Array.isArray(input) || input.length === 0 || input.length > 20) {
    const error = new Error("Select between 1 and 20 saved recipients.");
    error.statusCode = 400;
    throw error;
  }
  const ids = input.map((value) => {
    if (!ObjectId.isValid(String(value))) return null;
    return new ObjectId(String(value));
  });
  if (ids.some((id) => !id)) {
    const error = new Error("One or more saved recipient IDs are invalid.");
    error.statusCode = 400;
    throw error;
  }
  return [...new Map(ids.map((id) => [String(id), id])).values()];
};

const savedRecipients = async (db, adminId, recipientIds) => {
  const ids = validateRecipientIds(recipientIds);
  const entries = await db.collection("EmailRecipients")
    .find({ _id: { $in: ids }, adminId })
    .toArray();
  if (entries.length !== ids.length) {
    const error = new Error("One or more selected recipients no longer exist.");
    error.statusCode = 400;
    throw error;
  }
  return entries.map((entry) => entry.email);
};

const getAuthenticatedAdminEmail = async (db, adminId) => {
  const admin = await db.collection("users").findOne(
    { _id: new ObjectId(String(adminId)), role: "admin" },
    { projection: { email: 1 } },
  );
  const email = validateEmail(admin?.email);
  if (!email) {
    const error = new Error(
      "The signed-in administrator does not have a valid email address.",
    );
    error.statusCode = 412;
    throw error;
  }
  return email;
};

const includeAdminRecipient = (recipients, adminEmail) => {
  if (!Array.isArray(recipients)) {
    const error = new Error("The report recipient list is invalid.");
    error.statusCode = 409;
    throw error;
  }
  return validateEmailList([...recipients, adminEmail], { allowSingle: true });
};

const cleanAttachmentPayload = (attachments = []) => {
  if (!Array.isArray(attachments) || attachments.length > 1) {
    const error = new Error("Only one CSV report attachment is supported.");
    error.statusCode = 400;
    throw error;
  }
  const totalBytes = attachments.reduce((total, attachment) => {
    if (
      !attachment ||
      typeof attachment.filename !== "string" ||
      !/^[\w.-]{1,120}$/.test(attachment.filename) ||
      attachment.contentType !== "text/csv" ||
      typeof attachment.content !== "string"
    ) {
      const error = new Error("The report attachment is invalid.");
      error.statusCode = 400;
      throw error;
    }
    return total + Buffer.byteLength(attachment.content, "utf8");
  }, 0);
  if (totalBytes > 5 * 1024 * 1024) {
    const error = new Error("The CSV report exceeds the 5 MB email attachment limit.");
    error.statusCode = 413;
    throw error;
  }
  return attachments.map((attachment) => ({
    filename: attachment.filename,
    contentType: attachment.contentType,
    content: attachment.content,
  }));
};

const historySummary = (record) => ({
  _id: record._id,
  recipients: record.recipients || [],
  subject: record.subject,
  type: record.type,
  reportPeriod: record.reportPeriod || null,
  sections: record.sections || [],
  status: record.status,
  deliveryStatus: record.deliveryStatus || "unknown",
  providerMessageId: record.providerMessageId || null,
  errorMessage: record.errorMessage || null,
  createdAt: record.createdAt,
  submittedAt: record.submittedAt || null,
  attempts: (record.attempts || []).length,
});

const prepareMailPayload = ({ recipients, subject, text, html, attachments = [] }) => {
  const normalizedRecipients = validateEmailList(recipients, { allowSingle: true });
  const safeSubject = validateText(subject, { label: "Subject", required: true, max: 180 })
    .replace(/[\r\n]/g, " ");
  const safeText = validateText(text, { label: "Message", required: true, max: 10000 });
  const safeHtml = typeof html === "string" && html.length <= 200000
    ? html
    : safeText.replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char]).replace(/\n/g, "<br>");
  return {
    recipients: normalizedRecipients,
    subject: safeSubject,
    text: safeText,
    html: safeHtml,
    attachments: cleanAttachmentPayload(attachments),
  };
};

const sendAndRecord = async ({
  db,
  adminId,
  type,
  payload,
  reportPeriod = null,
  sections = [],
  filters = {},
}) => {
  const now = new Date();
  const storedPayload = {
    ...payload,
    attachments: payload.attachments.map((attachment) => ({
      ...attachment,
      contentBase64: Buffer.from(attachment.content, "utf8").toString("base64"),
      content: undefined,
    })),
  };
  const record = {
    _id: new ObjectId(),
    adminId,
    recipients: payload.recipients,
    subject: payload.subject,
    type,
    reportPeriod,
    sections,
    filters,
    status: "sending",
    deliveryStatus: "unknown",
    createdAt: now,
    submittedAt: null,
    providerMessageId: null,
    errorMessage: null,
    attempts: [{ attemptedAt: now, status: "sending" }],
    retryPayload: storedPayload,
  };
  const history = db.collection("EmailHistory");
  await history.insertOne(record);

  try {
    const result = await sendGmailMessage({
      db,
      adminId,
      ...payload,
    });
    const attempt = {
      attemptedAt: now,
      finishedAt: result.submittedAt,
      status: "submitted",
      providerMessageId: result.providerMessageId,
    };
    await history.updateOne(
      { _id: record._id, adminId },
      {
        $set: {
          status: "submitted",
          submittedAt: result.submittedAt,
          providerMessageId: result.providerMessageId,
          deliveryStatus: result.deliveryStatus,
          errorMessage: null,
          attempts: [attempt],
        },
      },
    );
    return historySummary({ ...record, ...attempt, ...{
      status: "submitted",
      submittedAt: result.submittedAt,
      providerMessageId: result.providerMessageId,
      deliveryStatus: result.deliveryStatus,
      attempts: [attempt],
    } });
  } catch (error) {
    const status = error.outcome === "unknown" ? "unknown" : "failed";
    await history.updateOne(
      { _id: record._id, adminId },
      {
        $set: {
          status,
          errorMessage: error.message,
          providerCode: error.providerCode || null,
          attempts: [{
            attemptedAt: now,
            finishedAt: new Date(),
            status,
            errorMessage: error.message,
          }],
        },
      },
    );
    error.emailHistoryId = String(record._id);
    throw error;
  }
};

const htmlEscape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
})[character]);

const money = (value) =>
  `₹${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const reportTableStyles = {
  table: "border-collapse:collapse;width:100%;margin:16px 0;font-size:13px",
  th: "background-color:#edf2f7;border:1px solid #cbd5e1;padding:8px;text-align:left;vertical-align:top",
  td: "border:1px solid #cbd5e1;padding:8px;text-align:left;vertical-align:top",
};

const formatReportTables = (html) =>
  html.replace(/<(table|th|td)(\s[^>]*)?>/gi, (tag, elementName) => {
    const attributes = tag
      .slice(elementName.length + 1, -1)
      .replace(/\sstyle=(["']).*?\1/i, "");
    return `<${elementName}${attributes} style="${reportTableStyles[elementName.toLowerCase()]}">`;
  });

const reportHtml = (report) => {
  const sections = [];
  if (report.orders) {
    const purchases = report.orders.productPurchases || [];
    sections.push(`<h2>Orders (${report.orders.total})</h2><table><tr><th>Order</th><th>Date</th><th>Customer</th><th>Email</th><th>Products and quantities</th><th>Status</th><th>Payment</th><th>Amount</th></tr>${report.orders.records.slice(0, 100).map((order) => `<tr><td>${htmlEscape(order.orderId)}</td><td>${htmlEscape(order.date?.toISOString?.() || "")}</td><td>${htmlEscape(order.customer || "")}</td><td>${htmlEscape(order.customerEmail || "")}</td><td>${order.products.map((item) => `${htmlEscape(item.name || "")} × ${item.quantity} (${money(item.amount)})`).join("<br>")}</td><td>${htmlEscape(order.status)}</td><td>${htmlEscape(order.paymentStatus)} / ${htmlEscape(order.paymentMethod)}</td><td>${money(order.amount)}</td></tr>`).join("")}</table><h3>Customer purchase details</h3><table><tr><th>Customer</th><th>Email</th><th>Order</th><th>Product</th><th>Quantity</th><th>Unit price</th><th>Item amount</th><th>Order date</th><th>Payment method</th><th>Payment status</th><th>Order status</th></tr>${purchases.slice(0, 100).map((item) => `<tr><td>${htmlEscape(item.customerName || "")}</td><td>${htmlEscape(item.customerEmail || "")}</td><td>${htmlEscape(item.orderId)}</td><td>${htmlEscape(item.productName || "")}</td><td>${item.quantity}</td><td>${item.unitAmount === null ? "—" : money(item.unitAmount)}</td><td>${item.amount === null ? "—" : money(item.amount)}</td><td>${htmlEscape(item.orderDate?.toISOString?.() || "")}</td><td>${htmlEscape(item.paymentMethod || "")}</td><td>${htmlEscape(item.paymentStatus)}</td><td>${htmlEscape(item.orderStatus)}</td></tr>`).join("")}</table>${purchases.length > 100 ? "<p>The attached CSV contains all customer purchase records.</p>" : ""}`);
  }
  if (report.payments) {
    sections.push(`<h2>Payments</h2><p>Successful: ${report.payments.successful}; Pending: ${report.payments.pending}; Refunded: ${report.payments.refunded}; Failed: ${report.payments.failed}</p><table><tr><th>Method</th><th>Orders</th><th>Successful</th><th>Amount</th></tr>${report.payments.byMethod.map((item) => `<tr><td>${htmlEscape(item.method)}</td><td>${item.orders}</td><td>${item.successfulPayments}</td><td>${money(item.successfulAmount)}</td></tr>`).join("")}</table><h3>Payment transactions</h3><table><tr><th>Order</th><th>Transaction</th><th>Razorpay order</th><th>Method</th><th>Status</th><th>Refund status</th><th>Amount</th></tr>${report.payments.transactions.map((item) => `<tr><td>${htmlEscape(item.orderId)}</td><td>${htmlEscape(item.razorpayPaymentId || item.transactionId || "")}</td><td>${htmlEscape(item.razorpayOrderId || "")}</td><td>${htmlEscape(item.method)}</td><td>${htmlEscape(item.status)}</td><td>${htmlEscape(item.refundStatus || "")}</td><td>${money(item.amount)}</td></tr>`).join("")}</table><h3>Unlinked payment attempts</h3><table><tr><th>Transaction</th><th>Razorpay order</th><th>Status</th><th>Amount</th></tr>${report.payments.unlinkedAttempts.map((item) => `<tr><td>${htmlEscape(item.paymentId || item.transactionId || "")}</td><td>${htmlEscape(item.razorpayOrderId || "")}</td><td>${htmlEscape(item.status)}</td><td>${money(item.amount)}</td></tr>`).join("")}</table><h3>Refunds</h3><table><tr><th>Order</th><th>Status</th><th>Amount</th></tr>${report.payments.refunds.map((item) => `<tr><td>${htmlEscape(item.orderId)}</td><td>${htmlEscape(item.status)}</td><td>${money(item.amount)}</td></tr>`).join("")}</table>`);
  }
  if (report.revenue) {
    sections.push(`<h2>Revenue</h2><p>Net revenue: ${money(report.revenue.total)}; delivered: ${money(report.revenue.delivered)}; COD: ${money(report.revenue.cod)}; online: ${money(report.revenue.online)}; refunds: ${money(report.revenue.refundedAmount)}.</p>`);
  }
  if (report.products) {
    sections.push(`<h2>Products</h2><p>Total products: ${report.products.total}; available: ${report.products.available}; low stock: ${report.products.lowStock}; out of stock: ${report.products.outOfStock}.</p><table><tr><th>Product</th><th>Stock</th><th>Availability</th></tr>${report.products.inventory.slice(0, 100).map((item) => `<tr><td>${htmlEscape(item.name)}</td><td>${item.quantity}</td><td>${htmlEscape(item.availability)}</td></tr>`).join("")}</table><h3>Product-wise sales</h3><table><tr><th>Product</th><th>Image</th><th>Product ID</th><th>Units sold</th><th>Sales amount</th><th>Orders</th><th>Category</th><th>Brand</th><th>Seller</th></tr>${report.products.productSales.slice(0, 100).map((item) => `<tr><td>${htmlEscape(item.name || "")}</td><td>${item.image ? `<img src="${htmlEscape(item.image)}" alt="" width="40">` : ""}</td><td>${htmlEscape(item.productId || "")}</td><td>${item.quantity}</td><td>${money(item.revenue)}</td><td>${item.orderCount}</td><td>${htmlEscape(item.category || "")}</td><td>${htmlEscape(item.brand || "")}</td><td>${htmlEscape(item.sellerName || "")}</td></tr>`).join("")}</table>${report.products.productSales.length > 100 ? "<p>The attached CSV contains all product sales records.</p>" : ""}`);
  }
  if (report.customers) {
    const purchases = report.orders?.productPurchases || report.customers.purchaseDetails || [];
    sections.push(`<h2>Customers</h2><p>Total: ${report.customers.total}; new: ${report.customers.new}; repeat: ${report.customers.repeat}; placed orders: ${report.customers.placedOrders}.</p>${!report.orders ? `<h3>Customer purchase details</h3><table><tr><th>Customer</th><th>Email</th><th>Order</th><th>Product</th><th>Quantity</th><th>Unit price</th><th>Item amount</th><th>Order date</th><th>Payment method</th><th>Payment status</th><th>Order status</th></tr>${purchases.slice(0, 100).map((item) => `<tr><td>${htmlEscape(item.customerName || "")}</td><td>${htmlEscape(item.customerEmail || "")}</td><td>${htmlEscape(item.orderId)}</td><td>${htmlEscape(item.productName || "")}</td><td>${item.quantity}</td><td>${item.unitAmount === null ? "—" : money(item.unitAmount)}</td><td>${item.amount === null ? "—" : money(item.amount)}</td><td>${htmlEscape(item.orderDate?.toISOString?.() || "")}</td><td>${htmlEscape(item.paymentMethod || "")}</td><td>${htmlEscape(item.paymentStatus)}</td><td>${htmlEscape(item.orderStatus)}</td></tr>`).join("")}</table>${purchases.length > 100 ? "<p>The attached CSV contains all customer purchase records.</p>" : ""}` : ""}`);
  }
  if (report.sellers) {
    sections.push(`<h2>Sellers</h2><p>Total sellers: ${report.sellers.total}.</p><table><tr><th>Seller</th><th>Units sold</th><th>Revenue</th></tr>${report.sellers.sales.slice(0, 50).map((item) => `<tr><td>${htmlEscape(item.name)}</td><td>${item.quantity}</td><td>${money(item.revenue)}</td></tr>`).join("")}</table>`);
  }
  if (report.supportTickets) {
    sections.push(`<h2>Support Tickets (${report.supportTickets.total})</h2><table><tr><th>Ticket</th><th>Subject</th><th>Status</th><th>Priority</th></tr>${report.supportTickets.records.slice(0, 100).map((item) => `<tr><td>${htmlEscape(item.ticketNumber)}</td><td>${htmlEscape(item.subject)}</td><td>${htmlEscape(item.status)}</td><td>${htmlEscape(item.priority)}</td></tr>`).join("")}</table>`);
  }
  return formatReportTables(`<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222"><h1>ShopUs Sales Report</h1><p>Reporting period: ${htmlEscape(report.period.startDate)} to ${htmlEscape(report.period.endDate)} (${htmlEscape(report.timezone)}).</p><p>Generated: ${htmlEscape(new Date(report.generatedAt).toISOString())}</p><p>Total products sold: ${report.summary.totalProductsSold}; total orders: ${report.summary.totalOrders}; customers with successful sales: ${report.summary.totalCustomers}; net sales amount: ${money(report.summary.totalSalesAmount)}.</p>${sections.join("")}<p>Generated from ShopUs business records. Email submission does not confirm final delivery.</p></body></html>`);
};

const reportText = (report) =>
  `ShopUs Business Report\n${report.period.startDate} through ${report.period.endDate} (${report.timezone})\n` +
  `Products sold: ${report.summary.totalProductsSold}\nOrders: ${report.summary.totalOrders}\n` +
  `Customers with successful sales: ${report.summary.totalCustomers}\n` +
  `Net sales amount: ${money(report.summary.totalSalesAmount)}\n`;

const getAdminEmailRecipients = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const recipients = await db.collection("EmailRecipients")
      .find({ adminId })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({
      success: true,
      recipients: recipients.map(({ _id, name, email, createdAt, updatedAt }) => ({
        _id, name, email, createdAt, updatedAt,
      })),
    });
  } catch (error) {
    return respondError(res, error, "Unable to load saved recipients.");
  }
};

const createEmailRecipient = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const email = validateEmail(req.body?.email);
    const name = validateText(req.body?.name, { label: "Recipient name", max: 100 });
    if (!email) {
      const error = new Error("Enter a valid recipient email address.");
      error.statusCode = 400;
      throw error;
    }
    const db = await MongodbData();
    const collection = db.collection("EmailRecipients");
    const duplicate = await collection.findOne({ adminId, emailLower: email.toLowerCase() });
    if (duplicate) {
      const error = new Error("This recipient is already saved.");
      error.statusCode = 409;
      throw error;
    }
    const recipient = {
      _id: new ObjectId(),
      adminId,
      email,
      emailLower: email.toLowerCase(),
      name,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await collection.insertOne(recipient);
    return res.status(201).json({
      success: true,
      recipient: { _id: recipient._id, email: recipient.email, name: recipient.name },
    });
  } catch (error) {
    return respondError(res, error, "Unable to save recipient.");
  }
};

const updateEmailRecipient = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  if (!ObjectId.isValid(String(req.params.recipientId))) {
    return res.status(400).json({ success: false, message: "Invalid recipient ID." });
  }
  try {
    const email = validateEmail(req.body?.email);
    const name = validateText(req.body?.name, { label: "Recipient name", max: 100 });
    if (!email) {
      const error = new Error("Enter a valid recipient email address.");
      error.statusCode = 400;
      throw error;
    }
    const db = await MongodbData();
    const collection = db.collection("EmailRecipients");
    const id = new ObjectId(req.params.recipientId);
    const duplicate = await collection.findOne({
      adminId,
      emailLower: email.toLowerCase(),
      _id: { $ne: id },
    });
    if (duplicate) {
      const error = new Error("This recipient is already saved.");
      error.statusCode = 409;
      throw error;
    }
    const result = await collection.updateOne(
      { _id: id, adminId },
      { $set: { email, emailLower: email.toLowerCase(), name, updatedAt: new Date() } },
    );
    if (!result.modifiedCount && !await collection.findOne({ _id: id, adminId })) {
      return res.status(404).json({ success: false, message: "Recipient not found." });
    }
    return res.json({ success: true, message: "Recipient updated." });
  } catch (error) {
    return respondError(res, error, "Unable to update recipient.");
  }
};

const deleteEmailRecipient = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  if (!ObjectId.isValid(String(req.params.recipientId))) {
    return res.status(400).json({ success: false, message: "Invalid recipient ID." });
  }
  try {
    const result = await (await MongodbData()).collection("EmailRecipients").deleteOne({
      _id: new ObjectId(req.params.recipientId),
      adminId,
    });
    if (!result.deletedCount) return res.status(404).json({ success: false, message: "Recipient not found." });
    return res.json({ success: true, message: "Recipient deleted." });
  } catch (error) {
    return respondError(res, error, "Unable to delete recipient.");
  }
};

const sendEmail = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const recipients = await savedRecipients(db, adminId, req.body?.recipientIds);
    const subject = validateText(req.body?.subject, { label: "Subject", required: true, max: 180 });
    const text = validateText(req.body?.message, { label: "Message", required: true, max: 10000 });
    const html = `<div style="font-family:Arial,sans-serif;white-space:pre-wrap">${htmlEscape(text)}</div>`;
    const email = await sendAndRecord({
      db,
      adminId,
      type: "manual",
      payload: prepareMailPayload({ recipients, subject, text, html }),
    });
    return res.status(202).json({
      success: true,
      message: "The Gmail provider accepted the email for submission. Final delivery is not confirmed by this provider response.",
      email,
    });
  } catch (error) {
    return respondError(res, error, "Unable to submit email.");
  }
};

const sendOrderHistoryEmail = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) {
    return res.status(401).json({
      success: false,
      message: "Admin authentication is required.",
    });
  }
  if (!ObjectId.isValid(String(req.params.orderId))) {
    return res.status(400).json({
      success: false,
      message: "Invalid order ID.",
    });
  }

  try {
    const db = await MongodbData();
    const adminEmail = await getAuthenticatedAdminEmail(db, adminId);
    const order = await db.collection("Orders").findOne({
      _id: new ObjectId(String(req.params.orderId)),
    });
    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found.",
      });
    }

    const customer = order.userId
      ? await db.collection("users").findOne(
          {
            _id: {
              $in: ObjectId.isValid(String(order.userId))
                ? [new ObjectId(String(order.userId)), String(order.userId)]
                : [order.userId],
            },
          },
          { projection: { username: 1, email: 1 } },
        )
      : null;
    const orderNumber = String(order._id).toUpperCase();
    const orderDate = order.createdAt || order.add_At;
    const formattedDate = orderDate
      ? new Date(orderDate).toLocaleString("en-IN", {
          timeZone: TIME_ZONE,
        })
      : "Date unavailable";
    const items = Array.isArray(order.items) ? order.items : [];
    const itemText = items.length
      ? items
          .map(
            (item) =>
              `- ${item.name || "Product"} × ${Number(item.quantity || 0)} · ${money(item.price)} each · ${money(item.total ?? Number(item.price || 0) * Number(item.quantity || 0))} total`,
          )
          .join("\n")
      : "- No product items recorded.";
    const historyText = (Array.isArray(order.history) ? order.history : [])
      .map(
        (item) =>
          `- ${item.from || "—"} → ${item.to || item.status || "—"}${item.note ? ` · ${item.note}` : ""}`,
      )
      .join("\n");
    const customerName =
      order.address?.name || customer?.username || "Unavailable";
    const customerEmail = customer?.email || "Unavailable";
    const orderStatus = order.orderStatus || "Placed";
    const paymentStatus = order.paymentStatus || "Pending";
    const paymentMethod = order.paymentMethod || "Not specified";
    const text = [
      "ShopUs order history",
      `Order ID: ${orderNumber}`,
      `Customer: ${customerName}`,
      `Customer email: ${customerEmail}`,
      `Order date: ${formattedDate}`,
      `Order status: ${orderStatus}`,
      `Payment: ${paymentMethod} · ${paymentStatus}`,
      "",
      "Items:",
      itemText,
      "",
      `Subtotal: ${money(order.subtotal)}`,
      `Shipping: ${money(order.shippingCharge)}`,
      `Grand total: ${money(order.grandTotal)}`,
      ...(historyText ? ["", "Status history:", historyText] : []),
    ].join("\n");
    const itemRows = items
      .map((item) => {
        const quantity = Number(item.quantity || 0);
        const unitPrice = money(item.price);
        const total = money(
          item.total ?? Number(item.price || 0) * quantity,
        );
        return `<tr><td style="${reportTableStyles.td}">${htmlEscape(item.name || "Product")}</td><td style="${reportTableStyles.td}">${quantity}</td><td style="${reportTableStyles.td}">${unitPrice}</td><td style="${reportTableStyles.td}">${total}</td></tr>`;
      })
      .join("");
    const html = `
      <div style="font-family:Arial,sans-serif;color:#222">
        <h1>ShopUs order history</h1>
        <p><strong>Order ID:</strong> ${htmlEscape(orderNumber)}</p>
        <p><strong>Customer:</strong> ${htmlEscape(customerName)} · ${htmlEscape(customerEmail)}</p>
        <p><strong>Order date:</strong> ${htmlEscape(formattedDate)}</p>
        <p><strong>Order status:</strong> ${htmlEscape(orderStatus)} · <strong>Payment:</strong> ${htmlEscape(paymentMethod)} / ${htmlEscape(paymentStatus)}</p>
        <table style="${reportTableStyles.table}">
          <thead><tr><th style="${reportTableStyles.th}">Product</th><th style="${reportTableStyles.th}">Quantity</th><th style="${reportTableStyles.th}">Unit price</th><th style="${reportTableStyles.th}">Total</th></tr></thead>
          <tbody>${itemRows || `<tr><td colspan="4" style="${reportTableStyles.td}">No product items recorded.</td></tr>`}</tbody>
        </table>
        <p>Subtotal: ${money(order.subtotal)}<br>Shipping: ${money(order.shippingCharge)}<br><strong>Grand total: ${money(order.grandTotal)}</strong></p>
        ${historyText ? `<h2>Status history</h2><pre>${htmlEscape(historyText)}</pre>` : ""}
      </div>
    `;
    const email = await sendAndRecord({
      db,
      adminId,
      type: "order_history",
      payload: prepareMailPayload({
        recipients: [adminEmail],
        subject: `ShopUs order history: #${orderNumber.slice(-8)}`,
        text,
        html,
      }),
    });
    return res.status(202).json({
      success: true,
      message: `Order history email submitted to ${adminEmail}. Final delivery is not confirmed.`,
      email,
    });
  } catch (error) {
    return respondError(res, error, "Unable to submit order history email.");
  }
};

const sendTestEmail = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const recipient = validateEmail(req.body?.recipient);
    if (!recipient) {
      const error = new Error("Enter a valid test recipient email address.");
      error.statusCode = 400;
      throw error;
    }
    const db = await MongodbData();
    const email = await sendAndRecord({
      db,
      adminId,
      type: "test",
      payload: prepareMailPayload({
        recipients: [recipient],
        subject: "ShopUs email delivery test",
        text: "This is a test email initiated by a ShopUs administrator.",
        html: "<p>This is a test email initiated by a ShopUs administrator.</p>",
      }),
    });
    return res.status(202).json({
      success: true,
      message: "The Gmail provider accepted the test email. Final delivery is not confirmed.",
      email,
    });
  } catch (error) {
    return respondError(res, error, "Unable to submit test email.");
  }
};

const buildReportRequest = (body = {}) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Report request must be an object.");
    error.statusCode = 400;
    throw error;
  }
  return {
    dateRange: calculateDateRange(body.dateRange || {}),
    sections: normalizeSections(body.sections),
    filters: validateReportFilters(body.filters || {}),
  };
};

const previewReport = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const request = buildReportRequest(req.body);
    const report = await generateReport({ db: await MongodbData(), ...request });
    return res.json({ success: true, report });
  } catch (error) {
    return respondError(res, error, "Unable to preview report.");
  }
};

const downloadReportCsv = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const request = buildReportRequest(req.body);
    const report = await generateReport({ db: await MongodbData(), ...request });
    const csv = reportToCsv(report);
    const filename = `shopus-report-${report.period.startDate}-to-${report.period.endDate}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.status(200).send(csv);
  } catch (error) {
    return respondError(res, error, "Unable to export report.");
  }
};

const sendReportNow = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const request = buildReportRequest(req.body);
    const recipients = await savedRecipients(db, adminId, req.body?.recipientIds);
    const report = await generateReport({ db, ...request });
    const csv = reportToCsv(report);
    const filename = `shopus-report-${report.period.startDate}-to-${report.period.endDate}.csv`;
    const email = await sendAndRecord({
      db,
      adminId,
      type: "report",
      reportPeriod: report.period,
      sections: request.sections,
      filters: report.filters,
      payload: prepareMailPayload({
        recipients,
        subject: `ShopUs business report: ${report.period.startDate} to ${report.period.endDate}`,
        text: reportText(report),
        html: reportHtml(report),
        attachments: [{ filename, contentType: "text/csv", content: csv }],
      }),
    });
    return res.status(202).json({
      success: true,
      message: "The Gmail provider accepted the report email for submission. Final delivery is not confirmed.",
      email,
      summary: report.summary,
    });
  } catch (error) {
    return respondError(res, error, "Unable to submit report email.");
  }
};

const getEmailHistory = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  const page = Number.parseInt(req.query.page, 10) || 1;
  const limit = Number.parseInt(req.query.limit, 10) || 25;
  if (page < 1 || limit < 1 || limit > 100) {
    return res.status(400).json({ success: false, message: "Invalid pagination values." });
  }
  try {
    const collection = (await MongodbData()).collection("EmailHistory");
    const [records, total] = await Promise.all([
      collection.find({ adminId }).sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit).limit(limit).toArray(),
      collection.countDocuments({ adminId }),
    ]);
    return res.json({
      success: true,
      emails: records.map(historySummary),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return respondError(res, error, "Unable to load email history.");
  }
};

const retryEmail = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  if (!ObjectId.isValid(String(req.params.emailId))) {
    return res.status(400).json({ success: false, message: "Invalid email history ID." });
  }
  try {
    const db = await MongodbData();
    const collection = db.collection("EmailHistory");
    const id = new ObjectId(req.params.emailId);
    const record = await collection.findOne({ _id: id, adminId, status: "failed" });
    if (!record?.retryPayload) {
      return res.status(409).json({ success: false, message: "Only a confirmed failed email can be retried." });
    }
    const startedAt = new Date();
    const attempts = [
      ...(record.attempts || []),
      { attemptedAt: startedAt, status: "sending" },
    ];
    const claim = await collection.updateOne(
      { _id: id, adminId, status: "failed" },
      { $set: { status: "sending", errorMessage: null, attempts } },
    );
    if (!claim.modifiedCount) {
      return res.status(409).json({ success: false, message: "This email is already being retried." });
    }
    try {
      const retryPayload = record.retryPayload;
      const result = await sendGmailMessage({
        db,
        adminId,
        ...retryPayload,
        attachments: (retryPayload.attachments || []).map((attachment) => ({
          ...attachment,
          content: Buffer.from(attachment.contentBase64 || "", "base64"),
          contentBase64: undefined,
        })),
      });
      attempts[attempts.length - 1] = {
        attemptedAt: startedAt,
        finishedAt: result.submittedAt,
        status: "submitted",
        providerMessageId: result.providerMessageId,
      };
      await collection.updateOne(
        { _id: id, adminId },
        { $set: {
          status: "submitted",
          submittedAt: result.submittedAt,
          providerMessageId: result.providerMessageId,
          deliveryStatus: result.deliveryStatus,
          errorMessage: null,
          attempts,
        } },
      );
      return res.status(202).json({
        success: true,
        message: "The Gmail provider accepted the retry; final delivery is not confirmed.",
        email: historySummary({ ...record, status: "submitted", submittedAt: result.submittedAt, attempts }),
      });
    } catch (error) {
      const status = error.outcome === "unknown" ? "unknown" : "failed";
      attempts[attempts.length - 1] = {
        attemptedAt: startedAt,
        finishedAt: new Date(),
        status,
        errorMessage: error.message,
      };
      await collection.updateOne(
        { _id: id, adminId },
        { $set: { status, errorMessage: error.message, attempts } },
      );
      return respondError(res, error, "Email retry failed.");
    }
  } catch (error) {
    return respondError(res, error, "Unable to retry email.");
  }
};

const validateSchedule = (body, recipients, recipientIds) => {
  const dayOfMonth = Number(body.dayOfMonth ?? DEFAULT_SCHEDULE.dayOfMonth);
  const time = body.time ?? DEFAULT_SCHEDULE.time;
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
    const error = new Error("Scheduled day must be between 1 and 28.");
    error.statusCode = 400;
    throw error;
  }
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    const error = new Error("Scheduled time must use 24-hour HH:mm format.");
    error.statusCode = 400;
    throw error;
  }
  const sections = normalizeSections(body.sections || ["all"]);
  return {
    dayOfMonth,
    time,
    timezone: TIME_ZONE,
    recipients,
    recipientIds,
    sections,
  };
};

const scheduleNextRun = (schedule, now = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  let year = Number(values.year);
  let month = Number(values.month);
  let targetDate = `${year}-${String(month).padStart(2, "0")}-${String(schedule.dayOfMonth).padStart(2, "0")}`;
  let [hour, minute] = schedule.time.split(":").map(Number);
  let next = new Date(localMidnightUtc(targetDate).getTime() + (hour * 60 + minute) * 60000);
  if (next <= now) {
    const nextMonth = new Date(Date.UTC(year, month, 1));
    year = nextMonth.getUTCFullYear();
    month = nextMonth.getUTCMonth() + 1;
    targetDate = `${year}-${String(month).padStart(2, "0")}-${String(schedule.dayOfMonth).padStart(2, "0")}`;
    next = new Date(localMidnightUtc(targetDate).getTime() + (hour * 60 + minute) * 60000);
  }
  return next;
};

const getScheduleState = async (db) => {
  const schedule = await db.collection("EmailReportSchedules").findOne({ _id: "monthly" });
  const executions = db.collection("MonthlyReportExecutions");
  const [last, history] = await Promise.all([
    executions.find({}).sort({ createdAt: -1 }).limit(1).toArray(),
    executions.find({}).sort({ createdAt: -1 }).limit(20).toArray(),
  ]);
  const current = schedule || { _id: "monthly", ...DEFAULT_SCHEDULE };
  return {
    schedule: current,
    lastExecution: last[0] || null,
    nextExecution: current.enabled ? scheduleNextRun(current) : null,
    executionHistory: history,
  };
};

const getReportSchedule = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const adminEmail = await getAuthenticatedAdminEmail(db, adminId);
    return res.json({
      success: true,
      adminEmail,
      ...(await getScheduleState(db)),
    });
  } catch (error) {
    return respondError(res, error, "Unable to load monthly report settings.");
  }
};

const saveReportSchedule = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const submittedIds = req.body?.recipientIds;
    if (!Array.isArray(submittedIds) || submittedIds.length > 19) {
      const error = new Error("Select no more than 19 additional recipients.");
      error.statusCode = 400;
      throw error;
    }
    const recipientIds = submittedIds.length
      ? validateRecipientIds(submittedIds).map((id) => String(id))
      : [];
    const additionalRecipients = recipientIds.length
      ? await savedRecipients(db, adminId, recipientIds)
      : [];
    const adminEmail = await getAuthenticatedAdminEmail(db, adminId);
    const recipients = includeAdminRecipient(
      additionalRecipients,
      adminEmail,
    );
    const schedule = validateSchedule(req.body || {}, recipients, recipientIds);
    await db.collection("EmailReportSchedules").updateOne(
      { _id: "monthly" },
      {
        $set: {
          ...schedule,
          updatedAt: new Date(),
          updatedBy: adminId,
        },
        $setOnInsert: { createdAt: new Date(), enabled: false },
      },
      { upsert: true },
    );
    return res.json({
      success: true,
      message: "Monthly report schedule saved.",
      adminEmail,
      ...(await getScheduleState(db)),
    });
  } catch (error) {
    return respondError(res, error, "Unable to save monthly report schedule.");
  }
};

const setReportScheduleEnabled = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  const enabled = req.body?.enabled;
  if (typeof enabled !== "boolean") {
    return res.status(400).json({ success: false, message: "Enabled must be a boolean." });
  }
  try {
    const db = await MongodbData();
    const schedule = await db.collection("EmailReportSchedules").findOne({ _id: "monthly" });
    const adminEmail = enabled
      ? await getAuthenticatedAdminEmail(db, adminId)
      : null;
    const recipients = enabled
      ? includeAdminRecipient(schedule?.recipients || [], adminEmail)
      : undefined;
    if (enabled && !schedule?.sections?.length) {
      return res.status(409).json({
        success: false,
        message: "Save at least one report section before enabling automatic reports.",
      });
    }
    await db.collection("EmailReportSchedules").updateOne(
      { _id: "monthly" },
      {
        $set: {
          enabled,
          updatedAt: new Date(),
          updatedBy: adminId,
          ...(recipients ? { recipients } : {}),
        },
      },
      { upsert: true },
    );
    return res.json({
      success: true,
      message: enabled ? "Automatic monthly reports enabled." : "Automatic monthly reports disabled.",
      ...(await getScheduleState(db)),
    });
  } catch (error) {
    return respondError(res, error, "Unable to update monthly report schedule.");
  }
};

const resolveMonthlyPeriod = (now = new Date()) => {
  const range = calculateDateRange({ preset: "last_month" }, now);
  return {
    range,
    periodKey: range.startDate.slice(0, 7),
    period: { startDate: range.startDate, endDate: range.endDate },
  };
};

const executeMonthlyReport = async ({ db, adminId, schedule, trigger, now = new Date(), retry = false }) => {
  const executions = db.collection("MonthlyReportExecutions");
  const adminEmail = await getAuthenticatedAdminEmail(db, adminId);
  let { range, periodKey, period } = resolveMonthlyPeriod(now);
  let execution;
  let recipients;
  if (retry) {
    periodKey = schedule.periodKey;
    period = schedule.period;
    range = calculateDateRange({ preset: "custom", ...period }, now);
    execution = await executions.findOne({ _id: periodKey, status: "failed" });
    if (!execution) {
      const error = new Error("Only a confirmed failed monthly report can be retried.");
      error.statusCode = 409;
      throw error;
    }
    recipients = includeAdminRecipient(
      execution.recipients || [],
      adminEmail,
    );
    const claim = await executions.updateOne(
      { _id: periodKey, status: "failed" },
      { $set: { status: "sending", retryStartedAt: new Date(), errorMessage: null } },
    );
    if (!claim.modifiedCount) {
      const error = new Error("This monthly report is already being retried.");
      error.statusCode = 409;
      throw error;
    }
    await executions.updateOne(
      { _id: periodKey },
      { $set: { recipients } },
    );
  } else {
    recipients = includeAdminRecipient(schedule.recipients || [], adminEmail);
    execution = {
      _id: periodKey,
      period,
      status: "sending",
      trigger,
      recipients,
      sections: schedule.sections,
      createdAt: new Date(),
      attempts: 1,
    };
    try {
      await executions.insertOne(execution);
    } catch (error) {
      if (error.code === 11000) {
        const duplicate = new Error(`A monthly report execution already exists for ${periodKey}.`);
        duplicate.statusCode = 409;
        throw duplicate;
      }
      throw error;
    }
  }

  const sections = retry ? execution.sections : schedule.sections;
  const addressList = recipients;
  try {
    const report = await generateReport({
      db,
      dateRange: range,
      sections,
      filters: {},
      now,
    });
    const csv = reportToCsv(report);
    const email = await sendAndRecord({
      db,
      adminId,
      type: "monthly_report",
      reportPeriod: period,
      sections,
      payload: prepareMailPayload({
        recipients: addressList,
        subject: `ShopUs monthly report: ${period.startDate} to ${period.endDate}`,
        text: reportText(report),
        html: reportHtml(report),
        attachments: [{
          filename: `shopus-monthly-report-${periodKey}.csv`,
          contentType: "text/csv",
          content: csv,
        }],
      }),
    });
    await executions.updateOne(
      { _id: periodKey },
      { $set: {
        status: "submitted",
        submittedAt: email.submittedAt || new Date(),
        emailHistoryId: email._id,
        errorMessage: null,
      } },
    );
    return { periodKey, period, email, status: "submitted" };
  } catch (error) {
    await executions.updateOne(
      { _id: periodKey },
      { $set: {
        status: error.outcome === "unknown" ? "unknown" : "failed",
        errorMessage: error.message,
        failedAt: new Date(),
        ...(error.emailHistoryId ? { emailHistoryId: new ObjectId(error.emailHistoryId) } : {}),
      } },
    );
    throw error;
  }
};

const sendMonthlyReportNow = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const db = await MongodbData();
    const schedule = await db.collection("EmailReportSchedules").findOne({ _id: "monthly" });
    if (!schedule?.sections?.length) {
      return res.status(409).json({ success: false, message: "Save at least one monthly report section first." });
    }
    const result = await executeMonthlyReport({
      db,
      adminId,
      schedule,
      trigger: "manual",
    });
    return res.status(202).json({
      success: true,
      message: "The monthly report was submitted to the Gmail provider; delivery is not confirmed.",
      execution: result,
    });
  } catch (error) {
    return respondError(res, error, "Unable to send the monthly report.");
  }
};

const retryMonthlyReport = async (req, res) => {
  const adminId = toAdminId(req);
  if (!adminId) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  if (!/^\d{4}-\d{2}$/.test(String(req.params.periodKey))) {
    return res.status(400).json({ success: false, message: "Invalid monthly report period." });
  }
  try {
    const db = await MongodbData();
    const execution = await db.collection("MonthlyReportExecutions")
      .findOne({ _id: req.params.periodKey, status: "failed" });
    if (!execution) return res.status(404).json({ success: false, message: "Failed monthly report not found." });
    const result = await executeMonthlyReport({
      db,
      adminId,
      schedule: {
        recipients: execution.recipients,
        sections: execution.sections,
        periodKey: execution._id,
        period: execution.period,
      },
      trigger: execution.trigger || "scheduled",
      retry: true,
    });
    return res.status(202).json({
      success: true,
      message: "The monthly report retry was submitted to the Gmail provider; delivery is not confirmed.",
      execution: result,
    });
  } catch (error) {
    return respondError(res, error, "Unable to retry the monthly report.");
  }
};

const getMonthlyExecutions = async (req, res) => {
  if (!toAdminId(req)) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    const executions = await (await MongodbData()).collection("MonthlyReportExecutions")
      .find({}).sort({ createdAt: -1 }).limit(100).toArray();
    return res.json({ success: true, executions });
  } catch (error) {
    return respondError(res, error, "Unable to load monthly report history.");
  }
};

const getReportOptions = async (req, res) => {
  if (!toAdminId(req)) return res.status(401).json({ success: false, message: "Admin authentication is required." });
  try {
    return res.json({
      success: true,
      sections: REPORT_SECTIONS,
      filters: await getReportFilterOptions(await MongodbData()),
    });
  } catch (error) {
    return respondError(res, error, "Unable to load report filters.");
  }
};

const getEmailHistoryById = async (db, adminId, emailId) => {
  if (!ObjectId.isValid(String(emailId))) return null;
  return db.collection("EmailHistory").findOne({
    _id: new ObjectId(emailId),
    adminId,
  });
};

const runDueMonthlyReports = async (now = new Date()) => {
  const db = await MongodbData();
  const schedule = await db.collection("EmailReportSchedules").findOne({ _id: "monthly" });
  if (!schedule?.enabled) return { executed: false, reason: "disabled" };
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  if (
    Number(values.day) < schedule.dayOfMonth ||
    (Number(values.day) === schedule.dayOfMonth &&
      `${values.hour}:${values.minute}` < schedule.time)
  ) {
    return { executed: false, reason: "not_due" };
  }
  const adminId = schedule.updatedBy || schedule.adminId;
  if (!adminId || !ObjectId.isValid(String(adminId))) {
    console.error("Monthly report scheduler has no valid administrator owner.");
    return { executed: false, reason: "missing_admin" };
  }
  try {
    const result = await executeMonthlyReport({
      db,
      adminId: String(adminId),
      schedule,
      trigger: "scheduled",
      now,
    });
    return { executed: true, result };
  } catch (error) {
    if (error.statusCode === 409) return { executed: false, reason: "already_claimed" };
    console.error("Monthly report scheduler execution failed:", {
      code: error.providerCode || error.code || null,
      outcome: error.outcome || null,
    });
    return { executed: false, reason: "failed" };
  }
};

const startMonthlyReportScheduler = ({ intervalMs = 60 * 1000 } = {}) => {
  if (global.__shopUsMonthlyReportScheduler) return global.__shopUsMonthlyReportScheduler;
  const run = () => {
    runDueMonthlyReports().catch((error) => {
      console.error("Monthly report scheduler check failed:", error.code || "database_error");
    });
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  global.__shopUsMonthlyReportScheduler = timer;
  return timer;
};

module.exports = {
  getAdminEmailRecipients,
  createEmailRecipient,
  updateEmailRecipient,
  deleteEmailRecipient,
  sendEmail,
  sendOrderHistoryEmail,
  sendTestEmail,
  previewReport,
  downloadReportCsv,
  sendReportNow,
  getEmailHistory,
  retryEmail,
  getReportSchedule,
  saveReportSchedule,
  setReportScheduleEnabled,
  sendMonthlyReportNow,
  retryMonthlyReport,
  getMonthlyExecutions,
  getReportOptions,
  getEmailHistoryById,
  startMonthlyReportScheduler,
  runDueMonthlyReports,
  calculateDateRange,
  resolveMonthlyPeriod,
};
