const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");

const storageDirectory = path.resolve(
  process.env.SUPPORT_UPLOAD_DIR ||
    path.join(__dirname, "..", "..", "private-uploads", "support"),
);

fs.mkdirSync(storageDirectory, { recursive: true });

const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) =>
      callback(null, storageDirectory),
    filename: (_req, _file, callback) =>
      callback(null, `${crypto.randomBytes(24).toString("hex")}.upload`),
  }),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 5,
  },
  fileFilter: (_req, file, callback) => {
    if (!allowedTypes.has(file.mimetype)) {
      const error = new Error("Only JPEG, PNG, and WebP images are allowed.");
      error.statusCode = 400;
      return callback(error);
    }

    return callback(null, true);
  },
});

const supportAttachments = (req, res, next) => {
  upload.array("attachments", 5)(req, res, (error) => {
    if (!error) return next();

    const uploadedFiles = req.files || [];
    uploadedFiles.forEach((file) => {
      fs.promises.unlink(file.path).catch((cleanupError) => {
        if (cleanupError.code !== "ENOENT") {
          console.error("Support upload cleanup error:", cleanupError);
        }
      });
    });

    const statusCode =
      error.code === "LIMIT_FILE_SIZE" ? 413 : error.statusCode || 400;
    return res.status(statusCode).json({
      success: false,
      message:
        statusCode === 413
          ? "Each attachment must be 5 MB or smaller."
          : error.message || "Invalid attachment upload.",
    });
  });
};

module.exports = {
  supportAttachments,
  storageDirectory,
};
