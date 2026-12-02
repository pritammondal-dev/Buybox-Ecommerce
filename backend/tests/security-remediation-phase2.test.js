/**
 * BUYBOX-API-SECURITY-REMEDIATION-02
 * Comprehensive Automated Security Verification & Regression Test Suite
 *
 * Covers:
 * 1. VULN-09: Public Reviews & Questions PII and Internal Metadata Exposure (P2)
 * 2. VULN-10: Guest Checkout Address Association IDOR Hardening (P2)
 * 3. VULN-04: Product Image Upload Missing Magic-Byte Validation (P3)
 * 4. VULN-05: Per-Customer Coupon Redemption Concurrency & Lifecycle (P3)
 */

const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");

const User = require("../src/models/User");
const Customer = require("../src/models/Customer");
const Employee = require("../src/models/Employee");
const JobRole = require("../src/models/JobRole");
const Product = require("../src/models/Product");
const ProductVariant = require("../src/models/ProductVariant");
const Category = require("../src/models/Category");
const Brand = require("../src/models/Brand");
const Review = require("../src/models/Review");
const ProductQuestion = require("../src/models/ProductQuestion");
const Address = require("../src/models/Address");
const Vendor = require("../src/models/Vendor");
const Coupon = require("../src/models/Coupon");
const CouponRedemption = require("../src/models/CouponRedemption");
const StorefrontSettings = require("../src/models/StorefrontSettings");

const couponRedemptionService = require("../src/services/coupon-redemption.service");
const couponRedemptionRepository = require("../src/repositories/coupon-redemption.repository");
const couponRepository = require("../src/repositories/coupon.repository");
const storefrontSettingsService = require("../src/services/storefront-settings.service");
const { hashPassword } = require("../src/utils/password");
const { generateAccessToken, TOKEN_CONTEXTS, TOKEN_AUDIENCES } = require("../src/services/token.service");
const { PERMISSIONS } = require("../src/constants/permissions.constants");
const { ROLES } = require("../src/constants/auth.constants");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace(/\/buybox.*(\?|$)/, "/buybox_security_phase2_test$1")
  : "mongodb://127.0.0.1:27017/buybox_security_phase2_test?replicaSet=rs0";

describe("BUYBOX-API-SECURITY-REMEDIATION-02: Phase 2 Security Test Suite", () => {
  jest.setTimeout(60000);

  let customerUserA, customerRecordA, customerTokenA;
  let customerUserB, customerRecordB, customerTokenB;
  let staffAdminUser, staffAdminEmployee, staffAdminToken, adminJobRole;
  let vendorUser, testVendor;
  let testCategory, testBrand, testProduct, testVariant;
  let addressCustomerA;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
    }

    // Clean up test collections in isolated DB
    await Promise.all([
      User.deleteMany({ email: { $regex: /@secphase2\.test$/ } }),
      Customer.deleteMany({}),
      Employee.deleteMany({}),
      JobRole.deleteMany({ slug: "sec-phase2-admin-role" }),
      Category.deleteMany({ slug: "sec-phase2-cat" }),
      Brand.deleteMany({ slug: "sec-phase2-brand" }),
      Product.deleteMany({ slug: "sec-phase2-prod" }),
      ProductVariant.deleteMany({ sku: "SEC-PH2-SKU-01" }),
      Review.deleteMany({}),
      ProductQuestion.deleteMany({}),
      Address.deleteMany({}),
      Coupon.deleteMany({ code: { $regex: /^SECPH2-/ } }),
      CouponRedemption.deleteMany({}),
      StorefrontSettings.deleteMany({}),
    ]);

    await StorefrontSettings.create({
      storeName: "Security Phase 2 Test Store",
      featureFlags: {
        guestCheckout: true,
      },
      isActive: true,
    });
    storefrontSettingsService.invalidateCache();

    const defaultPassword = await hashPassword("SecureP@ssword123!");

    // 1. Customer A
    customerUserA = await User.create({
      firstName: "Pritam",
      lastName: "Karmakar",
      email: "pritam@secphase2.test",
      password: defaultPassword,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    customerRecordA = await Customer.create({
      userId: customerUserA._id,
      phone: "+919876543210",
      isActive: true,
    });
    customerTokenA = generateAccessToken({
      userId: customerUserA._id,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      context: TOKEN_CONTEXTS.CUSTOMER,
      audience: TOKEN_AUDIENCES.CUSTOMER,
      authVersion: 1,
      permissionVersion: 1,
    });

    // 2. Customer B
    customerUserB = await User.create({
      firstName: "Ankit",
      lastName: "Sharma",
      email: "ankit@secphase2.test",
      password: defaultPassword,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    customerRecordB = await Customer.create({
      userId: customerUserB._id,
      phone: "+919876543211",
      isActive: true,
    });
    customerTokenB = generateAccessToken({
      userId: customerUserB._id,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      context: TOKEN_CONTEXTS.CUSTOMER,
      audience: TOKEN_AUDIENCES.CUSTOMER,
      authVersion: 1,
      permissionVersion: 1,
    });

    // 3. Admin Staff User
    adminJobRole = await JobRole.create({
      name: `Security Phase 2 Admin Role ${Date.now()}`,
      slug: `sec-phase2-admin-role-${Date.now()}`,
      tier: 1,
      permissions: [
        PERMISSIONS.PRODUCTS_CREATE,
        PERMISSIONS.PRODUCTS_MANAGE,
        PERMISSIONS.REVIEWS_READ,
        PERMISSIONS.REVIEWS_MODERATE,
      ],
      isActive: true,
      isSystemRole: false,
    });
    staffAdminUser = await User.create({
      firstName: "Security",
      lastName: "Admin",
      email: "admin@secphase2.test",
      password: defaultPassword,
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
      adminLastActiveAt: new Date(),
    });
    staffAdminEmployee = await Employee.create({
      userId: staffAdminUser._id,
      jobRoleId: adminJobRole._id,
      employeeNumber: "EMP-SEC-PH2-ADM",
      jobTitle: "Security Admin",
      department: "Security",
      status: "active",
    });
    staffAdminToken = generateAccessToken({
      userId: staffAdminUser._id,
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      context: TOKEN_CONTEXTS.ADMINISTRATOR,
      audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      authVersion: 1,
      permissionVersion: 1,
      employeeId: staffAdminEmployee._id.toString(),
    });

    // 4. Approved Vendor
    vendorUser = await User.create({
      firstName: "Vendor",
      lastName: "Audio",
      email: "vendor@secphase2.test",
      password: defaultPassword,
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    testVendor = await Vendor.create({
      userId: vendorUser._id,
      businessName: "Sec Phase 2 Audio Corp",
      businessSlug: `sec-phase2-vendor-${Date.now()}`,
      onboardingStatus: "approved",
      isActive: true,
    });

    // 5. Category & Brand & Product
    testCategory = await Category.create({
      name: "Security Phase 2 Category",
      slug: `sec-phase2-cat-${Date.now()}`,
      status: "active",
    });
    testBrand = await Brand.create({
      name: "Security Phase 2 Brand",
      slug: `sec-phase2-brand-${Date.now()}`,
      status: "active",
    });
    testProduct = await Product.create({
      name: "Security Hardened Wireless Headset",
      slug: `sec-phase2-prod-${Date.now()}`,
      categoryId: testCategory._id,
      brandId: testBrand._id,
      vendorId: testVendor._id,
      status: "active",
      price: 2999,
      sku: "SEC-PH2-SKU-01",
      stockStatus: "in_stock",
      isTaxable: true,
      taxCategory: "standard",
    });
    testVariant = await ProductVariant.create({
      productId: testProduct._id,
      name: "Default Variant",
      sku: "SEC-PH2-SKU-01",
      price: 2999,
      inventoryQuantity: 50,
      isDefault: true,
    });

    // 6. Customer A's Saved Address
    addressCustomerA = await Address.create({
      userId: customerUserA._id,
      firstName: "Pritam",
      lastName: "Karmakar",
      phone: "+919876543210",
      addressLine1: "42 Confidential Heights, Tech Park",
      city: "Kolkata",
      state: "West Bengal",
      postalCode: "700091",
      country: "IN",
      isDefault: true,
    });
  });

  afterAll(async () => {
    await Promise.all([
      User.deleteMany({ email: { $regex: /@secphase2\.test$/ } }),
      Customer.deleteMany({}),
      Employee.deleteMany({}),
      JobRole.deleteMany({ slug: { $regex: /^sec-phase2-admin-role/ } }),
      Vendor.deleteMany({ businessSlug: { $regex: /^sec-phase2-vendor/ } }),
      Category.deleteMany({ slug: { $regex: /^sec-phase2-cat/ } }),
      Brand.deleteMany({ slug: { $regex: /^sec-phase2-brand/ } }),
      Product.deleteMany({ sku: "SEC-PH2-SKU-01" }),
      ProductVariant.deleteMany({ sku: "SEC-PH2-SKU-01" }),
      Review.deleteMany({}),
      ProductQuestion.deleteMany({}),
      Address.deleteMany({}),
      Coupon.deleteMany({ code: { $regex: /^SECPH2-/ } }),
      CouponRedemption.deleteMany({}),
      StorefrontSettings.deleteMany({}),
    ]);
    storefrontSettingsService.invalidateCache();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  // =========================================================================
  // SUITE 1: VULN-09 — Public Reviews & Questions Privacy
  // =========================================================================
  describe("1. VULN-09: Public Reviews & Questions Privacy", () => {
    let approvedReview, pendingReview, rejectedReview;
    let sampleQuestion;

    beforeAll(async () => {
      // Create approved review
      approvedReview = await Review.create({
        productId: testProduct._id,
        productVariantId: testVariant._id,
        customerId: customerRecordA._id,
        orderId: new mongoose.Types.ObjectId(),
        rating: 5,
        title: "Incredible Build & Clarity",
        comment: "Excellent high-fidelity acoustics and battery life.",
        status: "approved",
        isVerifiedPurchase: true,
        vendorResponse: "Thank you for trusting our audio craftsmanship!",
        vendorRespondedAt: new Date(),
        helpfulCount: 3,
        helpfulVoters: [
          new mongoose.Types.ObjectId(),
          new mongoose.Types.ObjectId(),
          new mongoose.Types.ObjectId(),
        ],
        moderationReason: "Internal approval rationale: genuine buyer confirmation",
        metadata: { source: "web_checkout", fraudScore: "0.02" },
      });

      // Create pending review (must be excluded from public view)
      pendingReview = await Review.create({
        productId: testProduct._id,
        customerId: customerRecordB._id,
        orderId: new mongoose.Types.ObjectId(),
        rating: 4,
        title: "Pending Moderation Review",
        comment: "Awaiting staff review.",
        status: "pending",
      });

      // Create rejected review (must be excluded from public view)
      rejectedReview = await Review.create({
        productId: testProduct._id,
        customerId: customerRecordB._id,
        orderId: new mongoose.Types.ObjectId(),
        rating: 1,
        title: "Rejected Abusive Review",
        comment: "Contains prohibited content.",
        status: "rejected",
        moderationReason: "Violated community guidelines",
      });

      // Create Product Question with customer and vendor answers
      sampleQuestion = await ProductQuestion.create({
        productId: testProduct._id,
        customerId: customerRecordA._id,
        userId: customerUserA._id,
        userName: "Pritam Karmakar",
        question: "Does this headset support lossless USB-C audio passthrough?",
        status: "approved",
        helpfulCount: 4,
        helpfulVoters: [new mongoose.Types.ObjectId()],
        answers: [
          {
            authorId: customerUserB._id,
            authorName: "Ankit Sharma",
            authorRole: "customer",
            answer: "Yes, it works flawlessly with USB-C audio cables on Mac and PC.",
            helpfulCount: 2,
            helpfulVoters: [new mongoose.Types.ObjectId()],
            isVerified: false,
          },
          {
            authorId: new mongoose.Types.ObjectId(),
            authorName: "Seller Official Team",
            authorRole: "vendor",
            answer: "Confirmed: 24-bit/96kHz lossless DAC passthrough is supported.",
            helpfulCount: 5,
            helpfulVoters: [new mongoose.Types.ObjectId()],
            isVerified: true,
          },
        ],
      });
    });

    test("1.1 GET /api/v1/reviews/product/:productId returns approved reviews without private identifiers or moderation data", async () => {
      const res = await request(app)
        .get(`/api/v1/reviews/product/${testProduct._id}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(1); // Only approved review returned

      const pubReview = res.body.data[0];

      // Verifies public rendering fields are intact
      expect(pubReview._id.toString()).toBe(approvedReview._id.toString());
      expect(pubReview.rating).toBe(5);
      expect(pubReview.title).toBe("Incredible Build & Clarity");
      expect(pubReview.comment).toBe("Excellent high-fidelity acoustics and battery life.");
      expect(pubReview.isVerifiedPurchase).toBe(true);
      expect(pubReview.vendorResponse).toBe("Thank you for trusting our audio craftsmanship!");
      expect(pubReview.helpfulCount).toBe(3);

      // Verifies STRICT SANITIZATION: private fields must be completely absent
      expect(pubReview.customerId).toBeUndefined();
      expect(pubReview.orderId).toBeUndefined();
      expect(pubReview.userId).toBeUndefined();
      expect(pubReview.authorId).toBeUndefined();
      expect(pubReview.helpfulVoters).toBeUndefined();
      expect(pubReview.moderationReason).toBeUndefined();
      expect(pubReview.metadata).toBeUndefined();
    });

    test("1.2 Reviewer name is masked into privacy-safe format (e.g. 'Pritam K.')", async () => {
      const res = await request(app)
        .get(`/api/v1/reviews/product/${testProduct._id}`)
        .expect(200);

      const pubReview = res.body.data[0];
      expect(pubReview.userName).toBe("Pritam K.");
      expect(pubReview.userDisplayName).toBe("Pritam K.");
    });

    test("1.3 Non-approved reviews (pending/rejected) are strictly excluded from public endpoint", async () => {
      const res = await request(app)
        .get(`/api/v1/reviews/product/${testProduct._id}`)
        .expect(200);

      const returnedIds = res.body.data.map((r) => r._id.toString());
      expect(returnedIds).not.toContain(pendingReview._id.toString());
      expect(returnedIds).not.toContain(rejectedReview._id.toString());
    });

    test("1.4 GET /api/v1/questions/product/:productId sanitizes question and answers, omitting internal user ObjectIds", async () => {
      const res = await request(app)
        .get(`/api/v1/questions/product/${testProduct._id}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(1);

      const pubQuestion = res.body.data[0];

      // Question-level privacy verification
      expect(pubQuestion.question).toBe("Does this headset support lossless USB-C audio passthrough?");
      expect(pubQuestion.userName).toBe("Pritam K."); // Masked from "Pritam Karmakar"
      expect(pubQuestion.helpfulCount).toBe(4);
      expect(pubQuestion.customerId).toBeUndefined();
      expect(pubQuestion.userId).toBeUndefined();
      expect(pubQuestion.helpfulVoters).toBeUndefined();

      // Answers-level privacy verification
      expect(Array.isArray(pubQuestion.answers)).toBe(true);
      expect(pubQuestion.answers.length).toBe(2);

      const customerAns = pubQuestion.answers[0];
      expect(customerAns.authorName).toBe("Ankit S."); // Masked from "Ankit Sharma"
      expect(customerAns.answer).toContain("works flawlessly");
      expect(customerAns.authorId).toBeUndefined();
      expect(customerAns.helpfulVoters).toBeUndefined();

      const vendorAns = pubQuestion.answers[1];
      expect(vendorAns.authorName).toBe("Official Seller"); // Mapped vendor label
      expect(vendorAns.isVendor).toBe(true);
      expect(vendorAns.isVerified).toBe(true);
      expect(vendorAns.authorId).toBeUndefined();
      expect(vendorAns.helpfulVoters).toBeUndefined();
    });

    test("1.5 Authorized administrative review route retains internal identifiers for moderation", async () => {
      const res = await request(app)
        .get("/api/v1/reviews")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      const adminRev = res.body.data.find((r) => r._id.toString() === approvedReview._id.toString());
      expect(adminRev).toBeDefined();
      // Staff receives customer population
      expect(adminRev.customerId).toBeDefined();
    });
  });

  // =========================================================================
  // SUITE 2: VULN-10 — Guest Checkout Address Association IDOR Hardening
  // =========================================================================
  describe("2. VULN-10: Guest Checkout Address Association IDOR Hardening", () => {
    test("2.1 Guest checkout quote with shippingAddressId is rejected with 400 GUEST_SAVED_ADDRESS_NOT_ALLOWED", async () => {
      const res = await request(app)
        .post("/api/v1/orders/quote")
        .send({
          shippingAddressId: addressCustomerA._id.toString(),
          deliveryOptionId: "standard",
        })
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("GUEST_SAVED_ADDRESS_NOT_ALLOWED");
      expect(res.body.message).toContain("Guest checkout requires an inline shipping address");
    });

    test("2.2 Guest checkout quote with valid inline guestShippingAddress succeeds", async () => {
      const res = await request(app)
        .post("/api/v1/orders/quote")
        .send({
          deliveryOptionId: "standard",
          guestShippingAddress: {
            fullName: "Guest Shopper",
            phone: "+919123456789",
            addressLine1: "100 Guest Way",
            city: "Mumbai",
            state: "Maharashtra",
            postalCode: "400001",
            country: "IN",
          },
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.subtotal).toBeDefined();
      expect(res.body.data.currency).toBe("INR");
    });

    test("2.3 Guest order creation with shippingAddressId is rejected with 400 GUEST_SAVED_ADDRESS_NOT_ALLOWED", async () => {
      const res = await request(app)
        .post("/api/v1/orders")
        .send({
          shippingAddressId: addressCustomerA._id.toString(),
          deliveryOptionId: "standard",
          guestEmail: "guest@example.com",
        })
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("GUEST_SAVED_ADDRESS_NOT_ALLOWED");
    });

    test("2.4 Authenticated Customer A can query checkout quote with their own saved address", async () => {
      const res = await request(app)
        .post("/api/v1/orders/quote")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          shippingAddressId: addressCustomerA._id.toString(),
          deliveryOptionId: "standard",
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.subtotal).toBeDefined();
    });

    test("2.5 Authenticated Customer B using Customer A's address ID is rejected with 404 SHIPPING_ADDRESS_NOT_FOUND", async () => {
      const res = await request(app)
        .post("/api/v1/orders/quote")
        .set("Authorization", `Bearer ${customerTokenB}`)
        .send({
          shippingAddressId: addressCustomerA._id.toString(),
          deliveryOptionId: "standard",
        })
        .expect(404);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("SHIPPING_ADDRESS_NOT_FOUND");
    });

    test("2.6 Client-supplied userId in req.body cannot bypass address ownership boundary", async () => {
      const res = await request(app)
        .post("/api/v1/orders/quote")
        .set("Authorization", `Bearer ${customerTokenB}`)
        .send({
          shippingAddressId: addressCustomerA._id.toString(),
          userId: customerUserA._id.toString(), // Attacker tries to forge owner userId
          deliveryOptionId: "standard",
        });

      // Strict request validator rejects unrecognized keys (400), or address lookup rejects IDOR (404)
      expect([400, 404]).toContain(res.status);
      expect(res.body.success).toBe(false);
    });
  });

  // =========================================================================
  // SUITE 3: VULN-04 — Product Image Upload Missing Magic-Byte Validation
  // =========================================================================
  describe("3. VULN-04: Product Image Upload Missing Magic-Byte Validation", () => {
    test("3.1 Valid JPEG buffer with .jpg extension passes signature validation", async () => {
      // JPEG magic bytes: FF D8 FF
      const validJpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", validJpegBuffer, "valid_sample.jpg")
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data.url).toBeDefined();
      expect(res.body.data.filename).toMatch(/\.jpg$/);
    });

    test("3.2 Valid PNG buffer with .png extension passes signature validation", async () => {
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      const validPngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", validPngBuffer, "valid_sample.png")
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data.url).toBeDefined();
      expect(res.body.data.filename).toMatch(/\.png$/);
    });

    test("3.3 Valid WebP buffer with .webp extension passes signature validation", async () => {
      // WebP magic bytes: RIFF (4 bytes) + length (4 bytes) + WEBP (4 bytes)
      const validWebpBuffer = Buffer.concat([
        Buffer.from("RIFF"),
        Buffer.alloc(4),
        Buffer.from("WEBPVP8 "),
      ]);

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", validWebpBuffer, "valid_sample.webp")
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data.url).toBeDefined();
    });

    test("3.4 Disguised HTML/script file with .jpg extension is rejected with 400 INVALID_IMAGE_SIGNATURE", async () => {
      const maliciousPayload = Buffer.from("<script>alert('malicious payload')</script><html><body>polyglot</body></html>");

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", maliciousPayload, "exploit.jpg")
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("INVALID_IMAGE_SIGNATURE");
      expect(res.body.message).toContain("File content does not match the image format signature");
    });

    test("3.5 Disguised executable content with .png extension is rejected with 400 INVALID_IMAGE_SIGNATURE", async () => {
      const maliciousExe = Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00");

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", maliciousExe, "danger.png")
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("INVALID_IMAGE_SIGNATURE");
    });

    test("3.6 Truncated / corrupt image buffer is rejected with 400 INVALID_IMAGE_SIGNATURE", async () => {
      const corruptBuffer = Buffer.from([0xff, 0xd8]); // Only 2 bytes (too short for JPEG)

      const res = await request(app)
        .post("/api/v1/products/images/upload")
        .set("Authorization", `Bearer ${staffAdminToken}`)
        .attach("image", corruptBuffer, "corrupt.jpg")
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("INVALID_IMAGE_SIGNATURE");
    });
  });

  // =========================================================================
  // SUITE 4: VULN-05 — Per-Customer Coupon Redemption Concurrency & Lifecycle
  // =========================================================================
  describe("4. VULN-05: Per-Customer Coupon Redemption Concurrency & Lifecycle", () => {
    let singleLimitCoupon, multiLimitCoupon, unlimitedCoupon;

    beforeAll(async () => {
      const now = new Date();
      const nextMonth = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      singleLimitCoupon = await Coupon.create({
        code: "SECPH2-SINGLE-LIMIT",
        description: "Strict 1 redemption per customer",
        type: "percentage",
        value: 15,
        status: "active",
        startsAt: new Date(now.getTime() - 60000),
        expiresAt: nextMonth,
        usageLimit: 100,
        usageCount: 0,
        perCustomerLimit: 1,
        isActive: true,
      });

      multiLimitCoupon = await Coupon.create({
        code: "SECPH2-MULTI-LIMIT",
        description: "Strict 2 redemptions per customer",
        type: "percentage",
        value: 10,
        status: "active",
        startsAt: new Date(now.getTime() - 60000),
        expiresAt: nextMonth,
        usageLimit: 100,
        usageCount: 0,
        perCustomerLimit: 2,
        isActive: true,
      });

      unlimitedCoupon = await Coupon.create({
        code: "SECPH2-UNLIMITED",
        description: "Unlimited redemptions per customer",
        type: "fixed",
        value: 100,
        status: "active",
        startsAt: new Date(now.getTime() - 60000),
        expiresAt: nextMonth,
        usageLimit: 100,
        usageCount: 0,
        perCustomerLimit: null,
        isActive: true,
      });
    });

    test("4.1 Initial redemption with perCustomerLimit: 1 succeeds and assigns redemptionSlot: 1", async () => {
      const order1Id = new mongoose.Types.ObjectId();

      const redemption = await couponRedemptionService.redeemCoupon({
        couponId: singleLimitCoupon._id,
        customerId: customerRecordA._id,
        orderId: order1Id,
      });

      expect(redemption).toBeDefined();
      expect(redemption.couponId.toString()).toBe(singleLimitCoupon._id.toString());
      expect(redemption.customerId.toString()).toBe(customerRecordA._id.toString());
      expect(redemption.redemptionSlot).toBe(1);

      // Verify global usage count incremented
      const updatedCoupon = await Coupon.findById(singleLimitCoupon._id);
      expect(updatedCoupon.usageCount).toBe(1);
    });

    test("4.2 Second redemption attempt by same customer on perCustomerLimit: 1 throws 409 CUSTOMER_COUPON_LIMIT_REACHED", async () => {
      const order2Id = new mongoose.Types.ObjectId();

      await expect(
        couponRedemptionService.redeemCoupon({
          couponId: singleLimitCoupon._id,
          customerId: customerRecordA._id,
          orderId: order2Id,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CUSTOMER_COUPON_LIMIT_REACHED",
      });

      // Global usage count should NOT increment on failed attempt
      const updatedCoupon = await Coupon.findById(singleLimitCoupon._id);
      expect(updatedCoupon.usageCount).toBe(1);
    });

    test("4.3 Concurrency race simulation on perCustomerLimit: 1 allows exactly 1 winner", async () => {
      // Customer B attempts 2 simultaneous redemptions in parallel
      const order3Id = new mongoose.Types.ObjectId();
      const order4Id = new mongoose.Types.ObjectId();

      const attempts = await Promise.allSettled([
        couponRedemptionService.redeemCoupon({
          couponId: singleLimitCoupon._id,
          customerId: customerRecordB._id,
          orderId: order3Id,
        }),
        couponRedemptionService.redeemCoupon({
          couponId: singleLimitCoupon._id,
          customerId: customerRecordB._id,
          orderId: order4Id,
        }),
      ]);

      const fulfilled = attempts.filter((a) => a.status === "fulfilled");
      const rejected = attempts.filter((a) => a.status === "rejected");

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect(rejected[0].reason.statusCode).toBe(409);
      expect(rejected[0].reason.code).toBe("CUSTOMER_COUPON_LIMIT_REACHED");
    });

    test("4.4 Configured limit > 1 (perCustomerLimit: 2) permits exactly 2 redemptions and blocks the 3rd", async () => {
      const order5Id = new mongoose.Types.ObjectId();
      const order6Id = new mongoose.Types.ObjectId();
      const order7Id = new mongoose.Types.ObjectId();

      // Redemption 1 -> slot 1
      const r1 = await couponRedemptionService.redeemCoupon({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        orderId: order5Id,
      });
      expect(r1.redemptionSlot).toBe(1);

      // Redemption 2 -> slot 2
      const r2 = await couponRedemptionService.redeemCoupon({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        orderId: order6Id,
      });
      expect(r2.redemptionSlot).toBe(2);

      // Redemption 3 -> blocked with 409
      await expect(
        couponRedemptionService.redeemCoupon({
          couponId: multiLimitCoupon._id,
          customerId: customerRecordA._id,
          orderId: order7Id,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CUSTOMER_COUPON_LIMIT_REACHED",
      });
    });

    test("4.5 Checkout retry with same orderId is idempotent (does not consume another slot)", async () => {
      // Find one of the orders redeemed in 4.4
      const existing = await CouponRedemption.findOne({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        redemptionSlot: 2,
      });

      const retryResult = await couponRedemptionService.redeemCoupon({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        orderId: existing.orderId,
      });

      expect(retryResult._id.toString()).toBe(existing._id.toString());
      expect(retryResult.redemptionSlot).toBe(2);
    });

    test("4.6 Order cancellation deletes redemption and frees slot for subsequent reuse", async () => {
      // Customer A has exhausted multiLimitCoupon (slots 1 and 2 used).
      // Find Order 5 (slot 1) and simulate cancellation rollback:
      const existingSlot1 = await CouponRedemption.findOne({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        redemptionSlot: 1,
      });

      const deleted = await couponRedemptionRepository.deleteByOrderId(existingSlot1.orderId);
      expect(deleted).toBeDefined();

      // Decrement usage count as order cancellation does
      await couponRepository.decrementUsage(multiLimitCoupon._id);

      // Customer A now has slot 1 free! Attempting new redemption with Order 8 must succeed
      const order8Id = new mongoose.Types.ObjectId();
      const newRedemption = await couponRedemptionService.redeemCoupon({
        couponId: multiLimitCoupon._id,
        customerId: customerRecordA._id,
        orderId: order8Id,
      });

      expect(newRedemption).toBeDefined();
      expect(newRedemption.redemptionSlot).toBe(1); // Reused freed slot 1
    });

    test("4.7 Unlimited coupon (perCustomerLimit: null) allows multiple consecutive redemptions", async () => {
      const orderA = new mongoose.Types.ObjectId();
      const orderB = new mongoose.Types.ObjectId();

      const rA = await couponRedemptionService.redeemCoupon({
        couponId: unlimitedCoupon._id,
        customerId: customerRecordA._id,
        orderId: orderA,
      });
      const rB = await couponRedemptionService.redeemCoupon({
        couponId: unlimitedCoupon._id,
        customerId: customerRecordA._id,
        orderId: orderB,
      });

      expect(rA).toBeDefined();
      expect(rB).toBeDefined();
      expect(rA.redemptionSlot).toBe(1);
      expect(rB.redemptionSlot).toBe(2);
    });
  });
});
