const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const {
  CONTACT_REQUEST_COLLECTION,
  CONTACT_REQUEST_STATUSES,
  newContactRequest,
  validateContactRequest,
} = require("../models/ContactRequest.model");

let indexesPromise;

const getContactRequests = async () => {
  const db = await MongodbData();
  const contacts = db.collection(CONTACT_REQUEST_COLLECTION);
  if (!indexesPromise) {
    indexesPromise = Promise.all([
      contacts.createIndex({ createdAt: -1, _id: -1 }),
      contacts.createIndex({ status: 1, createdAt: -1, _id: -1 }),
      contacts.createIndex({ email: 1 }),
      contacts.createIndex({ phone: 1 }),
    ]).catch((error) => {
      indexesPromise = undefined;
      throw error;
    });
  }
  await indexesPromise;
  return contacts;
};

const respondError = (res, status, message) =>
  res.status(status).json({ success: false, message });

const objectIdFrom = (value) => {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) return null;
  return new ObjectId(value);
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryText = (value, max = 100) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const parseDateFilter = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date
    : null;
};

const CreateContactRequest = async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return respondError(res, 400, "A valid contact request is required.");
  }
  const { data, errors, isValid } = validateContactRequest(req.body);
  if (!isValid) {
    return res.status(400).json({
      success: false,
      message: "Please correct the contact request fields.",
      errors,
    });
  }

  try {
    const contacts = await getContactRequests();
    const request = newContactRequest(data);
    const result = await contacts.insertOne(request);
    return res.status(201).json({
      success: true,
      message: "Contact request submitted successfully.",
      requestId: String(result.insertedId),
    });
  } catch (error) {
    console.error("Contact request submission error:", error);
    return respondError(res, 500, "Unable to submit your contact request.");
  }
};

const GetContactRequests = async (req, res) => {
  const pageValue = req.query.page === undefined ? 1 : Number(req.query.page);
  const limitValue = req.query.limit === undefined ? 20 : Number(req.query.limit);
  if (
    !Number.isInteger(pageValue) ||
    pageValue < 1 ||
    !Number.isInteger(limitValue) ||
    limitValue < 1 ||
    limitValue > 100
  ) {
    return respondError(res, 400, "Invalid pagination values.");
  }

  const filter = {};
  const status = queryText(req.query.status, 20);
  if (status) {
    if (!CONTACT_REQUEST_STATUSES.includes(status)) {
      return respondError(res, 400, "Invalid contact request status.");
    }
    filter.status = status;
  }

  const search = queryText(req.query.q);
  if (search) {
    const expression = new RegExp(escapeRegex(search), "i");
    filter.$or = [
      { name: expression },
      { email: expression },
      { phone: expression },
      { subject: expression },
    ];
  }

  const startDate = req.query.startDate === undefined
    ? null
    : parseDateFilter(req.query.startDate);
  const endDate = req.query.endDate === undefined
    ? null
    : parseDateFilter(req.query.endDate);
  if ((req.query.startDate !== undefined && !startDate) ||
      (req.query.endDate !== undefined && !endDate)) {
    return respondError(res, 400, "Date filters must use YYYY-MM-DD.");
  }
  if (startDate && endDate && startDate > endDate) {
    return respondError(res, 400, "Start date must not be after end date.");
  }
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = startDate;
    if (endDate) {
      const exclusiveEndDate = new Date(endDate);
      exclusiveEndDate.setUTCDate(exclusiveEndDate.getUTCDate() + 1);
      filter.createdAt.$lt = exclusiveEndDate;
    }
  }

  try {
    const contacts = await getContactRequests();
    const [requests, total] = await Promise.all([
      contacts
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((pageValue - 1) * limitValue)
        .limit(limitValue)
        .toArray(),
      contacts.countDocuments(filter),
    ]);
    return res.status(200).json({
      success: true,
      contacts: requests,
      pagination: {
        page: pageValue,
        limit: limitValue,
        total,
        totalPages: Math.ceil(total / limitValue),
      },
    });
  } catch (error) {
    console.error("Admin contact requests fetch error:", error);
    return respondError(res, 500, "Unable to fetch contact requests.");
  }
};

const GetContactRequest = async (req, res) => {
  const id = objectIdFrom(req.params.id);
  if (!id) return respondError(res, 400, "Invalid contact request ID.");
  try {
    const contacts = await getContactRequests();
    const contact = await contacts.findOne({ _id: id });
    if (!contact) return respondError(res, 404, "Contact request not found.");
    return res.status(200).json({ success: true, contact });
  } catch (error) {
    console.error("Admin contact request details error:", error);
    return respondError(res, 500, "Unable to fetch contact request details.");
  }
};

const UpdateContactRequestStatus = async (req, res) => {
  const id = objectIdFrom(req.params.id);
  if (!id) return respondError(res, 400, "Invalid contact request ID.");
  const status = req.body?.status;
  if (!CONTACT_REQUEST_STATUSES.includes(status)) {
    return respondError(res, 400, "Invalid contact request status.");
  }
  try {
    const contacts = await getContactRequests();
    const updatedAt = new Date();
    const result = await contacts.updateOne(
      { _id: id },
      { $set: { status, updatedAt } },
    );
    if (!result.matchedCount) {
      return respondError(res, 404, "Contact request not found.");
    }
    const contact = await contacts.findOne({ _id: id });
    return res.status(200).json({
      success: true,
      message: "Contact request status updated.",
      contact,
    });
  } catch (error) {
    console.error("Admin contact request status update error:", error);
    return respondError(res, 500, "Unable to update contact request status.");
  }
};

const DeleteContactRequest = async (req, res) => {
  const id = objectIdFrom(req.params.id);
  if (!id) return respondError(res, 400, "Invalid contact request ID.");
  try {
    const contacts = await getContactRequests();
    const result = await contacts.deleteOne({ _id: id });
    if (!result.deletedCount) {
      return respondError(res, 404, "Contact request not found.");
    }
    return res.status(200).json({
      success: true,
      message: "Contact request deleted.",
    });
  } catch (error) {
    console.error("Admin contact request deletion error:", error);
    return respondError(res, 500, "Unable to delete contact request.");
  }
};

module.exports = {
  CreateContactRequest,
  DeleteContactRequest,
  GetContactRequest,
  GetContactRequests,
  UpdateContactRequestStatus,
};
