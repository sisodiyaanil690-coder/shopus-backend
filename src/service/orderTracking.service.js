
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

// =====================================
// COMMON USER ID HELPER
// =====================================

const getUserIds = (userId) => {
    const userIds = [String(userId)];

    if (ObjectId.isValid(String(userId))) {
        userIds.push(new ObjectId(String(userId)));
    }

    return userIds;
};

// =====================================
// FORMAT ORDER DATA
// =====================================

const formatOrder = (order) => ({
    orderId: String(order._id),

    items: (order.items || []).map((item) => ({
        name: item.name || "Product",
        quantity: item.quantity || 0,
        price: item.price || 0,
        total: item.total || 0
    })),

    subtotal: order.subtotal || 0,
    shippingCharge: order.shippingCharge || 0,
    grandTotal: order.grandTotal || 0,

    paymentMethod: order.paymentMethod || "Not available",
    paymentStatus: order.paymentStatus || "Not available",
    orderStatus: order.orderStatus || "Not available",

    createdAt: order.createdAt || order.add_At || null
});

// =====================================
// GET SINGLE USER ORDER
// =====================================

const GetUserOrderTracking = async (userId, orderId = null) => {
    try {
        const db = await MongodbData();

        const filter = {
            userId: { $in: getUserIds(userId) }
        };

        if (orderId) {
            if (!ObjectId.isValid(String(orderId))) {
                return null;
            }

            filter._id = new ObjectId(String(orderId));
        }

        const order = await db.collection("Orders").findOne(
            filter,
            {
                sort: { createdAt: -1, _id: -1 }
            }
        );

        if (!order) return null;

        return formatOrder(order);

    } catch (error) {
        console.error("Get User Order Tracking Error:", error);
        throw error;
    }
};

// =====================================
// GET ALL USER ORDERS
// =====================================

const GetUserOrders = async (userId, page = 1, pageSize = 10) => {
    try {
        const db = await MongodbData();

        const safePage = Math.max(1, Number(page) || 1);
        const safePageSize = Math.min(
            50,
            Math.max(1, Number(pageSize) || 10)
        );

        const filter = {
            userId: { $in: getUserIds(userId) }
        };

        const collection = db.collection("Orders");

        const [result] = await collection.aggregate([
            {
                $match: filter
            },
            {
                $facet: {
                    metadata: [
                        { $count: "total" }
                    ],
                    orders: [
                        { $sort: { createdAt: -1, _id: -1 } },
                        { $skip: (safePage - 1) * safePageSize },
                        { $limit: safePageSize }
                    ]
                }
            }
        ]).toArray();

        const total = result?.metadata?.[0]?.total || 0;

        const orders = (result?.orders || []).map(formatOrder);

        return {
            orders,
            total,
            pagination: {
                page: safePage,
                pageSize: safePageSize,
                total,
                totalPages: Math.ceil(total / safePageSize),
                hasMore: safePage * safePageSize < total
            }
        };

    } catch (error) {
        console.error("Get User Orders Error:", error);
        throw error;
    }
};

module.exports = {
    GetUserOrderTracking,
    GetUserOrders
};
