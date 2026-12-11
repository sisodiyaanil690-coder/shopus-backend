
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let Fetchprofileseller = async (req, res) => {
    try {
        let seller = req.user

        return res.status(200).send({ status: true, message: "seller profile fetched successfully.", seller })

    } catch (error) {
        console.error("Failed to fetch seller profile:", error);
        return res.status(500).send({
            success: false,
            message: "Internal server error",
        });

    }
}

let FetchSellerOrderCount = async (req, res) => {
    try {
        const requestedPage = req.query.page === undefined ? 1 : Number(req.query.page);
        if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
            return res.status(400).send({
                success: false,
                message: "Invalid page number",
            });
        }

        const pageSize = 50;
        let db = await MongodbData();

        let sellerId = String(req.user._id);
        let sellerIds = [sellerId];
        let sellerIdLookup = new Set([sellerId]);

        if (ObjectId.isValid(sellerId)) {
            const sellerObjectId = new ObjectId(sellerId);
            sellerIds.push(sellerObjectId);
            sellerIdLookup.add(String(sellerObjectId));
        }

        let products = await db
            .collection("Products")
            .find(
                { sellerId: { $in: sellerIds } },
                { projection: { _id: 1 } }
            )
            .toArray();

        let productIds = products.flatMap((product) => [
            product._id,
            String(product._id),
        ]);
        let productIdLookup = new Set(productIds.map(String));

        let orderItemConditions = [
            { sellerId: { $in: sellerIds } }
        ];

        if (productIds.length > 0) {
            orderItemConditions.push({
                sellerId: null,
                productId: { $in: productIds }
            });
        }

        let orderQuery = {
            items: {
                $elemMatch: {
                    $or: orderItemConditions
                }
            }
        };

        const ordersCollection = db.collection("Orders");
        const orderCount = await ordersCollection.countDocuments(orderQuery);
        const totalPages = Math.max(1, Math.ceil(orderCount / pageSize));
        const page = Math.min(requestedPage, totalPages);
        const orders = await ordersCollection
            .find(orderQuery, {
                projection: {
                    _id: 1,
                    createdAt: 1,
                    add_At: 1,
                    orderStatus: 1,
                    "address.name": 1,
                    "address.phone": 1,
                    "address.address": 1,
                    "address.city": 1,
                    "address.state": 1,
                    "address.pincode": 1,
                    paymentMethod: 1,
                    paymentStatus: 1,
                    items: 1,
                },
            })
            .sort({ createdAt: -1 })
            .skip((page - 1) * pageSize)
            .limit(pageSize)
            .toArray();

        const sellerOrders = orders.map((order) => {
            const address = order.address && typeof order.address === "object"
                ? order.address
                : {};
            const sellerItems = (order.items || [])
                .filter((item) =>
                    (item.sellerId != null && sellerIdLookup.has(String(item.sellerId))) ||
                    (item.sellerId == null && productIdLookup.has(String(item.productId)))
                )
                .map((item) => ({
                    productId: item.productId,
                    name: item.name,
                    imgurl: item.imgurl,
                    quantity: item.quantity,
                    price: item.price,
                    total: item.total,
                }));

            return {
                _id: order._id,
                createdAt: order.createdAt,
                add_At: order.add_At,
                orderStatus: order.orderStatus,
                address: {
                    name: address.name,
                    phone: address.phone,
                    address: address.address,
                    city: address.city,
                    state: address.state,
                    pincode: address.pincode,
                },
                paymentMethod: order.paymentMethod,
                paymentStatus: order.paymentStatus,
                items: sellerItems,
            };
        });

        return res.status(200).send({
            success: true,
            message: "Seller orders fetched successfully",
            orderCount,
            page,
            pageSize,
            totalPages,
            orders: sellerOrders,
        });

    } catch (error) {
        console.error("Failed to fetch seller order count:", error);

        return res.status(500).send({
            success: false,
            message: "Unable to fetch seller orders"
        });
    }
};

module.exports = { Fetchprofileseller, FetchSellerOrderCount }