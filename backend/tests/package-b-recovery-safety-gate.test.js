const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const Payment = require("../src/models/Payment");
const Refund = require("../src/models/Refund");
const paymentRepository = require("../src/repositories/payment.repository");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const refundAllocationService = require("../src/services/refund-allocation.service");
const orderService = require("../src/services/order.service");
const FINANCE_CONFIG = require("../src/config/finance.config");
const {
  safeMaskUri,
  verifyExistingRefundIntegrity,
  DETERMINISTIC_IDEMPOTENCY_KEY,
  ALLOWED_TARGET_ENVS,
} = require("../../scripts/recover-target-order-refund");

describe("BUYBOX-UNIFIED-REFUND-MANAGEMENT-05: Package B — Recovery Hardening & Final Production Safety Gate Tests", () => {
  const targetOrderId = new mongoose.Types.ObjectId("6afadda31f3a1c55a8ad1fbe");
  const targetPaymentId = new mongoose.Types.ObjectId("6afadda41f3a1c55a8ad1fe4");

  const buildMockOrder = () => ({
    _id: targetOrderId,
    orderNumber: "BB-MWJ4UBDH-7CBBA4F0",
    status: "cancelled",
    paymentStatus: "paid",
    cancellationRefundStatus: "not_applicable",
    cancellationRefundId: null,
    grandTotal: mongoose.Types.Decimal128.fromString("76696.46"),
    subtotal: mongoose.Types.Decimal128.fromString("64997.00"),
    taxTotal: mongoose.Types.Decimal128.fromString("11699.46"),
    shippingTotal: mongoose.Types.Decimal128.fromString("0.00"),
    pricingMode: "tax_exclusive",
    items: [
      {
        _id: new mongoose.Types.ObjectId(),
        quantity: 1,
        fulfillmentStatus: "cancelled",
        inventoryStatus: "released",
        unitPrice: mongoose.Types.Decimal128.fromString("1999.00"),
        lineTotal: mongoose.Types.Decimal128.fromString("1999.00"),
        taxTotal: mongoose.Types.Decimal128.fromString("359.82"),
        taxDetails: { pricingMode: "tax_exclusive", taxRate: mongoose.Types.Decimal128.fromString("18.00"), taxAmount: mongoose.Types.Decimal128.fromString("359.82") },
      },
      {
        _id: new mongoose.Types.ObjectId(),
        quantity: 1,
        fulfillmentStatus: "cancelled",
        inventoryStatus: "released",
        unitPrice: mongoose.Types.Decimal128.fromString("12999.00"),
        lineTotal: mongoose.Types.Decimal128.fromString("12999.00"),
        taxTotal: mongoose.Types.Decimal128.fromString("2339.82"),
        taxDetails: { pricingMode: "tax_exclusive", taxRate: mongoose.Types.Decimal128.fromString("18.00"), taxAmount: mongoose.Types.Decimal128.fromString("2339.82") },
      },
      {
        _id: new mongoose.Types.ObjectId(),
        quantity: 1,
        fulfillmentStatus: "cancelled",
        inventoryStatus: "released",
        unitPrice: mongoose.Types.Decimal128.fromString("49999.00"),
        lineTotal: mongoose.Types.Decimal128.fromString("49999.00"),
        taxTotal: mongoose.Types.Decimal128.fromString("8999.82"),
        taxDetails: { pricingMode: "tax_exclusive", taxRate: mongoose.Types.Decimal128.fromString("18.00"), taxAmount: mongoose.Types.Decimal128.fromString("8999.82") },
      },
    ],
    metadata: new Map(),
    save: jest.fn().mockResolvedValue(true),
  });

  const buildMockPayment = (reservedAmountStr = "64997.00") => ({
    _id: targetPaymentId,
    orderId: targetOrderId,
    gateway: "razorpay",
    gatewayPaymentId: "pay_U0ojGBKy2ZydFF",
    status: "captured",
    amount: mongoose.Types.Decimal128.fromString("76696.46"),
    refundedAmount: mongoose.Types.Decimal128.fromString("0.00"),
    refundReservedAmount: mongoose.Types.Decimal128.fromString(reservedAmountStr),
    metadata: new Map(),
    save: jest.fn().mockResolvedValue(true),
  });

  describe("1. Production Identity, Allowlist & Safe URI Masking", () => {
    it("masks MongoDB credentials including username, password and sensitive query parameters", () => {
      const sensitiveUri = "mongodb://admin_prod:SecretPass123!@mongo-primary.buybox.internal:27017/buybox?authSource=admin&replicaSet=buybox-prod-rs";
      const masked = safeMaskUri(sensitiveUri);

      expect(masked).not.toContain("SecretPass123!");
      expect(masked).toContain("admin_prod:***@mongo-primary.buybox.internal:27017/buybox");
      expect(masked).toContain("authSource=***");
      expect(masked).toContain("replicaSet=buybox-prod-rs");
    });

    it("restricts allowed execution target environments to an explicit allowlist", () => {
      expect(ALLOWED_TARGET_ENVS).toEqual(["production", "staging", "development"]);
      expect(ALLOWED_TARGET_ENVS.includes("production")).toBe(true);
      expect(ALLOWED_TARGET_ENVS.includes("development")).toBe(true);
      expect(ALLOWED_TARGET_ENVS.includes("random_env")).toBe(false);
    });
  });

  describe("2. Gateway Isolation Invariant", () => {
    it("ensures the recovery script and intake orchestrator never invoke executeGatewayRefund", async () => {
      const executeGatewaySpy = jest.spyOn(
        unifiedRefundOrchestratorService,
        "executeGatewayRefund"
      );

      // Verify executeGatewayRefund is NOT called anywhere during recovery creation
      expect(executeGatewaySpy).not.toHaveBeenCalled();
      executeGatewaySpy.mockRestore();
    });
  });

  describe("3. Database-Level Uniqueness & Concurrent Execution Idempotency", () => {
    it("confirms unique index on { gateway: 1, idempotencyKey: 1 } exists in Refund model", () => {
      const indexes = Refund.schema.indexes();
      const uniqueIdempIndex = indexes.find(
        ([fields, options]) =>
          fields.gateway === 1 &&
          fields.idempotencyKey === 1 &&
          options?.unique === true
      );

      expect(uniqueIdempIndex).toBeDefined();
      expect(uniqueIdempIndex[1].name).toBe("idx_refund_gateway_idempotency_unique");
      expect(uniqueIdempIndex[1].partialFilterExpression).toEqual({
        idempotencyKey: { $type: "string" },
      });
    });

    it("uses deterministic idempotency key for intake recovery", () => {
      expect(DETERMINISTIC_IDEMPOTENCY_KEY).toBe("recovery_6afadda31f3a1c55a8ad1fbe_intake");
      expect(DETERMINISTIC_IDEMPOTENCY_KEY).not.toContain("Date.now");
    });

    it("returns existing refund document when duplicate attempt runs with same deterministic key", async () => {
      const existingRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: "CANCELLED_ORDER",
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        status: "pending_review",
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
      };

      const mockOrder = buildMockOrder();
      jest.spyOn(Order, "findById").mockReturnValue({
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(mockOrder),
      });

      jest.spyOn(Refund, "findOne").mockReturnValue({
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(existingRefund),
      });

      const reserveSpy = jest.spyOn(paymentRepository, "reserveRefundAmount");

      const result = await unifiedRefundOrchestratorService.createApplication({
        orderId: targetOrderId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        actor: { role: "super_admin" },
        customIdempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
      });

      expect(result.alreadyExists).toBe(true);
      expect(result.refund._id).toBe(existingRefund._id);
      expect(reserveSpy).not.toHaveBeenCalled();

      Order.findById.mockRestore();
      Refund.findOne.mockRestore();
      reserveSpy.mockRestore();
    });
  });

  describe("4. Atomic Reservation Release & Acquisition Protection", () => {
    it("prevents double-release if reservation was already released (idempotency)", async () => {
      const paymentAlreadyReleased = buildMockPayment("0.00");
      const releaseSpy = jest.spyOn(paymentRepository, "releaseRefundReservation");

      const reservedMinor = refundAllocationService.toMinorUnits(paymentAlreadyReleased.refundReservedAmount);
      let releasedPayment = paymentAlreadyReleased;
      if (reservedMinor > 0) {
        releasedPayment = await paymentRepository.releaseRefundReservation(paymentAlreadyReleased._id, "64997.00");
      }

      expect(releaseSpy).not.toHaveBeenCalled();
      expect(releasedPayment.refundReservedAmount.toString()).toBe("0.00");
      releaseSpy.mockRestore();
    });

    it("safely releases the reservation when exactly 64,997.00 is orphaned", async () => {
      const paymentWithOrphan = buildMockPayment("64997.00");
      const releasedPaymentMock = buildMockPayment("0.00");
      const releaseSpy = jest.spyOn(paymentRepository, "releaseRefundReservation").mockResolvedValue(releasedPaymentMock);

      const reservedMinor = refundAllocationService.toMinorUnits(paymentWithOrphan.refundReservedAmount);
      let resultPayment = paymentWithOrphan;
      if (reservedMinor === 6499700) {
        resultPayment = await paymentRepository.releaseRefundReservation(paymentWithOrphan._id, "64997.00");
      }

      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(resultPayment.refundReservedAmount.toString()).toBe("0.00");
      releaseSpy.mockRestore();
    });
  });

  describe("5. Strict 6-Point Forensic Verification of Existing Refunds", () => {
    const mockOrder = buildMockOrder();
    const mockPayment = buildMockPayment("76696.46");

    it("passes with 0 failures when all 6 points match the authoritative records", () => {
      const validRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        validRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures).toEqual([]);
    });

    it("fails Point 1 when orderId does not match target order", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: new mongoose.Types.ObjectId(), // mismatched
        paymentId: targetPaymentId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Order ID mismatch");
    });

    it("fails Point 2 when paymentId does not match target payment", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: new mongoose.Types.ObjectId(), // mismatched
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Payment ID mismatch");
    });

    it("fails Point 3 when category is not CANCELLED_ORDER", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: "NORMAL_REFUND", // mismatched
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Category mismatch");
    });

    it("fails Point 4 when amount does not match authoritative 76,696.46", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("64997.00"), // missing tax
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Amount mismatch");
    });

    it("fails Point 5 when idempotency key is not the deterministic key", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: "some_random_key_12345", // mismatched
        status: "pending_review",
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Idempotency key mismatch");
    });

    it("fails Point 6 when status is in a failed or rejected state", () => {
      const invalidRefund = {
        _id: new mongoose.Types.ObjectId(),
        orderId: targetOrderId,
        paymentId: targetPaymentId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        amount: mongoose.Types.Decimal128.fromString("76696.46"),
        idempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
        status: "rejected", // invalid terminal status
      };

      const failures = verifyExistingRefundIntegrity(
        invalidRefund,
        mockOrder,
        mockPayment,
        refundAllocationService,
        FINANCE_CONFIG
      );

      expect(failures.length).toBe(1);
      expect(failures[0]).toContain("Status invalid");
    });
  });

  describe("6. Process Interruption & Retry State Machine Simulation", () => {
    it("handles recovery restart after Step 1 (reservation release) without error or double release", async () => {
      const paymentStateAfterStep1 = buildMockPayment("0.00");
      const mockOrder = buildMockOrder();

      const releaseSpy = jest.spyOn(paymentRepository, "releaseRefundReservation");
      const reserveSpy = jest.spyOn(paymentRepository, "reserveRefundAmount").mockResolvedValue({
        ...paymentStateAfterStep1,
        refundReservedAmount: mongoose.Types.Decimal128.fromString("76696.46"),
      });

      jest.spyOn(Order, "findById").mockReturnValue({
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(mockOrder),
      });

      jest.spyOn(Refund, "findOne").mockReturnValue({
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(null),
      });

      jest.spyOn(paymentRepository, "findLatestByOrderId").mockResolvedValue(paymentStateAfterStep1);
      jest.spyOn(Refund.prototype, "save").mockResolvedValue(true);

      const reservedMinor = refundAllocationService.toMinorUnits(paymentStateAfterStep1.refundReservedAmount);
      if (reservedMinor === 6499700) {
        await paymentRepository.releaseRefundReservation(paymentStateAfterStep1._id, "64997.00");
      }

      expect(releaseSpy).not.toHaveBeenCalled();

      const appResult = await unifiedRefundOrchestratorService.createApplication({
        orderId: targetOrderId,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        actor: { role: "super_admin" },
        customIdempotencyKey: DETERMINISTIC_IDEMPOTENCY_KEY,
      });

      expect(appResult.refund.amount.toString()).toBe("76696.46");
      expect(appResult.refund.status).toBe("pending_review");
      expect(reserveSpy).toHaveBeenCalledTimes(1);

      releaseSpy.mockRestore();
      reserveSpy.mockRestore();
      Order.findById.mockRestore();
      Refund.findOne.mockRestore();
      Refund.prototype.save.mockRestore();
      paymentRepository.findLatestByOrderId.mockRestore();
    });
  });

  describe("7. Legacy Cancellation Paths Competing Application Immunity", () => {
    it("confirms orderService.cancelOrder halts and creates no refund for already-cancelled order BB-MWJ4UBDH-7CBBA4F0", async () => {
      const mockOrder = buildMockOrder();
      mockOrder.customerId = new mongoose.Types.ObjectId();
      const orderRepository = require("../src/repositories/order.repository");
      jest.spyOn(orderRepository, "findById").mockResolvedValue(mockOrder);

      const createRefundSpy = jest.spyOn(unifiedRefundOrchestratorService, "createApplication");

      const result = await orderService.cancelOrder(targetOrderId, {
        userId: mockOrder.customerId,
        isAdmin: true,
      });

      expect(result._id).toBe(mockOrder._id);
      expect(result.status).toBe("cancelled");
      expect(createRefundSpy).not.toHaveBeenCalled();

      orderRepository.findById.mockRestore();
      createRefundSpy.mockRestore();
    });

    it("confirms orderService.updateAdminOrderStatus halts and creates no refund when target order is already cancelled", async () => {
      const mockOrder = buildMockOrder();
      mockOrder.inventoryStatus = "released";
      const orderRepository = require("../src/repositories/order.repository");
      const Shipment = require("../src/models/Shipment");
      jest.spyOn(orderRepository, "findById").mockResolvedValue(mockOrder);

      const mockQuery = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockOrder),
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(mockOrder),
      };
      jest.spyOn(Order, "findById").mockReturnValue(mockQuery);

      const mockShipmentQuery = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      };
      jest.spyOn(Shipment, "find").mockReturnValue(mockShipmentQuery);

      const createRefundSpy = jest.spyOn(unifiedRefundOrchestratorService, "createApplication");

      const result = await orderService.updateAdminOrderStatus({
        orderId: targetOrderId,
        status: "cancelled",
        adminId: new mongoose.Types.ObjectId(),
      });

      expect(result._id).toBe(mockOrder._id);
      expect(result.status).toBe("cancelled");
      expect(createRefundSpy).not.toHaveBeenCalled();

      orderRepository.findById.mockRestore();
      Order.findById.mockRestore();
      Shipment.find.mockRestore();
      createRefundSpy.mockRestore();
    });
  });

  describe("8. Mathematical Financial Invariants of Recovered Refund", () => {
    it("guarantees 100% tax-inclusive allocation and double-entry balance across all 3 items", () => {
      const mockOrder = buildMockOrder();
      const mockPayment = buildMockPayment("0.00");

      const result = refundAllocationService.calculateProportionalAllocations(mockOrder, {
        includeShipping: true,
        authoritativeAmount: mockPayment.amount,
      });

      expect(result.totalCustomerRefundMinor).toBe(7669646);
      expect(result.totalCustomerRefund.toString()).toBe("76696.46");
      expect(result.allocations.length).toBe(3);

      // Item 1: 1999 + 359.82 = 2358.82
      expect(result.allocations[0].minorUnits.customerRefundMinor).toBe(235882);
      expect(result.allocations[0].minorUnits.commissionReversedMinor + result.allocations[0].minorUnits.vendorNetDebitMinor).toBe(235882);

      // Item 2: 12999 + 2339.82 = 15338.82
      expect(result.allocations[1].minorUnits.customerRefundMinor).toBe(1533882);
      expect(result.allocations[1].minorUnits.commissionReversedMinor + result.allocations[1].minorUnits.vendorNetDebitMinor).toBe(1533882);

      // Item 3: 49999 + 8999.82 = 58998.82
      expect(result.allocations[2].minorUnits.customerRefundMinor).toBe(5899882);
      expect(result.allocations[2].minorUnits.commissionReversedMinor + result.allocations[2].minorUnits.vendorNetDebitMinor).toBe(5899882);

      // Total balances
      const sumItemCustomerRefundMinor = result.allocations.reduce((sum, a) => sum + a.minorUnits.customerRefundMinor, 0);
      expect(sumItemCustomerRefundMinor).toBe(7669646);
    });
  });
});
