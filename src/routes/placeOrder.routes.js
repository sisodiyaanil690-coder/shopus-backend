let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const { PlaceOrder, UserOrders, VerifyRazorpayPayment } = require("../controllers/placeOrder.controllers");
let router = express.Router();

router.post("/placeorder", Authenticate, Authorize("user"), PlaceOrder);
router.get("/userorders", Authenticate, Authorize("user"), UserOrders);


router.post(
    "/verify-payment",
    Authenticate,
    Authorize("user"),
    VerifyRazorpayPayment
);

module.exports = router;
