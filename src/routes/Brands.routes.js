let express = require("express");
const { BrandInsert, Brandfetch, DeleteBrand, UpdateBrand } = require("../controllers/Brands.Controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
let router = express.Router()

//  Seller can insert brand
router.post("/insert", Authenticate, Authorize("seller"), BrandInsert);

// User fetch
router.get("/user/brandfetch", Authenticate, Authorize("user"), Brandfetch);

// guest users fetch

router.get("/fetchbrand", Brandfetch);


// admin

router.delete("/admin/delete/:brandid", Authenticate, Authorize("admin"), DeleteBrand).post("/admin/brandinsert",Authenticate, Authorize("admin"), BrandInsert);
router.get("/admin/brandfetch", Authenticate, Authorize("admin"), Brandfetch).put("/admin/updatebrand",Authenticate,Authorize("admin"),UpdateBrand);



module.exports = router;