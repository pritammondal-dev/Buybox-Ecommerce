/**
 * BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-03
 * Vendor Fulfillment API-to-Frontend Contract Integration Test Suite
 *
 * Verifies that all 5 vendor order fulfillment endpoints produce response payloads
 * conforming 100% to the formal schema contract, ensuring frontend view models
 * receive all required fields across the complete operational lifecycle.
 *
 * Endpoints Covered:
 *  1. GET /vendors/me/orders (getVendorOrders)
 *  2. GET /vendors/me/orders/:id (getVendorOrderById)
 *  3. POST /vendors/me/orders/:id/accept (acceptVendorOrderItems)
 *  4. PATCH /vendors/me/orders/:id/fulfillment-details (updateVendorFulfillmentDetails)
 *  5. POST /vendors/me/orders/:id/confirm-fulfillment (confirmVendorFulfillment)
 */

const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const Shipment = require("../src/models/Shipment");
const AuditLog = require("../src/models/AuditLog");
const Payment = require("../src/models/Payment");
const Vendor = require("../src/models/Vendor");
const orderRepository = require("../src/repositories/order.repository");
const orderService = require("../src/services/order.service");
const orderFulfillmentService = require("../src/services/order-fulfillment.service");
const vendorMiddleware = require("../src/middlewares/vendor.middleware");
const { validateVendorOrderProjectionContract } = require("../src/constants/fulfillment-contract.constants");

describe("BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-03: API-to-Frontend Contract Integration (Endpoints 1–5)", () => {
  const userId = new mongoose.Types.ObjectId();
  const vendorId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d6e");
  const orderId = new mongoose.Types.ObjectId("6afafe822732d029c595b264");
  const itemId = new mongoose.Types.ObjectId("6afafe822732d029c595b265");
  const futureDeliveryDate = new Date(Date.now() + 86400000 * 4);

  let baseOrderDoc;

  beforeEach(() => {
    baseOrderDoc = new Order({
      _id: orderId,
      orderNumber: "BB-INTEGRATION-TEST-01",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      fulfillmentVersion: 1,
      paymentStatus: "paid",
      paymentMethod: "online",
      currency: "INR",
      grandTotal: "2000.00",
      items: [
        {
          _id: itemId,
          vendorId,
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          sku: "SKU-INT-01",
          productName: "Integration Test Product",
          quantity: 2,
          unitPrice: "1000.00",
          lineTotal: "2000.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "pending" },
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "pending",
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
          fulfillmentStatus: "unfulfilled",
          version: 1,
        },
      ],
      shippingAddress: {
        fullName: "Pritam Ghosh",
        phone: "+919876543210",
        addressLine1: "123 Tech Park",
        city: "Bengaluru",
        state: "Karnataka",
        postalCode: "560001",
        country: "IN",
      },
      createdAt: new Date("2026-11-16T10:00:00Z"),
      updatedAt: new Date("2026-11-16T10:00:00Z"),
    });

    jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorId });
    jest.spyOn(Vendor, "findOne").mockResolvedValue({ _id: vendorId, isActive: true });
    jest.spyOn(Shipment, "find").mockImplementation(() => ({
      lean: jest.fn().mockResolvedValue([]),
    }));
    jest.spyOn(Payment, "find").mockImplementation(() => ({
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: new mongoose.Types.ObjectId(),
            method: "upi",
            gateway: "razorpay",
            status: "captured",
            amount: "2000.00",
            capturedAt: new Date("2026-11-16T10:01:00Z"),
            gatewayPaymentId: "pay_IntTest999",
          },
        ]),
      }),
    }));
    jest.spyOn(AuditLog, "create").mockResolvedValue({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // Endpoint 1: GET /vendors/me/orders (getVendorOrders)
  // --------------------------------------------------------------------------
  test("1. GET /vendors/me/orders returns items array conforming to contract", async () => {
    jest.spyOn(orderRepository, "findByVendor").mockResolvedValue({
      items: [baseOrderDoc],
      total: 1,
    });

    const response = await orderService.getVendorOrders({
      userId,
      query: { page: 1, limit: 10 },
    });

    expect(response.items).toBeDefined();
    expect(response.items.length).toBe(1);

    const projectedItem = response.items[0];
    const validation = validateVendorOrderProjectionContract(projectedItem, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    // Verify key fields required by vendor orders table
    expect(projectedItem.orderNumber).toBe("BB-INTEGRATION-TEST-01");
    expect(projectedItem.paymentStatus).toBe("paid");
    expect(projectedItem.paymentMethod).toBe("online");
    expect(projectedItem.items[0].sku).toBe("SKU-INT-01");
  });

  // --------------------------------------------------------------------------
  // Endpoint 2: GET /vendors/me/orders/:id (getVendorOrderById)
  // --------------------------------------------------------------------------
  test("2. GET /vendors/me/orders/:id returns single order conforming to contract", async () => {
    jest.spyOn(orderRepository, "findByIdAndVendor").mockResolvedValue(baseOrderDoc);

    const projected = await orderService.getVendorOrderById({
      orderId: orderId.toString(),
      userId,
    });

    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    expect(projected.paymentStatus).toBe("paid");
    expect(projected.paymentMethod).toBe("upi");
    expect(projected.payment.status).toBe("captured");
    expect(projected.vendorFulfillment.acceptanceStatus).toBe("pending");
  });

  // --------------------------------------------------------------------------
  // Endpoint 3: POST /vendors/me/orders/:id/accept (acceptVendorOrderItems)
  // --------------------------------------------------------------------------
  test("3. POST /vendors/me/orders/:id/accept updates acceptance and returns contract-compliant order", async () => {
    jest.spyOn(Order, "findOne").mockResolvedValue(baseOrderDoc);
    jest.spyOn(baseOrderDoc, "save").mockResolvedValue(baseOrderDoc);

    const updated = await orderFulfillmentService.acceptVendorOrderItems({
      userId,
      orderId: orderId.toString(),
      notes: "Accepted batch for fulfillment",
    });

    const validation = validateVendorOrderProjectionContract(updated, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    expect(updated.vendorFulfillment.acceptanceStatus).toBe("accepted");
    expect(updated.items[0].vendorAcceptance.status).toBe("accepted");
    expect(updated.fulfillmentVersion).toBe(2);
  });

  // --------------------------------------------------------------------------
  // Endpoint 4: PATCH /vendors/me/orders/:id/fulfillment-details (updateVendorFulfillmentDetails)
  // --------------------------------------------------------------------------
  test("4. PATCH /vendors/me/orders/:id/fulfillment-details assigns logistics and returns contract-compliant order", async () => {
    // Start with accepted order
    baseOrderDoc.items[0].vendorAcceptance.status = "accepted";
    baseOrderDoc.vendorFulfillments[0].acceptanceStatus = "accepted";
    baseOrderDoc.fulfillmentVersion = 2;

    jest.spyOn(Order, "findOne").mockResolvedValue(baseOrderDoc);
    jest.spyOn(baseOrderDoc, "save").mockResolvedValue(baseOrderDoc);

    const updated = await orderFulfillmentService.updateVendorFulfillmentDetails({
      userId,
      orderId: orderId.toString(),
      partnerId: "delhivery",
      partnerName: "Delhivery Surface",
      expectedDeliveryDate: futureDeliveryDate.toISOString(),
      expectedVersion: 2,
    });

    const validation = validateVendorOrderProjectionContract(updated, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    expect(updated.vendorFulfillment.assignedShipmentPartner.partnerId).toBe("delhivery");
    expect(new Date(updated.vendorFulfillment.expectedDeliveryDate).getTime()).toBe(futureDeliveryDate.getTime());
    expect(updated.fulfillmentVersion).toBe(2);
  });

  // --------------------------------------------------------------------------
  // Endpoint 5: POST /vendors/me/orders/:id/confirm-fulfillment (confirmVendorFulfillment)
  // --------------------------------------------------------------------------
  test("5. POST /vendors/me/orders/:id/confirm-fulfillment confirms fulfillment and returns contract-compliant order", async () => {
    // Satisfy all prerequisites
    baseOrderDoc.items[0].vendorAcceptance.status = "accepted";
    baseOrderDoc.items[0].assignedShipmentPartner = { partnerId: "delhivery", partnerName: "Delhivery Surface" };
    baseOrderDoc.items[0].expectedDeliveryDate = futureDeliveryDate;

    baseOrderDoc.vendorFulfillments[0].acceptanceStatus = "accepted";
    baseOrderDoc.vendorFulfillments[0].assignedShipmentPartner = { partnerId: "delhivery", partnerName: "Delhivery Surface" };
    baseOrderDoc.vendorFulfillments[0].expectedDeliveryDate = futureDeliveryDate;
    baseOrderDoc.fulfillmentVersion = 3;

    jest.spyOn(Order, "findOne").mockResolvedValue(baseOrderDoc);
    jest.spyOn(baseOrderDoc, "save").mockResolvedValue(baseOrderDoc);

    const updated = await orderFulfillmentService.confirmVendorFulfillment({
      userId,
      orderId: orderId.toString(),
      expectedVersion: 3,
      notes: "Packed and ready for pickup",
    });

    const validation = validateVendorOrderProjectionContract(updated, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    expect(updated.vendorFulfillment.isFulfillmentConfirmed).toBe(true);
    expect(updated.items[0].isFulfillmentConfirmed).toBe(true);
    expect(updated.items[0].fulfillmentStatus).toBe("processing");
    expect(updated.paymentStatus).toBe("paid");
  });
});
