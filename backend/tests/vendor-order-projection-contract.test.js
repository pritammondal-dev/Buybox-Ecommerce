/**
 * BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-03
 * Comprehensive Vendor Order Projection Contract Test Suite (C01–C07)
 *
 * Verifies that projectVendorOrder adheres strictly to the formal schema contract
 * across all payment methods, statuses, and multi-item configurations, and proves
 * that missing or undefined required properties cause immediate, observable test failure.
 */

const mongoose = require("mongoose");
const { projectVendorOrder } = require("../src/services/order.service");
const {
  validateVendorOrderProjectionContract,
  ContractViolationError,
  VENDOR_ORDER_REQUIRED_ROOT_FIELDS,
  VENDOR_ORDER_REQUIRED_ITEM_FIELDS,
  VENDOR_ORDER_REQUIRED_FULFILLMENT_FIELDS,
  VENDOR_ORDER_REQUIRED_PAYMENT_FIELDS,
  VENDOR_ORDER_REQUIRED_FINANCIAL_FIELDS,
} = require("../src/constants/fulfillment-contract.constants");

describe("BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-03: Vendor Order Projection Contract (C01–C07)", () => {
  const vendorId = new mongoose.Types.ObjectId("6ad9afc64e9af87a84de7d6e");
  const orderId = new mongoose.Types.ObjectId("6afafe822732d029c595b264");
  const futureDeliveryDate = new Date(Date.now() + 86400000 * 5);

  // --------------------------------------------------------------------------
  // C01: Online Prepaid (Razorpay / Captured)
  // --------------------------------------------------------------------------
  test("C01: Online Prepaid Order conforms 100% to contract schema", () => {
    const onlineOrder = {
      _id: orderId,
      orderNumber: "BB-ONLINE-PAID-01",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "paid",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-PREPAID-01",
          productName: "Organic Artisan Pot",
          quantity: 2,
          unitPrice: "500.00",
          lineTotal: "1000.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery", partnerName: "Delhivery Express" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
          fulfillmentStatus: "unfulfilled",
          version: 1,
        },
      ],
      createdAt: new Date("2026-11-16T10:00:00Z"),
      updatedAt: new Date("2026-11-16T10:05:00Z"),
    };

    const mockPayments = [
      {
        _id: new mongoose.Types.ObjectId(),
        gateway: "razorpay",
        gatewayPaymentId: "pay_RazorpayCaptured99",
        amount: "1000.00",
        status: "captured",
        method: "upi",
        capturedAt: new Date("2026-11-16T10:02:00Z"),
      },
    ];

    const projected = projectVendorOrder(onlineOrder, vendorId, [], mockPayments);

    // Assert contract compliance
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    // Verify critical payment properties
    expect(projected.paymentStatus).toBe("paid");
    expect(projected.paymentMethod).toBe("upi");
    expect(projected.payment.status).toBe("captured");
    expect(projected.payment.isCod).toBe(false);
    expect(projected.payment.transactionReference).toBe("pay_***ed99");

    // Verify all mandatory root fields are defined and not undefined
    for (const field of VENDOR_ORDER_REQUIRED_ROOT_FIELDS) {
      expect(projected[field]).not.toBeUndefined();
    }
  });

  // --------------------------------------------------------------------------
  // C02: Online Unpaid / Pending / Failed
  // --------------------------------------------------------------------------
  test("C02: Online Pending & Failed Orders conform to contract schema without missing fields", () => {
    const pendingOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-ONLINE-PENDING-02",
      status: "pending",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "pending",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          productId: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-PENDING-02",
          productName: "Pending Item",
          quantity: 1,
          unitPrice: "250.00",
          lineTotal: "250.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "pending" },
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
        },
      ],
    };

    const projected = projectVendorOrder(pendingOrder, vendorId);
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);
    expect(projected.paymentStatus).toBe("pending");
    expect(projected.paymentMethod).toBe("online");
  });

  // --------------------------------------------------------------------------
  // C03: Cash on Delivery (COD) Pending
  // --------------------------------------------------------------------------
  test("C03: Cash on Delivery (COD) Pending Order projects compliant payment metadata", () => {
    const codOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-COD-PENDING-03",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "pending",
      paymentMethod: "cod",
      grandTotal: "1500.00",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-COD-03",
          productName: "Handmade Bamboo Basket",
          quantity: 1,
          unitPrice: "1500.00",
          lineTotal: "1500.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
        },
      ],
    };

    const projected = projectVendorOrder(codOrder, vendorId);
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);

    expect(projected.paymentStatus).toBe("pending");
    expect(projected.paymentMethod).toBe("cod");
    expect(projected.payment.isCod).toBe(true);
    expect(projected.payment.codAmount).toBe("1500.00");
    expect(projected.payment.transactionReference).toBe("COD-COLLECT-ON-DELIVERY");
  });

  // --------------------------------------------------------------------------
  // C04: Cash on Delivery (COD) Authorized / Paid
  // --------------------------------------------------------------------------
  test("C04: COD Authorized/Paid Order conforms to contract with proper amountPaid", () => {
    const codPaidOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-COD-PAID-04",
      status: "delivered",
      fulfillmentStatus: "fulfilled",
      paymentStatus: "paid",
      paymentMethod: "cod",
      grandTotal: "850.00",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-COD-04",
          productName: "Terracotta Vase",
          quantity: 1,
          unitPrice: "850.00",
          lineTotal: "850.00",
          fulfillmentStatus: "fulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: true,
        },
      ],
    };

    const mockPayments = [
      {
        _id: new mongoose.Types.ObjectId(),
        method: "cod",
        gateway: "manual",
        status: "paid",
        amount: "850.00",
        capturedAt: new Date("2026-11-16T12:00:00Z"),
      },
    ];

    const projected = projectVendorOrder(codPaidOrder, vendorId, [], mockPayments);
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);
    expect(projected.paymentStatus).toBe("paid");
    expect(projected.paymentMethod).toBe("cod");
    expect(projected.payment.isCod).toBe(true);
    expect(projected.payment.amountPaid).toBe("850.00");
  });

  // --------------------------------------------------------------------------
  // C05: Multi-Item Package with Multi-Warehouse Allocation
  // --------------------------------------------------------------------------
  test("C05: Multi-Item Package with separate warehouses conforms to contract", () => {
    const warehouse1 = new mongoose.Types.ObjectId();
    const warehouse2 = new mongoose.Types.ObjectId();

    const multiItemOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-MULTI-WAREHOUSE-05",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "paid",
      paymentMethod: "online",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          warehouseId: warehouse1,
          vendorId,
          sku: "SKU-WH-01",
          productName: "Warehouse 1 Item",
          quantity: 2,
          unitPrice: "300.00",
          lineTotal: "600.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
        },
        {
          _id: new mongoose.Types.ObjectId(),
          productId: new mongoose.Types.ObjectId(),
          productVariantId: new mongoose.Types.ObjectId(),
          warehouseId: warehouse2,
          vendorId,
          sku: "SKU-WH-02",
          productName: "Warehouse 2 Item",
          quantity: 1,
          unitPrice: "400.00",
          lineTotal: "400.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "accepted",
          assignedShipmentPartner: { partnerId: "delhivery" },
          expectedDeliveryDate: futureDeliveryDate,
          isFulfillmentConfirmed: false,
          fulfillmentStatus: "unfulfilled",
          version: 1,
        },
      ],
    };

    const projected = projectVendorOrder(multiItemOrder, vendorId);
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);
    expect(projected.items.length).toBe(2);
    expect(projected.itemCount).toBe(3); // 2 + 1
    expect(projected.subtotal).toBe("1000.00"); // 600 + 400
  });

  // --------------------------------------------------------------------------
  // C06: Cancelled and Rejected Order States
  // --------------------------------------------------------------------------
  test("C06: Cancelled & Rejected Orders maintain 100% contract compliance", () => {
    const cancelledOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-CANCELLED-06",
      status: "cancelled",
      fulfillmentStatus: "cancelled",
      paymentStatus: "refunded",
      paymentMethod: "online",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-CANCELLED",
          productName: "Cancelled Item",
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
          fulfillmentStatus: "cancelled",
          vendorAcceptance: { status: "rejected", rejectionReason: "Customer cancelled prior to dispatch" },
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
        },
      ],
      vendorFulfillments: [
        {
          vendorId,
          acceptanceStatus: "rejected",
          rejectionReason: "Customer cancelled prior to dispatch",
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
          fulfillmentStatus: "cancelled",
          version: 1,
        },
      ],
    };

    const projected = projectVendorOrder(cancelledOrder, vendorId);
    const validation = validateVendorOrderProjectionContract(projected, { throwOnViolation: true });
    expect(validation.valid).toBe(true);
    expect(projected.status).toBe("cancelled");
    expect(projected.paymentStatus).toBe("refunded");
    expect(projected.vendorFulfillment.acceptanceStatus).toBe("rejected");
  });

  // --------------------------------------------------------------------------
  // C07: Negative Contract Assertions (Anti-Regression Trap)
  // --------------------------------------------------------------------------
  test("C07: Deliberate omission of required fields triggers ContractViolationError", () => {
    const validBase = {
      _id: new mongoose.Types.ObjectId(),
      secureId: "ord_12345",
      orderNumber: "BB-TRAP-07",
      status: "confirmed",
      fulfillmentStatus: "unfulfilled",
      paymentStatus: "paid",
      paymentMethod: "online",
      currency: "INR",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId,
          sku: "SKU-TRAP",
          quantity: 1,
          unitPrice: "100.00",
          lineTotal: "100.00",
          fulfillmentStatus: "unfulfilled",
          vendorAcceptance: { status: "accepted" },
          assignedShipmentPartner: null,
          expectedDeliveryDate: null,
          isFulfillmentConfirmed: false,
        },
      ],
      itemCount: 1,
      subtotal: "100.00",
      shippingAddress: { fullName: "Test Customer" },
      shipments: [],
      vendorFulfillment: {
        vendorId,
        acceptanceStatus: "accepted",
        assignedShipmentPartner: null,
        expectedDeliveryDate: null,
        isFulfillmentConfirmed: false,
        fulfillmentStatus: "unfulfilled",
        version: 1,
      },
      fulfillmentVersion: 1,
      payment: {
        method: "online",
        gateway: "razorpay",
        status: "captured",
        isCod: false,
        codAmount: "0.00",
        amountPaid: "100.00",
        transactionReference: "pay_***test",
      },
      paymentDetails: {
        method: "online",
        gateway: "razorpay",
        status: "captured",
        isCod: false,
        codAmount: "0.00",
        amountPaid: "100.00",
        transactionReference: "pay_***test",
      },
      financialBreakdown: {
        subtotal: "100.00",
        discountTotal: "0.00",
        taxTotal: "0.00",
        commissionTotal: "10.00",
        estimatedReceivable: "90.00",
        isAuthoritative: true,
      },
      placedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // 1. Omit paymentStatus (The exact ff8a1b0 defect)
    const omittedPaymentStatus = { ...validBase };
    delete omittedPaymentStatus.paymentStatus;
    expect(() =>
      validateVendorOrderProjectionContract(omittedPaymentStatus, { throwOnViolation: true })
    ).toThrow(ContractViolationError);

    // 2. Omit paymentMethod
    const omittedPaymentMethod = { ...validBase };
    delete omittedPaymentMethod.paymentMethod;
    expect(() =>
      validateVendorOrderProjectionContract(omittedPaymentMethod, { throwOnViolation: true })
    ).toThrow(ContractViolationError);

    // 3. Omit items array
    const omittedItems = { ...validBase };
    delete omittedItems.items;
    expect(() =>
      validateVendorOrderProjectionContract(omittedItems, { throwOnViolation: true })
    ).toThrow(ContractViolationError);

    // 4. Omit vendorFulfillment
    const omittedVf = { ...validBase };
    delete omittedVf.vendorFulfillment;
    expect(() =>
      validateVendorOrderProjectionContract(omittedVf, { throwOnViolation: true })
    ).toThrow(ContractViolationError);

    // 5. Omit financialBreakdown
    const omittedFinance = { ...validBase };
    delete omittedFinance.financialBreakdown;
    expect(() =>
      validateVendorOrderProjectionContract(omittedFinance, { throwOnViolation: true })
    ).toThrow(ContractViolationError);
  });
});

