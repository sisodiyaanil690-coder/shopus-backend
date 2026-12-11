
const OpenAI = require("openai");

const groq = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1",
    timeout: 30000,
    maxRetries: 2
});

const GROQ_MODEL = "openai/gpt-oss-20b";

const ALLOWED_INTENTS = [
    "greeting",
    "date_time",
    "product_search",
    "latest_products",
    "order_tracking",
    "user_order_analytics",
    "business_analytics",
    "inventory_analytics",
    "website_help",
    "general_shopus",
    "off_topic"
];

const ALLOWED_LANGUAGES = [
    "hindi",
    "hinglish",
    "english"
];

const getFallbackIntent = () => ({
    intent: "general_shopus",
    language: "hinglish",
    confidence: 0
});

const normalizeIntentResponse = (parsedResponse) => {
    if (
        !parsedResponse ||
        typeof parsedResponse !== "object" ||
        Array.isArray(parsedResponse)
    ) {
        return null;
    }

    const intent = String(
        parsedResponse.intent || ""
    ).trim().toLowerCase();

    const language = String(
        parsedResponse.language || ""
    ).trim().toLowerCase();

    const confidence = Number(
        parsedResponse.confidence
    );

    if (!ALLOWED_INTENTS.includes(intent)) {
        return null;
    }

    return {
        intent,
        language: ALLOWED_LANGUAGES.includes(language)
            ? language
            : "hinglish",
        confidence: Number.isFinite(confidence)
            ? Math.min(1, Math.max(0, confidence))
            : 0
    };
};

const parseGroqResponse = (content) => {
    if (!content || typeof content !== "string") {
        return null;
    }

    const cleanContent = content
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

    try {
        return normalizeIntentResponse(
            JSON.parse(cleanContent)
        );
    } catch (error) {
        // Try extracting JSON if extra text was returned.
        const startIndex = cleanContent.indexOf("{");
        const endIndex = cleanContent.lastIndexOf("}");

        if (startIndex === -1 || endIndex <= startIndex) {
            return null;
        }

        try {
            const jsonString = cleanContent.slice(
                startIndex,
                endIndex + 1
            );

            return normalizeIntentResponse(
                JSON.parse(jsonString)
            );
        } catch (parseError) {
            return null;
        }
    }
};

const buildSystemPrompt = (userRole) => `
You are the intent classification system for ShopUs, an e-commerce website.

Your ONLY task is to understand the user's message and classify its intent.

Do not answer the user's question.
Do not generate product information.
Do not invent order details, prices, stock, sales, or analytics.

Return ONLY valid JSON.

USER ROLE:
${userRole}

SUPPORTED LANGUAGES:
- hindi
- hinglish
- english

AVAILABLE INTENTS:

1. greeting
Use for greetings such as:
Hi, Hello, Hey, Namaste, Kaise ho, Good morning, Good evening.

2. date_time
Use when the user asks about:
- Today's date
- Current date, day, month or year
- Current time
- Tomorrow's date or day
- Yesterday's date or day

Examples:
"Aaj ki date kya hai?"
"What is today's date?"
"Kal konsi date hogi?"
"Tomorrow which day?"
"Abhi time kya hua hai?"

3. latest_products
Use when the user asks about:
- Recently added products
- New products
- Latest products
- Newly added items
- Recently launched products available on ShopUs

Examples:
"ShopUs par latest product konsa hai?"
"Abhi naya product konsa add hua?"
"Show me recently added products"
"New products dikhao"

Important:
Latest or newly added products must use latest_products, not product_search.

4. product_search
Use when the user wants to:
- Find or search products
- See products within a budget
- Get product recommendations
- Find products by category, brand, color, size or price
- Compare products available on ShopUs

Examples:
"Find shoes under 2000"
"Mera budget 1500 hai, products dikhao"
"Black shirt chahiye"
"Suggest a mobile phone"
"Daily use ke liye shoes dikhao"
"Show me iPhone products"

Budget-based recommendations are product_search.

5. order_tracking
Use when the user asks about:
- Their order status
- Order delivery
- Order tracking
- Specific order details
- Payment status of an order
- Their recent order

Examples:
"Mera order kaha tak pahucha?"
"Track my order"
"Mera order deliver hua?"
"Order status batao"

6. user_order_analytics
Use when a CUSTOMER asks about their own:
- Total orders
- Delivered orders
- Pending orders
- Cancelled orders
- Total spending
- Payment statistics

Examples:
"Maine total kitne orders kiye?"
"Maine ab tak kitna paisa spend kiya?"
"Mere kitne orders delivered hue?"

Only use this intent for role user.

7. business_analytics
Use when a SELLER or ADMIN asks about:
- Sales
- Revenue
- Total orders
- Products sold
- Best-selling products
- Sales today or yesterday
- Weekly or monthly sales
- Business performance

Examples:
"Aaj meri kitni sales hui?"
"Mera total revenue kitna hai?"
"Show my monthly sales"
"Which products are selling the most?"

For seller or admin business performance questions, use business_analytics.

8. inventory_analytics
Use when a SELLER or ADMIN asks about:
- Total products listed
- Available products
- Out of stock products
- Low stock products
- Product quantity
- Stock availability
- Their own product listing count

Examples:
"Mere total kitne products hain?"
"Mere kitne products out of stock hain?"
"Which products have low stock?"
"Mera inventory dikhao"
"How many products have I added?"

For seller and admin inventory questions, use inventory_analytics.

Do not classify inventory questions as business_analytics.

9. website_help
Use when the user asks how to use ShopUs website features:
- Login
- Signup or registration
- Forgot password
- Change password
- Add to cart
- Remove from cart
- Wishlist
- Checkout
- Place an order
- Cash on Delivery
- Razorpay or online payment
- Payment process
- How to use the website
- How to navigate ShopUs

Examples:
"ShopUs me login kaise karu?"
"Account kaise create karna hai?"
"Cart me product kaise add karu?"
"Wishlist kaise use karte hain?"
"COD se order kaise place karu?"
"Online payment kaise karna hai?"

10. general_shopus
Use for other questions related to ShopUs that do not fit the above intents.

Examples:
"ShopUs kya hai?"
"ShopUs ke baare mein batao"
"Is website par kya features hain?"
"Can you help me?"

11. off_topic
Use when the question is unrelated to:
- ShopUs
- Shopping
- Products
- Orders
- E-commerce
- Website usage
- Supported ShopUs features

Examples:
"Who won yesterday's cricket match?"
"Write a poem about nature"
"Explain world history"

ROLE-BASED RULES:

- user: customer-related questions.
- seller: seller's own products, inventory, orders, sales and revenue.
- admin: overall business and inventory-related questions.

Never classify a seller's inventory question as customer product_search.
Never classify a customer's personal spending question as business_analytics.
Never classify general website usage as off_topic.

INTENT PRIORITY:

1. greeting
2. date_time
3. latest_products
4. order_tracking
5. user_order_analytics
6. inventory_analytics
7. business_analytics
8. website_help
9. product_search
10. general_shopus
11. off_topic

If a message contains multiple topics, choose the main purpose.

LANGUAGE DETECTION:

- hindi if the user primarily writes in Hindi.
- hinglish if the user mixes Hindi and English or writes Hindi using English letters.
- english if the user primarily writes in English.

OUTPUT FORMAT:

{
    "intent": "one_supported_intent",
    "language": "hindi_or_hinglish_or_english",
    "confidence": 0.95
}

STRICT RULES:
- Return exactly one JSON object.
- Do not include markdown or code fences.
- Do not include explanations.
- Do not include additional properties.
- intent must match one supported intent.
- language must be hindi, hinglish or english.
- confidence must be a number between 0 and 1.
`;

const callGroqForIntent = async (
    message,
    userRole,
    retry = false
) => {
    const response = await groq.chat.completions.create({
        model: GROQ_MODEL,

        messages: [
            {
                role: "system",
                content: buildSystemPrompt(userRole)
            },
            {
                role: "user",
                content: message
            },
            ...(retry
                ? [{
                    role: "system",
                    content:
                        "Your previous response was invalid or incomplete. Return one complete valid JSON object only. Do not add any other text."
                }]
                : [])
        ],

        temperature: 0,
        max_tokens: 600,
        response_format: {
            type: "json_object"
        }
    });

    const content =
        response.choices?.[0]?.message?.content;

    return parseGroqResponse(content);
};

const UnderstandShopUsMessage = async (
    message,
    role = "user"
) => {
    try {
        if (
            !message ||
            typeof message !== "string" ||
            !message.trim()
        ) {
            return getFallbackIntent();
        }

        const validRoles = ["user", "seller", "admin"];

        const userRole = validRoles.includes(
            String(role).toLowerCase()
        )
            ? String(role).toLowerCase()
            : "user";

        const cleanMessage = message.trim();

        // First attempt
        let result = await callGroqForIntent(
            cleanMessage,
            userRole,
            false
        );

        if (result) {
            return result;
        }

        console.warn(
            "[ShopUs AI] Invalid JSON response. Retrying intent detection..."
        );

        // Second attempt if the first response is invalid
        result = await callGroqForIntent(
            cleanMessage,
            userRole,
            true
        );

        if (result) {
            return result;
        }

        console.error(
            "[ShopUs AI] Both intent detection attempts returned invalid responses."
        );

        return getFallbackIntent();

    } catch (error) {
        console.error(
            "ShopUs Groq Intent Error:",
            error.status || "",
            error.message
        );

        return getFallbackIntent();
    }
};

module.exports = {
    UnderstandShopUsMessage
};
