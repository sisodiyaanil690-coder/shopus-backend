require("dotenv").config();

const isProduction = process.env.NODE_ENV === "production";
const defaultOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:3100",
];
const configuredOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
  : defaultOrigins;

if (isProduction && !process.env.CORS_ORIGINS) {
  throw new Error("Production CORS_ORIGINS must explicitly list trusted frontend origins");
}

for (const origin of configuredOrigins) {
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error("CORS_ORIGINS must contain valid absolute origins");
  }
  if (
    parsedOrigin.origin !== origin ||
    !["http:", "https:"].includes(parsedOrigin.protocol) ||
    (isProduction && parsedOrigin.protocol !== "https:")
  ) {
    throw new Error("CORS_ORIGINS must contain exact origins; production origins must use HTTPS");
  }
}

if (
  process.env.TRUST_PROXY_HOPS &&
  (!/^\d+$/.test(process.env.TRUST_PROXY_HOPS) ||
    Number(process.env.TRUST_PROXY_HOPS) < 1)
) {
  throw new Error("TRUST_PROXY_HOPS must be a positive integer when configured");
}

module.exports = {
  allowedOrigins: new Set(configuredOrigins),
  isProduction,
  trustProxyHops: process.env.TRUST_PROXY_HOPS
    ? Number(process.env.TRUST_PROXY_HOPS)
    : undefined,
};
