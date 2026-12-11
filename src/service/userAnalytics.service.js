
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

const GetUserOrderAnalytics = async (userId) => {
    const db = await MongodbData();

    const userObjectId = ObjectId.isValid(String(userId))
        ? new ObjectId(String(userId))
        : null;
    const userIds = [userId];
    if (userObjectId) {
        userIds.push(userObjectId);
    }
    const result = await db.collection("Orders").aggregate([
        {
            $match: {
                userId: { $in: userIds }
            }
        },
        {
            $addFields: {
                normalizedOrderStatus: {
                    $toLower: {
                        $convert: {
                            input: "$orderStatus",
                            to: "string",
                            onError: "",
                            onNull: ""
                        }
                    }
                },
                normalizedPaymentStatus: {
                    $toLower: {
                        $convert: {
                            input: "$paymentStatus",
                            to: "string",
                            onError: "",
                            onNull: ""
                        }
                    }
                }
            }
        },
        {
            $group: {
                _id: null,

                totalOrders: { $sum: 1 },

                deliveredOrders: {
                    $sum: {
                        $cond: [
                            { $eq: ["$normalizedOrderStatus", "delivered"] },
                            1,
                            0
                        ]
                    }
                },

                pendingOrders: {
                    $sum: {
                        $cond: [
                            {
                                $in: [
                                    "$normalizedOrderStatus",
                                    ["placed", "processing", "shipped"]
                                ]
                            },
                            1,
                            0
                        ]
                    }
                },

                cancelledOrders: {
                    $sum: {
                        $cond: [
                            { $eq: ["$normalizedOrderStatus", "cancelled"] },
                            1,
                            0
                        ]
                    }
                },

                paidOrders: {
                    $sum: {
                        $cond: [
                            { $eq: ["$normalizedPaymentStatus", "paid"] },
                            1,
                            0
                        ]
                    }
                },

                pendingPayments: {
                    $sum: {
                        $cond: [
                            { $eq: ["$normalizedPaymentStatus", "pending"] },
                            1,
                            0
                        ]
                    }
                },

                totalSpent: {
                    $sum: {
                        $cond: [
                            {
                                $and: [
                                    { $eq: ["$normalizedPaymentStatus", "paid"] },
                                    { $ne: ["$normalizedOrderStatus", "cancelled"] }
                                ]
                            },
                            { $ifNull: ["$grandTotal", 0] },
                            0
                        ]
                    }
                }
            }
        },
        {
            $project: {
                _id: 0,
                totalOrders: 1,
                deliveredOrders: 1,
                pendingOrders: 1,
                cancelledOrders: 1,
                paidOrders: 1,
                pendingPayments: 1,
                totalSpent: 1
            }
        }
    ]).toArray();

    return result[0] || {
        totalOrders: 0,
        deliveredOrders: 0,
        pendingOrders: 0,
        cancelledOrders: 0,
        paidOrders: 0,
        pendingPayments: 0,
        totalSpent: 0
    };
};

module.exports = {
    GetUserOrderAnalytics
};
