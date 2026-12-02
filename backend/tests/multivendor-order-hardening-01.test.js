/**
 * BUYBOX-MULTIVENDOR-ORDER-HARDENING-01
 * Comprehensive Regression & Hardening Test Suite:
 *  - Part 1: Concurrency Protection (8 Scenarios)
 *  - Part 2: Inventory Reservation Release (9 Scenarios)
 */

const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const AuditLog = require("../src/models/AuditLog");
const Shipment = require("../src/models/Shipment");
const Payment = require("../src/models/Payment");
const inventoryRepository = require("../src/repositories/inventory.repository");
const inventoryService = require("../src/services/inventory.service");
const vendorMiddleware = require("../src/middlewares/vendor.middleware");
const {
  acceptVendorOrderItems,
  rejectVendorOrderItems,
  updateVendorFulfillmentDetails,
  confirmVendorFulfillment,
  saveOrderWithConcurrency,
  executeFulfillmentWithRetry,
  releaseVendorRejectedInventory,
} = require("../src/services/order-fulfillment.service");
const {
  projectVendorOrder,
  transitionVendorOrderItemStatus,
} = require("../src/services/order.service");

describe("BUYBOX-MULTIVENDOR-ORDER-HARDENING-01: Concurrency Protection & Inventory Reservation", () => {
  const futureDeliveryDate = new Date();
  futureDeliveryDate.setDate(futureDeliveryDate.getDate() + 7);

  const vendorAId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d6a");
  const vendorBId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d6b");
  const orderId = new mongoose.Types.ObjectId("6afafe822732d029c595b264");
  const itemAId = new mongoose.Types.ObjectId("6afafe822732d029c595b26a");
  const itemBId = new mongoose.Types.ObjectId("6afafe822732d029c595b26b");
  const variantAId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d7a");
  const variantBId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d7b");
  const warehouseAId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d8a");
  const warehouseBId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d8b");

  const createMockItem = ({
    _id = new mongoose.Types.ObjectId(),
    vendorId,
    productId = new mongoose.Types.ObjectId(),
    productVariantId = new mongoose.Types.ObjectId(),
    warehouseId = new mongoose.Types.ObjectId(),
    sku = "SKU-TEST-001",
    productName = "Test Marketplace Item",
    quantity = 1,
    unitPrice = "500.00",
    lineTotal = "500.00",
    fulfillmentStatus = "unfulfilled",
    vendorAcceptance = { status: "pending" },
    assignedShipmentPartner = null,
    expectedDeliveryDate = null,
    isFulfillmentConfirmed = false,
    inventoryStatus = "reserved",
    isDownloadable = false,
    isVirtual = false,
  } = {}) => ({
    _id,
    vendorId,
    productId,
    productVariantId,
    warehouseId,
    sku,
    productName,
    quantity,
    unitPrice,
    lineTotal,
    fulfillmentStatus,
    vendorAcceptance,
    assignedShipmentPartner,
    expectedDeliveryDate,
    isFulfillmentConfirmed,
    inventoryStatus,
    isDownloadable,
    isVirtual,
  });

  const createMockOrder = ({
    _id = orderId,
    orderNumber = "BB-MV-HARDENING-01",
    status = "confirmed",
    fulfillmentStatus = "unfulfilled",
    fulfillmentVersion = 1,
    paymentStatus = "paid",
    paymentMethod = "online",
    currency = "INR",
    items = [],
    vendorFulfillments = [],
    timeline = [],
    shippingAddress = {
      fullName: "Test Customer",
      street: "123 Market Road",
      city: "Mumbai",
      state: "MH",
      postalCode: "400001",
      country: "India",
    },
    createdAt = new Date("2026-11-19T10:00:00Z"),
    updatedAt = new Date("2026-11-19T10:05:00Z"),
  } = {}) => {
    const doc = {
      _id,
      orderNumber,
      status,
      fulfillmentStatus,
      fulfillmentVersion,
      paymentStatus,
      paymentMethod,
      currency,
      items,
      vendorFulfillments,
      timeline,
      shippingAddress,
      createdAt,
      updatedAt,
      save: jest.fn().mockImplementation(function () {
        return Promise.resolve(this);
      }),
    };
    return doc;
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==========================================================================
  // PART 1: CONCURRENCY PROTECTION (8 SCENARIOS)
  // ==========================================================================
  describe("Part 1: Concurrency Protection", () => {
    // ------------------------------------------------------------------------
    // C01: Two vendors update different items simultaneously (both persist)
    // ------------------------------------------------------------------------
    test("C01: Two vendors update different items under same order — both updates persist without data loss", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-VENDOR-A",
      });
      const itemB = createMockItem({
        _id: itemBId,
        vendorId: vendorBId,
        sku: "SKU-VENDOR-B",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-01",
        items: [itemA, itemB],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "pending",
            fulfillmentStatus: "unfulfilled",
            isFulfillmentConfirmed: false,
            version: 1,
          },
          {
            vendorId: vendorBId,
            acceptanceStatus: "pending",
            fulfillmentStatus: "unfulfilled",
            isFulfillmentConfirmed: false,
            version: 1,
          },
        ],
      });

      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      // Vendor A updates fulfillment details
      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      const projA = await updateVendorFulfillmentDetails({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        partnerId: "delhivery",
        expectedDeliveryDate: futureDeliveryDate,
        expectedVersion: 1,
      });

      expect(projA).toBeDefined();
      expect(orderDoc.items[0].assignedShipmentPartner.partnerId).toBe("delhivery");

      // Vendor B updates fulfillment details on the updated document
      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorBId });
      const projB = await updateVendorFulfillmentDetails({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        partnerId: "bluedart",
        expectedDeliveryDate: futureDeliveryDate,
        expectedVersion: 1, // vendor B's package version is 1
      });

      expect(projB).toBeDefined();
      expect(orderDoc.items[1].assignedShipmentPartner.partnerId).toBe("bluedart");

      // Verify both updates coexist in the order items without data loss
      expect(orderDoc.items[0].assignedShipmentPartner.partnerId).toBe("delhivery");
      expect(orderDoc.items[1].assignedShipmentPartner.partnerId).toBe("bluedart");
    });

    // ------------------------------------------------------------------------
    // C02: Vendor A's update does not overwrite Vendor B's items
    // ------------------------------------------------------------------------
    test("C02: Vendor A acceptance does not overwrite Vendor B items or fulfillment details", async () => {
      const itemA = createMockItem({ _id: itemAId, vendorId: vendorAId, sku: "SKU-A" });
      const itemB = createMockItem({ _id: itemBId, vendorId: vendorBId, sku: "SKU-B" });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-02",
        items: [itemA, itemB],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
          { vendorId: vendorBId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await acceptVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
      });

      // Vendor A item accepted
      expect(orderDoc.items[0].vendorAcceptance.status).toBe("accepted");
      // Vendor B item strictly preserved as pending
      expect(orderDoc.items[1].vendorAcceptance.status).toBe("pending");
      expect(orderDoc.vendorFulfillments[1].acceptanceStatus).toBe("pending");
    });

    // ------------------------------------------------------------------------
    // C03: Same item receives competing acceptance requests (idempotent / clean)
    // ------------------------------------------------------------------------
    test("C03: Competing acceptance requests resolve cleanly and idempotently without duplicate timeline events", async () => {
      const itemA = createMockItem({ _id: itemAId, vendorId: vendorAId, sku: "SKU-A" });
      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-03",
        items: [itemA],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      // First acceptance call
      const res1 = await acceptVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
      });
      expect(res1).toBeDefined();
      expect(orderDoc.timeline.length).toBe(1);
      expect(orderDoc.save).toHaveBeenCalledTimes(1);

      // Second competing acceptance call
      const res2 = await acceptVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
      });
      expect(res2).toBeDefined();
      // Timeline and save calls must not duplicate
      expect(orderDoc.timeline.length).toBe(1);
      expect(orderDoc.save).toHaveBeenCalledTimes(1);
    });

    // ------------------------------------------------------------------------
    // C04: Same item receives competing acceptance and rejection requests (409)
    // ------------------------------------------------------------------------
    test("C04: Competing acceptance on already-rejected item is rejected with 409", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        vendorAcceptance: { status: "rejected" },
      });
      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-04",
        items: [itemA],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "rejected", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);

      await expect(
        acceptVendorOrderItems({
          userId: new mongoose.Types.ObjectId(),
          orderId: orderId.toString(),
        })
      ).rejects.toMatchObject({
        code: "CANNOT_ACCEPT_REJECTED_ITEM",
        statusCode: 409,
      });
    });

    // ------------------------------------------------------------------------
    // C05: Duplicate fulfillment request is safely handled without side effects
    // ------------------------------------------------------------------------
    test("C05: Duplicate fulfillment confirmation request is safely handled idempotently", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        vendorAcceptance: { status: "accepted" },
        assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
        expectedDeliveryDate: futureDeliveryDate,
        isFulfillmentConfirmed: true,
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-05",
        fulfillmentVersion: 2,
        items: [itemA],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "accepted",
            assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
            expectedDeliveryDate: futureDeliveryDate,
            isFulfillmentConfirmed: true,
            fulfillmentStatus: "unfulfilled",
            version: 2,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      const res = await confirmVendorFulfillment({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
      });

      expect(res).toBeDefined();
      expect(orderDoc.save).not.toHaveBeenCalled();
    });

    // ------------------------------------------------------------------------
    // C06: Unrecoverable conflicts return structured 409 errors
    // ------------------------------------------------------------------------
    test("C06: Stale expectedVersion: 99999 returns structured 409 CONCURRENT_MODIFICATION_CONFLICT", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        vendorAcceptance: { status: "accepted" },
        assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
        expectedDeliveryDate: futureDeliveryDate,
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-06",
        items: [itemA],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "accepted",
            assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
            expectedDeliveryDate: futureDeliveryDate,
            isFulfillmentConfirmed: false,
            fulfillmentStatus: "unfulfilled",
            version: 1,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);

      await expect(
        confirmVendorFulfillment({
          userId: new mongoose.Types.ObjectId(),
          orderId: orderId.toString(),
          expectedVersion: 99999,
        })
      ).rejects.toMatchObject({
        code: "CONCURRENT_MODIFICATION_CONFLICT",
        statusCode: 409,
      });
    });

    // ------------------------------------------------------------------------
    // C07: Transient collisions trigger bounded retry and resolve
    // ------------------------------------------------------------------------
    test("C07: Transient collisions trigger retry and resolve on subsequent attempt", async () => {
      let attempts = 0;
      const operation = jest.fn().mockImplementation(async (attempt) => {
        attempts++;
        if (attempt === 0) {
          const conflict = new Error("WriteConflict in transaction");
          conflict.isTransientCollision = true;
          throw conflict;
        }
        return { success: true, attempts };
      });

      const result = await executeFulfillmentWithRetry(operation, {
        maxRetries: 3,
        initialDelayMs: 5,
      });

      expect(result).toEqual({ success: true, attempts: 2 });
      expect(operation).toHaveBeenCalledTimes(2);
    });

    // ------------------------------------------------------------------------
    // C08: Multi-item partial fulfillment updates correctly slice status
    // ------------------------------------------------------------------------
    test("C08: Multi-item partial fulfillment updates correctly isolate targeting vendor status", async () => {
      const itemA1 = createMockItem({ _id: itemAId, vendorId: vendorAId, sku: "SKU-A1" });
      const itemA2 = createMockItem({ _id: new mongoose.Types.ObjectId(), vendorId: vendorAId, sku: "SKU-A2" });
      const itemB = createMockItem({ _id: itemBId, vendorId: vendorBId, sku: "SKU-B" });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-08",
        items: [itemA1, itemA2, itemB],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
          { vendorId: vendorBId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await updateVendorFulfillmentDetails({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        partnerId: "delhivery",
        expectedDeliveryDate: futureDeliveryDate,
      });

      // Both of Vendor A's items received the partner & date
      expect(orderDoc.items[0].assignedShipmentPartner.partnerId).toBe("delhivery");
      expect(orderDoc.items[1].assignedShipmentPartner.partnerId).toBe("delhivery");
      // Vendor B's item is untouched
      expect(orderDoc.items[2].assignedShipmentPartner).toBeNull();
    });

    // ------------------------------------------------------------------------
    // C09: transitionVendorOrderItemStatus updates status and isolates items
    // ------------------------------------------------------------------------
    test("C09: transitionVendorOrderItemStatus transitions only targeted vendor items", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        fulfillmentStatus: "unfulfilled",
        vendorAcceptance: { status: "accepted" },
        assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
        expectedDeliveryDate: futureDeliveryDate,
        isFulfillmentConfirmed: true,
      });
      const itemB = createMockItem({
        _id: itemBId,
        vendorId: vendorBId,
        sku: "SKU-B",
        fulfillmentStatus: "unfulfilled",
        vendorAcceptance: { status: "pending" },
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-09",
        status: "confirmed",
        fulfillmentVersion: 1,
        items: [itemA, itemB],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "accepted",
            assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
            expectedDeliveryDate: futureDeliveryDate,
            isFulfillmentConfirmed: true,
            fulfillmentStatus: "unfulfilled",
            version: 1,
          },
          {
            vendorId: vendorBId,
            acceptanceStatus: "pending",
            fulfillmentStatus: "unfulfilled",
            isFulfillmentConfirmed: false,
            version: 1,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      const projected = await transitionVendorOrderItemStatus({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        action: "process",
      });

      expect(projected).toBeDefined();
      expect(orderDoc.items[0].fulfillmentStatus).toBe("processing");
      expect(orderDoc.items[1].fulfillmentStatus).toBe("unfulfilled");
      expect(orderDoc.status).toBe("processing");
      expect(orderDoc.fulfillmentVersion).toBe(2);
    });

    // ------------------------------------------------------------------------
    // C10: transitionVendorOrderItemStatus idempotency
    // ------------------------------------------------------------------------
    test("C10: transitionVendorOrderItemStatus is idempotent when items are already in target status", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        fulfillmentStatus: "processing",
        vendorAcceptance: { status: "accepted" },
        assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
        expectedDeliveryDate: futureDeliveryDate,
        isFulfillmentConfirmed: true,
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-CONC-10",
        status: "processing",
        fulfillmentVersion: 2,
        items: [itemA],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "accepted",
            assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
            expectedDeliveryDate: futureDeliveryDate,
            isFulfillmentConfirmed: true,
            fulfillmentStatus: "processing",
            version: 2,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      const projected = await transitionVendorOrderItemStatus({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        action: "process",
      });

      expect(projected).toBeDefined();
      // Should not re-save or duplicate timeline
      expect(orderDoc.save).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // PART 2: INVENTORY RESERVATION RELEASE (9 SCENARIOS)
  // ==========================================================================
  describe("Part 2: Inventory Reservation Release", () => {
    // ------------------------------------------------------------------------
    // I01: Vendor rejection releases the correct reservation
    // ------------------------------------------------------------------------
    test("I01: Vendor rejection releases correct inventory reservation with idempotency key", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        productVariantId: variantAId,
        warehouseId: warehouseAId,
        sku: "SKU-A",
        quantity: 2,
        inventoryStatus: "reserved",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-01",
        items: [itemA],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      const inventoryDoc = { _id: new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d9a") };
      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue(inventoryDoc);
      const releaseStockSpy = jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Out of physical stock at facility",
      });

      // Verification: inventoryService.releaseStock called with inventory ID and quantity
      expect(releaseStockSpy).toHaveBeenCalledTimes(1);
      expect(releaseStockSpy).toHaveBeenCalledWith(
        inventoryDoc._id,
        2,
        expect.objectContaining({
          referenceType: "order",
          referenceId: "BB-MV-INV-01",
          idempotencyKey: expect.stringContaining(`order-reservation-release-${orderId.toString()}-${variantAId.toString()}`),
        })
      );

      // Item inventory status updated to 'released'
      expect(orderDoc.items[0].inventoryStatus).toBe("released");
      expect(orderDoc.items[0].vendorAcceptance.status).toBe("rejected");
    });

    // ------------------------------------------------------------------------
    // I02: Duplicate rejection does not release inventory twice
    // ------------------------------------------------------------------------
    test("I02: Duplicate rejection does not release inventory twice (idempotent)", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        productVariantId: variantAId,
        warehouseId: warehouseAId,
        sku: "SKU-A",
        quantity: 1,
        inventoryStatus: "reserved",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-02",
        items: [itemA],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      const inventoryDoc = { _id: new mongoose.Types.ObjectId() };
      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue(inventoryDoc);
      const releaseStockSpy = jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      // First rejection
      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Damaged packaging at depot",
      });
      expect(releaseStockSpy).toHaveBeenCalledTimes(1);

      // Second rejection (duplicate)
      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Damaged packaging at depot",
      });
      // releaseStock must NOT be called a second time
      expect(releaseStockSpy).toHaveBeenCalledTimes(1);
    });

    // ------------------------------------------------------------------------
    // I03: Vendor A rejection does not release Vendor B's inventory
    // ------------------------------------------------------------------------
    test("I03: Vendor A rejection does not release Vendor B inventory", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        productVariantId: variantAId,
        warehouseId: warehouseAId,
        sku: "SKU-A",
        quantity: 3,
        inventoryStatus: "reserved",
      });
      const itemB = createMockItem({
        _id: itemBId,
        vendorId: vendorBId,
        productVariantId: variantBId,
        warehouseId: warehouseBId,
        sku: "SKU-B",
        quantity: 5,
        inventoryStatus: "reserved",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-03",
        items: [itemA, itemB],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
          { vendorId: vendorBId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      const inventoryADoc = { _id: new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d9a") };
      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockImplementation(async (varId) => {
        if (varId.toString() === variantAId.toString()) return inventoryADoc;
        return null;
      });
      const releaseStockSpy = jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Rejecting Vendor A items only",
      });

      // Vendor A item released
      expect(orderDoc.items[0].inventoryStatus).toBe("released");
      expect(releaseStockSpy).toHaveBeenCalledTimes(1);
      expect(releaseStockSpy).toHaveBeenCalledWith(inventoryADoc._id, 3, expect.any(Object));

      // Vendor B item remains reserved
      expect(orderDoc.items[1].inventoryStatus).toBe("reserved");
      expect(orderDoc.items[1].vendorAcceptance.status).toBe("pending");
    });

    // ------------------------------------------------------------------------
    // I04: Rejection of one item preserves other order-item reservations
    // ------------------------------------------------------------------------
    test("I04: Rejection of one item preserves other order-item reservations in parent order", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        productVariantId: variantAId,
        warehouseId: warehouseAId,
        sku: "SKU-A",
        quantity: 1,
        inventoryStatus: "reserved",
      });
      const itemB = createMockItem({
        _id: itemBId,
        vendorId: vendorBId,
        productVariantId: variantBId,
        warehouseId: warehouseBId,
        sku: "SKU-B",
        quantity: 2,
        vendorAcceptance: { status: "accepted" },
        inventoryStatus: "reserved",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-04",
        items: [itemA, itemB],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
          { vendorId: vendorBId, acceptanceStatus: "accepted", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
      jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Reject item A due to defect",
      });

      // Item A status changed, Item B remains untouched and active
      expect(orderDoc.items[0].vendorAcceptance.status).toBe("rejected");
      expect(orderDoc.items[1].vendorAcceptance.status).toBe("accepted");
      expect(orderDoc.items[1].inventoryStatus).toBe("reserved");
    });

    // ------------------------------------------------------------------------
    // I05: Variant-level and warehouse-level stock remain accurate
    // ------------------------------------------------------------------------
    test("I05: Variant and warehouse level stock lookup ensures exact warehouse inventory record is released", async () => {
      const itemsToRelease = [
        {
          _id: itemAId,
          productVariantId: variantAId,
          warehouseId: warehouseAId,
          quantity: 4,
          inventoryStatus: "reserved",
        },
      ];

      const inventoryDoc = {
        _id: new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d9b"),
        productVariantId: variantAId,
        warehouseId: warehouseAId,
      };

      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue(inventoryDoc);
      const releaseSpy = jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });

      const mockOrder = {
        _id: orderId,
        orderNumber: "BB-MV-INV-05",
      };

      await releaseVendorRejectedInventory(mockOrder, itemsToRelease, { notes: "Testing warehouse resolution" });

      expect(inventoryRepository.findByVariantAndWarehouse).toHaveBeenCalledWith(variantAId, warehouseAId);
      expect(releaseSpy).toHaveBeenCalledWith(
        inventoryDoc._id,
        4,
        expect.objectContaining({
          referenceType: "order",
          referenceId: "BB-MV-INV-05",
          notes: "Testing warehouse resolution",
        })
      );
      expect(itemsToRelease[0].inventoryStatus).toBe("released");
    });

    // ------------------------------------------------------------------------
    // I06: Rejection after fulfillment confirmation is blocked (409)
    // ------------------------------------------------------------------------
    test("I06: Rejection after fulfillment confirmation is blocked with 409", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        fulfillmentStatus: "processing",
        vendorAcceptance: { status: "accepted" },
        isFulfillmentConfirmed: true,
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-06",
        items: [itemA],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "accepted",
            isFulfillmentConfirmed: true,
            fulfillmentStatus: "processing",
            version: 1,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      const releaseSpy = jest.spyOn(inventoryService, "releaseStock");

      await expect(
        rejectVendorOrderItems({
          userId: new mongoose.Types.ObjectId(),
          orderId: orderId.toString(),
          rejectionReason: "Trying to reject after confirmation",
        })
      ).rejects.toMatchObject({
        code: "CANNOT_REJECT_CONFIRMED_ITEM",
        statusCode: 409,
      });

      expect(releaseSpy).not.toHaveBeenCalled();
    });

    // ------------------------------------------------------------------------
    // I07: Acceptance after rejection is blocked without admin override (409)
    // ------------------------------------------------------------------------
    test("I07: Acceptance after rejection is blocked without admin override (409)", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        vendorAcceptance: { status: "rejected" },
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-07",
        items: [itemA],
        vendorFulfillments: [
          {
            vendorId: vendorAId,
            acceptanceStatus: "rejected",
            fulfillmentStatus: "unfulfilled",
            isFulfillmentConfirmed: false,
            version: 1,
          },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);

      await expect(
        acceptVendorOrderItems({
          userId: new mongoose.Types.ObjectId(),
          orderId: orderId.toString(),
        })
      ).rejects.toMatchObject({
        code: "CANNOT_ACCEPT_REJECTED_ITEM",
        statusCode: 409,
      });
    });

    // ------------------------------------------------------------------------
    // I08: Non-physical/virtual/downloadable items bypass inventory release
    // ------------------------------------------------------------------------
    test("I08: Non-physical/virtual/downloadable items bypass inventory release gracefully", async () => {
      const itemA = createMockItem({
        _id: itemAId,
        vendorId: vendorAId,
        sku: "SKU-A",
        isDownloadable: true,
        inventoryStatus: "not_required",
      });

      const orderDoc = createMockOrder({
        orderNumber: "BB-MV-INV-08",
        items: [itemA],
        vendorFulfillments: [
          { vendorId: vendorAId, acceptanceStatus: "pending", fulfillmentStatus: "unfulfilled", isFulfillmentConfirmed: false, version: 1 },
        ],
      });

      jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorAId });
      jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);
      const releaseSpy = jest.spyOn(inventoryService, "releaseStock");
      jest.spyOn(AuditLog, "create").mockResolvedValue({});
      jest.spyOn(Shipment, "find").mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
      jest.spyOn(Payment, "find").mockReturnValue({ sort: () => ({ lean: jest.fn().mockResolvedValue([]) }) });

      await rejectVendorOrderItems({
        userId: new mongoose.Types.ObjectId(),
        orderId: orderId.toString(),
        rejectionReason: "Digital product cannot be delivered",
      });

      // Stock release must NOT be called for downloadable/non-required items
      expect(releaseSpy).not.toHaveBeenCalled();
      expect(orderDoc.items[0].vendorAcceptance.status).toBe("rejected");
    });

    // ------------------------------------------------------------------------
    // I09: Idempotency key pattern ensures repeat calls are safe
    // ------------------------------------------------------------------------
    test("I09: Idempotency key pattern format is uniquely structured per order, variant, and warehouse", async () => {
      const itemsToRelease = [
        {
          _id: itemAId,
          productVariantId: variantAId,
          warehouseId: warehouseAId,
          quantity: 2,
          inventoryStatus: "reserved",
        },
      ];

      const inventoryDoc = { _id: new mongoose.Types.ObjectId() };
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue(inventoryDoc);
      const releaseSpy = jest.spyOn(inventoryService, "releaseStock").mockResolvedValue({ success: true });

      const mockOrder = {
        _id: orderId,
        orderNumber: "BB-MV-INV-09",
      };

      await releaseVendorRejectedInventory(mockOrder, itemsToRelease);

      const expectedKey = `order-reservation-release-${orderId.toString()}-${variantAId.toString()}-${warehouseAId.toString()}`;
      expect(releaseSpy).toHaveBeenCalledWith(
        inventoryDoc._id,
        2,
        expect.objectContaining({
          idempotencyKey: expectedKey,
        })
      );
    });
  });
});
