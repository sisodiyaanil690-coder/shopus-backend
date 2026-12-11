const CONTACT_REQUEST_COLLECTION = "ContactRequests";
const CONTACT_REQUEST_STATUSES = [
  "New",
  "In Progress",
  "Resolved",
  "Closed",
];

const sanitizeText = (value) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim()
    : "";

const validateContactRequest = (payload) => {
  const data = {
    name: sanitizeText(payload?.name),
    email: sanitizeText(payload?.email),
    phone: sanitizeText(payload?.phone),
    subject: sanitizeText(payload?.subject),
    message: sanitizeText(payload?.message),
  };
  const errors = {};

  if (!data.name || data.name.length > 100) {
    errors.name = "Name is required and must be 100 characters or fewer.";
  }
  if (
    !data.email ||
    data.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)
  ) {
    errors.email = "Enter a valid email address.";
  }
  if (
    !data.phone ||
    data.phone.length > 16 ||
    !/^(?:\+91[\s-]?)?[6-9]\d{9}$/.test(data.phone)
  ) {
    errors.phone = "Enter a valid Indian mobile number.";
  }
  if (!data.subject || data.subject.length > 150) {
    errors.subject = "Subject is required and must be 150 characters or fewer.";
  }
  if (!data.message || data.message.length > 5000) {
    errors.message = "Message is required and must be 5,000 characters or fewer.";
  }

  return {
    data,
    errors,
    isValid: Object.keys(errors).length === 0,
  };
};

const newContactRequest = (data, now = new Date()) => ({
  ...data,
  status: "New",
  createdAt: now,
  updatedAt: now,
});

module.exports = {
  CONTACT_REQUEST_COLLECTION,
  CONTACT_REQUEST_STATUSES,
  newContactRequest,
  sanitizeText,
  validateContactRequest,
};
