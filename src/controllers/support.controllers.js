const fs = require("fs");
const path = require("path");
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const { storageDirectory } = require("../middlewares/supportUpload.middleware");

const CATEGORIES = [
  "Order Issue",
  "Payment Issue",
  "Refund Request",
  "Product Issue",
  "Delivery Issue",
  "Account Issue",
  "Other",
];
const PRIORITIES = ["low", "medium", "high", "urgent"];
const STATUSES = [
  "open",
  "in_progress",
  "waiting_for_customer",
  "resolved",
  "closed",
  "reopened",
];
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

let indexesPromise;

const collections = async () => {
  const db = await MongodbData();
  if (!indexesPromise) {
    indexesPromise = Promise.all([
      db.collection("SupportTickets").createIndex(
        { ticketNumber: 1 },
        { unique: true },
      ),
      db.collection("SupportTickets").createIndex({
        userId: 1,
        createdAt: -1,
        _id: -1,
      }),
      db.collection("SupportTickets").createIndex({
        status: 1,
        updatedAt: -1,
        _id: -1,
      }),
      db.collection("SupportTickets").createIndex({
        priority: 1,
        updatedAt: -1,
        _id: -1,
      }),
      db.collection("SupportTickets").createIndex({
        category: 1,
        updatedAt: -1,
        _id: -1,
      }),
      db.collection("TicketMessages").createIndex({
        ticketId: 1,
        createdAt: 1,
        _id: 1,
      }),
      db.collection("TicketHistory").createIndex({
        ticketId: 1,
        createdAt: 1,
        _id: 1,
      }),
    ]).catch((error) => {
      indexesPromise = undefined;
      throw error;
    });
  }
  await indexesPromise;
  return {
    tickets: db.collection("SupportTickets"),
    messages: db.collection("TicketMessages"),
    history: db.collection("TicketHistory"),
    users: db.collection("users"),
    orders: db.collection("Orders"),
  };
};

const respondError = (res, status, message) =>
  res.status(status).json({ success: false, message });

const objectIdFrom = (value) => {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) return null;
  return new ObjectId(value);
};

const actorFromRequest = (req) => {
  const id = objectIdFrom(req.user?._id);
  return id ? { id, role: req.user.role } : null;
};

const textField = (value, { min = 1, max = 5000 } = {}) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length >= min && text.length <= max ? text : null;
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const queryText = (value, max = 100) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const positiveInt = (value, fallback, maximum) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) return fallback;
  return Math.min(number, maximum);
};

const nextTimestamp = (previous) =>
  new Date(Math.max(Date.now(), new Date(previous || 0).getTime() + 1));

const pagination = (query) => ({
  page: positiveInt(query.page, 1, 1000000),
  limit: positiveInt(query.limit, 20, 100),
});

const imageSignatureIsValid = async (file) => {
  const handle = await fs.promises.open(file.path, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const bytes = header.subarray(0, bytesRead);
    if (
      file.mimetype === "image/jpeg" &&
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
    ) {
      return true;
    }
    if (
      file.mimetype === "image/png" &&
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      )
    ) {
      return true;
    }
    return (
      file.mimetype === "image/webp" &&
      bytes.length >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP"
    );
  } finally {
    await handle.close();
  }
};

const attachmentMetadata = async (files = []) => {
  const attachments = [];
  for (const file of files) {
    if (!IMAGE_TYPES.has(file.mimetype) || !(await imageSignatureIsValid(file))) {
      throw Object.assign(new Error("An attachment is not a valid image."), {
        statusCode: 400,
      });
    }
    attachments.push({
      attachmentId: new ObjectId(),
      storageKey: file.filename,
      originalName: path.basename(file.originalname).slice(0, 200),
      mimeType: file.mimetype,
      size: file.size,
    });
  }
  return attachments;
};

const removeUploadedFiles = async (files = []) => {
  const results = await Promise.allSettled(
    files.map((file) => fs.promises.unlink(file.path)),
  );
  results.forEach((result) => {
    if (result.status === "rejected" && result.reason.code !== "ENOENT") {
      console.error("Support upload cleanup error:", result.reason);
    }
  });
};

const historyRecord = (ticketId, actor, action, oldValue, newValue, createdAt) => ({
  ticketId,
  changedBy: actor.id,
  changedByRole: actor.role,
  action,
  oldValue,
  newValue,
  createdAt,
});

const loadTicket = async (ticketId) => {
  const { tickets } = await collections();
  return tickets.findOne({ _id: ticketId });
};

const publicTicket = (ticket) => ({
  _id: ticket._id,
  ticketNumber: ticket.ticketNumber,
  userId: ticket.userId,
  subject: ticket.subject,
  description: ticket.description,
  category: ticket.category,
  priority: ticket.priority,
  orderId: ticket.orderId || null,
  status: ticket.status,
  attachments: ticket.attachments || [],
  createdAt: ticket.createdAt,
  updatedAt: ticket.updatedAt,
  closedAt: ticket.closedAt || null,
});

const publicMessage = (message, includeSenderId = false) => ({
  _id: message._id,
  ticketId: message.ticketId,
  ...(includeSenderId ? { senderId: message.senderId } : {}),
  senderRole: message.senderRole,
  message: message.message,
  attachments: (message.attachments || []).map(
    ({ attachmentId, originalName, mimeType, size }) => ({
      attachmentId,
      originalName,
      mimeType,
      size,
    }),
  ),
  isInternal: Boolean(message.isInternal),
  createdAt: message.createdAt,
});

const validateMessage = (req, res) => {
  const message = textField(req.body?.message, { min: 1, max: 10000 });
  if (!message && !(req.files || []).length) {
    respondError(res, 400, "A message or attachment is required.");
    return null;
  }
  if (req.body?.message !== undefined && !message) {
    respondError(res, 400, "Message must be 1 to 10000 characters.");
    return null;
  }
  return message || "";
};

const insertMessage = async ({
  req,
  res,
  ticket,
  actor,
  isInternal = false,
  action = "message_added",
}) => {
  const message = validateMessage(req, res);
  if (message === null) {
    await removeUploadedFiles(req.files);
    return;
  }

  const { messages, history, tickets } = await collections();
  const now = nextTimestamp(ticket.updatedAt);
  let attachments;
  try {
    attachments = await attachmentMetadata(req.files);
  } catch (error) {
    await removeUploadedFiles(req.files);
    return respondError(res, error.statusCode || 400, error.message);
  }

  const record = {
    ticketId: ticket._id,
    senderId: actor.id,
    senderRole: actor.role,
    message,
    attachments,
    isInternal,
    createdAt: now,
  };

  let insertedMessageId;
  try {
    const update = {
      $set: { updatedAt: now },
      ...(attachments.length
        ? {
            $addToSet: {
              attachments: {
                $each: attachments.map((file) => file.attachmentId),
              },
            },
          }
        : {}),
    };
    const ticketUpdate = await tickets.updateOne(
      { _id: ticket._id, status: ticket.status, updatedAt: ticket.updatedAt },
      update,
    );
    if (!ticketUpdate.modifiedCount) {
      await removeUploadedFiles(req.files);
      return respondError(res, 409, "Ticket changed. Refresh and try again.");
    }

    const inserted = await messages.insertOne(record);
    insertedMessageId = inserted.insertedId;

    await history.insertOne(
      historyRecord(
        ticket._id,
        actor,
        action,
        null,
        { messageId: insertedMessageId },
        now,
      ),
    );
  } catch (error) {
    if (insertedMessageId) {
      await messages.deleteOne({ _id: insertedMessageId });
    }
    await tickets.updateOne(
      { _id: ticket._id, updatedAt: now },
      {
        $set: {
          updatedAt: ticket.updatedAt,
          status: ticket.status,
          closedAt: ticket.closedAt || null,
        },
      },
    );
    if (attachments.length) {
      await tickets.updateOne(
        { _id: ticket._id },
        {
          $pull: {
            attachments: { $in: attachments.map((file) => file.attachmentId) },
          },
        },
      );
    }
    await removeUploadedFiles(req.files);
    throw error;
  }

  return res.status(201).json({
    success: true,
    message: publicMessage({ ...record, _id: insertedMessageId }, actor.role === "admin"),
  });
};

const CreateTicket = async (req, res) => {
  const actor = actorFromRequest(req);
  if (!actor || actor.role !== "user") {
    await removeUploadedFiles(req.files);
    return respondError(res, 401, "A customer account is required.");
  }

  const subject = textField(req.body?.subject, { min: 3, max: 150 });
  const description = textField(req.body?.description, {
    min: 5,
    max: 10000,
  });
  const category = req.body?.category;
  const priority = req.body?.priority;
  if (!subject || !description) {
    await removeUploadedFiles(req.files);
    return respondError(
      res,
      400,
      "Subject must be 3 to 150 characters and description 5 to 10000 characters.",
    );
  }
  if (!CATEGORIES.includes(category)) {
    await removeUploadedFiles(req.files);
    return respondError(res, 400, "Invalid ticket category.");
  }
  if (!PRIORITIES.includes(priority)) {
    await removeUploadedFiles(req.files);
    return respondError(res, 400, "Invalid ticket priority.");
  }

  const orderId =
    req.body?.orderId === undefined || req.body.orderId === ""
      ? null
      : objectIdFrom(req.body.orderId);
  if (req.body?.orderId && !orderId) {
    await removeUploadedFiles(req.files);
    return respondError(res, 400, "Invalid order ID.");
  }

  const { tickets, messages, history, orders } = await collections();
  if (orderId) {
    const order = await orders.findOne({ _id: orderId, userId: actor.id });
    if (!order) {
      await removeUploadedFiles(req.files);
      return respondError(res, 404, "Order not found for this customer.");
    }
  }

  let attachments;
  try {
    attachments = await attachmentMetadata(req.files);
  } catch (error) {
    await removeUploadedFiles(req.files);
    return respondError(res, error.statusCode || 400, error.message);
  }

  const now = new Date();
  const ticketId = new ObjectId();
  const ticket = {
    _id: ticketId,
    ticketNumber: `TKT-${ticketId.toHexString().toUpperCase()}`,
    userId: actor.id,
    subject,
    description,
    category,
    priority,
    orderId,
    status: "open",
    attachments: attachments.map((file) => file.attachmentId),
    createdAt: now,
    updatedAt: now,
    closedAt: null,
  };
  const firstMessage = {
    ticketId,
    senderId: actor.id,
    senderRole: "user",
    message: description,
    attachments,
    isInternal: false,
    createdAt: now,
  };

  try {
    await tickets.insertOne(ticket);
    const messageResult = await messages.insertOne(firstMessage);
    await history.insertMany([
      historyRecord(
        ticketId,
        actor,
        "created",
        null,
        { ticketNumber: ticket.ticketNumber },
        now,
      ),
      historyRecord(ticketId, actor, "message_added", null, messageResult.insertedId, now),
      historyRecord(ticketId, actor, "status_changed", null, "open", now),
    ]);
    return res.status(201).json({
      success: true,
      ticket: publicTicket(ticket),
      message: publicMessage(
        { ...firstMessage, _id: messageResult.insertedId },
      ),
    });
  } catch (error) {
    await tickets.deleteOne({ _id: ticketId });
    await messages.deleteMany({ ticketId });
    await history.deleteMany({ ticketId });
    await removeUploadedFiles(req.files);
    console.error("Create support ticket error:", error);
    return respondError(res, 500, "Unable to create support ticket.");
  }
};

const GetMyTickets = async (req, res) => {
  const actor = actorFromRequest(req);
  if (!actor || actor.role !== "user") {
    return respondError(res, 401, "A customer account is required.");
  }
  const { tickets } = await collections();
  const { page, limit } = pagination(req.query);
  const filter = { userId: actor.id };
  const status = queryText(req.query.status, 40);
  if (status && status !== "all") {
    if (!STATUSES.includes(status)) return respondError(res, 400, "Invalid status filter.");
    filter.status = status;
  }
  const search = queryText(req.query.q);
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ ticketNumber: regex }, { subject: regex }];
  }
  const [results, total] = await Promise.all([
    tickets
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    tickets.countDocuments(filter),
  ]);
  return res.json({
    success: true,
    tickets: results.map(publicTicket),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
};

const GetCustomerTicket = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  if (!actor || actor.role !== "user") {
    return respondError(res, 401, "A customer account is required.");
  }
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  const { tickets, messages, history } = await collections();
  const ticket = await tickets.findOne({ _id: ticketId, userId: actor.id });
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  const [ticketMessages, ticketHistory] = await Promise.all([
    messages
      .find({ ticketId, isInternal: { $ne: true } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),
    history
      .find({
        ticketId,
        action: { $ne: "internal_note_added" },
      })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),
  ]);
  return res.json({
    success: true,
    ticket: publicTicket(ticket),
    messages: ticketMessages.map((message) => publicMessage(message)),
    history: ticketHistory,
  });
};

const changeStatus = async ({
  res,
  ticket,
  actor,
  status,
  action = "status_changed",
}) => {
  if (!STATUSES.includes(status)) return respondError(res, 400, "Invalid ticket status.");
  if (ticket.status === status) {
    return res.json({ success: true, ticket: publicTicket(ticket) });
  }
  const { tickets, history } = await collections();
  const now = nextTimestamp(ticket.updatedAt);
  const closedAt = status === "closed" ? now : null;
  const result = await tickets.updateOne(
    { _id: ticket._id, status: ticket.status, updatedAt: ticket.updatedAt },
    { $set: { status, updatedAt: now, closedAt } },
  );
  if (!result.modifiedCount) {
    return respondError(res, 409, "Ticket changed. Refresh and try again.");
  }
  try {
    await history.insertOne(
      historyRecord(
        ticket._id,
        actor,
        action,
        ticket.status,
        status,
        now,
      ),
    );
  } catch (error) {
    await tickets.updateOne(
      { _id: ticket._id, status, updatedAt: now },
      {
        $set: {
          status: ticket.status,
          updatedAt: ticket.updatedAt,
          closedAt: ticket.closedAt || null,
        },
      },
    );
    throw error;
  }
  return res.json({
    success: true,
    ticket: publicTicket({
      ...ticket,
      status,
      updatedAt: now,
      closedAt,
    }),
  });
};

const ReopenCustomerTicket = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  if (!actor || actor.role !== "user") {
    return respondError(res, 401, "A customer account is required.");
  }
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  const { tickets } = await collections();
  const ticket = await tickets.findOne({ _id: ticketId, userId: actor.id });
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  if (ticket.status !== "resolved") {
    return respondError(res, 409, "Only resolved tickets can be reopened by customers.");
  }
  return changeStatus({
    res,
    ticket,
    actor,
    status: "reopened",
    action: "reopened",
  });
};

const GetAdminTickets = async (req, res) => {
  const { tickets } = await collections();
  const { page, limit } = pagination(req.query);
  const match = {};
  for (const field of ["status", "priority", "category"]) {
    const value = queryText(req.query[field], 80);
    if (!value) continue;
    const allowed =
      field === "status"
        ? STATUSES
        : field === "priority"
          ? PRIORITIES
          : CATEGORIES;
    if (!allowed.includes(value)) {
      return respondError(res, 400, `Invalid ${field} filter.`);
    }
    match[field] = value;
  }
  const sortValue = queryText(req.query.sort, 20) || "newest";
  if (!["newest", "oldest"].includes(sortValue)) {
    return respondError(res, 400, "Invalid sort order.");
  }
  const sort = {
    createdAt: sortValue === "newest" ? -1 : 1,
    _id: sortValue === "newest" ? -1 : 1,
  };
  const pipeline = [
    { $match: match },
    { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "customer" } },
    { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
  ];
  const search = queryText(req.query.q);
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    pipeline.push({
      $match: {
        $or: [
          { ticketNumber: regex },
          { subject: regex },
          { "customer.username": regex },
          { "customer.email": regex },
        ],
      },
    });
  }
  pipeline.push(
    { $sort: sort },
    {
      $facet: {
        tickets: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: 1,
              ticketNumber: 1,
              userId: 1,
              subject: 1,
              description: 1,
              category: 1,
              priority: 1,
              orderId: 1,
              status: 1,
              createdAt: 1,
              updatedAt: 1,
              closedAt: 1,
              customer: {
                _id: "$customer._id",
                username: "$customer.username",
                email: "$customer.email",
              },
            },
          },
        ],
        total: [{ $count: "count" }],
      },
    },
  );
  const [result] = await tickets.aggregate(pipeline).toArray();
  const total = result?.total?.[0]?.count || 0;
  return res.json({
    success: true,
    tickets: result?.tickets || [],
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
};

const GetAdminTicket = async (req, res) => {
  const ticketId = objectIdFrom(req.params.ticketId);
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  const { tickets, messages, history, users, orders } = await collections();
  const ticket = await tickets.findOne({ _id: ticketId });
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  const orderId = ticket.orderId ? objectIdFrom(String(ticket.orderId)) : null;
  const [customer, ticketMessages, ticketHistory, relatedOrder] = await Promise.all([
    users.findOne(
      { _id: ticket.userId },
      { projection: { username: 1, email: 1, profile: 1 } },
    ),
    messages.find({ ticketId }).sort({ createdAt: 1, _id: 1 }).toArray(),
    history.find({ ticketId }).sort({ createdAt: 1, _id: 1 }).toArray(),
    orderId
      ? orders.findOne(
        { _id: orderId, userId: ticket.userId },
        {
          projection: {
            _id: 1,
            createdAt: 1,
            orderStatus: 1,
            paymentStatus: 1,
            paymentMethod: 1,
            paymentId: 1,
            razorpayOrderId: 1,
            subtotal: 1,
            shippingCharge: 1,
            grandTotal: 1,
            items: 1,
          },
        },
      )
      : null,
  ]);
  return res.json({
    success: true,
    ticket: publicTicket(ticket),
    customer: customer
      ? { _id: customer._id, username: customer.username, email: customer.email }
      : null,
    order: relatedOrder || null,
    messages: ticketMessages.map((message) => publicMessage(message, true)),
    history: ticketHistory,
  });
};

const AddInternalNote = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  if (!actor || actor.role !== "admin") {
    return respondError(res, 403, "Admin access is required.");
  }
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  const message = textField(req.body?.message, { min: 1, max: 10000 });
  if (!message) return respondError(res, 400, "Note must be 1 to 10000 characters.");
  const ticket = await loadTicket(ticketId);
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  return insertMessage({
    req: { ...req, body: { message }, files: [] },
    res,
    ticket,
    actor,
    isInternal: true,
    action: "internal_note_added",
  });
};

const UpdateTicketStatus = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  if (!actor || actor.role !== "admin") return respondError(res, 403, "Admin access is required.");
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  const ticket = await loadTicket(ticketId);
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  const status = req.body?.status;
  const action =
    status === "closed"
      ? "closed"
      : status === "reopened"
        ? "reopened"
        : "status_changed";
  return changeStatus({ res, ticket, actor, status, action });
};

const UpdateTicketPriority = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  const priority = req.body?.priority;
  if (!actor || actor.role !== "admin") return respondError(res, 403, "Admin access is required.");
  if (!ticketId) return respondError(res, 400, "Invalid ticket ID.");
  if (!PRIORITIES.includes(priority)) return respondError(res, 400, "Invalid ticket priority.");
  const { tickets, history } = await collections();
  const ticket = await tickets.findOne({ _id: ticketId });
  if (!ticket) return respondError(res, 404, "Ticket not found.");
  if (ticket.priority === priority) {
    return res.json({ success: true, ticket: publicTicket(ticket) });
  }
  const now = nextTimestamp(ticket.updatedAt);
  const update = await tickets.updateOne(
    { _id: ticketId, priority: ticket.priority, updatedAt: ticket.updatedAt },
    { $set: { priority, updatedAt: now } },
  );
  if (!update.modifiedCount) {
    return respondError(res, 409, "Ticket changed. Refresh and try again.");
  }
  try {
    await history.insertOne(
      historyRecord(
        ticketId,
        actor,
        "priority_changed",
        ticket.priority,
        priority,
        now,
      ),
    );
  } catch (error) {
    await tickets.updateOne(
      { _id: ticketId, priority, updatedAt: now },
      { $set: { priority: ticket.priority, updatedAt: ticket.updatedAt } },
    );
    throw error;
  }
  return res.json({
    success: true,
    ticket: publicTicket({ ...ticket, priority, updatedAt: now }),
  });
};

const GetAdminAnalytics = async (_req, res) => {
  const { tickets } = await collections();
  const [counts] = await tickets
    .aggregate([
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                open: { $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] } },
                in_progress: {
                  $sum: { $cond: [{ $eq: ["$status", "in_progress"] }, 1, 0] },
                },
                waiting_for_customer: {
                  $sum: {
                    $cond: [{ $eq: ["$status", "waiting_for_customer"] }, 1, 0],
                  },
                },
                resolved: {
                  $sum: { $cond: [{ $eq: ["$status", "resolved"] }, 1, 0] },
                },
                closed: {
                  $sum: { $cond: [{ $eq: ["$status", "closed"] }, 1, 0] },
                },
                reopened: {
                  $sum: { $cond: [{ $eq: ["$status", "reopened"] }, 1, 0] },
                },
                urgent: {
                  $sum: { $cond: [{ $eq: ["$priority", "urgent"] }, 1, 0] },
                },
              },
            },
          ],
          statuses: [
            { $group: { _id: "$status", count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
          ],
          priorities: [
            { $group: { _id: "$priority", count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
          ],
          categories: [
            { $group: { _id: "$category", count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
          ],
        },
      },
    ])
    .toArray();
  const { _id, ...totals } = counts?.totals?.[0] || {
    total: 0,
    open: 0,
    in_progress: 0,
    waiting_for_customer: 0,
    resolved: 0,
    closed: 0,
    reopened: 0,
    urgent: 0,
  };
  const distribution = (items = []) =>
    items.map(({ _id: name, count }) => ({
      name: name || "Uncategorized",
      count,
    }));
  return res.json({
    success: true,
    analytics: {
      ...totals,
      statuses: distribution(counts?.statuses),
      priorities: distribution(counts?.priorities),
      categories: distribution(counts?.categories),
    },
  });
};

const GetTicketAttachment = async (req, res) => {
  const actor = actorFromRequest(req);
  const ticketId = objectIdFrom(req.params.ticketId);
  const attachmentId = objectIdFrom(req.params.attachmentId);
  if (!actor || !["user", "admin"].includes(actor.role)) {
    return respondError(res, 401, "Authentication is required.");
  }
  if (!ticketId || !attachmentId) return respondError(res, 400, "Invalid attachment request.");
  const { tickets, messages } = await collections();
  const ticketFilter = { _id: ticketId };
  if (actor.role === "user") ticketFilter.userId = actor.id;
  const ticket = await tickets.findOne(ticketFilter);
  if (!ticket) return respondError(res, 404, "Attachment not found.");
  const message = await messages.findOne({
    ticketId,
    "attachments.attachmentId": attachmentId,
  });
  const attachment = message?.attachments?.find(
    (item) => item.attachmentId.equals(attachmentId),
  );
  if (!attachment || !IMAGE_TYPES.has(attachment.mimeType)) {
    return respondError(res, 404, "Attachment not found.");
  }
  const storageKey = attachment.storageKey;
  if (typeof storageKey !== "string" || !/^[a-f\d]{48}\.upload$/i.test(storageKey)) {
    return respondError(res, 404, "Attachment not found.");
  }
  const filePath = path.resolve(storageDirectory, storageKey);
  if (!filePath.startsWith(`${path.resolve(storageDirectory)}${path.sep}`)) {
    return respondError(res, 404, "Attachment not found.");
  }
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
  } catch (error) {
    if (error.code === "ENOENT") return respondError(res, 404, "Attachment not found.");
    throw error;
  }
  res.setHeader("Content-Type", attachment.mimeType);
  res.setHeader("Content-Length", attachment.size);
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${attachment.originalName.replace(/[^ -~]/g, "_").replace(/["\\\r\n]/g, "_")}"`,
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  const stream = fs.createReadStream(filePath);
  stream.on("error", (error) => {
    console.error("Support attachment stream error:", error);
    if (res.headersSent) return res.destroy(error);
    return respondError(res, 404, "Attachment not found.");
  });
  return stream.pipe(res);
};

const GetCustomerActivity = async (req, res) => {
  const actor = actorFromRequest(req);
  if (!actor || actor.role !== "user") {
    return respondError(res, 401, "A customer account is required.");
  }
  const { tickets, history } = await collections();
  const ownedTickets = await tickets
    .find({ userId: actor.id }, { projection: { _id: 1, ticketNumber: 1 } })
    .toArray();
  const ticketNumbers = new Map(
    ownedTickets.map((ticket) => [ticket._id.toHexString(), ticket.ticketNumber]),
  );
  const events = await history
    .find({
      ticketId: { $in: ownedTickets.map((ticket) => ticket._id) },
      changedByRole: "admin",
      action: {
        $in: [
          "message_added",
          "status_changed",
          "priority_changed",
          "closed",
          "reopened",
        ],
      },
    })
    .sort({ createdAt: -1, _id: -1 })
    .limit(20)
    .toArray();
  return res.json({
    success: true,
    activity: events.map((event) => ({
      _id: event._id,
      ticketId: event.ticketId,
      ticketNumber: ticketNumbers.get(event.ticketId.toHexString()),
      action: event.action,
      oldValue: event.oldValue,
      newValue: event.newValue,
      createdAt: event.createdAt,
    })),
  });
};

const GetAdminActivity = async (_req, res) => {
  const { tickets, history, users } = await collections();
  const events = await history
    .find({
      action: {
        $in: [
          "created",
          "message_added",
          "internal_note_added",
          "status_changed",
          "priority_changed",
          "closed",
          "reopened",
        ],
      },
    })
    .sort({ createdAt: -1, _id: -1 })
    .limit(20)
    .toArray();
  const activity = await Promise.all(
    events.map(async (event) => {
      const [ticket, actor] = await Promise.all([
        tickets.findOne(
          { _id: event.ticketId },
          { projection: { ticketNumber: 1, subject: 1, userId: 1 } },
        ),
        users.findOne(
          { _id: event.changedBy },
          { projection: { username: 1 } },
        ),
      ]);
      const customer = ticket?.userId
        ? await users.findOne(
            { _id: ticket.userId },
            { projection: { username: 1 } },
          )
        : null;
      return {
        _id: event._id,
        ticketId: event.ticketId,
        ticketNumber: ticket?.ticketNumber || "",
        subject: ticket?.subject || "",
        customerName: customer?.username || "Customer",
        actorName: actor?.username || "Admin",
        actorRole: event.changedByRole,
        action: event.action,
        createdAt: event.createdAt,
      };
    }),
  );
  return res.json({ success: true, activity });
};

module.exports = {
  CreateTicket,
  GetMyTickets,
  GetCustomerTicket,
  ReopenCustomerTicket,
  GetAdminTickets,
  GetAdminTicket,
  AddInternalNote,
  UpdateTicketStatus,
  UpdateTicketPriority,
  GetAdminAnalytics,
  GetTicketAttachment,
  GetCustomerActivity,
  GetAdminActivity,
};
