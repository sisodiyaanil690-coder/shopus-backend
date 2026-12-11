let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
    Fetchprofileseller,
    FetchSellerOrderCount,
} = require("../controllers/seller.controllers");
let router = express.Router();

router.get("/profile", Authenticate,Authorize("seller"), Fetchprofileseller);
router.get(
    "/orders/count",
    Authenticate,
    Authorize("seller"),
    FetchSellerOrderCount
);


module.exports = router;