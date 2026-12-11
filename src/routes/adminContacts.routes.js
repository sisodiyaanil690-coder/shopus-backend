const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  DeleteContactRequest,
  GetContactRequest,
  GetContactRequests,
  UpdateContactRequestStatus,
} = require("../controllers/contact.controllers");

const router = express.Router();
router.use(Authenticate, Authorize("admin"));

router.get("/", GetContactRequests);
router.get("/:id", GetContactRequest);
router.patch("/:id/status", UpdateContactRequestStatus);
router.delete("/:id", DeleteContactRequest);

module.exports = router;
