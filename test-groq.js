
require("dotenv").config();
const OpenAI = require("openai");

const client = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1",
});

async function testGroq() {
    try {
        const response = await client.chat.completions.create({
            model: process.env.GROQ_MODEL,
            messages: [
                {
                    role: "system",
                    content: "You are ShopUs AI Assistant."
                },
                {
                    role: "user",
                    content: "Hello ShopUs AI, are you working?"
                }
            ]
        });

        console.info("AI Response:");
        console.info(response.choices[0].message.content);

    } catch (error) {
        console.error("Groq Error:", error.message);
    }
}

testGroq();
