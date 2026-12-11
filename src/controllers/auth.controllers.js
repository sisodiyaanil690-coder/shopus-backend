const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { randomBytes, randomUUID } = require("node:crypto");
require("dotenv").config();
const { MongodbData } = require("../config/mongodb");
const {
    JWT_ISSUER,
    JWT_AUDIENCE,
    SESSION_TTL_SECONDS,
    JWT_SECRETS,
    setAuthCookie,
    clearAuthCookie,
} = require("../config/auth");


// insert data

let SignUp = async (req, res) => {
    try {
        let db = await MongodbData()
        let collection = db.collection("users")
        let { username, phone, email, password, profile } = req.body;
        if (!username || !phone || !email || !password || !profile) {
            return res.status(400).send({ success: false, message: "All fields are required*." })
        }

        let existingUser = await collection.findOne({ $or: [{ email: email }, { phone: phone }] });

        if (existingUser) {
            return res.status(400).send({
                success: false,
                message: "Email or phone already exists"
            });
        }

        let securePassword = await bcrypt.hash(password, 10)

        let user = {
            username,
            phone,
            email,
            password: securePassword,
            profile,
            role: "user",
            isActive: true,
            authVersion: 0,
        }

        let insertdata = await collection.insertOne(user)
        if (insertdata.acknowledged) {
            return res.status(201).send({ success: true, message: "User signup successful" })
        }
    } catch (e) {
        console.error("Signup error:", e);
        return res.status(500).send({ success: false, message: "internal server error" })
    }
}

let Signin = async (req, res) => {
    try {
        let db = await MongodbData();
        let collection = db.collection("users")

        let { email, password } = req.body;
        
        let user = await collection.findOne({ email: email })

        if (!user || user.isActive === false) {
            return res.status(401).send({ success: false, message: "Invalid email or password" });
        }
        let verifyUser = await bcrypt.compare(password, user.password);

        if (!verifyUser) {
            return res.status(401).send({ success: false, message: "Invalid email or password" });
        }

        if (JWT_SECRETS.length === 0) {
            throw new Error("JWT_SECRETKEY is not configured");
        }

        const sessions = db.collection("AuthSessions");
        await Promise.all([
            sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            sessions.createIndex({ userId: 1, revokedAt: 1 }),
        ]);
        const sessionId = randomUUID();
        const issuedAt = Math.floor(Date.now() / 1000);
        const now = new Date(issuedAt * 1000);
        const expiresAt = new Date((issuedAt + SESSION_TTL_SECONDS) * 1000);
        const authVersion = Number.isInteger(user.authVersion) ? user.authVersion : 0;
        const csrfToken = randomBytes(32).toString("base64url");
        const token = jwt.sign(
            { sub: String(user._id), sid: sessionId, iat: issuedAt },
            JWT_SECRETS[0],
            {
                algorithm: "HS256",
                expiresIn: SESSION_TTL_SECONDS,
                issuer: JWT_ISSUER,
                audience: JWT_AUDIENCE,
            },
        );
        await sessions.insertOne({
            _id: sessionId,
            userId: String(user._id),
            authVersion,
            csrfToken,
            createdAt: now,
            expiresAt,
        });

        setAuthCookie(res, token, expiresAt);
        return res.status(200).send({
            success: true,
            message: "Login successful",
            user: {
                _id: String(user._id),
                username: user.username,
                email: user.email,
                profile: user.profile,
                phone: user.phone,
                role: user.role,
            },
            csrfToken,
        });
    } catch (e) {
        console.error("Signin error:", e);
        return res.status(500).send({ success: false, message: "internal server error." })
    }
}

const Logout = async (req, res) => {
    try {
        const db = await MongodbData();
        await db.collection("AuthSessions").updateOne(
            {
                _id: req.authSessionId,
                userId: String(req.user._id),
                revokedAt: { $exists: false },
            },
            {
                $set: {
                    revokedAt: new Date(),
                    revocationReason: "logout",
                },
            },
        );
        clearAuthCookie(res);
        return res.status(200).send({ success: true, message: "Logged out successfully" });
    } catch (error) {
        console.error("Logout error:", error);
        return res.status(500).send({ success: false, message: "Unable to log out" });
    }
};

const GetSession = (req, res) =>
    res.status(200).send({
        authenticated: true,
        user: req.user,
        csrfToken: req.authCsrfToken,
    });

module.exports = { SignUp, Signin, Logout, GetSession };