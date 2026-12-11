const express = require("express");
const rateLimit = require("express-rate-limit");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  ConnectGmail,
  GmailCallback,
  GmailStatus,
  DisconnectGmail,
} = require("../controllers/Gmail.controllers");
const {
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
} = require("../controllers/adminEmail.controllers");

const router = express.Router();
const deliveryLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many email actions. Try again later." },
});
const reportLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many report requests. Try again later." },
});

router.get("/gmail/callback", GmailCallback);
router.use(Authenticate, Authorize("admin"));

router.get("/gmail/connect", ConnectGmail);
router.get("/gmail/status", GmailStatus);
router.delete("/gmail/disconnect", DisconnectGmail);
router.get("/recipients", getAdminEmailRecipients);
router.post("/recipients", createEmailRecipient);
router.patch("/recipients/:recipientId", updateEmailRecipient);
router.delete("/recipients/:recipientId", deleteEmailRecipient);
router.post("/send", deliveryLimit, sendEmail);
router.post("/orders/:orderId/send", deliveryLimit, sendOrderHistoryEmail);
router.post("/test", deliveryLimit, sendTestEmail);
router.get("/reports/options", getReportOptions);
router.post("/reports/preview", reportLimit, previewReport);
router.post("/reports/download", reportLimit, downloadReportCsv);
router.post("/reports/send", reportLimit, sendReportNow);
router.get("/history", getEmailHistory);
router.post("/history/:emailId/retry", deliveryLimit, retryEmail);
router.get("/reports/schedule", getReportSchedule);
router.put("/reports/schedule", saveReportSchedule);
router.patch("/reports/schedule/enabled", setReportScheduleEnabled);
router.get("/reports/executions", getMonthlyExecutions);
router.post("/reports/monthly/send", deliveryLimit, sendMonthlyReportNow);
router.post("/reports/executions/:periodKey/retry", deliveryLimit, retryMonthlyReport);

module.exports = router;
