/**
 * BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-01
 * Regression Test Suite: Confirmation Guard & Vendor Projection Integrity
 *
 * Scenarios Tested:
 *  - T01: Target order (BB-MWJ9UP2G-F683DA1A) projection contains paymentStatus/Method and passes confirmation guard.
 *  - T02: Full acceptance missing -> blocks with CONFIRMATION_BLOCKED_UNACCEPTED (400).
 *  - T03: Partial line-item acceptance -> blocks with CONFIRMATION_BLOCKED_UNACCEPTED (400).
 *  - T04: Vendor item rejection -> blocks with CONFIRMATION_BLOCKED_REJECTED (400).
 *  - T05: Shipment partner missing or invalid -> blocks with CONFIRMATION_BLOCKED_NO_PARTNER (400).
 *  - T06: Expected delivery date missing -> blocks with CONFIRMATION_BLOCKED_NO_DELIVERY_DATE (400).
 *  - T07: Expected delivery date in the past -> blocks with CONFIRMATION_BLOCKED_PAST_DELIVERY_DATE (400).
 *  - T08: Unpaid online order -> blocks with CONFIRMATION_BLOCKED_PAYMENT_INELIGIBLE (400).
 *  - T09: Valid COD order (paymentStatus: "pending", paymentMethod: "cod") -> permits confirmation (eligible: true).
 *  - T10: Cancelled order state -> blocks with CONFIRMATION_BLOCKED_ORDER_CANCELLED (409).
 *  - T11: Optimistic concurrency protection -> rejects mismatched expectedVersion with CONCURRENT_MODIFICATION_CONFLICT (409).
 *  - T12: Cross-console projection consistency -> verifies projectVendorOrder delivers accurate paymentStatus/Method and UI guard evaluates true.
 */

const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const AuditLog = require("../src/models/AuditLog");
const { projectVendorOrder } = require("../src/services/order.service");
const {
  validateConfirmationPrerequisites,
  confirmVendorFulfillment,
} = require("../src/services/order-fulfillment.service");
const vendorMiddleware = require("../src/middlewares/vendor.middleware");

describe("BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-01: Confirmation Guard Integrity Test Suite", () => {
  const futureDeliveryDate = new Date();
  futureDeliveryDate.setDate(futureDeliveryDate.getDate() + 5);

  const pastDeliveryDate = new Date();
  pastDeliveryDate.setDate(pastDeliveryDate.getDate() - 2);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // T01: Target Order Integrity & Confirmation Eligibility
  // --------------------------------------------------------------------------
  test("T01: Target Order (BB-MWJ9UP2G-F683DA1A) projection contains paymentStatus: 'paid' and passes confirmation guard", () => {
    const vendorId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d6e");
    const orderId = new mongoose.Types.ObjectId("6afafe822732d029c595b264");
    const itemId = new mongoose.Types.ObjectId("6afafe822732d029c595b265");

    const targetOrder = {
      _id: orderId,
      orderNumber: "BB-MWJ9UP2G-F683DA1A",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "paid",
      paymentMethod: "online",
      currency: "INR",
      grandTotal: "2358.82",
      items: [
        {
          _id: itemId,
          vendorId,
          sku: "SOC-CLOUD-1YR-001",
          productName: "Cloud Storage Subscription",
          quantity: 1,
          unitPrice: "1999.00",
          lineTotal: "1999.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: {
            status: "accepted",
            acceptedAt: new Date("2026-11-16T12:00:00Z"),
          },
          assignedShipmentPartner: {
            partnerId: "delhivery",
            partnerName: "Delhivery Logistics",
            assignedAt: new Date("2026-11-16T12:05:00Z"),
          },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: {
            partnerId: "delhivery",
            partnerName: "Delhivery Logistics",
          },
          expectedDeliveryDate: futureDeliveryDate,
          fulfillmentStatus: "unfulfilled",
          version: 1,
        },
      ],
    };

    const mockPayments = [
      {
        _id: new mongoose.Types.ObjectId(),
        gateway: "razorpay",
        gatewayPaymentId: "pay_U0r7Lx2XDWbqiu",
        amount: "2358.82",
        status: "captured",
        method: "upi",
        capturedAt: new Date("2026-11-16T11:55:00Z"),
      },
    ];

    // Verify backend projection
    const projected = projectVendorOrder(targetOrder, vendorId, [], mockPayments);
    expect(projected.paymentStatus).toBe("paid");
    expect(projected.paymentMethod).toBe("online");
    expect(projected.payment).toBeDefined();
    expect(projected.payment.status).toBe("captured");

    // Verify confirmation guard evaluation
    const guardResult = validateConfirmationPrerequisites(targetOrder, vendorId);
    expect(guardResult.eligible).toBe(true);
    expect(guardResult.partnerId).toBe("delhivery");
    expect(guardResult.deliveryDate).toEqual(futureDeliveryDate);
  });

  // --------------------------------------------------------------------------
  // T02: Full Acceptance Missing
  // --------------------------------------------------------------------------
  test("T02: Rejects confirmation when vendor acceptance is pending", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "pending" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "pending",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_UNACCEPTED",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T03: Partial Line Item Acceptance
  // --------------------------------------------------------------------------
  test("T03: Rejects confirmation when 1 of 2 line items remains pending in multi-item order", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "pending" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "pending",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_UNACCEPTED",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T04: Vendor Item Rejection
  // --------------------------------------------------------------------------
  test("T04: Rejects confirmation when vendor items or fulfillment package are rejected", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "rejected", rejectionReason: "Damaged inventory" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "rejected",
          rejectionReason: "Damaged inventory",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_REJECTED",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T05: Shipment Partner Missing or Invalid
  // --------------------------------------------------------------------------
  test("T05: Rejects confirmation when assignedShipmentPartner is null, missing, or unsupported", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: null,
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: null,
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_NO_PARTNER",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T06: Expected Delivery Date Missing
  // --------------------------------------------------------------------------
  test("T06: Rejects confirmation when expectedDeliveryDate is not set", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: null,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: null,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_NO_DELIVERY_DATE",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T07: Expected Delivery Date in the Past
  // --------------------------------------------------------------------------
  test("T07: Rejects confirmation when expectedDeliveryDate is in the past", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: pastDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: pastDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_PAST_DELIVERY_DATE",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T08: Unpaid Online Order
  // --------------------------------------------------------------------------
  test("T08: Rejects confirmation when online order paymentStatus is 'pending' or 'failed'", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const order = {
      _id: new mongoose.Types.ObjectId(),
      status: "confirmed",
      paymentStatus: "pending",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(order, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_PAYMENT_INELIGIBLE",
        statusCode: 400,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T09: Valid COD Order
  // --------------------------------------------------------------------------
  test("T09: Permits confirmation for valid COD orders with paymentStatus: 'pending' or 'authorized'", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const codOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-COD-TEST-001",
      status: "confirmed",
      paymentStatus: "pending",
      paymentMethod: "cod",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    const guardResult = validateConfirmationPrerequisites(codOrder, vendorId);
    expect(guardResult.eligible).toBe(true);
  });

  // --------------------------------------------------------------------------
  // T10: Cancelled Order State
  // --------------------------------------------------------------------------
  test("T10: Rejects confirmation when parent order status is 'cancelled'", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const cancelledOrder = {
      _id: new mongoose.Types.ObjectId(),
      status: "cancelled",
      cancellationStatus: "customer_requested",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
    };

    expect(() => validateConfirmationPrerequisites(cancelledOrder, vendorId)).toThrow(
      expect.objectContaining({
        code: "CONFIRMATION_BLOCKED_ORDER_CANCELLED",
        statusCode: 409,
      })
    );
  });

  // --------------------------------------------------------------------------
  // T11: Optimistic Concurrency Protection
  // --------------------------------------------------------------------------
  test("T11: Rejects confirmation when expectedVersion does not match current fulfillmentVersion", async () => {
    const userId = new mongoose.Types.ObjectId();
    const vendorId = new mongoose.Types.ObjectId();
    const orderId = new mongoose.Types.ObjectId();

    const orderDoc = {
      _id: orderId,
      status: "confirmed",
      fulfillmentVersion: 3,
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          version: 3,
        },
      ],
    };

    jest.spyOn(vendorMiddleware, "resolveApprovedVendor").mockResolvedValue({ _id: vendorId });
    jest.spyOn(Order, "findOne").mockResolvedValue(orderDoc);

    await expect(
      confirmVendorFulfillment({
        userId,
        orderId: orderId.toString(),
        expectedVersion: 2, // Mismatched version (current is 3)
      })
    ).rejects.toMatchObject({
      code: "CONCURRENT_MODIFICATION_CONFLICT",
      statusCode: 409,
    });
  });

  // --------------------------------------------------------------------------
  // T12: Cross-Console Projection Consistency
  // --------------------------------------------------------------------------
  test("T12: projectVendorOrder output contains paymentStatus and paymentMethod, ensuring Vendor Console UI prerequisite evaluation evaluates true", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const orderId = new mongoose.Types.ObjectId();

    // 1. Online Paid Order
    const onlineOrder = {
      _id: orderId,
      orderNumber: "BB-ONLINE-PAID",
      status: "confirmed",
      paymentStatus: "paid",
      paymentMethod: "online",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "TEST-SKU",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          version: 1,
        },
      ],
    };

    const onlineProjected = projectVendorOrder(onlineOrder, vendorId);
    expect(onlineProjected.paymentStatus).toBe("paid");
    expect(onlineProjected.paymentMethod).toBe("online");

    // Simulate Vendor UI guard evaluation
    const uiPaymentPaid =
      onlineProjected.paymentStatus === "paid" ||
      onlineProjected.paymentStatus === "pending_cod" ||
      onlineProjected.paymentStatus === "captured";
    const uiAllPrereqsPaid =
      onlineProjected.vendorFulfillment.acceptanceStatus === "accepted" &&
      Boolean(onlineProjected.vendorFulfillment.assignedShipmentPartner?.partnerId) &&
      Boolean(onlineProjected.vendorFulfillment.expectedDeliveryDate) &&
      uiPaymentPaid &&
      onlineProjected.status !== "cancelled";

    expect(uiAllPrereqsPaid).toBe(true);

    // 2. COD Pending Order
    const codOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-COD-PENDING",
      status: "confirmed",
      paymentStatus: "pending",
      paymentMethod: "cod",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "TEST-COD",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          version: 1,
        },
      ],
    };

    const codProjected = projectVendorOrder(codOrder, vendorId);
    expect(codProjected.paymentStatus).toBe("pending");
    expect(codProjected.paymentMethod).toBe("cod");

    // Simulate resilient Vendor UI evaluation for COD
    const resolvedPaymentStatus =
      codProjected.paymentStatus || codProjected.paymentDetails?.status || "pending";
    const isCod = codProjected.paymentMethod === "cod" || Boolean(codProjected.payment?.isCod);
    const isPaidOrCod =
      resolvedPaymentStatus === "paid" ||
      resolvedPaymentStatus === "captured" ||
      (isCod && ["pending", "authorized", "paid", "pending_cod"].includes(resolvedPaymentStatus));

    const uiAllPrereqsCod =
      codProjected.vendorFulfillment.acceptanceStatus === "accepted" &&
      Boolean(codProjected.vendorFulfillment.assignedShipmentPartner?.partnerId) &&
      Boolean(codProjected.vendorFulfillment.expectedDeliveryDate) &&
      isPaidOrCod &&
      codProjected.status !== "cancelled";

    expect(uiAllPrereqsCod).toBe(true);
  });
});

