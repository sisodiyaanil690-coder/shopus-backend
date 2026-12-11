const { MongodbData } = require("../config/mongodb");
const { ObjectId } = require("mongodb");

let Fetchprofile = async (req, res) => {
  let admin = req.user;
  return res.status(200).send({
    status: true,
    message: "admin profile fetched successfully.",
    admin,
  });
};

let FetchUser = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("users");
    let usersdata = await collection
      .find({}, { projection: { password: 0 } })
      .toArray();
    return res
      .status(200)
      .send({ success: true, message: "users data", usersdata });
  } catch (error) {
    console.error("Fetch users error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch users",
    });
  }
};

let FetcSingleUserProfile = async (req, res) => {
  try {
    let { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ success: false, message: "Invalid user id" });
    }

    let db = await MongodbData();
    let collection = db.collection("users");

    let users = await collection.findOne({
      _id: new ObjectId(id),
    }, {
      projection: { password: 0 },
    });
    if (!users) {
      return res
        .status(404)
        .send({ success: false, message: "user not found" });
    }
    return res
      .status(200)
      .send({ success: true, message: "user found", users });
  } catch (error) {
    console.error("Fetch user profile error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to fetch user profile",
    });
  }
};

const UpdateUserActiveStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;
    if (!ObjectId.isValid(id) || typeof isActive !== "boolean") {
      return res.status(400).send({
        success: false,
        message: "A valid user id and boolean isActive value are required",
      });
    }
    const userId = new ObjectId(id);
    if (!isActive && String(req.user._id) === String(userId)) {
      return res.status(400).send({
        success: false,
        message: "You cannot disable your own administrator account",
      });
    }

    const db = await MongodbData();
    const users = db.collection("users");
    const result = await users.updateOne(
      { _id: userId },
      {
        $set: { isActive },
        $inc: { authVersion: 1 },
      },
    );
    if (!result.matchedCount) {
      return res.status(404).send({ success: false, message: "User not found" });
    }

    await db.collection("AuthSessions").updateMany(
      { userId: String(userId), revokedAt: { $exists: false } },
      {
        $set: {
          revokedAt: new Date(),
          revocationReason: isActive ? "account_reenabled" : "account_disabled",
        },
      },
    );
    return res.status(200).send({
      success: true,
      message: isActive ? "Account enabled" : "Account disabled",
      isActive,
    });
  } catch (error) {
    console.error("Update account status error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to update account status",
    });
  }
};

module.exports = {
  Fetchprofile,
  FetchUser,
  FetcSingleUserProfile,
  UpdateUserActiveStatus,
};
