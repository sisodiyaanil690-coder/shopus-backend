const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const { supportAttachments } = require("../middlewares/supportUpload.middleware");
const {
  CreateTicket,
  GetMyTickets,
  GetCustomerTicket,
  ReopenCustomerTicket,
  GetTicketAttachment,
  GetCustomerActivity,
} = require("../controllers/support.controllers");

const router = express.Router();
router.use(Authenticate, Authorize("user"));

router.post("/tickets", supportAttachments, CreateTicket);
router.get("/my-tickets", GetMyTickets);
router.get("/activity", GetCustomerActivity);
router.get("/tickets/:ticketId", GetCustomerTicket);
router.post("/tickets/:ticketId/reopen", ReopenCustomerTicket);
router.get(
  "/tickets/:ticketId/attachments/:attachmentId",
  GetTicketAttachment,
);

module.exports = router;
