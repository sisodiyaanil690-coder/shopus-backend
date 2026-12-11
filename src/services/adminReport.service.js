const { ObjectId } = require("mongodb");

const TIME_ZONE = "Asia/Kolkata";
const LOW_STOCK_THRESHOLD = 5;
const REPORT_SECTIONS = [
  "orders",
  "payments",
  "revenue",
  "products",
  "customers",
  "sellers",
  "supportTickets",
];
const ORDER_STATUSES = [
  "Placed",
  "Processing",
  "Shipped",
  "Delivered",
  "Completed",
  "Failed",
  "Cancellation Requested",
  "Cancelled",
  "Refund Requested",
];
const PAYMENT_STATUSES = ["Pending", "Paid", "Failed", "Refunded", "Created", "Processing"];
const PAYMENT_METHODS = ["COD", "Online", "Razorpay"];

const asObjectId = (value) => (ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null);
const asString = (value) => (value === undefined || value === null ? "" : String(value));
const amountOf = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
};

const dateKeyInKolkata = (value) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const date = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${date.year}-${date.month}-${date.day}`;
};

const shiftDateKey = (dateKey, days) => {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
};

const localMidnightUtc = (dateKey) => {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, -5, -30));
};

const isValidDateKey = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
};

const calculateDateRange = (input = {}, now = new Date()) => {
  const preset = input.preset || "this_month";
  const today = dateKeyInKolkata(now);
  const [year, month] = today.split("-").map(Number);
  let startDate;
  let endDate = today;

  if (preset === "custom") {
    startDate = input.startDate;
    endDate = input.endDate;
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || startDate > endDate) {
      const error = new Error("Provide a valid custom report start and end date.");
      error.statusCode = 400;
      throw error;
    }
  } else if (preset === "today") {
    startDate = today;
  } else if (preset === "this_week") {
    const weekday = new Date(Date.UTC(year, month - 1, Number(today.slice(-2)))).getUTCDay();
    startDate = shiftDateKey(today, -((weekday + 6) % 7));
  } else if (preset === "this_month") {
    startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  } else if (preset === "last_month") {
    const lastMonth = new Date(Date.UTC(year, month - 2, 1));
    startDate = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, "0")}-01`;
    endDate = shiftDateKey(`${year}-${String(month).padStart(2, "0")}-01`, -1);
  } else if (preset === "this_year") {
    startDate = `${year}-01-01`;
  } else if (preset === "last_year") {
    startDate = `${year - 1}-01-01`;
    endDate = `${year - 1}-12-31`;
  } else {
    const error = new Error("Unsupported report date range.");
    error.statusCode = 400;
    throw error;
  }

  return {
    preset,
    startDate,
    endDate,
    startAt: localMidnightUtc(startDate),
    endExclusive: localMidnightUtc(shiftDateKey(endDate, 1)),
    timezone: TIME_ZONE,
  };
};

const validateReportFilters = (input = {}) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const error = new Error("Report filters must be an object.");
    error.statusCode = 400;
    throw error;
  }
  const allowed = new Set([
    "orderStatus",
    "paymentStatus",
    "paymentMethod",
    "productId",
    "categoryId",
    "brandId",
    "sellerId",
    "customerId",
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    const error = new Error("Unsupported report filter.");
    error.statusCode = 400;
    throw error;
  }

  const filters = {};
  for (const key of ["orderStatus", "paymentStatus", "paymentMethod"]) {
    const value = input[key];
    if (value === undefined || value === "") continue;
    const allowedValues =
      key === "orderStatus"
        ? ORDER_STATUSES
        : key === "paymentStatus"
          ? PAYMENT_STATUSES
          : PAYMENT_METHODS;
    if (typeof value !== "string" || !allowedValues.includes(value)) {
      const error = new Error(`Invalid ${key} report filter.`);
      error.statusCode = 400;
      throw error;
    }
    filters[key] = value;
  }
  for (const key of ["productId", "categoryId", "brandId", "sellerId", "customerId"]) {
    const value = input[key];
    if (value === undefined || value === "") continue;
    const id = asObjectId(value);
    if (!id) {
      const error = new Error(`Invalid ${key} report filter.`);
      error.statusCode = 400;
      throw error;
    }
    filters[key] = id;
  }
  return filters;
};

const normalizeSections = (sections) => {
  if (!Array.isArray(sections) || sections.length === 0) {
    const error = new Error("Select at least one report section.");
    error.statusCode = 400;
    throw error;
  }
  if (sections.includes("all")) return [...REPORT_SECTIONS];
  if (sections.some((section) => !REPORT_SECTIONS.includes(section))) {
    const error = new Error("One or more report sections are invalid.");
    error.statusCode = 400;
    throw error;
  }
  return [...new Set(sections)];
};

const legacyOrderDate = (order) => {
  if (order.createdAt) {
    const date = new Date(order.createdAt);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof order.add_At !== "string") return null;
  const text = order.add_At.trim();
  const usDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!usDate) {
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const [, month, day, year] = usDate;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), -5, -30));
};

const inRange = (date, range) =>
  Boolean(date && date >= range.startAt && date < range.endExclusive);

const getOrderDateQuery = (range) => ({
  $or: [
    { createdAt: { $gte: range.startAt, $lt: range.endExclusive } },
    { createdAt: { $exists: false } },
    { createdAt: null },
  ],
});

const productKey = (value) => asString(value?._id || value);

const referenceId = (value) =>
  value && typeof value === "object" && !(value instanceof ObjectId)
    ? asString(value._id || value.id)
    : asString(value);

const isRefundedOrder = (order) => {
  const paymentStatus = String(order.paymentStatus || "").toLowerCase();
  const refundStatus = String(order.refundStatus || "").toLowerCase();
  return paymentStatus.includes("refund") ||
    ["processed", "completed", "succeeded", "refunded"].includes(refundStatus);
};

const matchesItemFilters = (item, filters, productsById) => {
  const product = productsById.get(asString(item.productId));
  if (filters.productId && asString(item.productId) !== asString(filters.productId)) return false;
  if (
    filters.categoryId &&
    referenceId(item.category || product?.category) !== asString(filters.categoryId)
  ) return false;
  if (
    filters.brandId &&
    referenceId(item.brand || product?.brand) !== asString(filters.brandId)
  ) return false;
  if (
    filters.sellerId &&
    referenceId(item.sellerId || product?.sellerId) !== asString(filters.sellerId)
  ) return false;
  return true;
};

const hasItemFilter = (filters) =>
  ["productId", "categoryId", "brandId", "sellerId"].some((key) => filters[key]);

const matchesOrderFilters = (order, filters, productsById) => {
  if (filters.orderStatus && order.orderStatus !== filters.orderStatus) return false;
  if (
    filters.paymentStatus &&
    (filters.paymentStatus === "Refunded"
      ? !isRefundedOrder(order)
      : order.paymentStatus !== filters.paymentStatus)
  ) return false;
  if (filters.paymentMethod && order.paymentMethod !== filters.paymentMethod) return false;
  if (filters.customerId && asString(order.userId) !== asString(filters.customerId)) return false;
  return !hasItemFilter(filters) ||
    (order.items || []).some((item) => matchesItemFilters(item, filters, productsById));
};

const groupCounts = (records, field, fallback = "Unknown") => {
  const values = new Map();
  for (const record of records) {
    const key = asString(record[field]) || fallback;
    values.set(key, (values.get(key) || 0) + 1);
  }
  return [...values.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => left.name.localeCompare(right.name));
};

const generateReport = async ({
  db,
  dateRange = {},
  sections: requestedSections,
  filters: inputFilters = {},
  now = new Date(),
}) => {
  const range = calculateDateRange(dateRange, now);
  const sections = normalizeSections(requestedSections);
  const filters = validateReportFilters(inputFilters);
  const ordersCollection = db.collection("Orders");
  const productsCollection = db.collection("Products");
  const usersCollection = db.collection("users");
  const [
    orderCandidates,
    allProducts,
    categories,
    brands,
    customerCount,
    sellerCount,
    customers,
    sellers,
  ] =
    await Promise.all([
      ordersCollection.find(getOrderDateQuery(range)).toArray(),
      productsCollection.find({}, {
        projection: {
          _id: 1,
          name: 1,
          price: 1,
          qty: 1,
          isAvailable: 1,
          category: 1,
          brand: 1,
          sellerId: 1,
          imgurl: 1,
        },
      }).toArray(),
      db.collection("category").find({}, {
        projection: { _id: 1, name: 1, category: 1 },
      }).toArray(),
      db.collection("brand").find({}, {
        projection: { _id: 1, name: 1, brand: 1 },
      }).toArray(),
      usersCollection.countDocuments({ role: "user" }),
      usersCollection.countDocuments({ role: "seller" }),
      usersCollection.find({ role: "user" }, {
        projection: { _id: 1, username: 1, email: 1, createdAt: 1 },
      }).toArray(),
      usersCollection.find({ role: "seller" }, {
        projection: { _id: 1, username: 1 },
      }).toArray(),
    ]);

  const productsById = new Map(allProducts.map((product) => [productKey(product), product]));
  const categoriesById = new Map(categories.map((category) => [
    asString(category._id),
    category.name || category.category || null,
  ]));
  const brandsById = new Map(brands.map((brand) => [
    asString(brand._id),
    brand.name || brand.brand || null,
  ]));
  const sellersById = new Map(sellers.map((seller) => [
    asString(seller._id),
    seller.username || null,
  ]));
  const orders = orderCandidates
    .filter((order) => inRange(legacyOrderDate(order), range))
    .filter((order) => matchesOrderFilters(order, filters, productsById))
    .sort((left, right) => legacyOrderDate(right) - legacyOrderDate(left));

  const orderUserIds = [...new Set(orders.map((order) => asString(order.userId)).filter(Boolean))];
  const userIds = orderUserIds.flatMap((id) => {
    const objectId = asObjectId(id);
    return objectId ? [objectId, id] : [id];
  });
  const orderCustomers = userIds.length
    ? await usersCollection.find({ _id: { $in: userIds } }, {
      projection: { _id: 1, username: 1, email: 1 },
    }).toArray()
    : [];
  const customersById = new Map(orderCustomers.map((customer) => [asString(customer._id), customer]));

  const paidOrders = orders.filter(
    (order) =>
      String(order.paymentStatus || "").toLowerCase() === "paid" &&
      !["cancelled", "failed"].includes(String(order.orderStatus || "").toLowerCase()),
  );
  const refundedAmount = paidOrders.reduce((total, order) => {
    return total + amountOf(order.refundAmount);
  }, 0);
  const grossRevenue = paidOrders.reduce((total, order) => total + amountOf(order.grandTotal), 0);
  const netRevenue = Math.max(0, grossRevenue - refundedAmount);
  const deliveredOrders = paidOrders.filter((order) =>
    ["delivered", "completed"].includes(String(order.orderStatus || "").toLowerCase()),
  );
  const canceledOrders = orders.filter(
    (order) => String(order.orderStatus || "").toLowerCase() === "cancelled",
  );

  const statusCounts = groupCounts(orders, "orderStatus");
  const paymentsByMethod = [...new Set(orders.map((order) => order.paymentMethod || "Unknown"))]
    .sort()
    .map((method) => {
      const methodOrders = orders.filter((order) => (order.paymentMethod || "Unknown") === method);
      const successful = methodOrders.filter(
        (order) =>
          String(order.paymentStatus || "").toLowerCase() === "paid" &&
          !["cancelled", "failed"].includes(String(order.orderStatus || "").toLowerCase()) &&
          !isRefundedOrder(order),
      );
      return {
        method,
        orders: methodOrders.length,
        successfulPayments: successful.length,
        successfulAmount: successful.reduce((total, order) => total + amountOf(order.grandTotal), 0),
      };
    });

  const revenueByDay = new Map();
  const revenueByMonth = new Map();
  for (const order of paidOrders) {
    const date = legacyOrderDate(order);
    if (!date) continue;
    const day = dateKeyInKolkata(date);
    const month = day.slice(0, 7);
    const amount = amountOf(order.grandTotal);
    revenueByDay.set(day, (revenueByDay.get(day) || 0) + amount);
    revenueByMonth.set(month, (revenueByMonth.get(month) || 0) + amount);
  }

  const salesByProduct = new Map();
  const salesBySeller = new Map();
  for (const order of paidOrders) {
    for (const item of order.items || []) {
      if (hasItemFilter(filters) && !matchesItemFilters(item, filters, productsById)) continue;
      const quantity = amountOf(item.quantity);
      const amount = amountOf(item.total) || amountOf(item.price) * quantity;
      const id = asString(item.productId);
      const product = productsById.get(id);
      const key = id || String(item.name || "unknown");
      const current = salesByProduct.get(key) || {
        productId: id || null,
        name: item.name || product?.name || null,
        image: item.imgurl || item.image || product?.imgurl || product?.image || null,
        quantity: 0,
        revenue: 0,
        orderCount: 0,
        categoryId: referenceId(item.category || product?.category) || null,
        category: categoriesById.get(referenceId(item.category || product?.category)) ||
          (typeof (item.category || product?.category) === "string" &&
            !ObjectId.isValid(item.category || product?.category)
            ? item.category || product?.category
            : null),
        brandId: referenceId(item.brand || product?.brand) || null,
        brand: brandsById.get(referenceId(item.brand || product?.brand)) ||
          (typeof (item.brand || product?.brand) === "string" &&
            !ObjectId.isValid(item.brand || product?.brand)
            ? item.brand || product?.brand
            : null),
        sellerId: referenceId(item.sellerId || product?.sellerId) || null,
        sellerName: null,
        orderIds: new Set(),
      };
      current.quantity += quantity;
      current.revenue += amount;
      current.orderIds.add(asString(order._id));
      current.orderCount = current.orderIds.size;
      current.sellerName = sellersById.get(current.sellerId) ||
        item.sellerName || product?.sellerName || null;
      salesByProduct.set(key, current);
      const sellerId = current.sellerId;
      if (sellerId) {
        const seller = salesBySeller.get(sellerId) || {
          sellerId,
          name: sellersById.get(sellerId) || "Seller",
          quantity: 0,
          revenue: 0,
        };
        seller.quantity += quantity;
        seller.revenue += amount;
        salesBySeller.set(sellerId, seller);
      }
    }
  }

  const selectedProducts = allProducts.filter((product) => {
    if (filters.productId && productKey(product) !== asString(filters.productId)) return false;
    if (filters.categoryId && asString(product.category) !== asString(filters.categoryId)) return false;
    if (filters.brandId && asString(product.brand) !== asString(filters.brandId)) return false;
    if (filters.sellerId && asString(product.sellerId) !== asString(filters.sellerId)) return false;
    return true;
  });
  const productSales = [...salesByProduct.values()].sort(
    (left, right) => right.quantity - left.quantity || right.revenue - left.revenue,
  );
  productSales.forEach((product) => {
    product.orderCount = product.orderIds.size;
    delete product.orderIds;
  });
  const sellerSales = [...salesBySeller.values()].sort(
    (left, right) => right.revenue - left.revenue,
  );
  const customerOrderCounts = new Map();
  for (const order of orders) {
    const status = String(order.orderStatus || "").toLowerCase();
    if (status === "cancelled") continue;
    const key = asString(order.userId);
    if (key) customerOrderCounts.set(key, (customerOrderCounts.get(key) || 0) + 1);
  }
  const scopedCustomers = filters.customerId
    ? customers.filter((customer) => asString(customer._id) === asString(filters.customerId))
    : customers;
  const newCustomers = scopedCustomers.filter((customer) =>
    inRange(customer.createdAt ? new Date(customer.createdAt) : null, range),
  ).length;
  const supportTickets = sections.includes("supportTickets")
    ? await db.collection("SupportTickets").find(getOrderDateQuery(range)).toArray()
    : [];
  const rangeTickets = supportTickets.filter((ticket) => inRange(legacyOrderDate(ticket), range));
  const paymentAttempts = sections.includes("payments")
    ? await db.collection("PaymentOrders").find(getOrderDateQuery(range)).toArray()
    : [];
  const linkedPaymentIds = new Set(
    orders.flatMap((order) => [asString(order.paymentId), asString(order.razorpayOrderId)]),
  );
  const openAttempts = paymentAttempts.filter((attempt) => {
    const status = String(attempt.status || "").toLowerCase();
    const linkedToOrder = attempt.orderId && orders.some(
      (order) => asString(order._id) === asString(attempt.orderId),
    );
    if (filters.paymentStatus && status !== filters.paymentStatus.toLowerCase()) return false;
    if (filters.paymentMethod && attempt.paymentMethod !== filters.paymentMethod) return false;
    return !linkedToOrder &&
      !linkedPaymentIds.has(asString(attempt.paymentId)) &&
      inRange(legacyOrderDate(attempt), range) &&
      (!filters.customerId || asString(attempt.userId) === asString(filters.customerId)) &&
      (!hasItemFilter(filters) ||
        (attempt.items || []).some((item) => matchesItemFilters(item, filters, productsById)));
  });
  const paymentStatusCounts = {
    successful:
      paidOrders.filter((order) => !isRefundedOrder(order)).length +
      openAttempts.filter((item) => String(item.status).toLowerCase() === "paid").length,
    pending:
      orders.filter((order) =>
        String(order.paymentStatus || "").toLowerCase() === "pending" &&
        !["cancelled", "failed"].includes(String(order.orderStatus || "").toLowerCase()),
      ).length +
      openAttempts.filter((item) => ["created", "processing"].includes(String(item.status || "").toLowerCase())).length,
    failed:
      orders.filter((order) => String(order.paymentStatus || "").toLowerCase() === "failed").length +
      openAttempts.filter((item) => String(item.status || "").toLowerCase() === "failed").length,
    refunded: orders.filter(isRefundedOrder).length,
  };
  const inventoryAvailable = selectedProducts.filter((product) => {
    const quantity = amountOf(product.qty);
    const unavailable = ["false", "0", "unavailable"].includes(
      String(product.isAvailable ?? "").toLowerCase(),
    ) || product.isAvailable === false;
    return quantity > 0 && !unavailable;
  });

  const report = {
    generatedAt: now,
    timezone: TIME_ZONE,
    period: { startDate: range.startDate, endDate: range.endDate },
    filters: Object.fromEntries(
      Object.entries(filters).map(([key, value]) => [key, String(value)]),
    ),
    sections,
    summary: {
      totalOrders: orders.length,
      successfulPayments: paymentStatusCounts.successful,
      revenue: netRevenue,
      totalProductsSold: productSales.reduce((total, product) => total + product.quantity, 0),
      totalCustomers: new Set(
        paidOrders
          .filter((order) => !isRefundedOrder(order))
          .map((order) => asString(order.userId))
          .filter(Boolean),
      ).size,
      totalSalesAmount: netRevenue,
    },
  };

  const customerPurchases = [];
  const orderRecords = orders.map((order) => {
    const customer = customersById.get(asString(order.userId));
    const products = (order.items || [])
      .filter((item) => !hasItemFilter(filters) || matchesItemFilters(item, filters, productsById))
      .map((item) => {
        const product = productsById.get(asString(item.productId));
        const quantity = amountOf(item.quantity);
        const unitPrice =
          item.price !== undefined && item.price !== null
            ? amountOf(item.price)
            : item.unitPrice !== undefined && item.unitPrice !== null
              ? amountOf(item.unitPrice)
              : item.total !== undefined && quantity > 0
                ? amountOf(item.total) / quantity
                : null;
        const itemAmount =
          item.total !== undefined && item.total !== null
            ? amountOf(item.total)
            : unitPrice === null
              ? null
              : unitPrice * quantity;
        const categoryRef = item.category || product?.category;
        const brandRef = item.brand || product?.brand;
        const sellerRef = item.sellerId || product?.sellerId;
        const purchase = {
          orderId: asString(order._id),
          customerName: customer?.username || null,
          customerEmail: customer?.email || null,
          productId: asString(item.productId) || null,
          productName: item.name || product?.name || null,
          image: item.imgurl || item.image || product?.imgurl || product?.image || null,
          quantity,
          unitAmount: unitPrice,
          amount: itemAmount,
          orderDate: legacyOrderDate(order),
          paymentMethod: order.paymentMethod || null,
          paymentStatus: order.paymentStatus || "Unknown",
          refundStatus: order.refundStatus || null,
          refundAmount: amountOf(order.refundAmount),
          orderStatus: order.orderStatus || "Unknown",
          categoryId: referenceId(categoryRef) || null,
          category: categoriesById.get(referenceId(categoryRef)) ||
            (typeof categoryRef === "string" && !ObjectId.isValid(categoryRef)
              ? categoryRef
              : null),
          brandId: referenceId(brandRef) || null,
          brand: brandsById.get(referenceId(brandRef)) ||
            (typeof brandRef === "string" && !ObjectId.isValid(brandRef) ? brandRef : null),
          sellerId: referenceId(sellerRef) || null,
          sellerName: sellersById.get(referenceId(sellerRef)) ||
            item.sellerName || product?.sellerName || null,
        };
        customerPurchases.push(purchase);
        return {
          productId: purchase.productId,
          name: purchase.productName,
          image: purchase.image,
          quantity,
          unitAmount: unitPrice,
          amount: itemAmount,
          category: purchase.category,
          brand: purchase.brand,
          sellerName: purchase.sellerName,
        };
      });
    return {
      orderId: asString(order._id),
      date: legacyOrderDate(order),
      customer: customer?.username || null,
      customerEmail: customer?.email || null,
      status: order.orderStatus || "Unknown",
      paymentStatus: order.paymentStatus || "Unknown",
      refundStatus: order.refundStatus || null,
      refundAmount: amountOf(order.refundAmount),
      paymentMethod: order.paymentMethod || "Unknown",
      products,
      subtotal: amountOf(order.subtotal),
      shippingCharge: amountOf(order.shippingCharge),
      amount: amountOf(order.grandTotal),
    };
  });

  if (sections.includes("orders")) {
    report.orders = {
      total: orders.length,
      byStatus: statusCounts,
      records: orderRecords,
      productPurchases: customerPurchases,
    };
  }
  if (sections.includes("payments")) {
    report.payments = {
      ...paymentStatusCounts,
      byMethod: paymentsByMethod,
      unlinkedAttempts: openAttempts.map((attempt) => ({
        paymentMethod: attempt.paymentMethod || "Razorpay",
        status: attempt.status || "Unknown",
        transactionId: attempt.paymentId || attempt.razorpayOrderId || null,
        paymentId: attempt.paymentId || null,
        razorpayOrderId: attempt.razorpayOrderId || null,
        orderId: asString(attempt.orderId) || null,
        amount: amountOf(attempt.amount) / 100,
        createdAt: legacyOrderDate(attempt),
      })),
      transactions: orders.map((order) => ({
        orderId: asString(order._id),
        transactionId: order.paymentId || order.razorpayOrderId || null,
        razorpayPaymentId: order.paymentId || null,
        razorpayOrderId: order.razorpayOrderId || null,
        method: order.paymentMethod || "Unknown",
        status: order.paymentStatus || "Unknown",
        refundStatus: order.refundStatus || null,
        amount: amountOf(order.grandTotal),
      })),
      refunds: orders
        .filter((order) => order.refundStatus || amountOf(order.refundAmount) > 0)
        .map((order) => ({
          orderId: asString(order._id),
          status: order.refundStatus || "Unknown",
          amount: amountOf(order.refundAmount),
        })),
    };
  }
  if (sections.includes("revenue")) {
    report.revenue = {
      gross: grossRevenue,
      total: netRevenue,
      delivered: deliveredOrders.reduce((total, order) => total + amountOf(order.grandTotal), 0),
      averageOrderValue: paidOrders.length ? grossRevenue / paidOrders.length : 0,
      byDay: [...revenueByDay.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([date, amount]) => ({ date, amount })),
      byMonth: [...revenueByMonth.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([month, amount]) => ({ month, amount })),
      cod: paymentsByMethod.filter((item) => item.method === "COD")
        .reduce((total, item) => total + item.successfulAmount, 0),
      online: paymentsByMethod.filter((item) => item.method !== "COD")
        .reduce((total, item) => total + item.successfulAmount, 0),
      canceledAmount: canceledOrders.reduce((total, order) => total + amountOf(order.grandTotal), 0),
      refundedAmount,
      canceledOrders: canceledOrders.length,
    };
  }
  if (sections.includes("products")) {
    report.products = {
      total: selectedProducts.length,
      available: inventoryAvailable.length,
      lowStock: inventoryAvailable.filter(
        (product) => amountOf(product.qty) <= LOW_STOCK_THRESHOLD,
      ).length,
      outOfStock: selectedProducts.filter(
        (product) => amountOf(product.qty) <= 0 ||
          product.isAvailable === false ||
          ["false", "0", "unavailable"].includes(String(product.isAvailable ?? "").toLowerCase()),
      ).length,
      lowStockThreshold: LOW_STOCK_THRESHOLD,
      bestSelling: productSales.slice(0, 20),
      productSales,
      inventory: selectedProducts.map((product) => ({
        productId: productKey(product),
        name: product.name || "Product",
        quantity: amountOf(product.qty),
        availability: product.isAvailable ?? "not specified",
      })),
    };
  }
  if (sections.includes("customers")) {
    report.customers = {
      total: filters.customerId ? scopedCustomers.length : customerCount,
      new: newCustomers,
      placedOrders: customerOrderCounts.size,
      repeat: [...customerOrderCounts.values()].filter((count) => count > 1).length,
      purchaseDetails: customerPurchases,
    };
  }
  if (sections.includes("sellers")) {
    const scopedSellers = filters.sellerId
      ? sellers.filter((seller) => asString(seller._id) === asString(filters.sellerId))
      : sellers;
    report.sellers = { total: filters.sellerId ? scopedSellers.length : sellerCount, sales: sellerSales };
  }
  if (sections.includes("supportTickets")) {
    report.supportTickets = {
      total: rangeTickets.length,
      byStatus: groupCounts(rangeTickets, "status"),
      records: rangeTickets.map((ticket) => ({
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        status: ticket.status,
        priority: ticket.priority,
        createdAt: legacyOrderDate(ticket),
      })),
    };
  }
  return report;
};

const getReportFilterOptions = async (db) => {
  const [products, categories, brands, customers, sellers] = await Promise.all([
    db.collection("Products").find({}, { projection: { _id: 1, name: 1 } }).toArray(),
    db.collection("category").find({}, { projection: { _id: 1, name: 1, category: 1 } }).toArray(),
    db.collection("brand").find({}, { projection: { _id: 1, name: 1, brand: 1 } }).toArray(),
    db.collection("users").find({ role: "user" }, {
      projection: { _id: 1, username: 1, email: 1 },
    }).toArray(),
    db.collection("users").find({ role: "seller" }, { projection: { _id: 1, username: 1 } }).toArray(),
  ]);
  return {
    products: products.map(({ _id, name }) => ({ id: asString(_id), label: name || "Product" })),
    categories: categories.map((item) => ({
      id: asString(item._id),
      label: item.name || item.category || "Category",
    })),
    brands: brands.map((item) => ({
      id: asString(item._id),
      label: item.name || item.brand || "Brand",
    })),
    customers: customers.map(({ _id, username, email }) => ({
      id: asString(_id),
      label: [username, email].filter(Boolean).join(" — ") || asString(_id),
    })),
    sellers: sellers.map(({ _id, username }) => ({ id: asString(_id), label: username || "Seller" })),
  };
};

const escapeCsv = (value) => {
  const text = String(value ?? "");
  const formulaLike =
    typeof value === "string" &&
    (/^[\t\r\n=+\-@]/.test(text) || /^\s+[=+\-@]/.test(text));
  const safeText = formulaLike ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
};

const reportToCsv = (report) => {
  const columns = [
    "Section", "Metric", "Value", "Customer Name", "Customer Email", "Order ID",
    "Product ID", "Product Name", "Quantity", "Unit Price", "Item Amount",
    "Order Date", "Payment Method", "Payment Status", "Order Status", "Category",
    "Brand", "Seller", "Product Image", "Product Order Count", "Refund Status", "Refund Amount",
  ];
  const lines = [columns.map(escapeCsv).join(",")];
  const addRow = (values) => lines.push(columns.map((column) =>
    escapeCsv(values[column] ?? ""),
  ).join(","));
  const addRows = (section, rows) => {
    rows.forEach((row) => {
      for (const [key, value] of Object.entries(row)) {
        if (value && typeof value === "object") continue;
        addRow({ Section: section, Metric: key, Value: value });
      }
    });
  };
  if (report.orders) {
    for (const order of report.orders.records) {
      if (order.products.length === 0) {
        addRow({
          Section: "orders",
          Metric: "order",
          Value: `${order.orderId} | ${order.customer || ""} | ${order.status} | ${order.paymentStatus} | ${order.amount}`,
          "Customer Name": order.customer,
          "Customer Email": order.customerEmail,
          "Order ID": order.orderId,
          "Order Date": order.date,
          "Payment Method": order.paymentMethod,
          "Payment Status": order.paymentStatus,
          "Order Status": order.status,
          "Refund Status": order.refundStatus,
          "Refund Amount": order.refundAmount,
        });
      }
      for (const product of order.products) {
        addRow({
          Section: "orders",
          Metric: "customer_purchase",
          Value: `${product.name || ""} | ${product.quantity} | ${product.unitAmount ?? ""} | ${product.amount ?? ""}`,
          "Customer Name": order.customer,
          "Customer Email": order.customerEmail,
          "Order ID": order.orderId,
          "Product ID": product.productId,
          "Product Name": product.name,
          Quantity: product.quantity,
          "Unit Price": product.unitAmount,
          "Item Amount": product.amount,
          "Order Date": order.date,
          "Payment Method": order.paymentMethod,
          "Payment Status": order.paymentStatus,
          "Order Status": order.status,
          "Refund Status": order.refundStatus,
          "Refund Amount": order.refundAmount,
          Category: product.category,
          Brand: product.brand,
          Seller: product.sellerName,
          "Product Image": product.image,
        });
      }
    }
  }
  const purchaseDetails = report.orders?.productPurchases ||
    report.customers?.purchaseDetails || [];
  if (!report.orders && report.customers) {
    purchaseDetails.forEach((purchase) => addRow({
      Section: "customers",
      Metric: "customer_purchase",
      Value: `${purchase.productName || ""} | ${purchase.quantity} | ${purchase.unitAmount ?? ""} | ${purchase.amount ?? ""}`,
      "Customer Name": purchase.customerName,
      "Customer Email": purchase.customerEmail,
      "Order ID": purchase.orderId,
      "Product ID": purchase.productId,
      "Product Name": purchase.productName,
      Quantity: purchase.quantity,
      "Unit Price": purchase.unitAmount,
      "Item Amount": purchase.amount,
      "Order Date": purchase.orderDate,
      "Payment Method": purchase.paymentMethod,
      "Payment Status": purchase.paymentStatus,
      "Order Status": purchase.orderStatus,
      "Refund Status": purchase.refundStatus,
      "Refund Amount": purchase.refundAmount,
      Category: purchase.category,
      Brand: purchase.brand,
      Seller: purchase.sellerName,
      "Product Image": purchase.image,
    }));
  }
  if (report.payments) {
    addRows("payments", report.payments.byMethod);
    addRows("payments", report.payments.transactions);
    addRows("payments", report.payments.refunds);
  }
  if (report.revenue) {
    addRows("revenue", report.revenue.byDay);
    addRows("revenue", report.revenue.byMonth);
    addRow({ Section: "revenue", Metric: "total", Value: report.revenue.total });
    addRow({ Section: "revenue", Metric: "delivered", Value: report.revenue.delivered });
    addRow({ Section: "revenue", Metric: "refundedAmount", Value: report.revenue.refundedAmount });
  }
  if (report.products) {
    report.products.productSales.forEach((product) => addRow({
      Section: "products",
      Metric: "product_sales",
      Value: `${product.name || ""} | ${product.quantity} | ${product.revenue}`,
      "Product ID": product.productId,
      "Product Name": product.name,
      Quantity: product.quantity,
      "Item Amount": product.revenue,
      Category: product.category,
      Brand: product.brand,
      Seller: product.sellerName,
      "Product Image": product.image,
      "Product Order Count": product.orderCount,
    }));
  }
  if (report.products) addRows("products", report.products.inventory);
  if (report.customers) addRows("customers", [report.customers]);
  if (report.sellers) addRows("sellers", report.sellers.sales);
  if (report.supportTickets) addRows("supportTickets", report.supportTickets.records);
  return `\uFEFF${lines.join("\r\n")}`;
};

module.exports = {
  TIME_ZONE,
  REPORT_SECTIONS,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  PAYMENT_METHODS,
  calculateDateRange,
  validateReportFilters,
  normalizeSections,
  generateReport,
  getReportFilterOptions,
  reportToCsv,
};
