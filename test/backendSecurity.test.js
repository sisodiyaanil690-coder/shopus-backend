const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

let db;
const configPath = require.resolve("../src/config/mongodb");
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: { MongodbData: async () => db },
};

const { FetchSellerOrderCount } = require("../src/controllers/seller.controllers");
const { Deletecategory } = require("../src/controllers/Categorys.Controllers");
const { DeleteBrand } = require("../src/controllers/Brands.Controllers");
const {
  Productinsert,
  UpdateProduct,
} = require("../src/controllers/Products.Controllers");

const makeResponse = () => ({
  statusCode: null,
  body: null,
  status(statusCode) {
    this.statusCode = statusCode;
    return this;
  },
  send(body) {
    this.body = body;
    return this;
  },
});

test("seller order response contains only the seller's items and required order fields", async () => {
  const sellerId = new ObjectId();
  const otherSellerId = new ObjectId();
  const productId = new ObjectId();
  const orders = Array.from({ length: 51 }, (_, index) => ({
    _id: new ObjectId(),
    createdAt: new Date(index),
    orderStatus: "Placed",
    address: {
      name: "Buyer",
      phone: "1234567890",
      address: "Street",
      city: "City",
      state: "State",
      pincode: "123456",
      email: "private@example.com",
    },
    userId: new ObjectId(),
    paymentId: "private-transaction-id",
    grandTotal: 500,
    items: [
      {
        productId,
        sellerId: String(sellerId),
        name: "Seller item",
        imgurl: "https://shop.test/item.png",
        quantity: 1,
        price: 100,
        total: 100,
        privateNote: "not needed",
      },
      {
        productId,
        name: "Legacy seller item",
        quantity: 1,
        price: 50,
        total: 50,
      },
      {
        productId: new ObjectId(),
        sellerId: String(otherSellerId),
        name: "Other seller item",
        quantity: 1,
        price: 200,
        total: 200,
      },
    ],
  }));
  let orderQuery;
  let projection;
  db = {
    collection(name) {
      if (name === "Products") {
        return {
          find() {
            return { toArray: async () => [{ _id: productId }] };
          },
        };
      }

      return {
        countDocuments: async (query) => {
          orderQuery = query;
          return orders.length;
        },
        find(query, options) {
          orderQuery = query;
          projection = options.projection;
          let offset = 0;
          let limit = orders.length;
          return {
            sort() {
              return this;
            },
            skip(value) {
              offset = value;
              return this;
            },
            limit(value) {
              limit = value;
              return this;
            },
            toArray: async () =>
              [...orders]
                .sort((left, right) => right.createdAt - left.createdAt)
                .slice(offset, offset + limit),
          };
        },
      };
    },
  };

  const response = makeResponse();
  await FetchSellerOrderCount(
    { user: { _id: sellerId, role: "seller" }, query: { page: "2" } },
    response,
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.orderCount, 51);
  assert.equal(response.body.page, 2);
  assert.equal(response.body.totalPages, 2);
  assert.equal(response.body.orders.length, 1);
  assert.deepEqual(
    response.body.orders[0].items.map((item) => item.name),
    ["Seller item", "Legacy seller item"],
  );
  assert.equal(response.body.orders[0].paymentId, undefined);
  assert.equal(response.body.orders[0].userId, undefined);
  assert.equal(response.body.orders[0].grandTotal, undefined);
  assert.equal(response.body.orders[0].address.email, undefined);
  assert.equal(response.body.orders[0].items[0].privateNote, undefined);
  assert.equal(projection.paymentId, undefined);
  assert.equal(projection["address.email"], undefined);
  assert.ok(orderQuery.items.$elemMatch.$or.some((condition) => condition.sellerId));
});

test("seller product creation and updates cannot set rating aggregates", async () => {
  const sellerId = new ObjectId();
  const productId = new ObjectId();
  const categoryId = new ObjectId();
  const brandId = new ObjectId();
  let insertedProduct;
  let update;
  db = {
    collection() {
      return {
        findOne: async () => ({
          _id: productId,
          sellerId,
          qty: 3,
          isAvailable: true,
        }),
        insertOne: async (product) => {
          insertedProduct = product;
          return { acknowledged: true };
        },
        updateOne: async (_query, updateDocument) => {
          update = updateDocument;
          return { acknowledged: true };
        },
      };
    },
  };

  const updateResponse = makeResponse();
  await UpdateProduct(
    {
      user: { _id: sellerId, role: "seller" },
      body: {
        _id: String(productId),
        description: "Updated description",
        rating: 5,
        reviews: 10000,
      },
    },
    updateResponse,
  );

  assert.equal(updateResponse.statusCode, 200);
  assert.equal(update.$set.description, "Updated description");
  assert.equal(update.$set.rating, undefined);
  assert.equal(update.$set.reviews, undefined);

  const insertResponse = makeResponse();
  await Productinsert(
    {
      user: { _id: sellerId, role: "seller" },
      body: {
        name: "New product",
        category: String(categoryId),
        brand: String(brandId),
        price: 25,
        qty: 2,
        description: "Product description",
        imgurl: "https://shop.test/item.png",
        rating: 5,
        reviews: 10000,
      },
    },
    insertResponse,
  );

  assert.equal(insertResponse.statusCode, 200);
  assert.equal(insertedProduct.rating, 0);
  assert.equal(insertedProduct.reviews, 0);
});

test("category and brand deletion handlers reject sellers", async () => {
  db = {
    collection() {
      throw new Error("Unauthorized requests must not access the database");
    },
  };
  const categoryResponse = makeResponse();
  const brandResponse = makeResponse();

  await Deletecategory(
    {
      user: { role: "seller" },
      params: { categoryid: String(new ObjectId()) },
    },
    categoryResponse,
  );
  await DeleteBrand(
    {
      user: { role: "seller" },
      params: { brandid: String(new ObjectId()) },
    },
    brandResponse,
  );

  assert.equal(categoryResponse.statusCode, 403);
  assert.equal(brandResponse.statusCode, 403);
});

test("admins retain category and brand deletion access", async () => {
  db = {
    collection() {
      return {
        findOne: async () => ({ _id: new ObjectId() }),
        deleteOne: async () => ({ acknowledged: true }),
      };
    },
  };
  const categoryResponse = makeResponse();
  const brandResponse = makeResponse();

  await Deletecategory(
    {
      user: { role: "admin" },
      params: { categoryid: String(new ObjectId()) },
    },
    categoryResponse,
  );
  await DeleteBrand(
    {
      user: { role: "admin" },
      params: { brandid: String(new ObjectId()) },
    },
    brandResponse,
  );

  assert.equal(categoryResponse.statusCode, 200);
  assert.equal(brandResponse.statusCode, 200);
});
