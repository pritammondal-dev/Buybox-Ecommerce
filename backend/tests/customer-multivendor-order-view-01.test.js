/**
 * BUYBOX-CUSTOMER-MULTIVENDOR-ORDER-VIEW-01
 * Comprehensive Test Suite for Multi-Vendor Order Separation, Independent Dispatch Tracking,
 * Item-Level Cancellation & Commercial Privacy Hardening
 *
 * Verifies:
 * 1. Commercial Privacy Hardening: Strips internal margins, settlements, commissions and SKUs from customer views.
 * 2. Non-Regression: Admin and Vendor projections preserve full financial and commission metadata.
 * 3. Segmented Dispatch Cards: Generates deterministic synthetic references (${orderNumber}-V1, ${orderNumber}-V2).
 * 4. Authoritative Store Names & Package Subtotals: Maps vendor names and calculates per-package financial subtotals.
 * 5. Customer Display Status Aggregation: Accurately derives partially_shipped, partially_delivered, partially_cancelled, under_triage.
 * 6. Multi-Shipment Tracking: Projects all vendor shipments without single-shipment bias.
 * 7. Cancellation Guard: Blocks cancellation with 409 ORDER_ALREADY_DISPATCHED for shipped/delivered packages.
 * 8. Item-Level Cancellation Isolation: Cancelling one item isolates inventory release and refund without affecting sibling dispatches.
 */

const mongoose = require("mongoose");

jest.mock("../src/utils/withTransaction");
const withTransaction = require("../src/utils/withTransaction");

const orderService = require("../src/services/order.service");
const orderRepository = require("../src/repositories/order.repository");
const shipmentRepository = require("../src/repositories/shipment.repository");
const inventoryRepository = require("../src/repositories/inventory.repository");
const inventoryService = require("../src/services/inventory.service");
const paymentService = require("../src/services/payment.service");
const Customer = require("../src/models/Customer");
const Shipment = require("../src/models/Shipment");
const AuditLog = require("../src/models/AuditLog");
const Payment = require("../src/models/Payment");

jest.setTimeout(30000);

describe("BUYBOX-CUSTOMER-MULTIVENDOR-ORDER-VIEW-01: Multi-Vendor Order Separation, Privacy Hardening & Item Cancellation", () => {
  const customerId = new mongoose.Types.ObjectId("640000000000000000000001");
  const userId = new mongoose.Types.ObjectId("640000000000000000000002").toString();

  const vendor1Id = new mongoose.Types.ObjectId("650000000000000000000001");
  const vendor2Id = new mongoose.Types.ObjectId("650000000000000000000002");

  const item1Id = new mongoose.Types.ObjectId("660000000000000000000001");
  const item2Id = new mongoose.Types.ObjectId("660000000000000000000002");

  const variant1Id = new mongoose.Types.ObjectId("670000000000000000000001");
  const variant2Id = new mongoose.Types.ObjectId("670000000000000000000002");

  const warehouse1Id = new mongoose.Types.ObjectId("680000000000000000000001");
  const warehouse2Id = new mongoose.Types.ObjectId("680000000000000000000002");

  const buildBaseOrder = (overrides = {}) => ({
    _id: new mongoose.Types.ObjectId("690000000000000000000001"),
    orderNumber: "BB-10025",
    status: "confirmed",
    paymentStatus: "paid",
    customerId,
    currency: "INR",
    subtotal: 5000,
    shippingTotal: 0,
    discountTotal: 0,
    grandTotal: 5000,
    settlementId: new mongoose.Types.ObjectId("6a0000000000000000000001"),
    cancellationClaim: {
      claimedAt: new Date(),
      status: "none",
    },
    items: [
      {
        _id: item1Id,
        vendorId: vendor1Id,
        productId: new mongoose.Types.ObjectId(),
        productVariantId: variant1Id,
        warehouseId: warehouse1Id,
        productName: "Premium Wireless Headphones",
        sku: "WH-PREM-001",
        quantity: 1,
        unitPrice: 3000,
        lineTotal: 3000,
        fulfillmentStatus: "unfulfilled",
        inventoryStatus: "reserved",
        vendorAcceptance: { status: "accepted" },
        isFulfillmentConfirmed: false,
        commissionSnapshot: { rate: 0.15, amount: 450, commissionAmount: 450 },
        commissionRate: 0.15,
        commissionAmount: 450,
        commissionPercentage: 15,
        vendorNetEntitlement: 2550,
        settlementId: new mongoose.Types.ObjectId("6a0000000000000000000001"),
        fundingSource: "platform_escrow",
        internalNotes: "Confidential margin details for Vendor 1",
      },
      {
        _id: item2Id,
        vendorId: vendor2Id,
        productId: new mongoose.Types.ObjectId(),
        productVariantId: variant2Id,
        warehouseId: warehouse2Id,
        productName: "Organic Cotton T-Shirt",
        sku: "TS-COTTON-002",
        quantity: 2,
        unitPrice: 1000,
        lineTotal: 2000,
        fulfillmentStatus: "unfulfilled",
        inventoryStatus: "reserved",
        vendorAcceptance: { status: "pending" },
        isFulfillmentConfirmed: false,
        commissionSnapshot: { rate: 0.10, amount: 200, commissionAmount: 200 },
        commissionRate: 0.10,
        commissionAmount: 200,
        commissionPercentage: 10,
        vendorNetEntitlement: 1800,
        settlementId: new mongoose.Types.ObjectId("6a0000000000000000000002"),
        fundingSource: "platform_escrow",
        internalNotes: "Confidential margin details for Vendor 2",
      },
    ],
    vendorFulfillments: [
      {
        vendorId: vendor1Id,
        acceptanceStatus: "accepted",
        isFulfillmentConfirmed: false,
        expectedDeliveryDate: new Date("2026-11-25T00:00:00.000Z"),
        assignedShipmentPartner: { partnerName: "Bluedart Express" },
        version: 1,
      },
      {
        vendorId: vendor2Id,
        acceptanceStatus: "pending",
        isFulfillmentConfirmed: false,
        expectedDeliveryDate: null,
        assignedShipmentPartner: null,
        version: 1,
      },
    ],
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();

    withTransaction.mockImplementation(async (callback) => {
      const mockSession = { id: "mock-session" };
      return callback(mockSession);
    });

    jest.spyOn(Shipment, "find").mockReturnValue({
      session: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
      then: (resolve) => resolve([]),
    });
    if (typeof Shipment.updateMany === "function") {
      jest.spyOn(Shipment, "updateMany").mockResolvedValue({ modifiedCount: 0 });
    }
    if (typeof Shipment.updateOne === "function") {
      jest.spyOn(Shipment, "updateOne").mockResolvedValue({ modifiedCount: 0 });
    }

    jest.spyOn(Payment, "find").mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
      then: (resolve) => resolve([]),
    });

    jest.spyOn(Payment, "findOne").mockReturnValue({
      session: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(null),
      then: (resolve) => resolve(null),
    });

    jest.spyOn(Customer, "findById").mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: customerId,
        firstName: "Test",
        lastName: "Customer",
        email: "customer@example.com",
      }),
      then: (resolve) => resolve({
        _id: customerId,
        firstName: "Test",
        lastName: "Customer",
        email: "customer@example.com",
      }),
    });

    jest.spyOn(AuditLog, "create").mockResolvedValue([]);
  });

  describe("Phase 1: Commercial Privacy Hardening", () => {
    test("P01: Customer projection strips all internal margins, commissions, settlements, and SKUs from items", () => {
      const rawOrder = buildBaseOrder();
      const projected = orderService.sanitizeCustomerOrderProjection(rawOrder, {
        vendorNamesMap: {
          [vendor1Id.toString()]: "AudioTech Labs",
          [vendor2Id.toString()]: "CottonCraft Apparels",
        },
      });

      expect(projected.items).toHaveLength(2);

      projected.items.forEach((item) => {
        expect(item.commissionSnapshot).toBeUndefined();
        expect(item.commissionRate).toBeUndefined();
        expect(item.commissionAmount).toBeUndefined();
        expect(item.commissionPercentage).toBeUndefined();
        expect(item.vendorNetEntitlement).toBeUndefined();
        expect(item.settlementId).toBeUndefined();
        expect(item.fundingSource).toBeUndefined();
        expect(item.internalNotes).toBeUndefined();
        expect(item.sku).toBeUndefined();

        // Safe customer-facing fields remain intact
        expect(item.productName).toBeDefined();
        expect(item.unitPrice).toBeDefined();
        expect(item.lineTotal).toBeDefined();
        expect(item.quantity).toBeDefined();
        expect(item.fulfillmentStatus).toBeDefined();
      });
    });

    test("P02: Customer projection strips root-level settlementId and cancellationClaim internal state", () => {
      const rawOrder = buildBaseOrder();
      const projected = orderService.sanitizeCustomerOrderProjection(rawOrder);

      expect(projected.settlementId).toBeUndefined();
      expect(projected.cancellationClaim).toBeUndefined();
      expect(projected.orderNumber).toBe("BB-10025");
      expect(projected.grandTotal).toBe(5000);
    });

    test("P03: Non-Regression: Vendor order projection retains authoritative commission metadata for that vendor", () => {
      const rawOrder = buildBaseOrder();
      const vendorProjected = orderService.projectVendorOrder(rawOrder, vendor1Id);

      expect(vendorProjected.items).toHaveLength(1);
      const vItem = vendorProjected.items[0];

      // Vendor projection strictly preserves vendor SKU, commission and payout
      expect(vItem.sku).toBe("WH-PREM-001");
      expect(vendorProjected.financialBreakdown.commissionTotal).toBe("450.00");
      expect(vendorProjected.financialBreakdown.estimatedReceivable).toBe("2550.00");
      expect(vendorProjected.financialBreakdown.subtotal).toBe("3000.00");
    });
  });

  describe("Phase 2: Segmented Vendor Dispatch Cards & Deterministic References", () => {
    test("D01: Generates deterministic synthetic dispatch references (${orderNumber}-V1, ${orderNumber}-V2) sorted by vendorId", () => {
      const rawOrder = buildBaseOrder();
      const projected1 = orderService.sanitizeCustomerOrderProjection(rawOrder);
      const projected2 = orderService.sanitizeCustomerOrderProjection(rawOrder);

      expect(projected1.vendorPackages).toHaveLength(2);
      expect(projected2.vendorPackages).toHaveLength(2);

      const expectedRef0 = `BB-10025-V1`;
      const expectedRef1 = `BB-10025-V2`;

      expect(projected1.vendorPackages[0].dispatchReference).toBe(expectedRef0);
      expect(projected1.vendorPackages[1].dispatchReference).toBe(expectedRef1);

      // Re-running projection gives identical stable references
      expect(projected2.vendorPackages[0].dispatchReference).toBe(projected1.vendorPackages[0].dispatchReference);
      expect(projected2.vendorPackages[1].dispatchReference).toBe(projected1.vendorPackages[1].dispatchReference);
    });

    test("D02: Single-vendor order projects exactly 1 dispatch package with ${orderNumber}-V1", () => {
      const singleVendorOrder = buildBaseOrder({
        items: [
          {
            _id: item1Id,
            vendorId: vendor1Id,
            productName: "Headphones Only",
            quantity: 1,
            unitPrice: 3000,
            lineTotal: 3000,
            fulfillmentStatus: "unfulfilled",
          },
        ],
        vendorFulfillments: [
          {
            vendorId: vendor1Id,
            acceptanceStatus: "accepted",
          },
        ],
      });

      const projected = orderService.sanitizeCustomerOrderProjection(singleVendorOrder);
      expect(projected.vendorPackages).toHaveLength(1);
      expect(projected.vendorPackages[0].dispatchReference).toBe("BB-10025-V1");
      expect(projected.vendorPackages[0].packageSubtotal).toBe(3000);
      expect(projected.vendorPackages[0].subtotal).toBe(3000);
    });

    test("D03: Projects authoritative vendorName and merchantName from vendor lookup map", () => {
      const rawOrder = buildBaseOrder();
      const projected = orderService.sanitizeCustomerOrderProjection(rawOrder, {
        vendorNamesMap: {
          [vendor1Id.toString()]: "AudioTech Labs",
          [vendor2Id.toString()]: "CottonCraft Apparels",
        },
      });

      const pkg1 = projected.vendorPackages.find((p) => p.vendorId === vendor1Id.toString());
      const pkg2 = projected.vendorPackages.find((p) => p.vendorId === vendor2Id.toString());

      expect(pkg1.vendorName).toBe("AudioTech Labs");
      expect(pkg1.merchantName).toBe("AudioTech Labs");
      expect(pkg2.vendorName).toBe("CottonCraft Apparels");
      expect(pkg2.merchantName).toBe("CottonCraft Apparels");
    });

    test("D04: Groups items and computes per-package subtotal independently", () => {
      const rawOrder = buildBaseOrder();
      const projected = orderService.sanitizeCustomerOrderProjection(rawOrder);

      const pkg1 = projected.vendorPackages.find((p) => p.vendorId === vendor1Id.toString());
      const pkg2 = projected.vendorPackages.find((p) => p.vendorId === vendor2Id.toString());

      expect(pkg1.items).toHaveLength(1);
      expect(pkg1.packageSubtotal).toBe(3000);

      expect(pkg2.items).toHaveLength(1);
      expect(pkg2.packageSubtotal).toBe(2000);

      expect(pkg1.packageSubtotal + pkg2.packageSubtotal).toBe(projected.grandTotal);
    });
  });

  describe("Phase 3: Customer Display Status Aggregation", () => {
    test("S01: Derives partially_shipped when one vendor package is shipped and another is unfulfilled", () => {
      const order = buildBaseOrder({
        items: [
          {
            _id: item1Id,
            vendorId: vendor1Id,
            quantity: 1,
            unitPrice: 3000,
            lineTotal: 3000,
            fulfillmentStatus: "shipped",
          },
          {
            _id: item2Id,
            vendorId: vendor2Id,
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            fulfillmentStatus: "unfulfilled",
          },
        ],
      });

      const projected = orderService.sanitizeCustomerOrderProjection(order);
      expect(projected.customerDisplayStatus).toBe("partially_shipped");
    });

    test("S02: Derives partially_delivered when one package is delivered and another is shipped", () => {
      const order = buildBaseOrder({
        items: [
          {
            _id: item1Id,
            vendorId: vendor1Id,
            quantity: 1,
            unitPrice: 3000,
            lineTotal: 3000,
            fulfillmentStatus: "delivered",
          },
          {
            _id: item2Id,
            vendorId: vendor2Id,
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            fulfillmentStatus: "shipped",
          },
        ],
      });

      const projected = orderService.sanitizeCustomerOrderProjection(order);
      expect(projected.customerDisplayStatus).toBe("partially_delivered");
    });

    test("S03: Derives partially_cancelled when one item is cancelled and another is active", () => {
      const order = buildBaseOrder({
        items: [
          {
            _id: item1Id,
            vendorId: vendor1Id,
            quantity: 1,
            unitPrice: 3000,
            lineTotal: 3000,
            fulfillmentStatus: "cancelled",
          },
          {
            _id: item2Id,
            vendorId: vendor2Id,
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            fulfillmentStatus: "unfulfilled",
          },
        ],
      });

      const projected = orderService.sanitizeCustomerOrderProjection(order);
      expect(projected.customerDisplayStatus).toBe("partially_cancelled");
    });

    test("S04: Derives under_triage when a vendor rejects an item or package", () => {
      const order = buildBaseOrder({
        vendorFulfillments: [
          {
            vendorId: vendor1Id,
            acceptanceStatus: "rejected",
          },
          {
            vendorId: vendor2Id,
            acceptanceStatus: "pending",
          },
        ],
      });

      const projected = orderService.sanitizeCustomerOrderProjection(order);
      expect(projected.customerDisplayStatus).toBe("under_triage");
    });
  });

  describe("Phase 4: Multi-Shipment Association & Projection", () => {
    test("M01: Preserves all vendor shipments in order.shipments without single-shipment truncation", () => {
      const rawOrder = buildBaseOrder();
      const mockShipments = [
        {
          _id: new mongoose.Types.ObjectId(),
          shipmentNumber: "SHP-10025-01",
          orderId: rawOrder._id,
          vendorId: vendor1Id,
          carrier: "Bluedart",
          trackingNumber: "BD99281726",
          status: "in_transit",
          items: [{ orderItemId: item1Id, quantity: 1, name: "Premium Wireless Headphones" }],
        },
        {
          _id: new mongoose.Types.ObjectId(),
          shipmentNumber: "SHP-10025-02",
          orderId: rawOrder._id,
          vendorId: vendor2Id,
          carrier: "Delhivery",
          trackingNumber: "DEL1092837",
          status: "manifested",
          items: [{ orderItemId: item2Id, quantity: 2, name: "Organic Cotton T-Shirt" }],
        },
      ];

      const projected = orderService.sanitizeCustomerOrderProjection(rawOrder, {
        shipments: mockShipments,
      });

      expect(projected.shipments).toHaveLength(2);
      expect(projected.shipments[0].shipmentNumber).toBe("SHP-10025-01");
      expect(projected.shipments[0].carrier).toBe("Bluedart");
      expect(projected.shipments[0].trackingNumber).toBe("BD99281726");

      expect(projected.shipments[1].shipmentNumber).toBe("SHP-10025-02");
      expect(projected.shipments[1].carrier).toBe("Delhivery");
      expect(projected.shipments[1].trackingNumber).toBe("DEL1092837");
    });
  });

  describe("Phase 5: Item-Level & Package-Level Cancellation", () => {

    test("C01: Blocks cancellation with 409 ORDER_ALREADY_DISPATCHED if targeted item is shipped", async () => {
      const order = buildBaseOrder({
        items: [
          {
            _id: item1Id,
            vendorId: vendor1Id,
            productName: "Headphones",
            fulfillmentStatus: "shipped", // already shipped!
            unitPrice: 3000,
            quantity: 1,
          },
          {
            _id: item2Id,
            vendorId: vendor2Id,
            productName: "T-Shirt",
            fulfillmentStatus: "unfulfilled",
            unitPrice: 1000,
            quantity: 2,
          },
        ],
      });

      jest.spyOn(Customer, "findOne").mockResolvedValue({
        _id: customerId,
        userId,
        isActive: true,
      });
      jest.spyOn(orderRepository, "findById").mockResolvedValue(order);
      jest.spyOn(shipmentRepository, "findByOrderId").mockResolvedValue([]);

      await expect(
        orderService.cancelOrder(order._id, {
          userId,
          itemIds: [item1Id.toString()],
          reason: "Found better price",
        })
      ).rejects.toThrow(/already been dispatched/i);
    });

    test("C02: Blocks cancellation with 409 ORDER_ALREADY_DISPATCHED if item is part of an active courier shipment", async () => {
      const order = buildBaseOrder();

      const activeShipment = {
        _id: new mongoose.Types.ObjectId(),
        orderId: order._id,
        status: "in_transit",
        items: [{ orderItemId: item1Id }],
      };

      jest.spyOn(Customer, "findOne").mockResolvedValue({
        _id: customerId,
        userId,
        isActive: true,
      });
      jest.spyOn(orderRepository, "findById").mockResolvedValue(order);
      jest.spyOn(shipmentRepository, "findByOrderId").mockResolvedValue([activeShipment]);

      await expect(
        orderService.cancelOrder(order._id, {
          userId,
          itemIds: [item1Id.toString()],
          reason: "Customer changed mind",
        })
      ).rejects.toThrow(/already been dispatched/i);
    });

    test("C03: Item-level cancellation isolates targeted items, sets status to partially_refunded, and keeps sibling items active", async () => {
      const order = buildBaseOrder();

      jest.spyOn(Customer, "findOne").mockResolvedValue({
        _id: customerId,
        userId,
        isActive: true,
      });
      jest.spyOn(orderRepository, "findById").mockResolvedValue(order);
      jest.spyOn(shipmentRepository, "findByOrderId").mockResolvedValue([]);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
      });
      const releaseSpy = jest.spyOn(inventoryService, "releaseStockInTransaction").mockResolvedValue({ success: true });

      jest.spyOn(paymentService, "getLatestPaymentForOrder").mockResolvedValue({
        status: "captured",
        amount: 5000,
      });
      paymentService.refundPaymentForOrder = jest.fn().mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: "completed",
        amount: 3000,
      });

      jest.spyOn(orderRepository, "updateById").mockImplementation(async (id, updates) => ({
        ...order,
        ...updates,
      }));

      const result = await orderService.cancelOrder(order._id, {
        userId,
        itemIds: [item1Id.toString()],
        reason: "Ordered by mistake",
      });

      // Verify item 1 was cancelled
      const cancelledItem = result.items.find((it) => it._id.toString() === item1Id.toString());
      expect(cancelledItem.fulfillmentStatus).toBe("cancelled");

      // Verify item 2 was NOT cancelled and remains unfulfilled
      const activeItem = result.items.find((it) => it._id.toString() === item2Id.toString());
      expect(activeItem.fulfillmentStatus).toBe("unfulfilled");

      // Verify order paymentStatus transitioned to partially_refunded
      expect(order.paymentStatus).toBe("partially_refunded");
      expect(order.status).toBe("partially_cancelled");

      // Verify stock was released via releaseStockInTransaction exactly once for targeted item
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledWith(
        expect.anything(),
        1,
        expect.objectContaining({
          referenceType: "order",
          referenceId: "BB-10025",
        }),
        expect.anything()
      );
    });

    test("C04: Full cancellation transitions entire order to cancelled and releases all reservations", async () => {
      const order = buildBaseOrder();

      jest.spyOn(Customer, "findOne").mockResolvedValue({
        _id: customerId,
        userId,
        isActive: true,
      });
      jest.spyOn(orderRepository, "findById").mockResolvedValue(order);
      jest.spyOn(shipmentRepository, "findByOrderId").mockResolvedValue([]);
      jest.spyOn(inventoryRepository, "findByVariantAndWarehouse").mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
      });
      const releaseSpy = jest.spyOn(inventoryService, "releaseStockInTransaction").mockResolvedValue({ success: true });

      jest.spyOn(paymentService, "getLatestPaymentForOrder").mockResolvedValue({
        status: "captured",
        amount: 5000,
      });
      paymentService.refundPaymentForOrder = jest.fn().mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: "completed",
        amount: 5000,
      });
      jest.spyOn(orderRepository, "updateById").mockImplementation(async (id, updates) => ({
        ...order,
        ...updates,
      }));
      jest.spyOn(orderRepository, "transitionStatusIfCurrent").mockImplementation(async (id, previousStatus, updates) => ({
        ...order,
        ...updates,
        status: updates.status || "cancelled",
      }));

      const result = await orderService.cancelOrder(order._id, {
        userId,
        reason: "Customer requested complete cancellation",
      });

      expect(result.status).toBe("cancelled");
      expect(result.customerDisplayStatus).toBe("cancelled");
      expect(result.paymentStatus).toBe("refunded");
      expect(result.items.every((it) => it.fulfillmentStatus === "cancelled")).toBe(true);

      // Verify inventory release was invoked for both items
      expect(releaseSpy).toHaveBeenCalledTimes(2);
    });
  });
});
