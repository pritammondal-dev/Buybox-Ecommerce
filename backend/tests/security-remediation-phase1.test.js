/**
 * BUYBOX-API-SECURITY-REMEDIATION-01
 * Comprehensive Automated Security Verification & Regression Test Suite
 *
 * Covers:
 * 1. VULN-01: Order routes authentication chain & vendor isolation
 * 2. VULN-02: Regex safety, ReDoS defense & bounded search queries
 * 3. VULN-03: Courier webhook rate limiting, HMAC verification & idempotency
 * 4. VULN-06: Administrative route authorization boundary & inactivity enforcement
 */

const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");

const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const JobRole = require("../src/models/JobRole");
const Vendor = require("../src/models/Vendor");
const Customer = require("../src/models/Customer");
const Order = require("../src/models/Order");
const Shipment = require("../src/models/Shipment");

const { hashPassword } = require("../src/utils/password");
const { escapeRegex, createSafeSearchRegex } = require("../src/utils/regex.util");
const { generateAccessToken, TOKEN_CONTEXTS, TOKEN_AUDIENCES } = require("../src/services/token.service");
const { PERMISSIONS } = require("../src/constants/permissions.constants");
const { ROLES } = require("../src/constants/auth.constants");
const { SHIPMENT_STATUSES } = require("../src/constants/shipping.constants");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace(/\/buybox.*(\?|$)/, "/buybox_security_phase1_test$1")
  : "mongodb://127.0.0.1:27017/buybox_security_phase1_test?replicaSet=rs0";

describe("BUYBOX-API-SECURITY-REMEDIATION-01: Phase 1 Hotfix Security Test Suite", () => {
  jest.setTimeout(60000);

  // Users and tokens
  let customerUser, customerRecord, customerToken;
  let vendorAUser, vendorA, vendorAToken;
  let vendorBUser, vendorB, vendorBToken;
  let unapprovedVendorUser, unapprovedVendor, unapprovedVendorToken;
  let inactiveVendorUser, inactiveVendor, inactiveVendorToken;
  let staffAdminUser, staffAdminEmployee, staffAdminToken, adminJobRole;
  let staffLimitedUser, staffLimitedEmployee, staffLimitedToken, limitedJobRole;
  let suspendedStaffUser, suspendedStaffEmployee, suspendedStaffToken;
  let timedOutAdminUser, timedOutAdminEmployee, timedOutAdminToken;

  // Test orders
  let orderVendorA;
  let orderVendorB;
  let dummyShipment;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
    }

    // Clean up previous test artifacts in isolated DB
    await Promise.all([
      User.deleteMany({ email: /@security-test\.internal$/ }),
      Vendor.deleteMany({ businessSlug: /sec-test-/ }),
      Employee.deleteMany({ employeeNumber: /EMP-SEC-/ }),
      JobRole.deleteMany({ slug: /sec-test-/ }),
      Customer.deleteMany({}),
      Order.deleteMany({ orderNumber: /ORD-SEC-/ }),
      Shipment.deleteMany({ shipmentNumber: /SHP-SEC-/ }),
    ]);

    const defaultPassword = await hashPassword("SecTestSecret123!");

    // 1. Create Customer
    customerUser = await User.create({
      email: "customer@security-test.internal",
      password: defaultPassword,
      firstName: "Customer",
      lastName: "Tester",
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    customerRecord = await Customer.create({
      userId: customerUser._id,
      phone: "+919876543210",
    });
    customerToken = generateAccessToken({
      userId: customerUser._id,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      context: TOKEN_CONTEXTS.CUSTOMER,
      audience: TOKEN_AUDIENCES.CUSTOMER,
      authVersion: 1,
      permissionVersion: 1,
    });

    // 2. Create Approved Vendor A
    vendorAUser = await User.create({
      email: "vendora@security-test.internal",
      password: defaultPassword,
      firstName: "Vendor",
      lastName: "Alpha",
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    vendorA = await Vendor.create({
      userId: vendorAUser._id,
      businessName: "Vendor Alpha Corp",
      businessSlug: `sec-test-vendor-alpha-${Date.now()}`,
      onboardingStatus: "approved",
      isActive: true,
    });
    vendorAToken = generateAccessToken({
      userId: vendorAUser._id,
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      context: TOKEN_CONTEXTS.VENDOR,
      audience: TOKEN_AUDIENCES.VENDOR,
      permissions: [PERMISSIONS.ORDERS_READ_OWN],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 3. Create Approved Vendor B
    vendorBUser = await User.create({
      email: "vendorb@security-test.internal",
      password: defaultPassword,
      firstName: "Vendor",
      lastName: "Beta",
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    vendorB = await Vendor.create({
      userId: vendorBUser._id,
      businessName: "Vendor Beta Corp",
      businessSlug: `sec-test-vendor-beta-${Date.now()}`,
      onboardingStatus: "approved",
      isActive: true,
    });
    vendorBToken = generateAccessToken({
      userId: vendorBUser._id,
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      context: TOKEN_CONTEXTS.VENDOR,
      audience: TOKEN_AUDIENCES.VENDOR,
      permissions: [PERMISSIONS.ORDERS_READ_OWN],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 4. Create Unapproved Vendor (onboardingStatus: "pending")
    unapprovedVendorUser = await User.create({
      email: "unapproved@security-test.internal",
      password: defaultPassword,
      firstName: "Pending",
      lastName: "Seller",
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    unapprovedVendor = await Vendor.create({
      userId: unapprovedVendorUser._id,
      businessName: "Pending Seller LLC",
      businessSlug: `sec-test-vendor-pending-${Date.now()}`,
      onboardingStatus: "pending",
      isActive: true,
    });
    unapprovedVendorToken = generateAccessToken({
      userId: unapprovedVendorUser._id,
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      context: TOKEN_CONTEXTS.VENDOR,
      audience: TOKEN_AUDIENCES.VENDOR,
      permissions: [PERMISSIONS.ORDERS_READ_OWN],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 5. Create Inactive Vendor (isActive: false)
    inactiveVendorUser = await User.create({
      email: "inactive@security-test.internal",
      password: defaultPassword,
      firstName: "Disabled",
      lastName: "Vendor",
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
    });
    inactiveVendor = await Vendor.create({
      userId: inactiveVendorUser._id,
      businessName: "Inactive Vendor LLC",
      businessSlug: `sec-test-vendor-inactive-${Date.now()}`,
      onboardingStatus: "approved",
      isActive: false,
    });
    inactiveVendorToken = generateAccessToken({
      userId: inactiveVendorUser._id,
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      context: TOKEN_CONTEXTS.VENDOR,
      audience: TOKEN_AUDIENCES.VENDOR,
      permissions: [PERMISSIONS.ORDERS_READ_OWN],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 6. Create JobRole & Staff Administrator with Full Permissions (TASKS_VIEW, REFUNDS_VIEW, DISCOUNTS_READ)
    adminJobRole = await JobRole.create({
      name: `Sec Test Admin Lead ${Date.now()}`,
      slug: `sec-test-admin-${Date.now()}`,
      tier: 1,
      permissions: [
        PERMISSIONS.TASKS_VIEW,
        PERMISSIONS.REFUNDS_VIEW,
        PERMISSIONS.PAYMENTS_READ,
        PERMISSIONS.DISCOUNTS_READ,
        PERMISSIONS.DISCOUNTS_MANAGE,
      ],
      isActive: true,
    });
    staffAdminUser = await User.create({
      email: "staff.admin@security-test.internal",
      password: defaultPassword,
      firstName: "Admin",
      lastName: "Staff",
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
      employeeNumber: "EMP-SEC-ADM1",
      jobTitle: "Operations Lead",
      department: "Operations",
      status: "active",
    });
    staffAdminToken = generateAccessToken({
      userId: staffAdminUser._id,
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      context: TOKEN_CONTEXTS.ADMINISTRATOR,
      audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      permissions: [
        PERMISSIONS.TASKS_VIEW,
        PERMISSIONS.REFUNDS_VIEW,
        PERMISSIONS.PAYMENTS_READ,
        PERMISSIONS.DISCOUNTS_READ,
      ],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 7. Create JobRole & Staff Limited User (Lacks TASKS_VIEW, REFUNDS_VIEW, DISCOUNTS_READ)
    limitedJobRole = await JobRole.create({
      name: `Sec Test Limited ${Date.now()}`,
      slug: `sec-test-limited-${Date.now()}`,
      tier: 3,
      permissions: [PERMISSIONS.PRODUCTS_READ],
      isActive: true,
    });
    staffLimitedUser = await User.create({
      email: "staff.limited@security-test.internal",
      password: defaultPassword,
      firstName: "Limited",
      lastName: "Staff",
      role: ROLES.EDITOR,
      roles: [ROLES.EDITOR],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
      adminLastActiveAt: new Date(),
    });
    staffLimitedEmployee = await Employee.create({
      userId: staffLimitedUser._id,
      jobRoleId: limitedJobRole._id,
      employeeNumber: "EMP-SEC-LIM1",
      jobTitle: "Junior Clerk",
      department: "Operations",
      status: "active",
    });
    staffLimitedToken = generateAccessToken({
      userId: staffLimitedUser._id,
      role: ROLES.EDITOR,
      roles: [ROLES.EDITOR],
      context: TOKEN_CONTEXTS.ADMINISTRATOR,
      audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      permissions: [PERMISSIONS.PRODUCTS_READ],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 8. Create Suspended Staff Member (status: "suspended")
    suspendedStaffUser = await User.create({
      email: "staff.suspended@security-test.internal",
      password: defaultPassword,
      firstName: "Suspended",
      lastName: "Staff",
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
      adminLastActiveAt: new Date(),
    });
    suspendedStaffEmployee = await Employee.create({
      userId: suspendedStaffUser._id,
      jobRoleId: adminJobRole._id,
      employeeNumber: "EMP-SEC-SUS1",
      jobTitle: "Suspended Staff",
      department: "Operations",
      status: "suspended",
    });
    suspendedStaffToken = generateAccessToken({
      userId: suspendedStaffUser._id,
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      context: TOKEN_CONTEXTS.ADMINISTRATOR,
      audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      permissions: [PERMISSIONS.TASKS_VIEW],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 9. Create Timed-Out Admin User (adminLastActiveAt > 30 minutes ago)
    const fortyFiveMinutesAgo = new Date(Date.now() - 45 * 60 * 1000);
    timedOutAdminUser = await User.create({
      email: "staff.timedout@security-test.internal",
      password: defaultPassword,
      firstName: "TimedOut",
      lastName: "Admin",
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
      permissionVersion: 1,
      adminLastActiveAt: fortyFiveMinutesAgo,
    });
    timedOutAdminEmployee = await Employee.create({
      userId: timedOutAdminUser._id,
      jobRoleId: adminJobRole._id,
      employeeNumber: "EMP-SEC-TOUT1",
      jobTitle: "Timed Out Officer",
      department: "Operations",
      status: "active",
    });
    timedOutAdminToken = generateAccessToken({
      userId: timedOutAdminUser._id,
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      context: TOKEN_CONTEXTS.ADMINISTRATOR,
      audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      permissions: [PERMISSIONS.TASKS_VIEW],
      authVersion: 1,
      permissionVersion: 1,
    });

    // 10. Seed Orders for Vendor A and Vendor B
    orderVendorA = await Order.create({
      orderNumber: `ORD-SEC-A-${Date.now()}`,
      customerId: customerRecord._id,
      userId: customerUser._id,
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "unfulfilled",
      subtotal: mongoose.Types.Decimal128.fromString("2500.00"),
      grandTotal: mongoose.Types.Decimal128.fromString("2500.00"),
      discountTotal: mongoose.Types.Decimal128.fromString("0.00"),
      taxTotal: mongoose.Types.Decimal128.fromString("0.00"),
      currency: "INR",
      shippingAddress: {
        fullName: "Test Customer",
        phone: "+919876543210",
        addressLine1: "123 Security Blvd",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "IN",
      },
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          vendorId: vendorA._id,
          warehouseId: new mongoose.Types.ObjectId(),
          productName: "Vendor A Exclusive Gadget",
          sku: "VA-GADGET-01",
          quantity: 1,
          unitPrice: mongoose.Types.Decimal128.fromString("2500.00"),
          lineTotal: mongoose.Types.Decimal128.fromString("2500.00"),
          currency: "INR",
        },
      ],
    });

    orderVendorB = await Order.create({
      orderNumber: `ORD-SEC-B-${Date.now()}`,
      customerId: customerRecord._id,
      userId: customerUser._id,
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "unfulfilled",
      subtotal: mongoose.Types.Decimal128.fromString("4000.00"),
      grandTotal: mongoose.Types.Decimal128.fromString("4000.00"),
      discountTotal: mongoose.Types.Decimal128.fromString("0.00"),
      taxTotal: mongoose.Types.Decimal128.fromString("0.00"),
      currency: "INR",
      shippingAddress: {
        fullName: "Test Customer",
        phone: "+919876543210",
        addressLine1: "123 Security Blvd",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "IN",
      },
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          vendorId: vendorB._id,
          warehouseId: new mongoose.Types.ObjectId(),
          productName: "Vendor B Premium Widget",
          sku: "VB-WIDGET-01",
          quantity: 1,
          unitPrice: mongoose.Types.Decimal128.fromString("4000.00"),
          lineTotal: mongoose.Types.Decimal128.fromString("4000.00"),
          currency: "INR",
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await Promise.all([
        User.deleteMany({ email: /@security-test\.internal$/ }),
        Vendor.deleteMany({ businessSlug: /sec-test-/ }),
        Employee.deleteMany({ employeeNumber: /EMP-SEC-/ }),
        JobRole.deleteMany({ slug: /sec-test-/ }),
        Customer.deleteMany({}),
        Order.deleteMany({ orderNumber: /ORD-SEC-/ }),
        Shipment.deleteMany({ shipmentNumber: /SHP-SEC-/ }),
      ]);
    } catch {}
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  });

  // ==========================================================================
  // SUITE 1: VULN-01 — Order Routes Authentication Chain & Vendor Isolation
  // ==========================================================================
  describe("VULN-01: Vendor Order Endpoints Authentication Chain & Isolation", () => {
    test("1.1 GET /api/v1/orders/vendor/my fails with 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/v1/orders/vendor/my");
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("AUTHENTICATION_REQUIRED");
    });

    test("1.2 GET /api/v1/orders/vendor/export fails with 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/v1/orders/vendor/export");
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("AUTHENTICATION_REQUIRED");
    });

    test("1.3 GET /api/v1/orders/vendor/export/items fails with 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/v1/orders/vendor/export/items");
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("AUTHENTICATION_REQUIRED");
    });

    test("1.4 GET /api/v1/orders/vendor/my/:orderId fails with 401 when unauthenticated", async () => {
      const res = await request(app).get(`/api/v1/orders/vendor/my/${orderVendorA._id}`);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("AUTHENTICATION_REQUIRED");
    });

    test("1.5 Customer token calling /api/v1/orders/vendor/my is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/orders/vendor/my")
        .set("Authorization", `Bearer ${customerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(["INVALID_SESSION_CONTEXT", "INSUFFICIENT_ROLE"]).toContain(res.body.code);
    });

    test("1.6 Unapproved vendor calling /api/v1/orders/vendor/my is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/orders/vendor/my")
        .set("Authorization", `Bearer ${unapprovedVendorToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("VENDOR_ONBOARDING_NOT_APPROVED");
    });

    test("1.7 Inactive vendor calling /api/v1/orders/vendor/my is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/orders/vendor/my")
        .set("Authorization", `Bearer ${inactiveVendorToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("VENDOR_INACTIVE");
    });

    test("1.8 Approved Vendor A retrieves strictly their own orders (200 OK)", async () => {
      const res = await request(app)
        .get("/api/v1/orders/vendor/my")
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);

      // Verify that returned orders strictly belong to Vendor A
      const vendorAOrderIdStrings = res.body.data.map((o) => o._id?.toString() || o.id?.toString());
      expect(vendorAOrderIdStrings).toContain(orderVendorA._id.toString());
      expect(vendorAOrderIdStrings).not.toContain(orderVendorB._id.toString());
    });

    test("1.9 Approved Vendor A exports orders successfully (200 OK)", async () => {
      const res = await request(app)
        .get("/api/v1/orders/vendor/export")
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(200);
      expect(res.header["content-type"]).toMatch(/text\/csv|application\/json/);
    });

    test("1.10 Cross-vendor isolation: Vendor A cannot view Vendor B's order details (404 ORDER_NOT_FOUND)", async () => {
      const res = await request(app)
        .get(`/api/v1/orders/vendor/my/${orderVendorB._id}`)
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("ORDER_NOT_FOUND");
    });
  });

  // ==========================================================================
  // SUITE 2: VULN-02 — Regex Safety, ReDoS Defense & Bounded Search
  // ==========================================================================
  describe("VULN-02: Safe Regular Expression Search & ReDoS Defense", () => {
    test("2.1 escapeRegex escapes all regex metacharacters properly", () => {
      const metacharacters = ".*+?^${}()|[]\\";
      const escaped = escapeRegex(metacharacters);

      // Metacharacters should all be preceded by a backslash
      expect(escaped).toBe("\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\");

      // When compiled into RegExp, it matches the literal string exactly
      const regex = new RegExp(escaped);
      expect(regex.test(metacharacters)).toBe(true);
      expect(regex.test("arbitrary text")).toBe(false);
    });

    test("2.2 createSafeSearchRegex caps input length at 100 characters", () => {
      const longInput = "a".repeat(150);
      const safeRegex = createSafeSearchRegex(longInput);

      expect(safeRegex).toBeInstanceOf(RegExp);
      expect(safeRegex.source.length).toBe(100);
      expect(safeRegex.test("a".repeat(100))).toBe(true);
      expect(safeRegex.flags).toContain("i");
    });

    test("2.3 createSafeSearchRegex returns null for empty, whitespace, null or non-string inputs", () => {
      expect(createSafeSearchRegex("")).toBeNull();
      expect(createSafeSearchRegex("   ")).toBeNull();
      expect(createSafeSearchRegex(null)).toBeNull();
      expect(createSafeSearchRegex(undefined)).toBeNull();
      expect(createSafeSearchRegex(12345)).toBeNull();
      expect(createSafeSearchRegex({})).toBeNull();
    });

    test("2.4 ReDoS defense: Adversarial nested quantifier patterns evaluate in < 50ms without CPU spike", () => {
      const adversarialInput = "((a+)+)+$";
      const targetString = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!";

      const startTime = performance.now();
      const safeRegex = createSafeSearchRegex(adversarialInput);
      const matched = safeRegex ? safeRegex.test(targetString) : false;
      const durationMs = performance.now() - startTime;

      expect(matched).toBe(false);
      expect(durationMs).toBeLessThan(50); // Must not hang or lock event loop
    });

    test("2.5 Unescaped regex metacharacters in vendor orders search do not cause 500 error", async () => {
      // Input contains unbalanced parens and quantifiers that would trigger a MongoDB syntax error if raw
      const malformedInput = "(*+?)[a-z]+{invalid";

      const res = await request(app)
        .get(`/api/v1/orders/vendor/my?search=${encodeURIComponent(malformedInput)}`)
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test("2.6 Unescaped regex metacharacters in admin refunds search do not cause 500 error", async () => {
      const malformedInput = "(?!.*)[a-z]+\\";

      const res = await request(app)
        .get(`/api/v1/finance/refunds?search=${encodeURIComponent(malformedInput)}`)
        .set("Authorization", `Bearer ${staffAdminToken}`);

      // Should return 200 (or graceful valid response), NEVER 500 internal server error
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test("2.7 Normal case-insensitive search functions correctly with createSafeSearchRegex", () => {
      const query = "gAdGeT";
      const safeRegex = createSafeSearchRegex(query);

      expect(safeRegex).toBeInstanceOf(RegExp);
      expect(safeRegex.test("Vendor A Exclusive Gadget")).toBe(true);
      expect(safeRegex.test("Unrelated Item")).toBe(false);
    });
  });

  // ==========================================================================
  // SUITE 3: VULN-03 — Courier Webhook Rate Limiting, Signature Check & Idempotency
  // ==========================================================================
  describe("VULN-03: Courier Webhook Rate Limiter & Security Integrity", () => {
    test("3.1 Public courier webhook rejects missing/invalid signature with 401 INVALID_WEBHOOK_SIGNATURE", async () => {
      const res = await request(app)
        .post("/api/v1/shipping/webhooks/delhivery")
        .set("Content-Type", "application/json")
        .send({
          awb: "DEL123456789",
          status: "in_transit",
        });

      // Without authentic signature, endpoint fails closed
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("INVALID_WEBHOOK_SIGNATURE");
    });

    test("3.2 Webhook rate limiter returns 429 when threshold exceeded under enforced testing", async () => {
      // Trigger requests with x-test-enforce-rate-limit to test rate limiting logic
      const trackingNumber = `TRK-RL-${Date.now()}`;
      let rateLimited = false;
      let statusCode = 0;

      // Burst requests to exceed webhookLimiter (max 120 per minute)
      for (let i = 0; i < 125; i++) {
        const res = await request(app)
          .post("/api/v1/shipping/webhooks/delhivery")
          .set("x-test-enforce-rate-limit", "true")
          .set("x-forwarded-for", "198.51.100.42") // Fixed IP for limiter bucket
          .send({
            awb: `${trackingNumber}-${i}`,
            status: "in_transit",
          });

        if (res.status === 429) {
          rateLimited = true;
          statusCode = res.status;
          expect(res.body.code).toBe("WEBHOOK_RATE_LIMIT_EXCEEDED");
          expect(res.headers["retry-after"]).toBeDefined();
          break;
        }
      }

      expect(rateLimited).toBe(true);
      expect(statusCode).toBe(429);
    });

    test("3.3 Duplicate webhook delivery events are handled idempotently", async () => {
      const trackingNumber = `TRK-IDEM-${Date.now()}`;
      dummyShipment = await Shipment.create({
        orderId: orderVendorA._id,
        customerId: customerRecord._id,
        vendorId: vendorA._id,
        warehouseId: new mongoose.Types.ObjectId(),
        shipmentNumber: `SHP-SEC-${Date.now()}`,
        status: SHIPMENT_STATUSES.READY_TO_SHIP,
        inventoryStatus: "deducted",
        carrier: "Delhivery",
        trackingNumber,
        shippingAddress: orderVendorA.shippingAddress,
      });

      // First webhook event with mock valid signature
      const res1 = await request(app)
        .post("/api/v1/shipping/webhooks/delhivery")
        .set("Content-Type", "application/json")
        .set("x-delhivery-signature", "valid_mock_signature")
        .send({
          awb: trackingNumber,
          status: "picked_up",
        });

      expect(res1.status).toBe(200);
      expect(res1.body.success).toBe(true);

      // Re-send duplicate identical webhook event
      const res2 = await request(app)
        .post("/api/v1/shipping/webhooks/delhivery")
        .set("Content-Type", "application/json")
        .set("x-delhivery-signature", "valid_mock_signature")
        .send({
          awb: trackingNumber,
          status: "picked_up",
        });

      // Second identical event returns 200 without throwing 500 or duplicating status
      expect(res2.status).toBe(200);
      expect(res2.body.success).toBe(true);

      const updated = await Shipment.findById(dummyShipment._id);
      expect(updated.status).toBe(SHIPMENT_STATUSES.PICKED_UP);
    });
  });

  // ==========================================================================
  // SUITE 4: VULN-06 — Administrative Route Authorization & Inactivity Boundary
  // ==========================================================================
  describe("VULN-06: Administrative Route Authorization & Inactivity Boundary", () => {
    test("4.1 Customer token calling /api/v1/tasks is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${customerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.2 Customer token calling /api/v1/finance/refunds is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/finance/refunds")
        .set("Authorization", `Bearer ${customerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.3 Customer token calling /api/v1/discounts is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/discounts")
        .set("Authorization", `Bearer ${customerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.4 Vendor token calling /api/v1/tasks is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.5 Vendor token calling /api/v1/finance/refunds is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/finance/refunds")
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.6 Vendor token calling /api/v1/discounts is rejected with 403", async () => {
      const res = await request(app)
        .get("/api/v1/discounts")
        .set("Authorization", `Bearer ${vendorAToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    test("4.7 Staff user with TASKS_VIEW permission can access GET /api/v1/tasks (200 OK)", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${staffAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test("4.8 Staff user lacking TASKS_VIEW permission is rejected with 403 INSUFFICIENT_PERMISSIONS", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${staffLimitedToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("INSUFFICIENT_PERMISSIONS");
    });

    test("4.9 Suspended employee profile calling /api/v1/tasks is rejected with 403 STAFF_SUSPENDED", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${suspendedStaffToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("STAFF_SUSPENDED");
    });

    test("4.10 Administrator inactivity timeout (> 30 min) triggers 401 ADMIN_INACTIVITY_TIMEOUT", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${timedOutAdminToken}`);

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("ADMIN_INACTIVITY_TIMEOUT");
    });
  });
});
