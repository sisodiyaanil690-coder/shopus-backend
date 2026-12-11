
require("dotenv").config();

let app = require("./app");
const { MongodbData } = require("./config/mongodb");
const { startMonthlyReportScheduler } = require("./controllers/adminEmail.controllers");

const port = Number(process.env.PORT) || 3000;
MongodbData()
    .then(() => {
        app.listen(port, () => {
            console.info(`Server started on port ${port}`);
        });
        startMonthlyReportScheduler();
    })
    .catch((error) => {
        console.error("Unable to connect to MongoDB:", error);
        process.exitCode = 1;
    });