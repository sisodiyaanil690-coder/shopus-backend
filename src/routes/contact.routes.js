const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { CreateContactRequest } = require("../controllers/contact.controllers");

const router = express.Router();
const contactSubmissionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many contact requests. Please try again later.",
  },
});

router.post("/", contactSubmissionLimiter, CreateContactRequest);

module.exports = router;
