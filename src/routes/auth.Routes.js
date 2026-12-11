let express =require("express");
const {
    Signin,
    SignUp,
    Logout,
    GetSession,
} = require("../controllers/auth.controllers");
const { Fetchprofile } = require("../controllers/users.controllers");
const { Authenticate, Authorize } = require("../middlewares/Auth.middlewares");
const {
    loginRateLimit,
    signupRateLimit,
} = require("../middlewares/authRateLimit.middleware");
let router = express.Router()

router.post("/signup",signupRateLimit,SignUp)
router.post("/login",loginRateLimit,Signin)
router.post("/logout",Authenticate,Logout)
router.get("/session",Authenticate,GetSession)
router.get("/profile",Authenticate,Authorize("seller","user"),Fetchprofile)

module.exports =router;