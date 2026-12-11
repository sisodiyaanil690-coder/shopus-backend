const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

const LOW_STOCK_THRESHOLD = 5;
const ORDER_STATUSES = [
  "Placed",
  "Processing",
  "Shipped",
  "Delivered",
  "Completed",
  "Cancellation Requested",
  "Cancelled",
  "Refund Requested",
];
const PENDING_ORDER_STATUSES = new Set([
  "Placed",
  "Processing",
  "Shipped",
  "Cancellation Requested",
  "Refund Requested",
]);

const safeCustomer = (user) => {
  if (!user) return null;
  const { _id, username, email, phone, profile, role } = user;
  return { _id, username, email, phone, profile, role };
};

const findCustomer = async (users, userId) => {
  if (!userId) return null;
  if (ObjectId.isValid(String(userId))) {
    const user = await users.findOne({ _id: new ObjectId(String(userId)) });
    if (user) return safeCustomer(user);
  }
  const user = await users.findOne({ _id: userId });
  return safeCustomer(user);
};

const getAdminCommerceDashboard = async (req, res) => {
  try {
    const db = await MongodbData();
    const ordersCollection = db.collection("Orders");
    const [products, totalUsers, totalAdmins, totalSellers, totalOrders,
      pendingOrders, completedOrders, revenueRows, totalContactRequests,
      newContactRequests, inProgressContactRequests, resolvedContactRequests] = await Promise.all([
      db.collection("Products")
        .find({}, { projection: { qty: 1, isAvailable: 1 } })
        .toArray(),
      db.collection("users").countDocuments({ role: "user" }),
      db.collection("users").countDocuments({ role: "admin" }),
      db.collection("users").countDocuments({ role: "seller" }),
      ordersCollection.countDocuments({}),
      ordersCollection.countDocuments({
        $or: [
          { orderStatus: { $in: [...PENDING_ORDER_STATUSES] } },
          { orderStatus: { $exists: false } },
          { orderStatus: null },
        ],
      }),
      ordersCollection.countDocuments({
        orderStatus: { $in: ["Delivered", "Completed"] },
      }),
      ordersCollection.aggregate([
        { $match: { paymentStatus: "Paid" } },
        {
          $group: {
            _id: null,
            total: {
              $sum: {
                $convert: {
                  input: "$grandTotal",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
            },
          },
        },
      ]).toArray(),
      db.collection("ContactRequests").countDocuments({}),
      db.collection("ContactRequests").countDocuments({ status: "New" }),
      db.collection("ContactRequests").countDocuments({ status: "In Progress" }),
      db.collection("ContactRequests").countDocuments({ status: "Resolved" }),
    ]);

    const stockLevels = products.map((product) => {
      const quantity = Number(product.qty);
      const normalizedAvailability = String(product.isAvailable ?? "")
        .trim()
        .toLowerCase();
      return {
        quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 0,
        unavailable: [false, "false", "0", "unavailable"].includes(
          typeof product.isAvailable === "boolean"
            ? product.isAvailable
            : normalizedAvailability,
        ),
      };
    });
    const revenue = Number(revenueRows[0]?.total || 0);

    return res.status(200).send({
      success: true,
      stats: {
        products: {
          total: products.length,
          available: stockLevels.filter(
            (item) => item.quantity > 0 && !item.unavailable,
          ).length,
          outOfStock: stockLevels.filter(
            (item) => item.quantity === 0 || item.unavailable,
          ).length,
          lowStock: stockLevels.filter(
            (item) =>
              item.quantity > 0 &&
              item.quantity <= LOW_STOCK_THRESHOLD &&
              !item.unavailable,
          ).length,
          lowStockThreshold: LOW_STOCK_THRESHOLD,
        },
        users: {
          total: totalUsers,
          admins: totalAdmins,
          sellers: totalSellers,
        },
        orders: {
          total: totalOrders,
          pending: pendingOrders,
          completed: completedOrders,
          revenue,
        },
        contactRequests: {
          total: totalContactRequests,
          new: newContactRequests,
          inProgress: inProgressContactRequests,
          resolved: resolvedContactRequests,
        },
      },
    });
  } catch (error) {
    console.error("Admin commerce dashboard error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch commerce dashboard statistics",
    });
  }
};

const getAdminOrders = async (req, res) => {
  try {
    const page = Number.parseInt(req.query.page, 10) || 1;
    const limit = Number.parseInt(req.query.limit, 10) || 20;
    if (page < 1 || limit < 1 || limit > 100) {
      return res.status(400).send({
        success: false,
        message: "Invalid pagination values",
      });
    }

    const filter = {};
    if (req.query.status) {
      if (!ORDER_STATUSES.includes(req.query.status)) {
        return res.status(400).send({
          success: false,
          message: "Invalid order status filter",
        });
      }
      filter.orderStatus = req.query.status;
    }
    if (req.query.paymentStatus) {
      if (!["Pending", "Paid"].includes(req.query.paymentStatus)) {
        return res.status(400).send({
          success: false,
          message: "Invalid payment status filter",
        });
      }
      filter.paymentStatus = req.query.paymentStatus;
    }
    if (req.query.q !== undefined) {
      const query = String(req.query.q).trim().slice(0, 100);
      if (query) {
        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const searchConditions = [
          { "address.name": { $regex: escaped, $options: "i" } },
          { "address.phone": { $regex: escaped, $options: "i" } },
        ];
        if (ObjectId.isValid(query)) {
          searchConditions.push({ _id: new ObjectId(query) });
        }
        filter.$or = searchConditions;
      }
    }

    const db = await MongodbData();
    const ordersCollection = db.collection("Orders");
    const [orders, total] = await Promise.all([
      ordersCollection
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      ordersCollection.countDocuments(filter),
    ]);
    const customerIds = [
      ...new Set(
        orders
          .map((order) => order.userId)
          .filter(Boolean)
          .map((userId) => String(userId)),
      ),
    ];
    const lookupIds = customerIds.flatMap((userId) =>
      ObjectId.isValid(userId) ? [new ObjectId(userId), userId] : [userId],
    );
    const customers = lookupIds.length
      ? await db.collection("users")
          .find(
            { _id: { $in: lookupIds } },
            { projection: { username: 1, email: 1 } },
          )
          .toArray()
      : [];
    const customersById = new Map(
      customers.map((customer) => [String(customer._id), customer]),
    );
    const ordersWithCustomerEmail = orders.map((order) => ({
      ...order,
      customerEmail:
        customersById.get(String(order.userId))?.email || "",
    }));

    return res.status(200).send({
      success: true,
      orders: ordersWithCustomerEmail,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error("Admin orders fetch error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch orders",
    });
  }
};

const getAdminOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!ObjectId.isValid(orderId)) {
      return res.status(400).send({ success: false, message: "Invalid order id" });
    }
    const db = await MongodbData();
    const order = await db.collection("Orders").findOne({
      _id: new ObjectId(orderId),
    });
    if (!order) {
      return res.status(404).send({ success: false, message: "Order not found" });
    }
    const customer = await findCustomer(db.collection("users"), order.userId);
    return res.status(200).send({ success: true, order, customer });
  } catch (error) {
    console.error("Admin order details error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch order details",
    });
  }
};

const updateAdminOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, note } = req.body || {};
    if (!ObjectId.isValid(orderId)) {
      return res.status(400).send({ success: false, message: "Invalid order id" });
    }
    if (!ORDER_STATUSES.includes(status)) {
      return res.status(400).send({ success: false, message: "Invalid order status" });
    }
    if (note !== undefined && (typeof note !== "string" || note.length > 500)) {
      return res.status(400).send({ success: false, message: "Invalid status note" });
    }

    const db = await MongodbData();
    const orders = db.collection("Orders");
    const id = new ObjectId(orderId);
    const order = await orders.findOne({ _id: id });
    if (!order) {
      return res.status(404).send({ success: false, message: "Order not found" });
    }
    const changedAt = new Date();
    const historyEntry = {
      action: "status_changed",
      from: order.orderStatus || "Placed",
      to: status,
      note: note?.trim() || "",
      changedAt,
      changedBy: new ObjectId(String(req.user._id)),
    };
    await orders.updateOne(
      { _id: id },
      {
        $set: { orderStatus: status, updatedAt: changedAt },
        $push: { history: historyEntry },
      },
    );
    const updatedOrder = await orders.findOne({ _id: id });
    return res.status(200).send({
      success: true,
      message: "Order status updated",
      order: updatedOrder,
    });
  } catch (error) {
    console.error("Admin order status update error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to update order status",
    });
  }
};

const getAdminSellerProducts = async (req, res) => {
  try {
    const { sellerId } = req.params;
    if (!ObjectId.isValid(sellerId)) {
      return res.status(400).send({ success: false, message: "Invalid seller id" });
    }
    const db = await MongodbData();
    const seller = await db.collection("users").findOne({
      _id: new ObjectId(sellerId),
      role: "seller",
    }, { projection: { password: 0 } });
    if (!seller) {
      return res.status(404).send({ success: false, message: "Seller not found" });
    }
    const products = await db.collection("Products").find({
      sellerId: new ObjectId(sellerId),
    }).toArray();
    return res.status(200).send({ success: true, products });
  } catch (error) {
    console.error("Admin seller products error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch seller products",
    });
  }
};

module.exports = {
  getAdminCommerceDashboard,
  getAdminOrders,
  getAdminOrder,
  updateAdminOrderStatus,
  getAdminSellerProducts,
};
