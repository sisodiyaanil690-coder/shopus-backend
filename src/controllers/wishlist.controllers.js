const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let AddWishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    // collection
    let wishlistCollection = db.collection("Wishlist");
    let productCollection = db.collection("Products");

    let { productId } = req.body;
    let userId = req.user._id;

    if (!ObjectId.isValid(productId)) {
      return res
        .status(400)
        .send({ success: false, message: "A valid productId is required" });
    }

    let userObjectId = new ObjectId(userId);
    let productObjectId = new ObjectId(productId);
    let product = await productCollection.findOne({
      _id: productObjectId,
    });

    if (!product) {
      return res
        .status(404)
        .send({ success: false, message: "product not found" });
    }

    let existwishlist = await wishlistCollection.findOne({
      userId: userObjectId,
      productId: productObjectId,
    });

    if (!existwishlist) {
      let wishlist = {
        userId: userObjectId,
        productId: productObjectId,
        addedAt: new Date().toLocaleDateString(),
      };

      let insertWishlist = await wishlistCollection.insertOne(wishlist);

      if (insertWishlist.acknowledged) {
        return res.status(200).send({
          success: true,
          message: "product add to wishlist successfully ",
        });
      }
    } else {
      return res.status(404).send({
        success: false,
        message: "This Product Allready exists.",
      });
    }
  } catch (error) {
    console.error("Wishlist operation failed:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let WishhlistGet = async (req, res) => {
  try {
    let db = await MongodbData();

    let userId = req.user._id;

    let cartcollection = db.collection("Wishlist");
    let WhishlistData = await cartcollection
      .aggregate([
        {
          $match: {
            userId: new ObjectId(userId),
          },
        },
        {
          $lookup: {
            from: "Products",
            localField: "productId",
            foreignField: "_id",
            as: "productDetails",
          },
        },
        {
          $unwind: "$productDetails",
        },
        {
          $project: {
            _id: 0,
            productId: "$productId",
            name: "$productDetails.name",
            imgurl: "$productDetails.imgurl",
            price: "$productDetails.price",
          },
        },
      ])
      .toArray();
    return res.status(200).send({
      success: true,
      data: WhishlistData,
    });
  } catch (error) {
    console.error("Failed to fetch wishlist:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let RemoveWhishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Wishlist");

    let userId = req.user._id;
    let { productId } = req.params;

    if (!ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid productId",
      });
    }

    let result = await collection.deleteOne({
      userId: new ObjectId(userId),
      productId: new ObjectId(productId),
    });

    if (result.deletedCount > 0) {
      return res.send({
        success: true,
        message: "Item removed from wishlist",
      });
    } else {
      return res.status(400).send({
        success: false,
        message: "Item not found in wishlist",
      });
    }
  } catch (error) {
    console.error("Failed to remove wishlist item:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let ClearWhishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Wishlist");

    let userId = req.user._id;
    let result = await collection.deleteMany({
      userId: new ObjectId(userId),
    });

    if (result.deletedCount > 0) {
      return res.send({
        success: true,
        message: "Item removed from wishlist",
      });
    } else {
      return res.status(400).send({
        success: false,
        message: "Item not found in wishlist",
      });
    }
  } catch (error) {
    console.error("Failed to clear wishlist:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};
module.exports = { AddWishlist, WishhlistGet, RemoveWhishlist,ClearWhishlist };
