
const { MongodbData } = require("../config/mongodb");

// =====================================
// DATE RANGE HELPER (INDIA TIMEZONE)
// =====================================

const getIndiaDateRange = (period) => {
    const now = new Date();

    // Convert current time into India local date parts.
    const indiaTime = new Date(
        now.getTime() + (330 * 60 * 1000)
    );

    const year = indiaTime.getUTCFullYear();
    const month = indiaTime.getUTCMonth();
    const date = indiaTime.getUTCDate();
    const day = indiaTime.getUTCDay();

    let startDate;
    let endDate;

    if (period === "today") {
        startDate = new Date(
            Date.UTC(year, month, date) - 330 * 60 * 1000
        );

        endDate = new Date(
            Date.UTC(year, month, date + 1) - 330 * 60 * 1000
        );
    }

    else if (period === "yesterday") {
        startDate = new Date(
            Date.UTC(year, month, date - 1) - 330 * 60 * 1000
        );

        endDate = new Date(
            Date.UTC(year, month, date) - 330 * 60 * 1000
        );
    }

    else if (period === "thisWeek") {
        // Monday is the first day of the week.
        const daysFromMonday = (day + 6) % 7;

        startDate = new Date(
            Date.UTC(year, month, date - daysFromMonday) -
            330 * 60 * 1000
        );

        endDate = new Date(
            Date.UTC(year, month, date - daysFromMonday + 7) -
            330 * 60 * 1000
        );
    }

    else if (period === "thisMonth") {
        startDate = new Date(
            Date.UTC(year, month, 1) - 330 * 60 * 1000
        );

        endDate = new Date(
            Date.UTC(year, month + 1, 1) - 330 * 60 * 1000
        );
    }

    else {
        throw new Error("Invalid analytics period.");
    }

    return { startDate, endDate };
};


// =====================================
// GET SELLER SALES FOR DATE RANGE
// =====================================

const GetSellerSalesByDate = async (sellerId, period) => {
    try {
        const db = await MongodbData();

        if (!sellerId) {
            throw new Error("Seller ID is required");
        }

        const { startDate, endDate } = getIndiaDateRange(period);

        const orders = await db.collection("Orders").aggregate([
            {
                $match: {
                    createdAt: {
                        $gte: startDate,
                        $lt: endDate
                    }
                }
            },
            {
                $unwind: "$items"
            },
            {
                $match: {
                    "items.sellerId": String(sellerId)
                }
            },
            {
                $group: {
                    _id: "$_id",
                    quantity: {
                        $sum: {
                            $ifNull: ["$items.quantity", 0]
                        }
                    },
                    revenue: {
                        $sum: {
                            $ifNull: ["$items.total", 0]
                        }
                    },
                    orderStatus: {
                        $first: "$orderStatus"
                    },
                    paymentStatus: {
                        $first: "$paymentStatus"
                    }
                }
            }
        ]).toArray();

        let totalOrders = orders.length;
        let totalProductsSold = 0;
        let totalRevenue = 0;

        orders.forEach(order => {
            totalProductsSold += order.quantity || 0;
            totalRevenue += order.revenue || 0;
        });

        return {
            period,
            startDate,
            endDate,
            totalOrders,
            totalProductsSold,
            totalRevenue
        };

    } catch (error) {
        console.error("Seller Date-wise Analytics Error:", error);
        throw error;
    }
};


// =====================================
// GET ALL DATE-WISE SELLER ANALYTICS
// =====================================

const GetSellerDateWiseAnalytics = async (sellerId) => {
    try {
        const [
            today,
            yesterday,
            thisWeek,
            thisMonth
        ] = await Promise.all([
            GetSellerSalesByDate(sellerId, "today"),
            GetSellerSalesByDate(sellerId, "yesterday"),
            GetSellerSalesByDate(sellerId, "thisWeek"),
            GetSellerSalesByDate(sellerId, "thisMonth")
        ]);

        return {
            today,
            yesterday,
            thisWeek,
            thisMonth
        };

    } catch (error) {
        console.error("Get Seller Date-wise Analytics Error:", error);
        throw error;
    }
};


// =====================================
// EXISTING SELLER ANALYTICS
// =====================================

const GetSellerAnalytics = async (sellerId) => {
    try {
        const db = await MongodbData();

        if (!sellerId) {
            throw new Error("Seller ID is required");
        }

        sellerId = String(sellerId);

        const sellerOrders = await db.collection("Orders").aggregate([
            { $unwind: "$items" },
            { $match: { "items.sellerId": sellerId } },
            {
                $group: {
                    _id: "$_id",
                    orderStatus: { $first: "$orderStatus" },
                    paymentStatus: { $first: "$paymentStatus" },
                    quantity: {
                        $sum: { $ifNull: ["$items.quantity", 0] }
                    },
                    revenue: {
                        $sum: { $ifNull: ["$items.total", 0] }
                    }
                }
            }
        ]).toArray();

        let totalOrders = sellerOrders.length;
        let totalProductsSold = 0;
        let totalRevenue = 0;

        const orderStatusBreakdown = {};
        const paymentStatusBreakdown = {};

        sellerOrders.forEach(order => {
            totalProductsSold += order.quantity || 0;
            totalRevenue += order.revenue || 0;

            const status = String(order.orderStatus || "Unknown");
            const paymentStatus = String(order.paymentStatus || "Unknown");

            orderStatusBreakdown[status] =
                (orderStatusBreakdown[status] || 0) + 1;

            paymentStatusBreakdown[paymentStatus] =
                (paymentStatusBreakdown[paymentStatus] || 0) + 1;
        });

        const bestSellingProducts = await db.collection("Orders").aggregate([
            { $unwind: "$items" },
            { $match: { "items.sellerId": sellerId } },
            {
                $group: {
                    _id: "$items.productId",
                    productName: { $first: "$items.name" },
                    totalQuantitySold: {
                        $sum: { $ifNull: ["$items.quantity", 0] }
                    },
                    totalSales: {
                        $sum: { $ifNull: ["$items.total", 0] }
                    }
                }
            },
            { $sort: { totalQuantitySold: -1 } },
            { $limit: 5 },
            {
                $project: {
                    _id: 0,
                    productId: "$_id",
                    productName: 1,
                    totalQuantitySold: 1,
                    totalSales: 1
                }
            }
        ]).toArray();

        return {
            success: true,
            sellerId,
            totalOrders,
            totalProductsSold,
            totalRevenue,
            orderStatusBreakdown,
            paymentStatusBreakdown,
            bestSellingProducts
        };

    } catch (error) {
        console.error("Seller Analytics Error:", error);
        throw error;
    }
};


// =====================================
// EXPORT
// =====================================

module.exports = {
    GetSellerAnalytics,
    GetSellerSalesByDate,
    GetSellerDateWiseAnalytics
};
