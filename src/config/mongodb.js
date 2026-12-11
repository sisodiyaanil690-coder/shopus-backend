const { MongoClient } = require("mongodb");

require("dotenv").config();

let dbPromise;
let mongoClient;

const MongodbData = async () => {
    const isTest = process.env.NODE_ENV === "test";
    const url = isTest ? process.env.MONGODB_TEST_URI : process.env.URL;
    const databaseName = isTest
        ? process.env.MONGODB_TEST_DB_NAME
        : process.env.MONGODB_DB_NAME || "Ecommerce";

    if (isTest && !/^shopus_auth_test_[a-z0-9_]+$/.test(databaseName || "")) {
        throw new Error("MONGODB_TEST_DB_NAME must use the isolated shopus_auth_test_ prefix");
    }
    if (!url) {
        throw new Error(isTest
            ? "MONGODB_TEST_URI is not configured"
            : "MongoDB URL is not configured");
    }

    if (!dbPromise) {
        dbPromise = MongoClient.connect(url)
            .then((client) => {
                mongoClient = client;
                console.info("Connected to MongoDB");
                return client.db(databaseName);
            })
            .catch((error) => {
                dbPromise = undefined;
                mongoClient = undefined;
                throw error;
            });
    }

    return dbPromise;
};

const CloseMongoConnection = async () => {
    if (mongoClient) {
        await mongoClient.close();
        mongoClient = undefined;
        dbPromise = undefined;
    }
};

module.exports = { MongodbData, CloseMongoConnection };
