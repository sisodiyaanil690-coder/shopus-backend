
require("dotenv").config();

const {
    UnderstandShopUsMessage
} = require("./src/service/groq.service");

const testMessages = [
    "Hello ShopUs",
    "Mujhe shoes dikhao",
    "Mera order kahan hai?",
    "Maine kitne orders kiye?",
    "ShopUs ki total sales kitni hain?",
    "Python kya hai?"
];

const testGroq = async () => {
    for (const message of testMessages) {
        const result = await UnderstandShopUsMessage(message, "user");

        console.info("\nUser:", message);
        console.info("AI:", result);
    }
};

testGroq();
