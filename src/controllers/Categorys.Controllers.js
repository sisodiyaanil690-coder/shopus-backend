const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let CategoryInsert = async (req, res) => {
    let db = await MongodbData()

    let collection = db.collection("category")
    let { name, description, imgurl } = req.body;

    if (!name || !description || !imgurl) {
        return res.status(400).send({ success: false, message: "All Field are require*" })
    }

    let AddCategory = {
        name,
        description,
        imgurl,
        AddAt: new Date()
    }
    let insertCategory = await collection.insertOne(AddCategory)
    if (insertCategory.acknowledged) {
        return res.status(200).send({ success: true, message: "Category Add successfully*" })
    }
}


// categorys data fetch

let CategoryGet = async (req, res) => {
    try {
        let db = await MongodbData()
        let category_collection = db.collection("category")
        let category = await category_collection.find().toArray()
        return res.status(200).send({ success: true, message: "category find", categorys: category })
    } catch (e) {
        console.error("Fetch categories error:", e);
        return res.status(500).send({
            success: false,
            message: "Unable to fetch categories",
        });

    }
}


//  delete category 

let Deletecategory = async (req, res) => {
    try {
        if (req.user?.role !== "admin") {
            return res.status(403).send({ success: false, message: "Access Denied" });
        }
        let { categoryid } = req.params;
        if (!ObjectId.isValid(categoryid)) {
            return res.status(400).send({ success: false, message: "Invalid category id" });
        }
        let db = await MongodbData()
        let collection = db.collection("category")

        let categoryfinde = await collection.findOne({ _id: ObjectId.createFromHexString(categoryid) })
        if (!categoryfinde) {
            return res.status(400).send({ success: false, message: "data not founde" })
        }

        let deletecategory = await collection.deleteOne({ _id: ObjectId.createFromHexString(categoryid) })
        return res.status(200).send({ success: true, message: "Category Deleted." })


    } catch (error) {
        console.error("Delete category error:", error);
        return res.status(500).send({
            success: false,
            message: "Unable to delete category",
        });

    }
}


let UpdateCategory = async (req, res) => {
  try {
    let { _id, name, description, imgurl } = req.body;
    if (!ObjectId.isValid(_id)) {
      return res.status(400).send({ success: false, message: "Invalid category id" });
    }
    let db = await MongodbData();
    let collection = db.collection("category");
    let findcategory = await collection.findOne({
      _id: ObjectId.createFromHexString(_id),
    });
    if (!findcategory) {
      return res
        .status(400)
        .send({ success: false, message: "data not found" });
    }

    let Brand = {
      name: name ? name : findcategory.name,
      description: description ? description : findcategory.description,
      imgurl: imgurl ? imgurl : findcategory.imgurl,
    };

    let updateCategory = await collection.updateOne(
      { _id: ObjectId.createFromHexString(_id) },
      { $set: Brand },
    );
     if (updateCategory.acknowledged) {
        return res.status(200).send({ success: true, message: "data update successfuly" })
    } else {
        return res.status(200).send({ success: true, message: "no changes made" });
    }
  } catch (error) {
    console.error("Category operation failed:", error);
        return res.status(500).send({
      success: false,
      message: "Internal server error"
    });

    
  }
};


module.exports = { CategoryInsert, CategoryGet, Deletecategory,UpdateCategory }