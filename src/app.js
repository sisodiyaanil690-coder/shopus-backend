let express = require("express");
let app = express();
let cors = require("cors");
const cookieParser = require("cookie-parser");
const { allowedOrigins, trustProxyHops } = require("./config/security");
const { CsrfProtection } = require("./middlewares/Csrf.middlewares");

if (trustProxyHops) {
    app.set("trust proxy", trustProxyHops);
}

app.use(express.json());
app.use(cookieParser());
let adminroutes = require("./routes/admin.routes");
let Signuprouters = require("./routes/auth.Routes");
let usersrouter = require("./routes/user.routes");
let Categorysroutes = require("./routes/Categorys.routes");
let Brandsroutes = require("./routes/Brands.routes");
let Productsrouters = require("./routes/Products.routes");
let sellerroutes = require("./routes/seller.Routes");
let cartroutes = require("./routes/addtoCart.routes");
let wishlistRoutes = require("./routes/wishlist.routes");
let placeorder = require("./routes/placeOrder.routes");
const aiRoutes = require("./routes/ai.routes");
const supportRoutes = require("./routes/support.routes");
const adminSupportRoutes = require("./routes/adminSupport.routes");
const adminCommerceRoutes = require("./routes/adminCommerce.routes");
const adminEmailRoutes = require("./routes/adminEmail.routes");
const contactRoutes = require("./routes/contact.routes");
const adminContactRoutes = require("./routes/adminContacts.routes");

app.use((req, res, next) => {
    const origin = req.get("origin");
    if (origin && !allowedOrigins.has(origin)) {
        return res.status(403).json({
            success: false,
            message: "Request origin is not allowed",
        });
    }
    return next();
});
app.use(cors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token"],

}))
app.use(CsrfProtection);

app.get("/", (req, res) => {
    return res.status(200).send({ success: true, message: "Ecommerce backend is running" });
});

app.use("/api/auth", Signuprouters);
app.use("/api/user", usersrouter);
app.use("/api/seller", sellerroutes);
app.use("/api/admin", adminroutes);
app.use("/api/admin/commerce", adminCommerceRoutes);
app.use("/api/admin/email", adminEmailRoutes);
app.use("/api/admin/contacts", adminContactRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/support", supportRoutes);
app.use("/api/admin/support", adminSupportRoutes);
app.use("/api/users", usersrouter);
app.use("/api/category", Categorysroutes);
app.use("/api/brand", Brandsroutes);
app.use("/api/products", Productsrouters);
app.use("/api/products/admin", Productsrouters);
app.use("/api/user/cart", cartroutes);
app.use("/api/user/wishlist", wishlistRoutes);
app.use("/api/user/order", placeorder);
app.use("/api/ai", aiRoutes);

app.use((req, res) => {
    res.status(404).send({ success: false, message: "Route not found" });
});

app.use((error, req, res, next) => {
    console.error("Unhandled request error:", error);
    if (res.headersSent) {
        return next(error);
    }
    return res.status(500).send({ success: false, message: "Internal server error" });
});

module.exports = app;