import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_PRODUCT_IMAGE,
  DEFAULT_BANNER_IMAGE,
  isUnreliablePlaceholderUrl,
  isValidImageUrl,
  resolveSafeImageUrl,
  getSafeProductThumbnailUrl,
} from "../../src/utils/product-image.util.js";
import { classifyCampaignOrEventError } from "../../src/utils/campaign-state.util.js";
import { getGoogleSignInOriginSupport } from "../../src/utils/google-auth.util.js";

const frontendRoot = path.resolve(import.meta.dirname, "../..");

test("DEF-STORE-02: Google Sign-In origin & client ID validation", () => {
  // Missing client ID
  const missing = getGoogleSignInOriginSupport({
    clientId: "",
    origin: "http://localhost:3000",
  });
  assert.equal(missing.isSupported, false);
  assert.equal(missing.reason, "MISSING_CLIENT_ID");

  // Default behavior with client ID and no explicit allowlist
  const defaultOk = getGoogleSignInOriginSupport({
    clientId: "test-client-id.apps.googleusercontent.com",
    origin: "http://localhost:3000",
  });
  assert.equal(defaultOk.isSupported, true);

  // Explicit allowlist permitting localhost:3000
  const devAllowed = getGoogleSignInOriginSupport({
    clientId: "test-client-id.apps.googleusercontent.com",
    origin: "http://localhost:3000",
    allowedOriginsEnv: "http://localhost:3000,http://127.0.0.1:3000",
  });
  assert.equal(devAllowed.isSupported, true);

  // Unauthorized origin blocked cleanly before GIS init
  const blocked = getGoogleSignInOriginSupport({
    clientId: "prod-client-id.apps.googleusercontent.com",
    origin: "http://localhost:3000",
    allowedOriginsEnv: "https://buybox.com,https://www.buybox.com",
  });
  assert.equal(blocked.isSupported, false);
  assert.equal(blocked.reason, "ORIGIN_NOT_ALLOWED");
  assert.match(blocked.message, /Authorized JavaScript origins/);
});

test("DEF-STORE-03: Safe image URL resolution & vendor image preservation", () => {
  // Valid local image preserved
  assert.equal(
    resolveSafeImageUrl("/images/banners/hero-electronics-fest.png"),
    "/images/banners/hero-electronics-fest.png"
  );

  // Valid vendor-uploaded image preserved
  assert.equal(
    resolveSafeImageUrl("/uploads/products/vendor-item-123.webp"),
    "/uploads/products/vendor-item-123.webp"
  );
  assert.equal(
    resolveSafeImageUrl("https://my-bucket.s3.amazonaws.com/products/phone.jpg"),
    "https://my-bucket.s3.amazonaws.com/products/phone.jpg"
  );

  // Missing / invalid URLs fall back to local placeholder
  assert.equal(resolveSafeImageUrl(null), DEFAULT_PRODUCT_IMAGE);
  assert.equal(resolveSafeImageUrl(""), DEFAULT_PRODUCT_IMAGE);
  assert.equal(resolveSafeImageUrl("   "), DEFAULT_PRODUCT_IMAGE);
  assert.equal(resolveSafeImageUrl("javascript:alert(1)"), DEFAULT_PRODUCT_IMAGE);

  // External Unsplash placeholders replaced with local fallback
  assert.equal(
    isUnreliablePlaceholderUrl("https://images.unsplash.com/photo-1612287233207-6f81c96a41f6?w=300"),
    true
  );
  assert.equal(
    resolveSafeImageUrl("https://images.unsplash.com/photo-1612287233207-6f81c96a41f6?w=300"),
    DEFAULT_PRODUCT_IMAGE
  );
  assert.equal(
    resolveSafeImageUrl(
      "https://images.unsplash.com/photo-1546435770-a3e426bf472b",
      DEFAULT_BANNER_IMAGE
    ),
    DEFAULT_BANNER_IMAGE
  );

  // Product helper handles missing/empty image arrays cleanly
  assert.equal(getSafeProductThumbnailUrl({ name: "No Image Product", images: [] }), DEFAULT_PRODUCT_IMAGE);
  assert.equal(
    getSafeProductThumbnailUrl({
      name: "Vendor Product",
      images: [{ url: "/uploads/vendor-real.png" }],
    }),
    "/uploads/vendor-real.png"
  );
  assert.equal(isValidImageUrl("data:image/svg+xml;utf8,<svg></svg>"), true);
});

test("DEF-STORE-03: Storefront homepage components contain zero hardcoded Unsplash URLs and local placeholders exist", () => {
  const placeholderProd = path.join(frontendRoot, "public", "images", "placeholders", "product-placeholder.svg");
  const placeholderBanner = path.join(frontendRoot, "public", "images", "placeholders", "banner-placeholder.svg");
  assert.equal(fs.existsSync(placeholderProd), true);
  assert.equal(fs.existsSync(placeholderBanner), true);

  const filesToCheck = [
    "src/components/storefront/home/BentoPromoGrid.jsx",
    "src/components/storefront/home/FeaturedCategories.jsx",
    "src/components/storefront/home/PromoTrioBanner.jsx",
    "src/components/storefront/category/CategoryProductCard.jsx",
  ];

  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(frontendRoot, rel), "utf8");
    assert.equal(
      content.includes("unsplash.com"),
      false,
      `${rel} must not contain hardcoded unsplash.com URLs`
    );
    assert.equal(
      content.includes("SafeImage"),
      true,
      `${rel} should use SafeImage fallback component`
    );
  }
});

test("DEF-STORE-04: Campaign & Event error classification preserves expired, unavailable/draft, and API failure semantics", () => {
  assert.deepEqual(
    classifyCampaignOrEventError({ response: { status: 404, data: { code: "CAMPAIGN_EXPIRED" } } }),
    { state: "expired", httpStatus: 404, code: "CAMPAIGN_EXPIRED" }
  );

  assert.deepEqual(
    classifyCampaignOrEventError({ response: { status: 404, data: { code: "EVENT_PAGE_EXPIRED" } } }),
    { state: "expired", httpStatus: 404, code: "EVENT_PAGE_EXPIRED" }
  );

  assert.deepEqual(
    classifyCampaignOrEventError({ response: { status: 404, data: { code: "CAMPAIGN_NOT_FOUND" } } }),
    { state: "unavailable", httpStatus: 404, code: "CAMPAIGN_NOT_FOUND" }
  );

  assert.deepEqual(
    classifyCampaignOrEventError({ response: { status: 404, data: { code: "CAMPAIGN_NOT_AVAILABLE" } } }),
    { state: "unavailable", httpStatus: 404, code: "CAMPAIGN_NOT_AVAILABLE" }
  );

  // API / DB failure (500 or network error) must NOT be misclassified as unavailable
  assert.deepEqual(
    classifyCampaignOrEventError({ response: { status: 500, data: { message: "DB error" } } }),
    { state: "error", httpStatus: 500, code: null }
  );
  assert.deepEqual(
    classifyCampaignOrEventError(new Error("ECONNREFUSED")),
    { state: "error", httpStatus: null, code: null }
  );

  // Verify campaign & event routes use CampaignUnavailableState and noindex robots
  const campaignPage = fs.readFileSync(
    path.join(frontendRoot, "src/app/(storefront)/campaign/[slug]/page.js"),
    "utf8"
  );
  const eventPage = fs.readFileSync(
    path.join(frontendRoot, "src/app/(storefront)/events/[slug]/page.js"),
    "utf8"
  );
  assert.equal(campaignPage.includes("CampaignUnavailableState"), true);
  assert.equal(campaignPage.includes("index: false"), true);
  assert.equal(eventPage.includes("CampaignUnavailableState"), true);
  assert.equal(eventPage.includes("index: false"), true);
});
