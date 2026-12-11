const { ObjectId } = require("mongodb");
const Razorpay = require("razorpay");
const crypto = require("crypto");
const { MongodbData } = require("../config/mongodb");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// ==========================================
// PLACE ORDER
// ==========================================

let PlaceOrder = async (req, res) => {
  try {
    let db = await MongodbData();

    let CartCollection = db.collection("Carts");
    let ProductCollection = db.collection("Products");
    let OrderCollection = db.collection("Orders");
    let PaymentCollection = db.collection("PaymentOrders");

    // Get logged-in user from authentication middleware
    let userId = req.user._id;

    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let { name, phone, address, city, state, pincode, paymentMethod } =
      req.body;

    // Validate address
    if (!name || !phone || !address || !city || !state || !pincode) {
      return res.status(400).send({
        success: false,
        message: "Complete delivery address is required",
      });
    }

    paymentMethod = paymentMethod || "COD";

    if (!["COD", "Online", "Razorpay"].includes(paymentMethod)) {
      return res.status(400).send({
        success: false,
        message: "Invalid payment method",
      });
    }
    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let cart = await CartCollection.findOne({ userId });

    if (!cart || !cart.items || cart.items.length === 0) {
      return res.status(400).send({
        success: false,
        message: "Your cart is empty",
      });
    }

    let cartItems = cart.items.filter((item) => item.cartStatus === 1);

    if (cartItems.length === 0) {
      return res.status(400).send({
        success: false,
        message: "No active products found in cart",
      });
    }

    // Prepare items and calculate subtotal
    let orderItems = [];
    let subtotal = 0;

    for (let item of cartItems) {
      let productId =
        item.productId instanceof ObjectId
          ? item.productId
          : new ObjectId(item.productId);

      let product = await ProductCollection.findOne({
        _id: productId,
      });

      if (!product) {
        return res.status(404).send({
          success: false,
          message: "One of the products in cart no longer exists",
        });
      }

      let quantity = Number(item.quantity);
      let price = Number(product.price);

      if (
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        !Number.isFinite(price) ||
        price < 0
      ) {
        return res.status(400).send({
          success: false,
          message: "Invalid product quantity or price",
        });
      }

      let total = price * quantity;
      subtotal += total;

      orderItems.push({
        productId: product._id,
        ...(product.sellerId ? { sellerId: String(product.sellerId) } : {}),
        name: product.name,
        imgurl: product.imgurl,
        price,
        quantity,
        total,
        category: product.category,
        brand: product.brand,
      });
    }

    // Calculate shipping
    let shippingCharge = subtotal >= 5000 ? 0 : 40;
    let grandTotal = subtotal + shippingCharge;

    let deliveryAddress = {
      name,
      phone,
      address,
      city,
      state,
      pincode,
    };

    // ==========================================
    // COD: CREATE ORDER DIRECTLY
    // ==========================================

    if (paymentMethod === "COD") {
      let order = await OrderCollection.insertOne({
        userId,
        items: orderItems,
        subtotal,
        shippingCharge,
        grandTotal,
        address: deliveryAddress,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        orderStatus: "Placed",
        add_At: new Date().toLocaleDateString(),
        createdAt: new Date(),
      });

      if (!order.acknowledged) {
        return res.status(500).send({
          success: false,
          message: "Order could not be placed",
        });
      }

      await CartCollection.updateOne(
        { userId },
        {
          $set: {
            items: [],
            updated_At: new Date().toLocaleDateString(),
          },
        },
      );

      return res.status(200).send({
        success: true,
        message: "Order placed successfully",
        orderId: order.insertedId,
        subtotal,
        shippingCharge,
        grandTotal,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        orderStatus: "Placed",
      });
    }

    // ==========================================
    // ONLINE: CREATE RAZORPAY PAYMENT ORDER
    // ==========================================

    let razorpayOrder = await razorpay.orders.create({
      amount: Math.round(grandTotal * 100), // Amount in paise
      currency: "INR",
      receipt: "receipt_" + Date.now(),
    });

    // Save order information temporarily.
    // The final Orders document is created after verification.
    await PaymentCollection.insertOne({
      userId,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      items: orderItems,
      subtotal,
      shippingCharge,
      grandTotal,
      address: deliveryAddress,
      paymentMethod: "Razorpay",
      status: "Created",
      createdAt: new Date(),
    });

    return res.status(200).send({
      success: true,
      message: "Payment order created successfully",
      key: process.env.RAZORPAY_KEY_ID,
      order: razorpayOrder,
      subtotal,
      shippingCharge,
      grandTotal,
    });
  } catch (error) {
    console.error("Failed to place order:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

// ==========================================
// VERIFY PAYMENT AND CREATE FINAL ORDER
// ==========================================

let VerifyRazorpayPayment = async (req, res) => {
  try {
    let db = await MongodbData();

    let PaymentCollection = db.collection("PaymentOrders");
    let OrderCollection = db.collection("Orders");
    let CartCollection = db.collection("Carts");

    let userId = req.user._id;

    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
      req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).send({
        success: false,
        message: "Payment details are required",
      });
    }

    let paymentRecord = await PaymentCollection.findOne({
      userId,
      razorpayOrderId: razorpay_order_id,
    });

    if (!paymentRecord) {
      return res.status(404).send({
        success: false,
        message: "Payment order not found",
      });
    }

    // Prevent creating the same order again on retry
    if (paymentRecord.status === "Paid") {
      return res.status(200).send({
        success: true,
        message: "Payment already verified",
        orderId: paymentRecord.orderId,
      });
    }

    if (paymentRecord.status !== "Created") {
      return res.status(409).send({
        success: false,
        message: "Payment is already being processed",
      });
    }

    // Verify Razorpay signature
    let expectedSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(razorpay_order_id + "|" + razorpay_payment_id)
      .digest("hex");

    let expected = Buffer.from(expectedSignature, "hex");
    let received = Buffer.from(razorpay_signature, "hex");

    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    ) {
      return res.status(400).send({
        success: false,
        message: "Invalid payment signature",
      });
    }

    // Verify actual payment status with Razorpay
    let payment = await razorpay.payments.fetch(razorpay_payment_id);

    if (
      payment.order_id !== razorpay_order_id ||
      !["authorized", "captured"].includes(payment.status) ||
      payment.amount !== paymentRecord.amount ||
      payment.currency !== paymentRecord.currency
    ) {
      return res.status(400).send({
        success: false,
        message: "Payment details do not match or payment was not authorized",
      });
    }

    // Claim this payment so concurrent requests cannot both proceed
    let claim = await PaymentCollection.updateOne(
      {
        _id: paymentRecord._id,
        status: "Created",
      },
      {
        $set: {
          status: "Processing",
          paymentId: razorpay_payment_id,
        },
      },
    );

    if (claim.modifiedCount !== 1) {
      let latest = await PaymentCollection.findOne({
        _id: paymentRecord._id,
      });

      if (latest?.status === "Paid") {
        return res.status(200).send({
          success: true,
          message: "Payment already verified",
          orderId: latest.orderId,
        });
      }

      return res.status(409).send({
        success: false,
        message: "Payment is already being processed",
      });
    }

    if (payment.status === "authorized") {
      try {
        payment = await razorpay.payments.capture(
          razorpay_payment_id,
          paymentRecord.amount,
          paymentRecord.currency,
        );
      } catch (captureError) {
        await PaymentCollection.updateOne(
          {
            _id: paymentRecord._id,
            status: "Processing",
            paymentId: razorpay_payment_id,
          },
          {
            $set: { status: "Created" },
            $unset: { paymentId: "" },
          },
        );
        throw captureError;
      }

      if (
        payment.order_id !== razorpay_order_id ||
        payment.status !== "captured" ||
        payment.amount !== paymentRecord.amount ||
        payment.currency !== paymentRecord.currency
      ) {
        await PaymentCollection.updateOne(
          {
            _id: paymentRecord._id,
            status: "Processing",
            paymentId: razorpay_payment_id,
          },
          {
            $set: { status: "Created" },
            $unset: { paymentId: "" },
          },
        );
        return res.status(400).send({
          success: false,
          message: "Payment could not be captured or details do not match",
        });
      }
    }

    // Create final order after successful payment verification
    let order = await OrderCollection.insertOne({
      userId,
      items: paymentRecord.items,
      subtotal: paymentRecord.subtotal,
      shippingCharge: paymentRecord.shippingCharge,
      grandTotal: paymentRecord.grandTotal,
      address: paymentRecord.address,
      paymentMethod: "Razorpay",
      paymentStatus: "Paid",
      paymentId: razorpay_payment_id,
      razorpayOrderId: razorpay_order_id,
      orderStatus: "Placed",
      add_At: new Date().toLocaleDateString(),
      createdAt: new Date(),
    });

    if (!order.acknowledged) {
      throw new Error("Order could not be created");
    }

    // Mark payment as paid and store order ID
    await PaymentCollection.updateOne(
      { _id: paymentRecord._id },
      {
        $set: {
          status: "Paid",
          orderId: order.insertedId,
          paymentId: razorpay_payment_id,
          verifiedAt: new Date(),
        },
      },
    );

    // Clear cart after successful verification
    await CartCollection.updateOne(
      { userId },
      {
        $set: {
          items: [],
          updated_At: new Date().toLocaleDateString(),
        },
      },
    );

    return res.status(200).send({
      success: true,
      message: "Payment successful and order placed",
      orderId: order.insertedId,
      subtotal: paymentRecord.subtotal,
      shippingCharge: paymentRecord.shippingCharge,
      grandTotal: paymentRecord.grandTotal,
      paymentMethod: "Razorpay",
      paymentStatus: "Paid",
      orderStatus: "Placed",
    });
  } catch (error) {
    console.error("Failed to verify payment:", error);

    return res.status(500).send({
      success: false,
      message: "Payment verification failed. Please check your order status.",
    });
  }
};

let UserOrders = async (req, res) => {
  try {
    let db = await MongodbData();
    let orderCollection = db.collection("Orders");
    let userId = req.user._id;

    if (typeof userId === "string") {
      userId = new ObjectId(userId);
    }

    let orders = await orderCollection.find({ userId }).toArray();

    if (!orders || orders.length === 0) {
      return res.status(404).send({
        success: false,
        message: "No orders found for this user",
      });
    }
    return res.status(200).send({
      success: true,
      message: "Orders retrieved successfully",
      orders: orders,
    });
  } catch (error) {
    console.error("Failed to fetch user orders:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};
module.exports = {
  PlaceOrder,
  VerifyRazorpayPayment,
  UserOrders,
};
