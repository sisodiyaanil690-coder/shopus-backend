const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ObjectId } = require("mongodb");

const category = { _id: new ObjectId(), name: "Footwear" };
const womenCategory = { _id: new ObjectId(), name: "Women's Clothing" };
const brand = { _id: new ObjectId(), name: "Nike" };
const zaraBrand = { _id: new ObjectId(), name: "Zara" };
const product = { _id: new ObjectId(), name: "Nike Air Max 90" };
const zaraProduct = {
    _id: new ObjectId(),
    name: "Zara Red Vanilla",
    brand: zaraBrand._id,
    category: new ObjectId(),
    color: "White",
    price: "2500"
};
const adidasProduct = {
    _id: new ObjectId(),
    name: "Adidas Ultraboost Light",
    brand: new ObjectId(),
    category: category._id,
    price: "4200"
};
const catalogProducts = [product, zaraProduct, adidasProduct];
const aggregateFilters = [];
const aggregatePipelines = [];

const db = {
    collection(name) {
        if (name === "category") {
            return {
                find: () => ({ toArray: async () => [category, womenCategory] })
            };
        }

        if (name === "Brand") {
            return {
                find: () => ({ toArray: async () => [brand, zaraBrand] })
            };
        }

        if (name === "Products") {
            return {
                find(query) {
                    const nameConditions = query.$or ||
                        (query.$and || []).find(condition => condition.$or)?.$or ||
                        [];
                    return {
                        project() { return this; },
                        limit() { return this; },
                        toArray: async () => {
                            const patterns = nameConditions.map(({ name }) =>
                                new RegExp(name.$regex, name.$options)
                            );

                            return catalogProducts.filter(candidate =>
                                patterns.some(pattern => pattern.test(candidate.name))
                            );
                        }
                    };
                },
                aggregate(pipeline) {
                    aggregateFilters.push(pipeline[0].$match);
                    aggregatePipelines.push(pipeline);
                    return { toArray: async () => [] };
                }
            };
        }

        throw new Error(`Unexpected collection: ${name}`);
    }
};

const configPath = require.resolve("../src/config/mongodb");
require.cache[configPath] = {
    id: configPath,
    filename: configPath,
    loaded: true,
    exports: { MongodbData: async () => db }
};

const {
    ExtractSearchIntent,
    SearchProducts,
    SearchProductsPage,
    SearchAlternativeProducts
} = require("../src/service/productSearch.service");

test("detects catalog products alongside brand, category, and budget", async () => {
    const intent = await ExtractSearchIntent(
        "show me Nike Air Max 90 shoes under 5000"
    );

    assert.equal(intent.productName, product.name);
    assert.equal(String(intent.productId), String(product._id));
    assert.equal(intent.category, category.name);
    assert.equal(intent.brand, brand.name);
    assert.equal(intent.budget, 5000);
    assert.equal(intent.productQuery, "air max 90");

    const productOnlyIntent = await ExtractSearchIntent("Nike Air Max 90");
    assert.equal(productOnlyIntent.productName, product.name);
    assert.equal(productOnlyIntent.budget, null);
});

test("keeps partial product names broad and detects partial brands and category IDs", async () => {
    const partialProductIntent = await ExtractSearchIntent("show me air max");
    assert.equal(partialProductIntent.productName, null);
    assert.equal(partialProductIntent.productId, null);
    assert.equal(partialProductIntent.productQuery, "air max");

    await SearchProducts(partialProductIntent);
    const partialFilter = aggregateFilters.at(-1);
    assert.equal(partialFilter._id, undefined);
    assert.ok(partialFilter.$and.some(condition =>
        condition.name &&
        new RegExp(condition.name.$regex, "i").test("Nike Air Max 90")
    ));
    assert.ok(partialFilter.$and.some(condition =>
        condition.name &&
        new RegExp(condition.name.$regex, "i").test("Nike Air Max 90")
    ));

    const partialBrandIntent = await ExtractSearchIntent("show Nik products");
    assert.equal(partialBrandIntent.brand, brand.name);
    assert.equal(partialBrandIntent.productQuery, null);

    const colorNameProductIntent = await ExtractSearchIntent(
        "show Zara Red Vanilla"
    );
    assert.equal(colorNameProductIntent.productName, zaraProduct.name);
    assert.equal(colorNameProductIntent.color, null);

    const categoryIdIntent = await ExtractSearchIntent(
        `show products in ${category._id}`
    );
    assert.equal(String(categoryIdIntent.categoryId), String(category._id));
    assert.equal(categoryIdIntent.productQuery, null);

    const categoryNameIntent = await ExtractSearchIntent("show women's clothing");
    assert.equal(categoryNameIntent.category, womenCategory.name);
    const genderSpecificIntent = await ExtractSearchIntent("show men's clothing");
    assert.equal(genderSpecificIntent.category, null);
    assert.equal(genderSpecificIntent.productQuery, "men");

    const colorIntent = await ExtractSearchIntent("show me black shoes");
    assert.equal(colorIntent.color, "black");
    await SearchProducts(colorIntent);
    assert.deepEqual(aggregateFilters.at(-1).color, {
        $regex: "(^|[^a-z0-9])black([^a-z0-9]|$)",
        $options: "i"
    });
});

test("supports misspelled name terms and paginated result metadata", async () => {
    const typoIntent = await ExtractSearchIntent("find Samsng Galaxy");
    assert.equal(typoIntent.productQuery, "samsng galaxy");
    await SearchProducts(typoIntent);

    const nameConditions = aggregateFilters.at(-1).$and
        .filter(condition => condition.name)
        .map(condition => condition.name.$regex);
    assert.ok(new RegExp(nameConditions[0], "i").test("Samsung Galaxy S24"));

    const pageIntent = await ExtractSearchIntent("Nike Air Max 90");
    const pageResult = await SearchProductsPage(pageIntent, {
        page: 2,
        pageSize: 5
    });
    assert.deepEqual(pageResult, { products: [], total: 0 });

    const pipeline = aggregatePipelines.at(-1);
    const facet = pipeline.find(stage => stage.$facet).$facet;
    assert.ok(facet.products.some(stage => stage.$skip === 5));
    assert.ok(facet.products.some(stage => stage.$limit === 5));
});

test("extracts budget variants without confusing product names for a budget", async () => {
    const underBudgetIntent = await ExtractSearchIntent(
        "show me Nike Air Max 90 under Rs. 1,000"
    );
    assert.equal(underBudgetIntent.budget, 1000);
    assert.equal(underBudgetIntent.productName, product.name);

    const maximumBudgetIntent = await ExtractSearchIntent(
        "products within maximum budget ₹2,500"
    );
    assert.equal(maximumBudgetIntent.budget, 2500);
});

test("extracts review criteria, applies thresholds, and ranks by stored review counts", async () => {
    const highRatingIntent = await ExtractSearchIntent(
        "Show me shoes with 4 or more stars"
    );
    assert.equal(highRatingIntent.minRating, 4);
    assert.equal(highRatingIntent.reviewRanking, "best_rated");
    await SearchProducts(highRatingIntent);

    const ratingFilter = aggregateFilters.at(-1);
    assert.ok(ratingFilter.$and.some(condition =>
        condition.$expr?.$gte?.[0]?.$convert?.input === "$rating" &&
        condition.$expr.$gte[1] === 4
    ));
    assert.ok(aggregatePipelines.at(-1).some(stage =>
        stage.$sort?.confidenceAdjustedRating === -1
    ));

    const noReviewsIntent = await ExtractSearchIntent(
        "Show me products that have no reviews"
    );
    assert.equal(noReviewsIntent.reviewRanking, "no_reviews");
    assert.equal(noReviewsIntent.productQuery, null);
    await SearchProducts(noReviewsIntent);
    assert.ok(aggregateFilters.at(-1).$and.some(condition =>
        condition.$expr?.$eq?.[0]?.$convert?.input === "$reviews"
    ));

    const mostReviewedIntent = await ExtractSearchIntent(
        "Show me the most reviewed products"
    );
    assert.equal(mostReviewedIntent.reviewRanking, "most_reviewed");
    assert.equal(mostReviewedIntent.productQuery, null);
    await SearchProducts(mostReviewedIntent);
    assert.ok(aggregatePipelines.at(-1).some(stage =>
        stage.$sort?.numericReviews === -1
    ));

    const budgetReviewIntent = await ExtractSearchIntent(
        "Show me shoes under ₹2000 with good reviews"
    );
    assert.equal(budgetReviewIntent.category, category.name);
    assert.equal(budgetReviewIntent.budget, 2000);
    assert.equal(budgetReviewIntent.minRating, 4);
    assert.equal(budgetReviewIntent.productQuery, null);
});

test("finds two named, available catalog products for review comparisons", async () => {
    const intent = await ExtractSearchIntent(
        "Compare Nike Air Max 90 with Adidas Ultraboost based on reviews"
    );

    assert.equal(intent.comparison, true);
    assert.deepEqual(
        intent.comparisonProductIds.map(String),
        [String(product._id), String(adidasProduct._id)]
    );
    await SearchProducts(intent);

    const comparisonFilter = aggregateFilters.at(-1);
    assert.deepEqual(
        comparisonFilter._id.$in.map(String),
        [String(product._id), String(adidasProduct._id)]
    );
});

test("uses detected product for exact search but relaxes it for alternatives", async () => {
    const intent = await ExtractSearchIntent(
        "show me Nike Air Max 90 shoes under 5000"
    );

    await SearchProducts(intent);
    const exactFilter = aggregateFilters.at(-1);
    const exactPipeline = aggregatePipelines.at(-1);
    assert.equal(String(exactFilter._id), String(product._id));
    assert.equal(String(exactFilter.category.$in[0]), String(category._id));
    assert.ok(exactFilter.category.$in.some(value =>
        value instanceof RegExp && value.test(category.name)
    ));
    assert.equal(String(exactFilter.brand.$in[0]), String(brand._id));
    assert.ok(exactFilter.brand.$in.some(value =>
        value instanceof RegExp && value.test(brand.name)
    ));
    const availabilityConditions = exactFilter.$and[1].$or;
    assert.ok(availabilityConditions.some(condition =>
        condition.isAvailable && condition.isAvailable.$exists === false
    ));
    assert.ok(availabilityConditions.some(condition =>
        condition.isAvailable === null
    ));
    assert.ok(exactPipeline.some(stage => stage.$lookup &&
        stage.$lookup.from === "Brand"
    ));
    assert.ok(exactPipeline.some(stage => stage.$lookup &&
        stage.$lookup.from === "category"
    ));
    assert.ok(exactPipeline.some(stage => stage.$addFields &&
        stage.$addFields.brandName && stage.$addFields.categoryName
    ));
    assert.equal(exactPipeline.some(stage => stage.$limit), false);

    const alternativeStart = aggregateFilters.length;
    await SearchAlternativeProducts(intent);
    const alternativeFilters = aggregateFilters.slice(alternativeStart);

    assert.ok(alternativeFilters.length > 0);
    assert.ok(alternativeFilters.every(filter => !filter._id && !filter.name));
});
