const express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  getAdminCommerceDashboard,
  getAdminOrders,
  getAdminOrder,
  updateAdminOrderStatus,
  getAdminSellerProducts,
} = require("../controllers/adminCommerce.controllers");

const router = express.Router();
router.use(Authenticate, Authorize("admin"));

router.get("/dashboard", getAdminCommerceDashboard);
router.get("/orders", getAdminOrders);
router.get("/orders/:orderId", getAdminOrder);
router.patch("/orders/:orderId/status", updateAdminOrderStatus);
router.get("/sellers/:sellerId/products", getAdminSellerProducts);

module.exports = router;
