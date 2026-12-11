const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ObjectId } = require("mongodb");

process.env.GROQ_API_KEY = "test-key";

const userId = new ObjectId();
const productId = new ObjectId();
const intent = {
    type: "product_search",
    budget: null,
    category: null,
    categoryId: null,
    color: null,
    brand: null,
    brandId: null,
    productName: null,
    productId: null,
    productQuery: "iphone"
};
const product = { _id: productId, name: "Apple iPhone 15 Pro Max" };
let activeIntent = intent;
let returnedProducts = [product];
let extractedMessage;
let extractCalls = 0;
let groqCalls = 0;
let requestedPagination;
let savedProducts;
const sellerProducts = [product];
let sellerProductTotal = 11;

const mockModule = (modulePath, exports) => {
    const resolvedPath = require.resolve(modulePath);
    require.cache[resolvedPath] = {
        id: resolvedPath,
        filename: resolvedPath,
        loaded: true,
        exports
    };
};

mockModule("../src/service/ai.service", {
    SaveChat: async (id, message, reply, savedIntent, products) => {
        savedProducts = products;
        return "chat-id";
    },
    GetUserChats: async () => [],
    DeleteUserChat: async () => true
});
mockModule("../src/service/productSearch.service", {
    ExtractSearchIntent: async (message) => {
        extractCalls += 1;
        extractedMessage = message;
        return activeIntent;
    },
    SearchProductsPage: async (searchIntent, pagination) => {
        requestedPagination = pagination;
        return { products: returnedProducts, total: 11 };
    },
    SearchRelatedProducts: async () => [],
    SearchAlternativeProducts: async () => []
});
mockModule("../src/service/groq.service", {
    UnderstandShopUsMessage: async () => {
        groqCalls += 1;
        return { intent: "product_search" };
    }
});
mockModule("../src/config/mongodb", {
    MongodbData: async () => ({
        collection: () => ({
            find: () => ({
                sort() {
                    return this;
                },
                skip() {
                    return this;
                },
                limit() {
                    return this;
                },
                toArray: async () => sellerProducts
            }),
            countDocuments: async () => sellerProductTotal
        })
    })
});
mockModule("../src/service/userAnalytics.service", {
    GetUserOrderAnalytics: async () => ({})
});
mockModule("../src/service/orderTracking.service", {
    GetUserOrderTracking: async () => null
});

const { AIChat } = require("../src/controllers/Ai.controllers");

test("answers greetings and common conversation without invoking Groq or product search", async () => {
    const callsBefore = { groq: groqCalls, extract: extractCalls };
    const replies = [
        ["Good morning", "Good morning! Welcome to ShopUs. How can I help you today?"],
        ["Hello", "Hello! Welcome to ShopUs. Are you looking for any products today?"],
        ["How are you?", "I'm doing well, thank you! I'm here to help with products, recommendations, and ShopUs questions."],
        ["Thank you", "You're welcome! Let me know if you need help finding anything."],
        ["What can you do?", "I can search and compare products, recommend items based on their ratings and review counts, and answer product and ShopUs questions."]
    ];

    for (const [message, expectedReply] of replies) {
        const response = {
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(body) {
                this.body = body;
                return this;
            }
        };
        await AIChat({ body: { message } }, response);
        assert.equal(response.statusCode, 200);
        assert.equal(response.body.reply, expectedReply);
        assert.equal(response.body.type, "conversation");
    }

    assert.equal(groqCalls, callsBefore.groq);
    assert.equal(extractCalls, callsBefore.extract);
});

test("passes name-only search intent to paginated product search", async () => {
    const originalInfo = console.info;
    console.info = () => {};
    const response = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    try {
        await AIChat({
            body: { message: "  Search for iPhone  ", page: 2, pageSize: 5 },
            user: { _id: userId }
        }, response);
    } finally {
        console.info = originalInfo;
    }

    assert.equal(response.statusCode, 200);
    assert.equal(extractedMessage, "Search for iPhone");
    assert.deepEqual(requestedPagination, { page: 2, pageSize: 5 });
    assert.equal(response.body.type, "product_search");
    assert.deepEqual(response.body.products, [product]);
    assert.deepEqual(response.body.pagination, {
        page: 2,
        pageSize: 5,
        total: 11,
        totalPages: 3,
        hasMore: true
    });
    assert.deepEqual(savedProducts, [product]);
});

test("returns only stored rating and review aggregates with recommendations", async () => {
    const reviewedProduct = {
        _id: productId,
        name: "Apple iPhone 15 Pro Max",
        price: 999,
        rating: 4.6,
        reviews: 12,
        qty: 3,
        isAvailable: true,
        imgurl: "https://shopus.test/product.jpg"
    };
    returnedProducts = [reviewedProduct];
    activeIntent = {
        ...intent,
        productQuery: null,
        minRating: 4,
        reviewRanking: "best_rated"
    };
    const response = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    await AIChat({ body: { message: "Show me best-rated products" } }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.products[0].rating, 4.6);
    assert.equal(response.body.products[0].reviewCount, 12);
    assert.match(response.body.products[0].recommendationReason, /4.6\/5 from 12 customer reviews/);
    assert.match(response.body.reply, /individual review text is not available/);

    const secondProduct = {
        ...reviewedProduct,
        _id: new ObjectId(),
        name: "Samsung Galaxy S24",
        price: 799,
        rating: 4.2,
        reviews: 4
    };
    returnedProducts = [reviewedProduct, secondProduct];
    activeIntent = {
        ...intent,
        productQuery: null,
        comparison: true,
        comparisonProductIds: [productId, secondProduct._id],
        reviewRanking: "best_rated"
    };
    const comparisonResponse = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
    await AIChat({
        body: { message: "Compare Apple iPhone 15 Pro Max with Samsung Galaxy S24" }
    }, comparisonResponse);
    assert.match(comparisonResponse.body.reply, /Apple iPhone 15 Pro Max: ₹999\.00; 4.6\/5 from 12 reviews/);
    assert.match(comparisonResponse.body.reply, /Samsung Galaxy S24: ₹799\.00; 4.2\/5 from 4 reviews/);

    returnedProducts = [product];
    activeIntent = intent;
});

test("shows catalog products for 'what products do you have' without calling Groq", async () => {
    activeIntent = {
        ...intent,
        productName: null,
        productId: null,
        productQuery: null
    };
    const callsBefore = groqCalls;
    const response = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    await AIChat({ body: { message: "What products do you have?" } }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.type, "product_search");
    assert.deepEqual(response.body.products, sellerProducts);
    assert.equal(groqCalls, callsBefore);
});

test("returns all_products for a seller's unfiltered paginated product list", async () => {
    activeIntent = {
        ...intent,
        budget: null,
        category: null,
        categoryId: null,
        color: null,
        brand: null,
        brandId: null,
        productName: null,
        productId: null,
        productQuery: null
    };
    sellerProductTotal = 11;

    const response = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    await AIChat({
        body: { message: "Show all products", page: 2, pageSize: 5 },
        user: { _id: userId, role: "seller" }
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.type, "all_products");
    assert.deepEqual(response.body.products, sellerProducts);
    assert.deepEqual(response.body.pagination, {
        page: 2,
        pageSize: 5,
        total: 11,
        totalPages: 3,
        hasMore: true
    });
});
