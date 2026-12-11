const bcrypt = require("bcrypt");
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const { clearAuthCookie } = require("../config/auth");


let Fetchprofile = async (req, res) => {
    let user = req.user;
    return res.status(200).send({
        status: true,
        message: "user profile fetched successfully.",
        user,
    });
}




const ChangePassword = async (req, res) => {
  try {
    const db = await MongodbData();
    const collection = db.collection("users");

    const userId = req.user._id;

    const { oldPassword, newPassword, confirmPassword } = req.body;

    // 1. Validation
    if (!oldPassword || !newPassword || !confirmPassword) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    // 2. new password match check
    if (newPassword !== confirmPassword) {
      return res.status(400).send({
        success: false,
        message: "New password and confirm password not matched",
      });
    }

    // 3. user find
    const user = await collection.findOne({
      _id: new ObjectId(userId),
    });

    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    // 4. old password check (IMPORTANT)
    const isMatch = await bcrypt.compare(oldPassword, user.password);

    if (!isMatch) {
      return res.status(400).send({
        success: false,
        message: "Old password is incorrect",
      });
    }

    // 5. same password check
    if (oldPassword === newPassword) {
      return res.status(400).send({
        success: false,
        message: "New password must be different",
      });
    }

    // 6. hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // 7. update password
    const updateResult = await collection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $set: { password: hashedPassword, passwordChangedAt: new Date() },
        $inc: { authVersion: 1 },
      }
    );
    if (!updateResult.matchedCount) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    await db.collection("AuthSessions").updateMany(
      { userId: String(userId), revokedAt: { $exists: false } },
      {
        $set: {
          revokedAt: new Date(),
          revocationReason: "password_changed",
        },
      },
    );
    clearAuthCookie(res);

    return res.status(200).send({
      success: true,
      message: "Password changed successfully",
    });

  } catch (error) {
    console.error("Password change error:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

module.exports = {Fetchprofile,ChangePassword}