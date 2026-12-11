
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

const getUserObjectId = (userId) => {
    if (!ObjectId.isValid(String(userId))) {
        throw new Error("Invalid user ID.");
    }

    return new ObjectId(String(userId));
};

const SaveChat = async (userId, message, reply, intent, products) => {
    const db = await MongodbData();

    const result = await db.collection("AIChats").insertOne({
        userId: getUserObjectId(userId),
        message,
        reply,
        intent: {
            type: intent.type || "product_search",
            budget: intent.budget === undefined ? null : intent.budget,
            category: intent.category || null,
            categoryId: intent.categoryId ? String(intent.categoryId) : null,
            color: intent.color || null,
            brand: intent.brand || null,
            brandId: intent.brandId ? String(intent.brandId) : null,
            productName: intent.productName || null,
            productId: intent.productId ? String(intent.productId) : null,
            productQuery: intent.productQuery || null,
            questionType: intent.questionType || null,
            orderId: intent.orderId || null
        },
        products: products.map(product => product._id),
        createdAt: new Date(),
        updatedAt: new Date()
    });

    return result.insertedId;
};

const GetUserChats = async (userId) => {
    const db = await MongodbData();

    return await db.collection("AIChats")
        .find({
            userId: getUserObjectId(userId)
        })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
};

const DeleteUserChat = async (userId, chatId) => {
    const db = await MongodbData();

    if (!ObjectId.isValid(String(chatId))) {
        return false;
    }

    const result = await db.collection("AIChats").deleteOne({
        _id: new ObjectId(String(chatId)),
        userId: getUserObjectId(userId)
    });

    return result.deletedCount === 1;
};

module.exports = {
    SaveChat,
    GetUserChats,
    DeleteUserChat
};
