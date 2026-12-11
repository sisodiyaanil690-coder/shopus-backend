const { google } = require("googleapis");
const { ObjectId } = require("mongodb");
const jwt = require("jsonwebtoken");
const { MongodbData } = require("../config/mongodb");

const ADMIN_FRONTEND_URL = (
  process.env.ADMIN_FRONTEND_URL || "http://localhost:3100"
).replace(/\/$/, "");
const ADMIN_FRONTEND_ORIGINS = new Set(
  (process.env.CORS_ORIGINS ||
    "http://localhost:3000,http://localhost:3001,http://localhost:3100")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const CALLBACK_URL =
  process.env.GOOGLE_REDIRECT_URI ||
  "http://localhost:8000/api/admin/email/gmail/callback";
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "openid",
  "email",
];

function oauthClient() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    throw new Error(
      "Google OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to backend .env.",
    );
  }
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    CALLBACK_URL,
  );
}
function userId(req) {
  const id = req.user?._id || req.user?.id;
  if (!id) throw new Error("Authenticated user ID was not found in token.");
  return String(id);
}
function adminFrontendUrl(origin) {
  return ADMIN_FRONTEND_ORIGINS.has(origin) ? origin : ADMIN_FRONTEND_URL;
}
function makeCsv(rows) {
  if (!rows.length) return "No records found\r\n";
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [
    headers.map(cell).join(","),
    ...rows.map((r) => headers.map((h) => cell(r[h])).join(",")),
  ].join("\r\n");
}
function encodeBase64Lines(value) {
  const encoded = Buffer.from(value, "utf8").toString("base64");
  return encoded.match(/.{1,76}/g)?.join("\r\n") || "";
}
async function ConnectGmail(req, res) {
  try {
    const id = userId(req);
    const requestOrigin = req.get?.("origin") || req.headers?.origin;
    const frontendOrigin = ADMIN_FRONTEND_ORIGINS.has(requestOrigin)
      ? requestOrigin
      : null;
    const state = jwt.sign(
      { sub: id, purpose: "gmail_oauth", frontendOrigin },
      process.env.JWT_SECRETKEY,
      { expiresIn: "10m" },
    );
    const client = oauthClient();
    const url = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: true,
      scope: SCOPES,
      state,
    });
    return res.json({ success: true, url });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
}
async function GmailCallback(req, res) {
  let frontendUrl = ADMIN_FRONTEND_URL;
  try {
    const payload = jwt.verify(
      String(req.query.state || ""),
      process.env.JWT_SECRETKEY,
    );
    if (
      payload.purpose !== "gmail_oauth" ||
      !ObjectId.isValid(String(payload.sub || ""))
    )
      throw new Error("Invalid OAuth state");
    frontendUrl = adminFrontendUrl(payload.frontendOrigin);
    if (req.query.error) {
      return res.redirect(`${frontendUrl}/email-management?gmail=denied`);
    }

    const db = await MongodbData();
    const admin = await db.collection("users").findOne({
      _id: new ObjectId(String(payload.sub)),
      role: "admin",
    });
    if (!admin) throw new Error("Gmail connection requires an admin account.");
    const client = oauthClient();
    const { tokens } = await client.getToken(String(req.query.code || ""));
    client.setCredentials(tokens);
    const oauth2 = google.oauth2({ version: "v2", auth: client });
    const profile = await oauth2.userinfo.get();
    const filter = { userId: String(admin._id) };
    const tokenCollection = db.collection("GoogleGmailTokens");
    const existing = await tokenCollection.findOne(filter, {
      projection: { refreshToken: 1 },
    });
    const refreshToken = tokens.refresh_token || existing?.refreshToken;
    if (!refreshToken) {
      throw new Error("Google did not provide a Gmail refresh token.");
    }
    const update = {
      userId: String(admin._id),
      email: profile.data.email,
      connectedAt: new Date(),
      refreshToken,
    };
    if (tokens.access_token) update.accessToken = tokens.access_token;
    if (tokens.expiry_date) update.expiryDate = new Date(tokens.expiry_date);
    await tokenCollection.updateOne(filter, { $set: update }, { upsert: true });
    return res.redirect(`${frontendUrl}/email-management?gmail=connected`);
  } catch (e) {
    console.error("Gmail OAuth callback:", e.message);
    return res.redirect(`${frontendUrl}/email-management?gmail=error`);
  }
}
async function GmailStatus(req, res) {
  try {
    const db = await MongodbData();
    const record = await db
      .collection("GoogleGmailTokens")
      .findOne(
        { userId: userId(req) },
        { projection: { email: 1, connectedAt: 1, refreshToken: 1 } },
      );
    const connected = Boolean(record?.refreshToken && record.email);
    return res.json({
      success: true,
      connected,
      email: connected ? record.email : null,
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
}
async function DisconnectGmail(req, res) {
  try {
    const db = await MongodbData();
    await db.collection("GoogleGmailTokens").deleteOne({ userId: userId(req) });
    return res.json({ success: true, message: "Gmail disconnected." });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
}
async function SendGmailReport(req, res) {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Email reports are available to administrators only.",
      });
    }
    const reportRequest = req.body || {};
    if (
      (reportRequest.reportType !== undefined &&
        !["orders", "products"].includes(reportRequest.reportType)) ||
      (reportRequest.to !== undefined &&
        (typeof reportRequest.to !== "string" || reportRequest.to.length > 254)) ||
      (reportRequest.subject !== undefined &&
        (typeof reportRequest.subject !== "string" || reportRequest.subject.length > 150)) ||
      (reportRequest.message !== undefined &&
        (typeof reportRequest.message !== "string" || reportRequest.message.length > 2000))
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid email report details.",
      });
    }
    const id = userId(req);
    const db = await MongodbData();
    const saved = await db
      .collection("GoogleGmailTokens")
      .findOne({ userId: id });
    if (!saved?.refreshToken)
      return res
        .status(400)
        .json({
          success: false,
          message: "Pehle apna Gmail account connect karein.",
        });
    const client = oauthClient();
    client.setCredentials({
      refresh_token: saved.refreshToken,
      access_token: saved.accessToken,
      expiry_date: saved.expiryDate?.getTime(),
    });
    const gmail = google.gmail({ version: "v1", auth: client });
    const to = String(req.body?.to || saved.email || "").trim();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
      return res
        .status(400)
        .json({ success: false, message: "Valid recipient email required." });
    const reportType =
      req.body?.reportType === "products" ? "products" : "orders";
    let rows = [];
    if (reportType === "products") {
      const products = await db.collection("Products").find({}).toArray();
      rows = products.map((p) => ({
        productId: String(p._id),
        name: p.name,
        category: p.categoryName || p.category,
        brand: p.brandName || p.brand,
        price: p.price,
        quantity: p.qty,
        color: Array.isArray(p.color) ? p.color.join("/") : p.color,
        size: Array.isArray(p.size) ? p.size.join("/") : p.size,
        availability: p.isAvailable,
      }));
    } else {
      const orders = await db
        .collection("Orders")
        .find({})
        .sort({ createdAt: -1, add_At: -1 })
        .toArray();
      rows = orders.map((o) => ({
        orderId: String(o._id),
        customerId: String(o.userId || ""),
        createdAt: o.createdAt || o.add_At || "",
        items: (o.items || [])
          .map((i) => `${i.name || "Product"} x${i.quantity || 0}`)
          .join("; "),
        subtotal: o.subtotal,
        grandTotal: o.grandTotal,
        paymentMethod: o.paymentMethod,
        paymentStatus: o.paymentStatus,
        orderStatus: o.orderStatus,
      }));
    }
    const csv = makeCsv(rows);
    const filename = `shopus-${reportType}-report-${new Date().toISOString().slice(0, 10)}.csv`;
    const boundary = `shopus_${Date.now()}`;
    const subject = String(
      req.body?.subject || `ShopUs ${reportType} report`,
    ).replace(/[\r\n]/g, " ").slice(0, 150);
    const body = String(
      req.body?.message ||
        `Please find attached your ShopUs ${reportType} report. Total records: ${rows.length}.`,
    ).slice(0, 2000);
    const mime = [
      `To: ${to}`,
      `From: ${saved.email}`,
      `Subject: ${subject}`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      "Content-Transfer-Encoding: base64",
      "",
      encodeBase64Lines(body),
      "",
      `--${boundary}`,
      `Content-Type: text/csv; charset="UTF-8"; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      encodeBase64Lines(csv),
      `--${boundary}--`,
    ].join("\r\n");
    const raw = Buffer.from(mime).toString("base64url");
    const sent = await gmail.users.messages.send({
      userId: "me",
      requestBody: { raw },
    });
    if (!sent.data?.id) {
      throw new Error("Gmail did not confirm the sent message.");
    }
    return res.json({
      success: true,
      message: `Report sent from ${saved.email} to ${to}.`,
      email: saved.email,
      to,
      reportType,
      totalRecords: rows.length,
      messageId: sent.data.id,
    });
  } catch (e) {
    console.error("Send Gmail report:", e.response?.data || e.message);
    return res
      .status(500)
      .json({
        success: false,
        message:
          e.response?.data?.error?.message ||
          e.message ||
          "Gmail report could not be sent.",
      });
  }
}
module.exports = {
  ConnectGmail,
  GmailCallback,
  GmailStatus,
  DisconnectGmail,
  SendGmailReport,
};
