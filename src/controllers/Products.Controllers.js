const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

const normalizeAvailability = (value, fallback) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "available", "1"].includes(normalized)) return true;
    if (["false", "unavailable", "0"].includes(normalized)) return false;
    if (!normalized) return fallback;
  }
  return fallback;
};

let Productinsert = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");

    let {
      name,
      category,
      brand,
      price,
      qty,
      color,
      size,
      height,
      weight,
      description,
      isAvailable,
      reviews,
      rating,
      imgurl,
      sellerId,
    } = req.body;

    if (req.user.role === "seller") {
      sellerId = req.user._id;
    } else if (sellerId && !ObjectId.isValid(sellerId)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid seller identity" });
    }

    if (req.user.role === "admin" && sellerId) {
      const seller = await db.collection("users").findOne({
        _id: new ObjectId(sellerId),
        role: "seller",
      });
      if (!seller) {
        return res.status(400).send({
          success: false,
          message: "Selected seller does not exist",
        });
      }
    }

    if (
      !name ||
      !ObjectId.isValid(category) ||
      !ObjectId.isValid(brand) ||
      price === undefined ||
      price === null ||
      !Number.isFinite(Number(price)) ||
      Number(price) < 0 ||
      !Number.isInteger(Number(qty)) ||
      Number(qty) < 0 ||
      !description ||
      !imgurl ||
      (isAvailable !== undefined &&
        typeof isAvailable !== "boolean" &&
        !["true", "false", "available", "unavailable", "1", "0", ""].includes(
          String(isAvailable).trim().toLowerCase(),
        ))
    ) {
      return res
        .status(400)
        .send({ success: false, message: "All field are require*" });
    }

    let ProductAdd = {
      name,
      category: new ObjectId(category),
      brand: new ObjectId(brand),
      price: Number(price),
      qty: Number(qty),
      color,
      size,
      height,
      weight,
      description,
      isAvailable:
        Number(qty) > 0 && normalizeAvailability(isAvailable, Number(qty) > 0),
      reviews: req.user.role === "seller" ? 0 : reviews,
      rating: req.user.role === "seller" ? 0 : rating,
      imgurl,
      add_At: new Date().toLocaleDateString(),
      ...(sellerId && { sellerId: new ObjectId(sellerId) }),
    };
    let insertproduct = await collection.insertOne(ProductAdd);
    if (insertproduct.acknowledged) {
      return res
        .status(200)
        .send({ success: true, message: "product Add successfuly*" });
    }
  } catch (e) {
    console.error("Add product error:", e);
    return res
      .status(500)
      .send({ success: false, message: "Unable to add product" });
  }
};

let FetchProducts = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");
    let products = await collection.find().toArray();

    return res
      .status(200)
      .send({ success: true, message: "data find", products: products });
  } catch (e) {
    console.error("Fetch products error:", e);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch products",
    });
  }
};

let FetchSellerProduct = async (req, res) => {
  try {
    let db = await MongodbData();

    let collection = db.collection("Products");
    let sellerId = req.user._id;
    let sellerIds = [sellerId];
    if (ObjectId.isValid(sellerId)) {
      sellerIds.push(new ObjectId(sellerId));
    }

    let SellerProduct = await collection
      .find({ sellerId: { $in: sellerIds } })
      .toArray();

    return res
      .status(200)
      .send({ success: true, message: "data find", products: SellerProduct });
  } catch (e) {
    console.error("Fetch seller products error:", e);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch seller products",
    });
  }
};

// search products

let SerchProducts = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");

    let { name } = req.query;

    if (!name) {
      return res
        .status(400)
        .send({ success: false, message: "search name is required" });
    }

    const filteredUsers = await collection
      .find({
        name: {
          $regex: name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          $options: "i",
        },
      })
      .toArray();

    return res.status(200).send({
      success: true,
      message: "Products found",
      filteredUsers,
    });
  } catch (error) {
    console.error("Product search error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to search products",
    });
  }

};

// delete product

let ProductDelet = async (req, res) => {
  try {
    let { productid } = req.params;
    let db = await MongodbData();
    let collection = db.collection("Products");

    if (!ObjectId.isValid(productid)) {
      return res.status(400).send({
        success: false,
        message: "Invalid product id",
      });
    }

    let productfind = await collection.findOne({
      _id: ObjectId.createFromHexString(productid),
    });

    if (!productfind) {
      return res
        .status(404)
        .send({ success: false, message: "product not found..*" });
    }

    if (
      req.user.role === "seller" &&
      String(productfind.sellerId) !== String(req.user._id)
    ) {
      return res.status(403).send({ success: false, message: "Access Denied" });
    }

    let deletproduct = await collection.deleteOne({
      _id: ObjectId.createFromHexString(productid),
    });
    if (deletproduct.acknowledged) {
      return res
        .status(200)
        .send({ success: true, message: "product deleted successfuly..*" });
    }
  } catch (error) {
    console.error("Delete product error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to delete product",
    });
  }
};

// Update Product

let UpdateProduct = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");

    let {
      _id,
      name,
      category,
      brand,
      price,
      qty,
      color,
      size,
      height,
      weight,
      description,
      isAvailable,
      reviews,
      rating,
      imgurl
    } = req.body;

    if (!ObjectId.isValid(_id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid product id",
      });
    }

    let findedata = await collection.findOne({
      _id: ObjectId.createFromHexString(_id),
    });
    if (!findedata) {
      return res
        .status(404)
        .send({ success: false, message: "product not found" });
    }
    if (
      req.user.role === "seller" &&
      String(findedata.sellerId) !== String(req.user._id)
    ) {
      return res.status(403).send({ success: false, message: "Access Denied" });
    }
    if (
      (category !== undefined && !ObjectId.isValid(category)) ||
      (brand !== undefined && !ObjectId.isValid(brand)) ||
      (price !== undefined && (!Number.isFinite(Number(price)) || Number(price) < 0)) ||
      (qty !== undefined && (!Number.isInteger(Number(qty)) || Number(qty) < 0)) ||
      (isAvailable !== undefined &&
        typeof isAvailable !== "boolean" &&
        !["true", "false", "available", "unavailable", "1", "0", ""].includes(
          String(isAvailable).trim().toLowerCase(),
        ))
    ) {
      return res.status(400).send({
        success: false,
        message: "Invalid product field",
      });
    }
    const nextQuantity = qty === undefined ? Number(findedata.qty) : Number(qty);
    const nextAvailability = normalizeAvailability(
      isAvailable === undefined ? findedata.isAvailable : isAvailable,
      nextQuantity > 0,
    );
    let updateproduct = {
      ...(name !== undefined && { name }),
      ...(category !== undefined && { category: new ObjectId(category) }),
      ...(brand !== undefined && { brand: new ObjectId(brand) }),
      ...(price !== undefined && { price: Number(price) }),
      ...(qty !== undefined && { qty: Number(qty) }),
      ...(color !== undefined && { color }),
      ...(size !== undefined && { size }),
      ...(height !== undefined && { height }),
      ...(weight !== undefined && { weight }),
      ...(description !== undefined && { description }),
      ...((isAvailable !== undefined || qty !== undefined) && {
        isAvailable: nextQuantity > 0 && nextAvailability,
      }),
      ...(imgurl !== undefined && { imgurl }),
    };

    if (req.user.role === "admin") {
      if (reviews !== undefined) updateproduct.reviews = reviews;
      if (rating !== undefined) updateproduct.rating = rating;
    }

    let updated = await collection.updateOne(
      { _id: ObjectId.createFromHexString(_id) },
      { $set: updateproduct },
    );
    if (updated.acknowledged) {
      return res
        .status(200)
        .send({ success: true, message: "data update successfuly" });
    } else {
      return res
        .status(200)
        .send({ success: true, message: "no changes made" });
    }
  } catch (error) {
    return res
      .status(500)
      .send({ success: false, message: "internal server error" });
  }
};

let CategoryByproduct = async (req, res) => {
  try {
    let { categoryid } = req.params;
    if (!ObjectId.isValid(categoryid)) {
      return res.status(400).send({ success: false, message: "Invalid category id" });
    }
    let db = await MongodbData();
    let productCollection = db.collection("Products");
    let products = await productCollection
      .find({ category: ObjectId.createFromHexString(categoryid) })
      .toArray();
    if (!products) {
      return res
        .status(404)
        .send({ success: false, message: "data not found" });
    }
    return res
      .status(200)
      .send({ success: true, message: "Data found", products });
  } catch (e) {
    console.error("Fetch products by category error:", e);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch products",
    });
  }
};
let BrandByproduct = async (req, res) => {
  try {
    let { brandid } = req.params;
    if (!ObjectId.isValid(brandid)) {
      return res.status(400).send({ success: false, message: "Invalid brand id" });
    }
    let db = await MongodbData();
    let productCollection = db.collection("Products");

    let products = await productCollection
      .find({ brand: ObjectId.createFromHexString(brandid) })
      .toArray();

    if (!products) {
      return res
        .status(404)
        .send({ success: false, message: "data not found" });
    }
    return res
      .status(200)
      .send({ success: true, message: "Data found", products });
  } catch (e) {
    console.error("Fetch products by brand error:", e);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch products",
    });
  }
};

let SingleProduct = async (req, res) => {
  try {
    const db = await MongodbData();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ success: false, message: "Invalid product id" });
    }

    const product = await db
      .collection("Products")
      .aggregate([
        {
          $match: {
            _id: new ObjectId(id),
          },
        },

        // CATEGORY JOIN
        {
          $lookup: {
            from: "category",
            localField: "category",
            foreignField: "_id",
            as: "category",
          },
        },

        // convert array -> object
        {
          $unwind: {
            path: "$category",
            preserveNullAndEmptyArrays: true,
          },
        },

        // BRAND JOIN
        {
          $lookup: {
            from: "Brand",
            localField: "brand",
            foreignField: "_id",
            as: "brand",
          },
        },

        // convert array -> object
        {
          $unwind: {
            path: "$brand",
            preserveNullAndEmptyArrays: true,
          },
        },

        // OPTIONAL: clean output (recommended)
        {
          $project: {
            name: 1,
            price: 1,
            qty: 1,
            color: 1,
            size: 1,
            height: 1,
            weight: 1,
            description: 1,
            isAvailable: 1,
            reviews: 1,
            rating: 1,
            imgurl: 1,
            add_At: 1,
            category: 1, // full category object
            brand: 1, // full brand object
          },
        },
      ])
      .toArray();

    if (!product.length) {
      return res.status(404).send({
        success: false,
        message: "Product not found",
      });
    }

    return res.status(200).send({
      success: true,
      product: product[0],
    });
  } catch (error) {
    console.error("Product operation failed:", error);
    return res.status(500).send({
      success: false,
      message: error.message,
    });
  }
};

module.exports = {
  Productinsert,
  FetchProducts,
  SerchProducts,
  ProductDelet,
  UpdateProduct,
  CategoryByproduct,
  BrandByproduct,
  SingleProduct,
  FetchSellerProduct,
};
