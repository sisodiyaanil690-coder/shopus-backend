const crypto = require("node:crypto");
const { google } = require("googleapis");

const CALLBACK_URL =
  process.env.GOOGLE_REDIRECT_URI ||
  "http://localhost:8000/api/admin/email/gmail/callback";

class EmailDeliveryError extends Error {
  constructor(message, { outcome = "unknown", providerCode = null } = {}) {
    super(message);
    this.name = "EmailDeliveryError";
    this.outcome = outcome;
    this.providerCode = providerCode;
  }
}

const safeHeader = (value) => String(value || "").replace(/[\r\n]/g, " ").trim();
const encodeHeader = (value) =>
  `=?UTF-8?B?${Buffer.from(safeHeader(value), "utf8").toString("base64")}?=`;
const encodeLines = (value) =>
  Buffer.from(value).toString("base64").match(/.{1,76}/g)?.join("\r\n") || "";

const buildRawMessage = ({ from, recipients, subject, text, html, attachments = [] }) => {
  const boundary = `shopus_${crypto.randomBytes(18).toString("hex")}`;
  const lines = [
    `To: ${recipients.join(", ")}`,
    `From: ${from}`,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${boundary}_alt"`,
    "",
    `--${boundary}_alt`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeLines(Buffer.from(String(text || ""), "utf8")),
    "",
    `--${boundary}_alt`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodeLines(Buffer.from(String(html || ""), "utf8")),
    "",
    `--${boundary}_alt--`,
  ];

  for (const attachment of attachments) {
    const filename = safeHeader(attachment.filename).replace(/["\\]/g, "_");
    const contentType = safeHeader(attachment.contentType) || "application/octet-stream";
    lines.push(
      "",
      `--${boundary}`,
      `Content-Type: ${contentType}; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      encodeLines(Buffer.isBuffer(attachment.content)
        ? attachment.content
        : Buffer.from(String(attachment.content || ""), "utf8")),
    );
  }
  lines.push("", `--${boundary}--`);
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
};

const sendGmailMessage = async ({ db, adminId, recipients, subject, text, html, attachments }) => {
  const tokens = await db.collection("GoogleGmailTokens").findOne({
    userId: String(adminId),
  });
  if (!tokens?.refreshToken || !tokens.email) {
    const error = new EmailDeliveryError(
      "Connect an administrator Gmail account before sending email.",
      { outcome: "rejected", providerCode: "gmail_not_connected" },
    );
    error.statusCode = 412;
    throw error;
  }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    const error = new EmailDeliveryError(
      "Google email delivery is not configured on the backend.",
      { outcome: "rejected", providerCode: "gmail_not_configured" },
    );
    error.statusCode = 503;
    throw error;
  }

  const oauth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    CALLBACK_URL,
  );
  oauth.setCredentials({
    refresh_token: tokens.refreshToken,
    access_token: tokens.accessToken,
    expiry_date: tokens.expiryDate?.getTime(),
  });

  let response;
  try {
    const gmail = google.gmail({ version: "v1", auth: oauth });
    response = await gmail.users.messages.send({
      userId: "me",
      requestBody: {
        raw: buildRawMessage({
          from: tokens.email,
          recipients,
          subject,
          text,
          html,
          attachments,
        }),
      },
    });
  } catch (providerError) {
    const status = providerError.response?.status;
    const explicitRejection = Number.isInteger(status) && status >= 400 && status < 500;
    console.error("Gmail submission failed:", {
      status: status || null,
      code: providerError.code || null,
    });
    throw new EmailDeliveryError(
      explicitRejection
        ? "The Gmail provider rejected this email."
        : "The email submission outcome could not be confirmed.",
      {
        outcome: explicitRejection ? "rejected" : "unknown",
        providerCode: status ? `http_${status}` : providerError.code || "network_error",
      },
    );
  }

  if (!response.data?.id) {
    throw new EmailDeliveryError(
      "Gmail did not confirm submission of this email.",
      { outcome: "unknown", providerCode: "missing_message_id" },
    );
  }
  return {
    provider: "gmail",
    providerMessageId: response.data.id,
    from: tokens.email,
    submittedAt: new Date(),
    deliveryStatus: "unknown",
  };
};

module.exports = { EmailDeliveryError, sendGmailMessage };
