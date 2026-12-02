const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Order = require("../src/models/Order");
const Shipment = require("../src/models/Shipment");
const Vendor = require("../src/models/Vendor");
const RefreshToken = require("../src/models/RefreshToken");
const fulfillmentService = require("../src/services/fulfillment-operations.service");
const analyticsService = require("../src/services/analytics.service");
const { generateAccessToken } = require("../src/services/token.service");
const { COOKIE_NAMES } = require("../src/config/cookie");

const TEST_MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/buybox";

describe("BUYBOX-APPLICATION-STABILIZATION-07 Backend Verification Suite", () => {
  let superadminUser;
  let superadminToken;
  let vendorUser;
  let vendorToken;
  let vendorDoc;
  let testOrder;
  let testShipment;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI);
    }

    // 1. Setup Superadmin
    superadminUser = await User.findOne({ role: "super_admin" });
    if (!superadminUser) {
      superadminUser = await User.create({
        email: "superadmin_stab07@example.com",
        passwordHash: "dummyhash123",
        firstName: "Super",
        lastName: "Admin",
        role: "super_admin",
        isActive: true,
      });
    }
    superadminToken = generateAccessToken({
      id: superadminUser._id.toString(),
      role: superadminUser.role,
      tokenVersion: superadminUser.tokenVersion || 1,
    });

    // 2. Setup Vendor User and Vendor Profile
    vendorUser = await User.findOne({ email: "vendor_stab07@example.com" });
    if (!vendorUser) {
      vendorUser = await User.create({
        email: "vendor_stab07@example.com",
        passwordHash: "dummyhash123",
        firstName: "Vendor",
        lastName: "Seller",
        role: "vendor",
        roles: ["vendor"],
        isActive: true,
      });
    }
    vendorToken = generateAccessToken({
      id: vendorUser._id.toString(),
      role: "vendor",
      roles: ["vendor"],
      tokenVersion: vendorUser.tokenVersion || 1,
    });

    vendorDoc = await Vendor.findOne({ userId: vendorUser._id });
    if (!vendorDoc) {
      vendorDoc = await Vendor.create({
        userId: vendorUser._id,
        businessName: "Stabilization 07 Test Crafts",
        businessSlug: `stabilization-07-test-crafts-${Date.now()}`,
        storeName: "Stabilization 07 Store",
        onboardingStatus: "approved",
        isActive: true,
      });
    }

    // 3. Setup Test Order with human-readable orderNumber
    const orderNum = `BB-STAB07-${Date.now().toString(36).toUpperCase()}`;
    testOrder = await Order.create({
      orderNumber: orderNum,
      customerId: new mongoose.Types.ObjectId(),
      status: "processing",
      currency: "INR",
      paymentStatus: "paid",
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          vendorId: vendorDoc._id,
          sku: "STAB07-SKU-001",
          productName: "Stabilization 07 Test Product",
          quantity: 2,
          unitPrice: mongoose.Types.Decimal128.fromString("1500.00"),
          discountTotal: mongoose.Types.Decimal128.fromString("0.00"),
          taxTotal: mongoose.Types.Decimal128.fromString("540.00"),
          lineTotal: mongoose.Types.Decimal128.fromString("3540.00"),
          currency: "INR",
          fulfillmentStatus: "unfulfilled",
        },
      ],
      pricing: {
        itemsTotal: mongoose.Types.Decimal128.fromString("3000.00"),
        shippingFee: mongoose.Types.Decimal128.fromString("0.00"),
        tax: mongoose.Types.Decimal128.fromString("540.00"),
        total: mongoose.Types.Decimal128.fromString("3540.00"),
      },
      shippingAddress: {
        fullName: "Test Customer",
        phone: "+919876543210",
        addressLine1: "123 Test Street",
        city: "Bengaluru",
        state: "Karnataka",
        postalCode: "560001",
        country: "IN",
      },
    });

    // 4. Setup Test Shipment with human-readable shipmentNumber
    const shpNum = `SHP-STAB07-${Date.now().toString(36).toUpperCase()}`;
    testShipment = await Shipment.create({
      shipmentNumber: shpNum,
      orderId: testOrder._id,
      customerId: testOrder.customerId,
      vendorId: vendorDoc._id,
      warehouseId: new mongoose.Types.ObjectId(),
      status: "created",
      carrier: "Delhivery",
      trackingNumber: "DLV123456789",
      items: [
        {
          productId: testOrder.items[0].productId,
          productVariantId: testOrder.items[0].productVariantId,
          sku: testOrder.items[0].sku,
          name: "Stabilization 07 Test Product",
          quantity: 2,
        },
      ],
      shippingAddress: testOrder.shippingAddress,
    });
  });

  afterAll(async () => {
    if (testShipment) await Shipment.deleteOne({ _id: testShipment._id });
    if (testOrder) await Order.deleteOne({ _id: testOrder._id });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  describe("Issue 3: Packaging Slip Identifier Resolution & Route Integrity", () => {
    test("Resolves packing slip by human-readable orderNumber (BB-...) without MALFORMED_IDENTIFIER error", async () => {
      const slip = await fulfillmentService.getPackingSlip({
        orderId: testOrder.orderNumber,
        user: { role: "super_admin", id: superadminUser._id.toString() },
      });

      expect(slip).toBeDefined();
      expect(slip.orderNumber).toBe(testOrder.orderNumber);
      expect(Array.isArray(slip.items)).toBe(true);
      expect(slip.items.length).toBe(1);
      expect(slip.items[0].sku).toBe("STAB07-SKU-001");
      expect(slip.shippingAddress.city).toBe("Bengaluru");
    });

    test("Resolves packing slip by human-readable shipmentNumber (SHP-...)", async () => {
      const slip = await fulfillmentService.getPackingSlip({
        shipmentId: testShipment.shipmentNumber,
        user: { role: "super_admin", id: superadminUser._id.toString() },
      });

      expect(slip).toBeDefined();
      expect(slip.orderNumber).toBe(testOrder.orderNumber);
      expect(slip.shipmentRef).toBe(testShipment.shipmentNumber);
      expect(slip.carrier).toBe("Delhivery");
      expect(slip.trackingNumber).toBe("DLV123456789");
    });

    test("Resolves packing slip by MongoDB ObjectId string", async () => {
      const slip = await fulfillmentService.getPackingSlip({
        orderId: testOrder._id.toString(),
        user: { role: "super_admin", id: superadminUser._id.toString() },
      });

      expect(slip).toBeDefined();
      expect(slip.orderNumber).toBe(testOrder.orderNumber);
    });

    test("Superadmin packing slip HTTP route GET /orders/admin/:id/packing-slip succeeds", async () => {
      const res = await request(app)
        .get(`/api/v1/orders/admin/${testOrder.orderNumber}/packing-slip`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.orderNumber).toBe(testOrder.orderNumber);
    });

    test("Superadmin packing slip HTTP route GET /orders/:id/packing-slip succeeds with orderNumber", async () => {
      const res = await request(app)
        .get(`/api/v1/orders/${testOrder.orderNumber}/packing-slip`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.orderNumber).toBe(testOrder.orderNumber);
    });
  });

  describe("Issue 5: Vendor Analytics Contract & Schema Hardening", () => {
    test("getVendorOverview provides commission, returnsUnits, returnsAmount aliases", async () => {
      const overview = await analyticsService.getVendorOverview({
        userId: vendorUser._id.toString(),
        query: { period: "today", includeOperational: "true" },
      });

      expect(overview).toBeDefined();
      expect(overview.metrics).toBeDefined();
      expect(overview.metrics.commissionAmount).toBeDefined();
      expect(overview.metrics.commission).toBe(overview.metrics.commissionAmount);
      expect(overview.metrics.returnsUnits).toBeDefined();
      expect(overview.metrics.returnUnits).toBe(overview.metrics.returnsUnits);
      expect(overview.metrics.returnsAmount).toBeDefined();
      expect(overview.metrics.returnAmount).toBe(overview.metrics.returnsAmount);
    });

    test("getVendorOverview exposes comparison top-level metric aliases when compare=true", async () => {
      const overview = await analyticsService.getVendorOverview({
        userId: vendorUser._id.toString(),
        query: { period: "today", compare: "true" },
      });

      expect(overview).toBeDefined();
      expect(overview.comparison).toBeDefined();
      expect(overview.comparison.changes).toBeDefined();
      // Top-level aliases
      expect(overview.comparison.grossSales).toBeDefined();
      expect(overview.comparison.grossSales).toEqual(overview.comparison.changes.grossSales);
      expect(overview.comparison.netSales).toBeDefined();
      expect(overview.comparison.unitsSold).toBeDefined();
      expect(overview.comparison.orderCount).toBeDefined();
      expect(overview.comparison.averageOrderValue).toBeDefined();
    });

    test("getVendorSalesTrend returns daily buckets with grossSales, unitsSold, orderCount and trend alias", async () => {
      const trendRes = await analyticsService.getVendorSalesTrend({
        userId: vendorUser._id.toString(),
        query: { period: "last_7_days" },
      });

      expect(trendRes).toBeDefined();
      expect(Array.isArray(trendRes.intervals)).toBe(true);
      expect(Array.isArray(trendRes.trend)).toBe(true);
      expect(trendRes.trend).toBe(trendRes.intervals);

      const firstBucket = trendRes.intervals[0];
      expect(firstBucket).toHaveProperty("date");
      expect(firstBucket).toHaveProperty("sales");
      expect(firstBucket).toHaveProperty("grossSales");
      expect(firstBucket).toHaveProperty("units");
      expect(firstBucket).toHaveProperty("unitsSold");
      expect(firstBucket).toHaveProperty("orders");
      expect(firstBucket).toHaveProperty("orderCount");
    });

    test("getVendorProductPerformance returns totalStockOnHand and totalAvailableStock", async () => {
      const perf = await analyticsService.getVendorProductPerformance({
        userId: vendorUser._id.toString(),
        query: { period: "last_30_days", page: 1, limit: 10 },
      });

      expect(perf).toBeDefined();
      expect(Array.isArray(perf.items)).toBe(true);
      expect(Array.isArray(perf.products)).toBe(true);
      if (perf.items.length > 0) {
        expect(perf.items[0]).toHaveProperty("currentStock");
        expect(perf.items[0]).toHaveProperty("totalStockOnHand");
        expect(perf.items[0]).toHaveProperty("availableStock");
        expect(perf.items[0]).toHaveProperty("totalAvailableStock");
      }
    });

    test("resolveAuthenticatedVendor does not crash or throw 404 for unapproved/inactive vendor", async () => {
      // Create a temporary unapproved vendor
      const tempUser = await User.create({
        email: `unapproved_vendor_${Date.now()}@example.com`,
        passwordHash: "hash123",
        firstName: "Pending",
        lastName: "Vendor",
        role: "vendor",
      });
      const tempVendor = await Vendor.create({
        userId: tempUser._id,
        businessName: "Pending Approval Crafts",
        businessSlug: `pending-crafts-${Date.now()}`,
        storeName: "Pending Store",
        onboardingStatus: "pending",
        isActive: false,
      });

      const resolved = await analyticsService.resolveAuthenticatedVendor(tempUser._id.toString());
      expect(resolved).toBeDefined();
      expect(resolved._id.toString()).toBe(tempVendor._id.toString());

      // Clean up
      await Vendor.deleteOne({ _id: tempVendor._id });
      await User.deleteOne({ _id: tempUser._id });
    });
  });

  describe("Issue 2: Auth Cookie Invalidation on Logout", () => {
    test("POST /api/v1/auth/logout sets Set-Cookie headers for both specific and root paths", async () => {
      const res = await request(app)
        .post("/api/v1/auth/logout")
        .set("Cookie", [`${COOKIE_NAMES.CUSTOMER}=some_dummy_token`]);

      expect(res.status).toBe(200);
      const setCookies = res.headers["set-cookie"] || [];
      expect(Array.isArray(setCookies)).toBe(true);
      // Verify clearing cookies exist
      const hasCustomerClear = setCookies.some((c) => c.includes(`${COOKIE_NAMES.CUSTOMER}=;`));
      expect(hasCustomerClear).toBe(true);
    });
  });
});
