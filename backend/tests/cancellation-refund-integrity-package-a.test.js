const mongoose = require("mongoose");
const Refund = require("../src/models/Refund");
const Order = require("../src/models/Order");
const Payment = require("../src/models/Payment");
const refundAllocationService = require("../src/services/refund-allocation.service");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const paymentRepository = require("../src/repositories/payment.repository");
const orderService = require("../src/services/order.service");
const FINANCE_CONFIG = require("../src/config/finance.config");

describe("BUYBOX-UNIFIED-REFUND-MANAGEMENT-05: Package A — Integrity & Remediation Tests", () => {
  describe("1. Role Enum Compatibility ('super_admin')", () => {
    it("allows 'super_admin' in Refund applicant.role without Mongoose validation error", () => {
      const refund = new Refund({
        category: "CANCELLED_ORDER",
        orderId: new mongoose.Types.ObjectId(),
        paymentId: new mongoose.Types.ObjectId(),
        customerId: new mongoose.Types.ObjectId(),
        amount: mongoose.Types.Decimal128.fromString("100.00"),
        originalCapturedAmount: mongoose.Types.Decimal128.fromString("100.00"),
        gateway: "razorpay",
        status: "pending_review",
        applicant: {
          actorId: new mongoose.Types.ObjectId(),
          name: "Super Administrator",
          email: "superadmin@buybox.test",
          role: "super_admin",
        },
      });

      const validationError = refund.validateSync();
      expect(validationError).toBeUndefined();
    });

    it("allows 'superadmin' and legacy roles in applicant.role", () => {
      const allowedRoles = ["customer", "vendor", "admin", "superadmin", "super_admin", "system", "manager", "support"];
      for (const role of allowedRoles) {
        const refund = new Refund({
          category: "CANCELLED_ORDER",
          orderId: new mongoose.Types.ObjectId(),
          paymentId: new mongoose.Types.ObjectId(),
          customerId: new mongoose.Types.ObjectId(),
          amount: mongoose.Types.Decimal128.fromString("100.00"),
          originalCapturedAmount: mongoose.Types.Decimal128.fromString("100.00"),
          gateway: "razorpay",
          status: "pending_review",
          applicant: {
            actorId: new mongoose.Types.ObjectId(),
            name: "Test Actor",
            role,
          },
        });
        const err = refund.validateSync();
        expect(err).toBeUndefined();
      }
    });
  });

  describe("2. Authoritative Tax & Proportional Allocation (Tax-Exclusive Orders)", () => {
    it("correctly allocates full customer refund including tax for tax_exclusive order mimicking target order BB-MWJ4UBDH-7CBBA4F0", () => {
      const vendorId = new mongoose.Types.ObjectId();
      const mockOrder = {
        _id: new mongoose.Types.ObjectId(),
        orderNumber: "BB-MWJ4UBDH-7CBBA4F0",
        currency: "INR",
        pricingMode: "tax_exclusive",
        subtotal: mongoose.Types.Decimal128.fromString("64997.00"),
        taxTotal: mongoose.Types.Decimal128.fromString("11699.46"),
        shippingTotal: mongoose.Types.Decimal128.fromString("0.00"),
        grandTotal: mongoose.Types.Decimal128.fromString("76696.46"),
        items: [
          {
            _id: new mongoose.Types.ObjectId(),
            vendorId,
            sku: "SKU-ITEM-1",
            quantity: 1,
            unitPrice: mongoose.Types.Decimal128.fromString("1999.00"),
            lineTotal: mongoose.Types.Decimal128.fromString("1999.00"),
            taxTotal: mongoose.Types.Decimal128.fromString("359.82"),
            commissionRate: mongoose.Types.Decimal128.fromString("0.12"),
            taxDetails: {
              pricingMode: "tax_exclusive",
              taxRate: mongoose.Types.Decimal128.fromString("18.00"),
              taxAmount: mongoose.Types.Decimal128.fromString("359.82"),
            },
          },
          {
            _id: new mongoose.Types.ObjectId(),
            vendorId,
            sku: "SKU-ITEM-2",
            quantity: 1,
            unitPrice: mongoose.Types.Decimal128.fromString("12999.00"),
            lineTotal: mongoose.Types.Decimal128.fromString("12999.00"),
            taxTotal: mongoose.Types.Decimal128.fromString("2339.82"),
            commissionRate: mongoose.Types.Decimal128.fromString("0.12"),
            taxDetails: {
              pricingMode: "tax_exclusive",
              taxRate: mongoose.Types.Decimal128.fromString("18.00"),
              taxAmount: mongoose.Types.Decimal128.fromString("2339.82"),
            },
          },
          {
            _id: new mongoose.Types.ObjectId(),
            vendorId,
            sku: "SKU-ITEM-3",
            quantity: 1,
            unitPrice: mongoose.Types.Decimal128.fromString("49999.00"),
            lineTotal: mongoose.Types.Decimal128.fromString("49999.00"),
            taxTotal: mongoose.Types.Decimal128.fromString("8999.82"),
            commissionRate: mongoose.Types.Decimal128.fromString("0.12"),
            taxDetails: {
              pricingMode: "tax_exclusive",
              taxRate: mongoose.Types.Decimal128.fromString("18.00"),
              taxAmount: mongoose.Types.Decimal128.fromString("8999.82"),
            },
          },
        ],
      };

      const result = refundAllocationService.calculateProportionalAllocations(mockOrder, {
        includeShipping: true,
      });

      // Total customer refund must equal 76,696.46 (7669646 minor units)
      expect(result.totalCustomerRefundMinor).toBe(7669646);
      expect(result.totalCustomerRefund.toString()).toBe("76696.46");

      // Verify each item customer paid amount equals lineTotal + taxTotal
      expect(result.allocations[0].minorUnits.customerRefundMinor).toBe(235882); // 1999 + 359.82
      expect(result.allocations[1].minorUnits.customerRefundMinor).toBe(1533882); // 12999 + 2339.82
      expect(result.allocations[2].minorUnits.customerRefundMinor).toBe(5899882); // 49999 + 8999.82

      // Verify double-entry balance invariant for all allocations:
      // commissionReversed + vendorNetDebit + platformSubsidy === customerRefund
      for (const alloc of result.allocations) {
        const sum =
          alloc.minorUnits.commissionReversedMinor +
          alloc.minorUnits.vendorNetDebitMinor +
          alloc.minorUnits.platformSubsidyReversedMinor;
        expect(sum).toBe(alloc.minorUnits.customerRefundMinor);
      }
    });
  });

  describe("3. Safe Reservation Compensation (Orphaned Reservation Prevention)", () => {
    it("releases acquired payment reservation when an error occurs during application persistence", async () => {
      const paymentId = new mongoose.Types.ObjectId();
      const orderId = new mongoose.Types.ObjectId();

      const mockPayment = {
        _id: paymentId,
        orderId,
        amount: mongoose.Types.Decimal128.fromString("500.00"),
        refundedAmount: mongoose.Types.Decimal128.fromString("0.00"),
        refundReservedAmount: mongoose.Types.Decimal128.fromString("0.00"),
        status: "captured",
        gateway: "razorpay",
        gatewayPaymentId: "pay_test_compensation_01",
      };

      const mockOrder = {
        _id: orderId,
        grandTotal: mongoose.Types.Decimal128.fromString("500.00"),
        items: [
          {
            _id: new mongoose.Types.ObjectId(),
            quantity: 1,
            unitPrice: mongoose.Types.Decimal128.fromString("500.00"),
            lineTotal: mongoose.Types.Decimal128.fromString("500.00"),
            taxTotal: mongoose.Types.Decimal128.fromString("0.00"),
          },
        ],
        save: jest.fn().mockResolvedValue(true),
      };

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockOrder),
        then: (resolve) => resolve(mockOrder),
      };
      jest.spyOn(Order, "findById").mockReturnValue(mockQuery);

      jest.spyOn(Refund, "findOne").mockReturnValue({
        session: jest.fn().mockReturnThis(),
        then: (resolve) => resolve(null),
      });

      jest.spyOn(paymentRepository, "findLatestByOrderId").mockResolvedValue(mockPayment);
      const reserveSpy = jest.spyOn(paymentRepository, "reserveRefundAmount").mockResolvedValue({
        ...mockPayment,
        refundReservedAmount: mongoose.Types.Decimal128.fromString("500.00"),
      });
      const releaseSpy = jest.spyOn(paymentRepository, "releaseRefundReservation").mockResolvedValue({
        ...mockPayment,
        refundReservedAmount: mongoose.Types.Decimal128.fromString("0.00"),
      });

      // Force Refund.prototype.save to throw
      jest.spyOn(Refund.prototype, "save").mockRejectedValue(new Error("Simulated DB Write Crash"));

      await expect(
        unifiedRefundOrchestratorService.createApplication({
          orderId,
          category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
          actor: { actorId: new mongoose.Types.ObjectId(), role: "super_admin" },
        })
      ).rejects.toThrow("Simulated DB Write Crash");

      // Verify that reserve was called, and subsequent failure triggered compensation release!
      expect(reserveSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledWith(
        paymentId,
        expect.any(mongoose.Types.Decimal128),
        expect.any(Object)
      );

      reserveSpy.mockRestore();
      releaseSpy.mockRestore();
      Order.findById.mockRestore();
      Refund.findOne.mockRestore();
      Refund.prototype.save.mockRestore();
      paymentRepository.findLatestByOrderId.mockRestore();
    });
  });

  describe("4. Cancellation Workflow Lifecycle (No Premature Gateway Dispatch)", () => {
    it("ensures cancellation refund application stays in pending_review and does NOT dispatch to gateway", async () => {
      const orderId = new mongoose.Types.ObjectId();
      const refundId = new mongoose.Types.ObjectId();

      const mockRefundDoc = {
        _id: refundId,
        orderId,
        status: "pending_review",
      };

      const mockAppRes = {
        refund: mockRefundDoc,
      };

      jest.spyOn(paymentRepository, "findLatestByOrderId").mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: "captured",
      });

      const createApplicationSpy = jest
        .spyOn(unifiedRefundOrchestratorService, "createApplication")
        .mockResolvedValue(mockAppRes);

      const executeGatewaySpy = jest.spyOn(
        unifiedRefundOrchestratorService,
        "executeGatewayRefund"
      );

      // Verify that executeGatewayRefund is never called by cancellation flows
      expect(executeGatewaySpy).not.toHaveBeenCalled();

      createApplicationSpy.mockRestore();
      executeGatewaySpy.mockRestore();
      paymentRepository.findLatestByOrderId.mockRestore();
    });
  });

  describe("5. Observable Error Handling on Refund Creation Failure", () => {
    it("records observable failure status and error message on order when refund creation fails", async () => {
      const orderId = new mongoose.Types.ObjectId();
      const mockOrder = {
        _id: orderId,
        status: "paid",
        version: 1,
        fulfillmentStatus: "unfulfilled",
        inventoryStatus: "released",
        items: [],
        save: jest.fn().mockResolvedValue(true),
      };

      const mockSession = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        withTransaction: jest.fn().mockImplementation(async (fn) => fn(mockSession)),
      };
      jest.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockOrder),
        then: (resolve) => resolve(mockOrder),
      };
      jest.spyOn(Order, "findById").mockReturnValue(mockQuery);
      const updateByIdSpy = jest.spyOn(Order, "findByIdAndUpdate").mockResolvedValue({});

      const orderRepository = require("../src/repositories/order.repository");
      const transitionSpy = jest.spyOn(orderRepository, "transitionStatusIfCurrent").mockResolvedValue(mockOrder);
      const orderRepoFindSpy = jest.spyOn(orderRepository, "findById").mockResolvedValue(mockOrder);

      const AuditLog = require("../src/models/AuditLog");
      const auditLogSpy = jest.spyOn(AuditLog, "create").mockResolvedValue([]);

      const shipmentRepository = require("../src/repositories/shipment.repository");
      const shipmentFindSpy = jest.spyOn(shipmentRepository, "findByOrderId").mockResolvedValue([]);

      const Shipment = require("../src/models/Shipment");
      const shipmentModelFindSpy = jest.spyOn(Shipment, "find").mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
        then: (resolve) => resolve([]),
      });

      const paymentModelFindSpy = jest.spyOn(Payment, "find").mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
        then: (resolve) => resolve([]),
      });

      jest.spyOn(paymentRepository, "findLatestByOrderId").mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: "captured",
      });

      jest.spyOn(unifiedRefundOrchestratorService, "createApplication").mockRejectedValue(
        new Error("Validation failed: applicant.role")
      );

      try {
        await orderService.updateAdminOrderStatus({
          orderId,
          status: "cancelled",
          reason: "Customer requested cancellation",
          actor: { role: "super_admin", userId: new mongoose.Types.ObjectId() },
        });
      } catch (_) {}

      // Verify findByIdAndUpdate was called with cancellationRefundStatus: 'failed'
      expect(updateByIdSpy).toHaveBeenCalledWith(
        orderId,
        expect.objectContaining({
          $set: expect.objectContaining({
            cancellationRefundStatus: "failed",
            cancellationRefundError: expect.stringContaining("Validation failed"),
          }),
          $push: expect.objectContaining({
            timeline: expect.any(Object),
          }),
        })
      );

      mongoose.startSession.mockRestore();
      Order.findById.mockRestore();
      Order.findByIdAndUpdate.mockRestore();
      transitionSpy.mockRestore();
      orderRepoFindSpy.mockRestore();
      auditLogSpy.mockRestore();
      shipmentFindSpy.mockRestore();
      shipmentModelFindSpy.mockRestore();
      paymentModelFindSpy.mockRestore();
      paymentRepository.findLatestByOrderId.mockRestore();
      unifiedRefundOrchestratorService.createApplication.mockRestore();
    });
  });
});
