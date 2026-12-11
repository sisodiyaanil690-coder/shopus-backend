let express = require("express");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
  Fetchprofile,
  FetchUser,
  FetcSingleUserProfile,
  UpdateUserActiveStatus,
} = require("../controllers/Admin.controllers");

let router = express.Router();

router.get("/profile", Authenticate,Authorize("admin"),Fetchprofile)
  .get("/users",Authenticate,Authorize("admin"),FetchUser)
  .get("/fetchprofile/:id",Authenticate,Authorize("admin"),FetcSingleUserProfile)
  .patch("/users/:id/active", Authenticate, Authorize("admin"), UpdateUserActiveStatus);



module.exports = router;