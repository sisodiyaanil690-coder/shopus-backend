
const express = require("express");
const router = express.Router();

const {
    Authenticate,
    OptionalAuthenticate,
    Authorize
} = require("../middlewares/Auth.middlewares");

const {
    ConnectGmail,
    GmailCallback,
    GmailStatus,
    DisconnectGmail,
} = require("../controllers/Gmail.controllers");

const {
    AIChat,
    GetChatHistory,
    DeleteChat
} = require("../controllers/Ai.controllers");

// Backward-compatible callback for an OAuth redirect URI already configured in Google.
router.get("/gmail/callback", GmailCallback);
router.get("/gmail/connect", Authenticate, Authorize("admin"), ConnectGmail);
router.get("/gmail/status", Authenticate, Authorize("admin"), GmailStatus);
router.delete("/gmail/disconnect", Authenticate, Authorize("admin"), DisconnectGmail);
router.post("/gmail/send-report", Authenticate, Authorize("admin"), (_req, res) =>
    res.status(410).json({
        success: false,
        message: "The legacy report sender is retired. Use the Admin Email Reports section.",
    }),
);

// =====================================
// AI CHAT
// Guest + Logged-in users
// =====================================

router.post(
    "/chat",
    OptionalAuthenticate,
    AIChat
);

// =====================================
// CHAT HISTORY
// Logged-in users only
// =====================================

router.get(
    "/history",
    Authenticate,
    Authorize("user", "seller", "admin"),
    GetChatHistory
);

// =====================================
// DELETE CHAT
// Logged-in users only
// =====================================

router.delete(
    "/history/:chatId",
    Authenticate,
    Authorize("user", "seller", "admin"),
    DeleteChat
);

module.exports = router;
