const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  GetAdminTickets,
  GetAdminTicket,
  AddInternalNote,
  UpdateTicketStatus,
  UpdateTicketPriority,
  GetAdminAnalytics,
  GetTicketAttachment,
  GetAdminActivity,
} = require("../controllers/support.controllers");

const router = express.Router();
router.use(Authenticate, Authorize("admin"));

router.get("/tickets", GetAdminTickets);
router.get("/analytics", GetAdminAnalytics);
router.get("/activity", GetAdminActivity);
router.get("/tickets/:ticketId", GetAdminTicket);
router.post("/tickets/:ticketId/internal-note", AddInternalNote);
router.patch("/tickets/:ticketId/status", UpdateTicketStatus);
router.patch("/tickets/:ticketId/priority", UpdateTicketPriority);
router.get(
  "/tickets/:ticketId/attachments/:attachmentId",
  GetTicketAttachment,
);

module.exports = router;
