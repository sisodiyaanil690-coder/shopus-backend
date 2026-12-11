const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let Addtocart = async (req, res) => {
  let reservedQuantity = 0;
  let productObjectId;

  try {
    let db = await MongodbData();

    let CartCollection = db.collection("Carts");
    let ProductCollection = db.collection("Products");

    let { productId, quantity = 1 } = req.body;
    let userId = req.user._id;

    if (!productId || !ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "A valid productId is required",
      });
    }

    quantity = Number(quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).send({
        success: false,
        message: "Quantity must be a positive whole number",
      });
    }

    let userObjectId = new ObjectId(userId);
    productObjectId = new ObjectId(productId);

    let product = await ProductCollection.findOne({
      _id: productObjectId,
    });

    if (!product) {
      return res.status(404).send({
        success: false,
        message: "Product not found",
      });
    }

    let price = Number(product.price);
    if (!Number.isFinite(price) || price < 0) {
      return res.status(400).send({
        success: false,
        message: "Product price is invalid",
      });
    }

    let reservation = await ProductCollection.updateOne(
      { _id: productObjectId, qty: { $gte: quantity } },
      { $inc: { qty: -quantity } },
    );
    if (reservation.modifiedCount !== 1) {
      return res.status(400).send({
        success: false,
        message: "Insufficient product stock",
      });
    }
    reservedQuantity = quantity;

    let cart = await CartCollection.findOne({
      userId: userObjectId,
    });

    if (!cart) {
      let total = price * quantity;

      let result = await CartCollection.insertOne({
        userId: userObjectId,
        items: [
          {
            productId: productObjectId,
            price,
            quantity,
            total,
            cartStatus: 1,
            add_At: new Date().toLocaleDateString(),
          },
        ],
        add_At: new Date().toLocaleDateString(),
        updated_At: new Date().toLocaleDateString(),
      });
      if (!result.acknowledged) {
        throw new Error("Cart could not be created");
      }
      reservedQuantity = 0;

      return res.status(200).send({
        success: true,
        message: "Product added to cart",
      });
    }

    let itemIndex = cart.items.findIndex(
      (item) => item.productId.toString() === productId.toString(),
    );

    if (itemIndex !== -1) {
      let oldQty = Number(cart.items[itemIndex].quantity);
      let newQty = oldQty + quantity;
      let newTotal = price * newQty;

      let result = await CartCollection.updateOne(
        {
          userId: userObjectId,
          "items.productId": productObjectId,
        },
        {
          $set: {
            "items.$.quantity": newQty,
            "items.$.price": price,
            "items.$.total": newTotal,
            updated_At: new Date().toLocaleDateString(),
          },
        },
      );
      if (result.matchedCount !== 1) {
        throw new Error("Cart item could not be updated");
      }
      reservedQuantity = 0;

      return res.status(200).send({
        success: true,
        message: "Cart updated successfully",
      });
    }

    let total = price * quantity;

    let result = await CartCollection.updateOne(
      { userId: userObjectId },
      {
        $push: {
          items: {
            productId: productObjectId,
            price,
            quantity,
            total,
            cartStatus: 1,
            add_At: new Date().toLocaleDateString(),
          },
        },
        $set: {
          updated_At: new Date().toLocaleDateString(),
        },
      },
    );
    if (result.matchedCount !== 1) {
      throw new Error("Cart item could not be added");
    }
    reservedQuantity = 0;

    return res.status(200).send({
      success: true,
      message: "Product added to cart successfully",
    });
  } catch (error) {
    console.error("Add to cart failed:", error);
    if (reservedQuantity > 0 && productObjectId) {
      try {
        let db = await MongodbData();
        await db.collection("Products").updateOne(
          { _id: productObjectId },
          { $inc: { qty: reservedQuantity } },
        );
      } catch (rollbackError) {
        console.error("Unable to restore reserved product stock:", rollbackError);
      }
    }
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};


let GetCart = async (req, res) => {
  try {
    let db = await MongodbData();

    let userId = req.user._id;

    let cartcollection = db.collection("Carts");
    let cartData = await cartcollection
      .aggregate([
        {
          $match: {
            userId: new ObjectId(userId),
          },
        },
        {
          $unwind: "$items",
        },
        {
          $lookup: {
            from: "Products",
            localField: "items.productId",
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
            productId: "$items.productId",
            quantity: "$items.quantity",
            price: "$items.price",
            total: "$items.total",
            name: "$productDetails.name",
            imgurl: "$productDetails.imgurl",
          },
        },
      ])
      .toArray();
    return res.status(200).send({
      success: true,
      data: cartData,
    });
  } catch (error) {
    console.error("Failed to fetch cart:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let DeletCart = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Carts");

    let userId = req.user._id;
    let { productId } = req.params;
    if (!ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid productId",
      });
    }

    let userObjectId = new ObjectId(userId);
    let productObjectId = new ObjectId(productId);
    let cart = await collection.findOne({ userId: userObjectId });
    if (!cart) {
      return res
        .status(400)
        .send({ success: false, message: "user cart not found" });
    }

    let item = cart.items.find(
      (cartItem) => cartItem.productId.toString() === productId,
    );
    if (!item) {
      return res.status(404).send({
        success: false,
        message: "Item not found in cart",
      });
    }

    let removecartitems = await collection.updateOne(
      { userId: userObjectId },
      {
        $pull: {
          items: {
            productId: productObjectId,
          },
        },
      },
    );

    if (removecartitems.modifiedCount !== 1) {
      return res.status(404).send({
        success: false,
        message: "Item not found in cart",
      });
    }

    await db.collection("Products").updateOne(
      { _id: productObjectId },
      { $inc: { qty: Number(item.quantity) } },
    );

    return res.send({ success: true, message: "item removed" });
  } catch (error) {
    console.error("Failed to remove cart item:", error);
    return res.status(500).send({
      success: false,
      message: "internal server error",
    });
  }
};

const UpdateCarts = async (req, res) => {
  try {
    let db = await MongodbData();

    let cartCollection = db.collection("Carts");
    let productCollection = db.collection("Products");

    let userId = req.user._id;
    let { productId, quantity } = req.body;

    if (!productId || quantity === undefined) {
      return res.status(400).send({
        success: false,
        message: "productId and quantity required",
      });
    }

    if (!ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid productId",
      });
    }

    quantity = Number(quantity);

    if (!Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).send({
        success: false,
        message: "Invalid quantity",
      });
    }

    let userObjectId = new ObjectId(userId);
    let productObjectId = new ObjectId(productId);

    let product = await productCollection.findOne({
      _id: productObjectId,
    });

    if (!product) {
      return res.status(404).send({
        success: false,
        message: "Product not found",
      });
    }

    let productPrice = Number(product.price);
    if (!Number.isFinite(productPrice) || productPrice < 0) {
      return res.status(400).send({
        success: false,
        message: "Product price is invalid",
      });
    }

    let cart = await cartCollection.findOne({
      userId: userObjectId,
    });

    if (!cart) {
      return res.status(404).send({
        success: false,
        message: "Cart not found",
      });
    }

    let item = cart.items.find(
      (item) =>
        item.productId.toString() === productObjectId.toString()
    );

    if (!item) {
      return res.status(404).send({
        success: false,
        message: "Product not found in cart",
      });
    }

    let oldQty = Number(item.quantity);
    let difference = quantity - oldQty;

    // Increase quantity
    if (difference > 0) {
      let reservation = await productCollection.updateOne(
        { _id: productObjectId, qty: { $gte: difference } },
        { $inc: { qty: -difference } },
      );
      if (reservation.modifiedCount !== 1) {
        return res.status(400).send({
          success: false,
          message: "Insufficient product stock",
        });
      }
    }

    // Decrease quantity
    if (difference < 0) {
      let stockBack = Math.abs(difference);

      let release = await productCollection.updateOne(
        { _id: productObjectId },
        {
          $inc: {
            qty: stockBack,
          },
        }
      );
      if (release.modifiedCount !== 1) {
        return res.status(404).send({
          success: false,
          message: "Product not found",
        });
      }
    }

    let newTotal = productPrice * quantity;

    let cartUpdate = await cartCollection.updateOne(
      {
        userId: userObjectId,
        "items.productId": productObjectId,
      },
      {
        $set: {
          "items.$.quantity": quantity,
          "items.$.price": productPrice,
          "items.$.total": newTotal,
          updated_At: new Date(),
        },
      }
    );

    if (cartUpdate.matchedCount === 0) {
      if (difference > 0) {
        await productCollection.updateOne(
          { _id: productObjectId },
          { $inc: { qty: difference } },
        );
      } else if (difference < 0) {
        await productCollection.updateOne(
          { _id: productObjectId, qty: { $gte: Math.abs(difference) } },
          { $inc: { qty: difference } },
        );
      }
      return res.status(400).send({
        success: false,
        message: "Cart item not matched",
      });
    }

    let updatedProduct = await productCollection.findOne({
      _id: productObjectId,
    });

    return res.status(200).send({
      success: true,
      message: "Cart updated successfully",
      data: {
        productId: productId,
        quantity: quantity,
        price: productPrice,
        total: newTotal,
        productQty: updatedProduct.qty,
      },
    });
  } catch (error) {
    console.error("Failed to update cart:", error);

    return res.status(500).send({
      success: false,
      message: "Server error",
    });
  }
};

module.exports = { Addtocart, GetCart, DeletCart, UpdateCarts };
