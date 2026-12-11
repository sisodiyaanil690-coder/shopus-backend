
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

// Normalize text
const normalizeText = (value = "") => {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

// Escape special regex characters
const escapeRegex = (value = "") => {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

// Levenshtein distance for fuzzy matching
const levenshteinDistance = (first = "", second = "") => {
  const a = normalizeText(first).replace(/\s/g, "");
  const b = normalizeText(second).replace(/\s/g, "");

  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const matrix = Array.from(
    { length: a.length + 1 },
    () => Array(b.length + 1).fill(0)
  );

  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;

      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }

  return matrix[a.length][b.length];
};

// Fuzzy word matching
const isFuzzyWordMatch = (searchWord, productWord) => {
  const search = normalizeText(searchWord);
  const product = normalizeText(productWord);

  if (!search || !product) return false;

  if (product.includes(search) || search.includes(product)) {
    return true;
  }

  if (Math.min(search.length, product.length) < 4) {
    return false;
  }

  const distance = levenshteinDistance(search, product);

  const allowedMistakes =
    Math.max(search.length, product.length) >= 8 ? 2 : 1;

  return distance <= allowedMistakes;
};

// Build flexible product name regex
const buildNameTermRegex = (term) => {
  const word = normalizeText(term).replace(/\s/g, "");
  const patterns = [escapeRegex(word)];

  if (word.length >= 5 && word.length <= 14) {
    for (let index = 0; index < word.length; index += 1) {
      const before = escapeRegex(word.slice(0, index));
      const after = escapeRegex(word.slice(index));

      patterns.push(`${before}[a-z0-9\\s-]?${after}`);
      patterns.push(`${before}[a-z0-9]${after}`);
      patterns.push(
        escapeRegex(word.slice(0, index) + word.slice(index + 1))
      );

      if (index < word.length - 1) {
        patterns.push(
          escapeRegex(
            word.slice(0, index) +
              word[index + 1] +
              word[index] +
              word.slice(index + 2)
          )
        );
      }
    }

    patterns.push(`${escapeRegex(word)}[a-z0-9]?`);
  }

  return `(?:${[...new Set(patterns)].join("|")})`;
};

// Available product conditions
const getAvailableProductConditions = () => [
  {
    $expr: {
      $gt: [
        {
          $convert: {
            input: "$qty",
            to: "double",
            onError: 0,
            onNull: 0
          }
        },
        0
      ]
    }
  },
  {
    $or: [
      { isAvailable: true },
      {
        isAvailable: {
          $regex: "^(true|available)$",
          $options: "i"
        }
      },
      { isAvailable: { $exists: false } },
      { isAvailable: null }
    ]
  }
];

// Reference values
const referenceValues = (value) => {
  if (!value) return [];

  const values = [value];

  if (ObjectId.isValid(String(value))) {
    values.push(String(value));

    if (!(value instanceof ObjectId)) {
      values.push(new ObjectId(String(value)));
    }
  }

  return values;
};

const namedReferenceValues = (value, name) => {
  const values = referenceValues(value);

  if (name) {
    values.push(
      new RegExp(
        `^${escapeRegex(String(name)).replace(/\s+/g, "\\s+")}$`,
        "i"
      )
    );
  }

  return values;
};

// Extract budget
const extractBudget = (message) => {
  const patterns = [
    /\b(?:my\s+budget|mera\s+budget|meri\s+budget|mere\s+budget|budget)\b\s*(?:is|of|hai|around|approximately|approx)?\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)/i,

    /\b(?:under|below|less than|within|up to|upto|maximum(?:\s+budget)?|max\s+budget)\b\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)/i,

    /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)/i,

    /([\d,]+(?:\.\d+)?)\s*(?:rupees|rs\.?|rupaye|ke andar|tak|se kam)/i,

    /\b([\d,]+(?:\.\d+)?)\s*(?:ka|ka\s+budget|budget)\b/i
  ];

  for (const pattern of patterns) {
    const match = String(message).match(pattern);

    if (match) {
      const amount = Number(match[1].replace(/,/g, ""));

      if (Number.isFinite(amount) && amount > 0) {
        return amount;
      }
    }
  }

  return null;
};

// Extract color
const extractColor = (message) => {
  const colors = [
    "black",
    "white",
    "red",
    "blue",
    "green",
    "yellow",
    "pink",
    "purple",
    "orange",
    "brown",
    "grey",
    "gray",
    "silver",
    "gold",
    "beige"
  ];

  const words = normalizeText(message).split(" ");

  return colors.find((color) => words.includes(color)) || null;
};

const isProductComparisonQuestion = (message) =>
  /\b(compare|comparison|compared|versus|vs\.?|which one is better|which product has better reviews?|better than)\b/i.test(
    String(message),
  );

const extractReviewCriteria = (message) => {
  const text = String(message).toLowerCase();
  const ratingMatch =
    text.match(/\b(?:at least|minimum(?: of)?|rated at least)\s+(\d(?:\.\d)?)\b/) ||
    text.match(
      /\b(\d(?:\.\d)?)\s*(?:\+|plus|or\s+more|or\s+higher|and\s+above)?\s*(?:stars?|ratings?)\b/,
    );
  let minRating = ratingMatch ? Number(ratingMatch[1]) : null;
  if (!Number.isFinite(minRating) || minRating < 0 || minRating > 5) {
    minRating = null;
  }

  const noReviews =
    /\b(no|without|zero|0)\s+(?:customer\s+)?reviews?\b|\bnot reviewed\b/i.test(
      text,
    );
  const asksForReviewCount =
    /\b(most|more|highest|maximum)\s+(?:customer\s+)?reviews?\b|\bmost reviewed\b|\bhighly reviewed\b/i.test(
      text,
    );
  const asksForGoodReviews =
    /\b(good reviews?|positive feedback|highly rated|well[- ]rated)\b/i.test(
      text,
    );
  const asksForReviewRanking =
    /\b(rated|rating|ratings|reviews?|stars?|feedback|popular)\b/i.test(text);
  const comparison = isProductComparisonQuestion(text);

  if (minRating === null && asksForGoodReviews) minRating = 4;

  let ranking = null;
  if (noReviews) {
    ranking = "no_reviews";
  } else if (asksForReviewCount || /\bpopular\b/i.test(text)) {
    ranking = "most_reviewed";
  } else if (asksForReviewRanking || minRating !== null || comparison) {
    ranking = "best_rated";
  }

  return { comparison, minRating, ranking };
};

// Find category
const findCategory = async (message, db) => {
  const categories = await db.collection("category").find({}).toArray();

  const categoryIdMatch = message.match(/\b[a-f\d]{24}\b/i);

  if (categoryIdMatch) {
    const categoryById = categories.find(
      (category) =>
        String(category._id).toLowerCase() ===
        categoryIdMatch[0].toLowerCase()
    );

    if (categoryById) return categoryById;
  }

  const words = normalizeText(message).split(" ");
  const hasMenQualifier = /\bmen'?s?\b/i.test(message);
  const hasWomenQualifier = /\bwomen'?s?\b/i.test(message);

  const aliases = {
    footwear: [
      "shoe",
      "shoes",
      "footwear",
      "sneaker",
      "sneakers",
      "boots",
      "sandals"
    ],
    clothing: [
      "cloth",
      "clothes",
      "clothing",
      "dress",
      "dresses",
      "apparel",
      "shirt",
      "shirts",
      "tshirt",
      "tshirts",
      "jeans",
      "trousers"
    ],
    bags: [
      "bag",
      "bags",
      "handbag",
      "handbags",
      "backpack",
      "backpacks"
    ],
    watches: ["watch", "watches"],
    electronics: ["electronic", "electronics", "gadget", "gadgets"],
    accessories: ["accessory", "accessories"]
  };

  for (const category of categories) {
    const categoryName = normalizeText(category.name);
    const categoryWords = categoryName.split(" ");

    const categoryHasMenQualifier = /\bmen'?s?\b/i.test(category.name);
    const categoryHasWomenQualifier = /\bwomen'?s?\b/i.test(category.name);

    if (
      (categoryHasMenQualifier && !hasMenQualifier) ||
      (categoryHasWomenQualifier && !hasWomenQualifier) ||
      (hasMenQualifier && categoryHasWomenQualifier) ||
      (hasWomenQualifier && categoryHasMenQualifier)
    ) {
      continue;
    }

    const directMatch = categoryWords.some(
      (word) => word.length > 2 && words.includes(word)
    );

    const aliasMatch = Object.entries(aliases).some(
      ([canonical, aliasList]) => {
        const belongsToCategory =
          categoryName === canonical ||
          aliasList.some((alias) => categoryWords.includes(alias));

        return (
          belongsToCategory &&
          aliasList.some((alias) => words.includes(alias))
        );
      }
    );

    if (directMatch || aliasMatch) {
      return category;
    }
  }

  return null;
};

// Find brand
const findBrand = async (message, db) => {
  const brands = await db.collection("Brand").find({}).toArray();

  const normalizedMessage = normalizeText(message);
  const messageWords = normalizedMessage.split(" ");

  for (const brand of brands) {
    const brandName = normalizeText(brand.name);

    if (!brandName) continue;

    const pattern = new RegExp(
      `\\b${escapeRegex(brandName).replace(/\s+/g, "\\s+")}\\b`,
      "i"
    );

    const brandWords = brandName.split(" ");
    const fullNameMatch = pattern.test(normalizedMessage);

    const partialNameMatch = brandWords.some((brandWord) =>
      messageWords.some(
        (messageWord) =>
          messageWord.length >= 3 &&
          (
            brandWord.includes(messageWord) ||
            messageWord.includes(brandWord)
          )
      )
    );

    if (fullNameMatch || partialNameMatch) {
      return brand;
    }
  }

  return null;
};

// Find matching product
const findProduct = async (
  message,
  db,
  { category, brand, color, budget }
) => {
  const stopWords = new Set([
    "a", "an", "and", "any", "available", "below", "best",
    "buy", "all", "cheap", "cost", "do", "find", "for",
    "get", "have", "i", "in", "item", "items", "less",
    "looking", "maximum", "me", "need", "of", "on",
    "please", "price", "product", "products", "recommend",
    "search", "show", "suggest", "than", "the", "under",
    "want", "with", "within", "up", "to", "budget",
    "rs", "inr", "rupees", "rupaye", "mujhe", "chahiye",
    "dikhao", "dikha", "ke", "ka", "ki", "hai", "batao",
    "mere", "meri", "mera", "is", "my", "around",
    "approximately", "approx", "tak", "andar",
    "accessory", "accessories", "apparel", "bag", "bags",
    "backpack", "backpacks", "boot", "boots", "clothes",
    "clothing", "dress", "dresses", "electronic",
    "electronics", "footwear", "gadget", "gadgets",
    "handbag", "handbags", "jean", "jeans", "sandal",
    "sandals", "shirt", "shirts", "shoe", "shoes",
    "sneaker", "sneakers", "trouser", "trousers",
    "tshirt", "tshirts", "watch", "watches",
    "above", "and", "at", "based", "better", "compare", "compared",
    "comparison", "customer", "customers", "feedback", "good",
    "higher", "highest", "highly", "how", "least", "minimum",
    "more", "most", "plus", "reviewed", "that", "there",
    "no", "one", "or", "popular", "positive", "rated", "rating",
    "ratings", "review", "reviews", "star", "stars", "two",
    "versus", "vs", "what", "which", "with", "zero", "without"
  ]);

  if (!category) {
    [
      "accessory", "accessories", "apparel", "bag", "bags",
      "backpack", "backpacks", "boot", "boots", "clothes",
      "clothing", "dress", "dresses", "electronic",
      "electronics", "footwear", "gadget", "gadgets",
      "handbag", "handbags", "jean", "jeans", "sandal",
      "sandals", "shirt", "shirts", "shoe", "shoes",
      "sneaker", "sneakers", "trouser", "trousers",
      "tshirt", "tshirts", "watch", "watches"
    ].forEach((word) => stopWords.delete(word));
  }

  for (const entity of [
    category && category.name,
    brand && brand.name,
    color
  ]) {
    if (entity) {
      const entityWords = normalizeText(entity).split(" ");

      entityWords.forEach((word) => stopWords.add(word));

      normalizeText(message)
        .split(" ")
        .forEach((messageWord) => {
          if (
            messageWord.length >= 3 &&
            entityWords.some(
              (entityWord) =>
                entityWord.includes(messageWord) ||
                messageWord.includes(entityWord)
            )
          ) {
            stopWords.add(messageWord);
          }
        });
    }
  }

  if (/\bmen'?s?\b|\bwomen'?s?\b/i.test(message)) {
    ["clothes", "clothing", "apparel"].forEach((word) =>
      stopWords.add(word)
    );
  }

  if (category) stopWords.add(String(category._id).toLowerCase());
  if (brand) stopWords.add(String(brand._id).toLowerCase());

  if (budget !== null && budget !== undefined) {
    stopWords.add(String(budget));

    const budgetText = String(budget);

    const budgetNumbers = (message.match(/[\d,]+(?:\.\d+)?/g) || [])
      .filter((value) => value.replace(/,/g, "") === budgetText)
      .flatMap((value) => value.replace(/,/g, " ").split(" "));

    budgetNumbers.forEach((value) => stopWords.add(value));
  }

  const queryWords = [
    ...new Set(
      normalizeText(message)
        .split(" ")
        .filter(
          (word) => word.length > 1 && !stopWords.has(word)
        )
    )
  ].slice(0, 12);

  if (queryWords.length === 0) {
    return {
      product: null,
      relatedProduct: null,
      productQuery: null
    };
  }

  const candidates = await db
    .collection("Products")
    .find({
      $or: queryWords.map((word) => ({
        name: {
          $regex: escapeRegex(word),
          $options: "i"
        }
      }))
    })
    .project({
      _id: 1,
      name: 1,
      brand: 1,
      category: 1,
      color: 1,
      price: 1
    })
    .limit(100)
    .toArray();

  const rankedCandidates = candidates
    .map((product) => {
      const productName = normalizeText(product.name);
      const productWords = new Set(productName.split(" "));

      const matchedWords = queryWords.filter((word) =>
        [...productWords].some((productWord) =>
          isFuzzyWordMatch(word, productWord)
        )
      );

      return {
        product,
        matchedWordCount: matchedWords.length,
        coverage: matchedWords.length / queryWords.length,
        containsPhrase: productName.includes(queryWords.join(" "))
      };
    })
    .filter(
      (candidate) =>
        candidate.matchedWordCount > 0 &&
        candidate.matchedWordCount === queryWords.length
    );

  rankedCandidates.sort(
    (first, second) =>
      second.coverage - first.coverage ||
      Number(second.containsPhrase) - Number(first.containsPhrase) ||
      normalizeText(first.product.name).length -
        normalizeText(second.product.name).length
  );

  const bestMatch = rankedCandidates[0];

  if (!bestMatch) {
    return {
      product: null,
      relatedProduct: null,
      productQuery: queryWords.join(" ")
    };
  }

  const nameWords = normalizeText(bestMatch.product.name)
    .split(" ")
    .filter((word) => !stopWords.has(word));

  const isExactProductMatch =
    nameWords.length === queryWords.length &&
    nameWords.every((word) => queryWords.includes(word));

  return {
    product: isExactProductMatch ? bestMatch.product : null,
    relatedProduct: bestMatch.product,
    productQuery: queryWords.join(" ")
  };
};

const findComparedProducts = async (message, db) => {
  const stopWords = new Set([
    "a", "an", "and", "are", "based", "better", "by", "compare",
    "compared", "comparison", "customer", "customers", "do", "for",
    "have", "has", "how", "i", "me", "of", "on", "one", "or",
    "product", "products", "please", "review", "reviews", "show",
    "the", "two", "versus", "vs", "what", "which", "with"
  ]);
  const segments = String(message).split(
    /\b(?:between|versus|vs\.?|or|and|with)\b/i,
  );
  const termGroups = segments
    .map((segment) =>
      normalizeText(segment)
        .split(" ")
        .filter(
          (word) =>
            word.length > 1 &&
            !/^\d+$/.test(word) &&
            !stopWords.has(word),
        )
        .slice(0, 10),
    )
    .filter((words) => words.length > 0);

  if (termGroups.length === 0) return [];

  const candidateGroups = await Promise.all(
    termGroups.map(async (words) =>
      db
        .collection("Products")
        .find({
          $and: [
            {
              $or: words.map((word) => ({
                name: { $regex: escapeRegex(word), $options: "i" },
              })),
            },
            ...getAvailableProductConditions(),
          ],
        })
        .project({
          _id: 1,
          name: 1,
          brand: 1,
          category: 1,
          price: 1,
        })
        .limit(100)
        .toArray(),
    ),
  );

  const selected = [];
  const selectedIds = new Set();
  for (const [groupIndex, candidates] of candidateGroups.entries()) {
    const words = termGroups[groupIndex];
    const ranked = candidates
      .map((product) => {
        const productName = normalizeText(product.name);
        const productWords = productName.split(" ").filter(Boolean);
        const matchingWords = productWords.filter((productWord) =>
          words.some((word) => isFuzzyWordMatch(word, productWord)),
        ).length;
        const matchingTerms = words.filter((word) =>
          productWords.some((productWord) =>
            isFuzzyWordMatch(word, productWord),
          ),
        ).length;

        return {
          product,
          matchingWords,
          matchingTerms,
          coverage: matchingWords / Math.max(productWords.length, 1),
          exact: normalizeText(message).includes(productName),
        };
      })
      .filter(
        (candidate) =>
          candidate.matchingWords > 0 &&
          candidate.matchingTerms >= Math.min(2, words.length) &&
          candidate.coverage >= 0.5,
      )
      .sort(
        (first, second) =>
          Number(second.exact) - Number(first.exact) ||
          second.matchingTerms - first.matchingTerms ||
          second.coverage - first.coverage ||
          normalizeText(first.product.name).length -
            normalizeText(second.product.name).length,
      );

    const match = ranked.find(
      ({ product }) => !selectedIds.has(String(product._id)),
    )?.product;
    if (match) {
      selected.push(match);
      selectedIds.add(String(match._id));
    }
  }

  return selected.slice(0, 2).map((product) => product._id);
};

// Extract search intent
const ExtractSearchIntent = async (message) => {
  const db = await MongodbData();

  const [category, brand] = await Promise.all([
    findCategory(message, db),
    findBrand(message, db)
  ]);

  let color = extractColor(message);
  const budget = extractBudget(message);
  const reviewCriteria = extractReviewCriteria(message);
  const comparisonProductIds = reviewCriteria.comparison
    ? await findComparedProducts(message, db)
    : [];

  const productMatch = reviewCriteria.comparison
    ? { product: null, relatedProduct: null, productQuery: null }
    : await findProduct(message, db, {
        category,
        brand,
        color,
        budget
      });
  const {
    product,
    relatedProduct,
    productQuery
  } = productMatch;

  let resolvedProductQuery = productQuery;

  if (
    color &&
    relatedProduct &&
    normalizeText(relatedProduct.name).split(" ").includes(color) &&
    !normalizeText(relatedProduct.color).split(" ").includes(color)
  ) {
    const colorWord = color;
    color = null;

    resolvedProductQuery = [
      ...new Set([
        ...(productQuery ? productQuery.split(" ") : []),
        colorWord
      ])
    ]
      .filter(Boolean)
      .join(" ");
  }

  return {
    type: "product_search",
    budget,
    category: category ? category.name : null,
    categoryId: category ? category._id : null,
    color,
    brand: reviewCriteria.comparison ? null : brand ? brand.name : null,
    brandId: reviewCriteria.comparison ? null : brand ? brand._id : null,
    productName: product ? product.name : null,
    productId: product ? product._id : null,
    comparison: reviewCriteria.comparison,
    comparisonProductIds,
    minRating: reviewCriteria.minRating,
    reviewRanking: reviewCriteria.ranking,
    relatedProduct: relatedProduct
      ? {
          _id: relatedProduct._id,
          name: relatedProduct.name,
          brand: relatedProduct.brand || null,
          category: relatedProduct.category || null,
          color: relatedProduct.color || null,
          price: relatedProduct.price ?? null
        }
      : null,
    productQuery: reviewCriteria.comparison ? null : resolvedProductQuery
  };
};

// Build product search filter
const BuildProductFilter = (intent) => {
  const filter = {};

  if (intent.comparison) {
    filter._id = {
      $in: (intent.comparisonProductIds || []).map((id) =>
        ObjectId.isValid(String(id)) ? new ObjectId(String(id)) : id,
      ),
    };
  } else if (
    intent.productId &&
    ObjectId.isValid(String(intent.productId))
  ) {
    filter._id = new ObjectId(String(intent.productId));
  } else if (intent.productName) {
    filter.name = {
      $regex: `^${escapeRegex(intent.productName)}$`,
      $options: "i"
    };
  } else if (intent.productQuery) {
    const queryWords = normalizeText(intent.productQuery)
      .split(" ")
      .filter(Boolean);

    if (queryWords.length > 0) {
      filter.$and = queryWords.map((word) => ({
        name: {
          $regex: buildNameTermRegex(word),
          $options: "i"
        }
      }));
    }
  }

  if (intent.categoryId) {
    filter.category = {
      $in: namedReferenceValues(
        intent.categoryId,
        intent.category
      )
    };
  }

  if (intent.brandId) {
    filter.brand = {
      $in: namedReferenceValues(
        intent.brandId,
        intent.brand
      )
    };
  }

  if (intent.color) {
    filter.color = {
      $regex: `(^|[^a-z0-9])${escapeRegex(intent.color)}([^a-z0-9]|$)`,
      $options: "i"
    };
  }

  if (
    intent.budget !== null &&
    intent.budget !== undefined
  ) {
    filter.$expr = {
      $lte: [
        {
          $convert: {
            input: "$price",
            to: "double",
            onError: -1,
            onNull: -1
          }
        },
        intent.budget
      ]
    };
  }

  if (intent.minRating !== null && intent.minRating !== undefined) {
    filter.$and = [
        ...(filter.$and || []),
        {
          $expr: {
            $gte: [
              {
                $convert: {
                  input: "$rating",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
              intent.minRating,
            ],
          },
        },
    ];
  }

  if (intent.reviewRanking === "no_reviews") {
    filter.$and = [
        ...(filter.$and || []),
        {
          $expr: {
            $eq: [
              {
                $convert: {
                  input: "$reviews",
                  to: "double",
                  onError: -1,
                  onNull: -1,
                },
              },
              0,
            ],
          },
        },
    ];
  }

  filter.$and = [
    ...(filter.$and || []),
    ...getAvailableProductConditions()
  ];

  return filter;
};

// Product lookup and formatting stages
const getProductStages = (
  sort = { numericPrice: 1, _id: 1 }
) => [
  {
    $addFields: {
      numericPrice: {
        $convert: {
          input: "$price",
          to: "double",
          onError: 0,
          onNull: 0
        }
      },
      numericRating: {
        $convert: {
          input: "$rating",
          to: "double",
          onError: 0,
          onNull: 0,
        },
      },
      numericReviews: {
        $convert: {
          input: "$reviews",
          to: "double",
          onError: 0,
          onNull: 0,
        },
      }
    }
  },
  {
    $addFields: {
      confidenceAdjustedRating: {
        $divide: [
          {
            $add: [
              { $multiply: ["$numericRating", "$numericReviews"] },
              17.5,
            ],
          },
          { $add: ["$numericReviews", 5] },
        ],
      },
    },
  },
  {
    $lookup: {
      from: "Brand",
      localField: "brand",
      foreignField: "_id",
      as: "_brand"
    }
  },
  {
    $lookup: {
      from: "category",
      localField: "category",
      foreignField: "_id",
      as: "_category"
    }
  },
  {
    $addFields: {
      brandName: {
        $ifNull: [
          { $arrayElemAt: ["$_brand.name", 0] },
          {
            $ifNull: [
              "$brand.name",
              {
                $cond: [
                  { $eq: [{ $type: "$brand" }, "string"] },
                  "$brand",
                  null
                ]
              }
            ]
          }
        ]
      },
      categoryName: {
        $ifNull: [
          { $arrayElemAt: ["$_category.name", 0] },
          {
            $ifNull: [
              "$category.name",
              {
                $cond: [
                  { $eq: [{ $type: "$category" }, "string"] },
                  "$category",
                  null
                ]
              }
            ]
          }
        ]
      }
    }
  },
  { $sort: sort },
  {
    $project: {
      numericPrice: 0,
      numericRating: 0,
      numericReviews: 0,
      confidenceAdjustedRating: 0,
      _brand: 0,
      _category: 0,
    },
  }
];

const getSearchSort = (intent) => {
  if (intent.reviewRanking === "most_reviewed") {
    return {
      numericReviews: -1,
      confidenceAdjustedRating: -1,
      numericPrice: 1,
      _id: 1,
    };
  }

  if (intent.reviewRanking === "no_reviews") {
    return { numericPrice: 1, _id: 1 };
  }

  if (intent.reviewRanking === "best_rated") {
    return {
      confidenceAdjustedRating: -1,
      numericReviews: -1,
      numericPrice: 1,
      _id: 1,
    };
  }

  return { numericPrice: 1, _id: 1 };
};

// Execute product search
const ExecuteProductSearch = async (
  filter,
  pagination,
  sort = { numericPrice: 1, _id: 1 }
) => {
  const db = await MongodbData();
  const productStages = getProductStages(sort);

  const collection = db.collection("Products");

  if (pagination) {
    const [result] = await collection
      .aggregate([
        { $match: filter },
        {
          $facet: {
            metadata: [{ $count: "total" }],
            products: [
              ...productStages.slice(0, -1),
              {
                $skip: (pagination.page - 1) * pagination.pageSize
              },
              { $limit: pagination.pageSize },
              productStages[productStages.length - 1]
            ]
          }
        },
        {
          $project: {
            products: 1,
            total: {
              $ifNull: [
                { $arrayElemAt: ["$metadata.total", 0] },
                0
              ]
            }
          }
        }
      ])
      .toArray();

    const response = {
      products: result ? result.products : [],
      total: result ? result.total : 0
    };

    return response;
  }

  const products = await collection
    .aggregate([
      { $match: filter },
      ...productStages
    ])
    .toArray();

  return products;
};

// Product search
const SearchProducts = async (intent) => {
  const filter = BuildProductFilter(intent);

  return await ExecuteProductSearch(filter, null, getSearchSort(intent));
};

const SearchProductsPage = async (intent, pagination) => {
  const filter = BuildProductFilter(intent);

  return await ExecuteProductSearch(
    filter,
    pagination,
    getSearchSort(intent),
  );
};

// Latest products
const SearchLatestProducts = async (page = 1, pageSize = 10) => {
  const db = await MongodbData();

  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(
    50,
    Math.max(1, Number(pageSize) || 10)
  );

  const filter = {
    $and: getAvailableProductConditions()
  };

  const collection = db.collection("Products");
  const stages = getProductStages({ _id: -1 });

  const [result] = await collection
    .aggregate([
      { $match: filter },
      {
        $facet: {
          metadata: [{ $count: "total" }],
          products: [
            ...stages.slice(0, -1),
            { $skip: (safePage - 1) * safePageSize },
            { $limit: safePageSize },
            stages[stages.length - 1]
          ]
        }
      },
      {
        $project: {
          products: 1,
          total: {
            $ifNull: [
              { $arrayElemAt: ["$metadata.total", 0] },
              0
            ]
          }
        }
      }
    ])
    .toArray();

  const total = result ? result.total : 0;

  return {
    products: result ? result.products : [],
    total,
    pagination: {
      page: safePage,
      pageSize: safePageSize,
      total,
      hasMore: safePage * safePageSize < total
    }
  };
};

// Related products
const SearchRelatedProducts = async (product) => {
  if (!product) return [];

  const relatedConditions = [];

  const categoryValues = referenceValues(product.category);
  const brandValues = referenceValues(product.brand);

  if (categoryValues.length > 0) {
    relatedConditions.push({
      category: { $in: categoryValues }
    });
  }

  if (brandValues.length > 0) {
    relatedConditions.push({
      brand: { $in: brandValues }
    });
  }

  const nameWords = normalizeText(product.name)
    .split(" ")
    .filter((word) => word.length >= 4);

  if (nameWords.length >= 2) {
    relatedConditions.push({
      $and: nameWords.map((word) => ({
        name: {
          $regex: buildNameTermRegex(word),
          $options: "i"
        }
      }))
    });
  }

  const numericPrice = Number(product.price);

  if (
    product.color &&
    Number.isFinite(numericPrice) &&
    numericPrice > 0
  ) {
    relatedConditions.push({
      color: {
        $regex: `^${escapeRegex(product.color)}$`,
        $options: "i"
      },
      $expr: {
        $and: [
          {
            $gte: [
              {
                $convert: {
                  input: "$price",
                  to: "double",
                  onError: -1,
                  onNull: -1
                }
              },
              numericPrice * 0.8
            ]
          },
          {
            $lte: [
              {
                $convert: {
                  input: "$price",
                  to: "double",
                  onError: -1,
                  onNull: -1
                }
              },
              numericPrice * 1.2
            ]
          }
        ]
      }
    });
  }

  if (relatedConditions.length === 0) return [];

  const filter = {
    $or: relatedConditions,
    $and: getAvailableProductConditions()
  };

  if (
    product._id &&
    ObjectId.isValid(String(product._id))
  ) {
    filter._id = {
      $ne: new ObjectId(String(product._id))
    };
  }

  return await ExecuteProductSearch(filter);
};

// Alternative products
const SearchAlternativeProducts = async (intent) => {
  const alternatives = [];
  const relatedProduct = intent.relatedProduct;

  const categoryId =
    intent.categoryId ||
    (relatedProduct && relatedProduct.category);

  const hasCatalogRelation = Boolean(
    intent.brandId || intent.categoryId
  );

  if (!hasCatalogRelation) {
    const relatedProducts =
      await SearchRelatedProducts(relatedProduct);

    if (relatedProducts.length > 0) {
      alternatives.push({
        type: "related_products",
        message: "Here are related products from the catalog.",
        products: relatedProducts.slice(0, 20)
      });
    }

    return alternatives;
  }

  const alternativeBaseIntent = {
    ...intent,
    productName: null,
    productId: null,
    productQuery:
      (intent.productQuery || "")
        .split(" ")
        .filter((word) =>
          [
            "men",
            "mens",
            "women",
            "womens",
            "male",
            "female"
          ].includes(word)
        )
        .join(" ") || null,
    relatedProduct: null
  };

  // Priority 1: Remove color
  const colorRelaxedIntent = {
    ...alternativeBaseIntent,
    color: null
  };

  const colorResult = await SearchProductsPage(
    colorRelaxedIntent,
    {
      page: 1,
      pageSize: 20
    }
  );

  if (colorResult.products.length > 0) {
    alternatives.push({
      type: "different_color",
      message:
        "Exact color is unavailable. Here are products in other colors.",
      products: colorResult.products
    });
  }

  // Priority 2: Increase budget by 20%
  if (
    intent.budget !== null &&
    intent.budget !== undefined
  ) {
    const budgetRelaxedIntent = {
      ...alternativeBaseIntent,
      budget: Math.ceil(intent.budget * 1.2)
    };

    const budgetResult = await SearchProductsPage(
      budgetRelaxedIntent,
      {
        page: 1,
        pageSize: 20
      }
    );

    if (budgetResult.products.length > 0) {
      alternatives.push({
        type: "higher_budget",
        message:
          "Here are products within a 20% higher budget.",
        products: budgetResult.products
      });
    }
  }

  // Priority 3: Remove brand
  if (intent.brandId && categoryId) {
    const brandRelaxedIntent = {
      ...alternativeBaseIntent,
      categoryId,
      brand: null,
      brandId: null
    };

    const brandResult = await SearchProductsPage(
      brandRelaxedIntent,
      {
        page: 1,
        pageSize: 20
      }
    );

    if (brandResult.products.length > 0) {
      alternatives.push({
        type: "different_brand",
        message:
          "Here are products from other brands.",
        products: brandResult.products
      });
    }
  }

  // Priority 4: Remove color and increase budget
  if (
    intent.color &&
    intent.budget !== null &&
    intent.budget !== undefined
  ) {
    const combinedRelaxedIntent = {
      ...alternativeBaseIntent,
      color: null,
      budget: Math.ceil(intent.budget * 1.2)
    };

    const combinedResult = await SearchProductsPage(
      combinedRelaxedIntent,
      {
        page: 1,
        pageSize: 20
      }
    );

    if (combinedResult.products.length > 0) {
      alternatives.push({
        type: "different_color_and_higher_budget",
        message:
          "Here are products in other colors with a slightly higher budget.",
        products: combinedResult.products
      });
    }
  }

  // Remove duplicate products
  const seen = new Set();

  return alternatives
    .map((alternative) => ({
      ...alternative,
      products: alternative.products.filter((product) => {
        const id = String(product._id);

        if (seen.has(id)) return false;

        seen.add(id);
        return true;
      })
    }))
    .filter(
      (alternative) => alternative.products.length > 0
    );
};

module.exports = {
  ExtractSearchIntent,
  SearchProducts,
  SearchProductsPage,
  SearchRelatedProducts,
  SearchAlternativeProducts,
  SearchLatestProducts
};
