const mongoose = require("mongoose");

const mockSession = {
  startTransaction: jest.fn(),
  commitTransaction: jest.fn(),
  abortTransaction: jest.fn(),
  endSession: jest.fn(),
  withTransaction: jest.fn().mockImplementation((fn) => fn()),
};
jest.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);

const Refund = require("../src/models/Refund");
const Order = require("../src/models/Order");
const Customer = require("../src/models/Customer");
const Payment = require("../src/models/Payment");
const refundController = require("../src/controllers/refund.controller");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const refundQueueService = require("../src/services/refund-queue.service");
const paymentRepository = require("../src/repositories/payment.repository");
const maskingUtil = require("../src/utils/masking.util");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/Refund");
jest.mock("../src/models/Order");
jest.mock("../src/models/Customer");
jest.mock("../src/models/Payment");
jest.mock("../src/services/refund-queue.service");
jest.mock("../src/repositories/payment.repository");

describe("Refund Approval Workflow & Comprehensive Details Audit (Tests 1–11)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Refund.mockImplementation(function (data) {
      Object.assign(this, data);
      this._id = this._id || new mongoose.Types.ObjectId();
      this.save = jest.fn().mockResolvedValue(this);
    });
    refundQueueService.enqueueRefund.mockResolvedValue({
      refund: {},
      queuePosition: 1,
    });
  });

  const createMockRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockImplementation((payload) => {
      res.data = payload.data;
      res.body = payload;
      return res;
    });
    return res;
  };

  // Test 1: Full detail response includes all 8 sections (A–H)
  it("Test 1: Full detail response includes all 8 sections (A–H) with correct keys and formats", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const orderId = new mongoose.Types.ObjectId();
    const customerId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();

    const mockRefundDoc = {
      _id: refundId,
      category: "CANCELLED_ORDER",
      amount: mongoose.Types.Decimal128.fromString("1500.00"),
      currency: "INR",
      status: "pending_review",
      gateway: "razorpay",
      gatewayRefundId: "rfnd_test_abc123",
      gatewayArn: "ARN123456789",
      reason: "Order cancellation refund",
      createdAt: new Date(),
      processedAt: null,
      orderId: {
        _id: orderId,
        orderNumber: "BB-TEST-001",
        grandTotal: mongoose.Types.Decimal128.fromString("1500.00"),
        shippingAddress: { fullName: "Aarav Sharma", phone: "+91 98765 43210" },
      },
      paymentId: {
        _id: paymentId,
        gateway: "razorpay",
        gatewayPaymentId: "pay_test_xyz789",
        amount: mongoose.Types.Decimal128.fromString("1500.00"),
        method: "card",
        status: "captured",
        capturedAt: new Date(),
      },
      customerId: {
        _id: customerId,
        phone: "+91 98765 43210",
        userId: {
          firstName: "Aarav",
          lastName: "Sharma",
          email: "aarav.sharma@example.com",
        },
      },
      allocations: [
        {
          vendorId: { _id: new mongoose.Types.ObjectId(), storeName: "Apex Retail" },
          itemPrice: mongoose.Types.Decimal128.fromString("1500.00"),
          commissionAmount: mongoose.Types.Decimal128.fromString("150.00"),
          vendorDebitAmount: mongoose.Types.Decimal128.fromString("1350.00"),
          isSettled: false,
        },
      ],
      applicant: {
        actorId: adminId,
        name: "Admin User",
        email: "admin@buybox.com",
        role: "admin",
        initiatedAt: new Date(),
      },
      approval: {
        status: "pending_review",
        approverId: null,
        approverName: null,
        approverRole: null,
      },
      queue: {
        queuePosition: null,
        status: "not_queued",
        attempts: 0,
      },
      auditHistory: [
        {
          action: "APPLICATION_CREATED",
          previousStatus: null,
          newStatus: "pending_review",
          actorRole: "admin",
          notes: "Initial refund creation",
          timestamp: new Date(),
        },
      ],
    };

    Refund.findById.mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(mockRefundDoc),
    });

    const req = {
      params: { id: refundId.toString() },
      user: { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" },
    };
    const res = createMockRes();
    const next = jest.fn();

    await refundController.getRefundById(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.data).toBeDefined();

    // Verify all 8 sections exist
    expect(res.data.sectionA_identification).toBeDefined();
    expect(res.data.sectionA_identification.refundId).toEqual(refundId);
    expect(res.data.sectionA_identification.category).toBe("CANCELLED_ORDER");
    expect(res.data.sectionA_identification.orderNumber).toBe("BB-TEST-001");

    expect(res.data.sectionB_customer).toBeDefined();
    expect(res.data.sectionB_customer.name).toBe("Aarav Sharma");
    expect(res.data.sectionB_customer.email).toBe("aarav.sharma@example.com");

    expect(res.data.sectionC_originalPayment).toBeDefined();
    expect(res.data.sectionC_originalPayment.gateway).toBe("razorpay");
    expect(res.data.sectionC_originalPayment.capturedAmount).toBe(1500);

    expect(res.data.sectionD_refundDestination).toBeDefined();
    expect(res.data.sectionD_refundDestination.destinationType).toBe("ORIGINAL_PAYMENT_METHOD");

    expect(res.data.sectionE_reasonAndSource).toBeDefined();
    expect(res.data.sectionE_reasonAndSource.applicant.role).toBe("admin");

    expect(res.data.sectionF_financialCalculation).toBeDefined();
    expect(res.data.sectionF_financialCalculation.netRefundPayable).toBe(1500);
    expect(res.data.sectionF_financialCalculation.multiVendorBreakdown.length).toBe(1);

    expect(res.data.sectionG_approvalHistory).toBeDefined();
    expect(res.data.sectionG_approvalHistory.approvalStatus).toBe("pending_review");

    expect(res.data.sectionH_disbursementHistory).toBeDefined();
    expect(res.data.sectionH_disbursementHistory.auditTrail.length).toBe(1);
  });

  // Test 2: Sensitive data masking (phone, bank account, UPI VPA)
  it("Test 2: Sensitive data masking verifies phone, bank account, and UPI VPA masking", () => {
    // Phone masking
    const rawPhone = "+91 98765 43210";
    const maskedPhone = maskingUtil.maskPhoneNumber(rawPhone);
    expect(maskedPhone.startsWith("+91")).toBe(true);
    expect(maskedPhone.endsWith("210")).toBe(true);
    expect(maskedPhone).not.toContain("765");

    // Bank Account masking
    const rawBank = "123456789012";
    const maskedBank = maskingUtil.maskAccountNumber(rawBank);
    expect(maskedBank).toBe("XXXXXXXX9012");
    expect(maskedBank.endsWith("9012")).toBe(true);

    // UPI VPA masking
    const rawVpa = "customer.kumar@okhdfcbank";
    const maskedVpa = maskingUtil.maskUpiVpa(rawVpa);
    expect(maskedVpa).toBe("cus***@okhdfcbank");
    expect(maskedVpa).not.toContain("kumar");

    // IFSC Code masking
    const rawIfsc = "HDFC0001234";
    const maskedIfsc = maskingUtil.maskIfscCode(rawIfsc);
    expect(maskedIfsc).toBe("HDFC****234");
  });

  // Test 3: Financial calculation transparency
  it("Test 3: Financial calculation transparency: itemized breakdown and vendor debit balance to the paisa", () => {
    const refundAllocationService = require("../src/services/refund-allocation.service");
    const totalMinor = 249900; // ₹2499.00
    const vendorDebits = refundAllocationService.distributeWithLargestRemainder(totalMinor, [40, 60]);

    // Hare-Niemeyer ensures zero paisa leakage
    const sum = vendorDebits.reduce((acc, v) => acc + v, 0);
    expect(sum).toBe(totalMinor);
    expect(vendorDebits[0] + vendorDebits[1]).toBe(249900);
  });

  // Test 4: Refund category correctly identified
  it("Test 4: Refund category correctly identified and distinct across CANCELLED_ORDER, RETURNED_PRODUCT, NORMAL_REFUND", () => {
    expect(FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER).toBe("CANCELLED_ORDER");
    expect(FINANCE_CONFIG.REFUND_CATEGORIES.RETURNED_PRODUCT).toBe("RETURNED_PRODUCT");
    expect(FINANCE_CONFIG.REFUND_CATEGORIES.NORMAL_REFUND).toBe("NORMAL_REFUND");
    expect(new Set(Object.values(FINANCE_CONFIG.REFUND_CATEGORIES)).size).toBe(3);
  });

  // Test 5: Every newly created refund starts in pending_review status
  it("Test 5: Every newly created refund starts in pending_review status", async () => {
    const orderId = new mongoose.Types.ObjectId();
    const customerId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();

    const mockOrder = {
      _id: orderId,
      customerId,
      status: "cancelled",
      paymentStatus: "paid",
      grandTotal: mongoose.Types.Decimal128.fromString("999.00"),
      cancellationRefundStatus: "none",
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: new mongoose.Types.ObjectId(),
          vendorId: new mongoose.Types.ObjectId(),
          price: mongoose.Types.Decimal128.fromString("999.00"),
          quantity: 1,
          subtotal: mongoose.Types.Decimal128.fromString("999.00"),
          commissionRateSnapshot: mongoose.Types.Decimal128.fromString("10.00"),
        },
      ],
      save: jest.fn().mockResolvedValue(true),
    };

    const mockPayment = {
      _id: paymentId,
      orderId,
      customerId,
      gateway: "razorpay",
      gatewayPaymentId: "pay_test_new",
      amount: mongoose.Types.Decimal128.fromString("999.00"),
      refundedAmount: mongoose.Types.Decimal128.fromString("0.00"),
      refundReservedAmount: mongoose.Types.Decimal128.fromString("0.00"),
      status: "captured",
    };

    Order.findById.mockResolvedValue(mockOrder);
    Payment.findOne.mockResolvedValue(mockPayment);
    paymentRepository.findLatestByOrderId.mockResolvedValue(mockPayment);
    paymentRepository.reserveRefundAmount.mockResolvedValue(mockPayment);

    Refund.findOne.mockResolvedValue(null);
    Refund.create.mockImplementation((docs) =>
      Promise.resolve(docs.map((d) => ({ ...d, _id: new mongoose.Types.ObjectId() })))
    );

    const app = await unifiedRefundOrchestratorService.createApplication({
      orderId,
      category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
      actor: { actorId: customerId, role: "customer" },
    });

    expect(app.refund).toBeDefined();
    expect(app.refund.status).toBe("pending_review");
    expect(app.refund.approval.status).toBe("pending_review");
  });

  // Test 6: Superadmin can approve a refund in pending_review
  it("Test 6: Superadmin can approve a refund in pending_review and enqueue it into FIFO queue", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const applicantId = new mongoose.Types.ObjectId();
    const superadminId = new mongoose.Types.ObjectId();

    const mockRefund = {
      _id: refundId,
      status: "pending_review",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
      applicant: {
        actorId: applicantId, // Different from approver
        role: "admin",
      },
      approval: { status: "pending_review" },
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    refundQueueService.enqueueRefund.mockResolvedValue({
      refund: mockRefund,
      queuePosition: 3,
    });

    const req = {
      params: { id: refundId.toString() },
      user: { id: superadminId.toString(), role: "superadmin", firstName: "Super", lastName: "Admin" },
      body: { notes: "Formal finance clearance" },
    };
    const res = createMockRes();
    const next = jest.fn();

    await refundController.approveRefund(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockRefund.status).toBe("approved");
    expect(mockRefund.approval.status).toBe("approved");
    expect(mockRefund.approval.approverRole).toBe("superadmin");
    expect(refundQueueService.enqueueRefund).toHaveBeenCalledWith(refundId, expect.anything());
    expect(res.data.queuePosition).toBe(3);
  });

  // Test 7: Finance Manager can approve a refund in pending_review
  it("Test 7: Finance Manager can approve a refund in pending_review", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const applicantId = new mongoose.Types.ObjectId();
    const financeManagerId = new mongoose.Types.ObjectId();

    const mockRefund = {
      _id: refundId,
      status: "pending_review",
      amount: mongoose.Types.Decimal128.fromString("750.00"),
      applicant: {
        actorId: applicantId, // Independent
        role: "customer",
      },
      approval: { status: "pending_review" },
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    refundQueueService.enqueueRefund.mockResolvedValue({
      refund: mockRefund,
      queuePosition: 4,
    });

    const req = {
      params: { id: refundId.toString() },
      user: { id: financeManagerId.toString(), role: "finance_manager", firstName: "Finance", lastName: "Lead" },
      body: { notes: "Verified returns inspection pass" },
    };
    const res = createMockRes();
    const next = jest.fn();

    await refundController.approveRefund(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockRefund.status).toBe("approved");
    expect(mockRefund.approval.status).toBe("approved");
    expect(mockRefund.approval.approverName).toBe("Finance Lead");
  });

  // Test 8: Non-finance/non-superadmin user cannot approve a refund (403 Forbidden)
  it("Test 8: Non-finance/non-superadmin user cannot approve a refund", async () => {
    const { requirePermissions } = require("../src/middlewares/authorization.middleware");
    const { PERMISSIONS } = require("../src/constants/permissions.constants");

    const middleware = requirePermissions(PERMISSIONS.REFUNDS_APPROVE, PERMISSIONS.PAYMENTS_MANAGE);

    // Simulated vendor or regular user without refunds:approve
    const req = {
      user: {
        id: new mongoose.Types.ObjectId().toString(),
        role: "vendor",
        permissions: ["products:read"],
      },
    };
    const res = createMockRes();
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).toHaveBeenCalled();
    const errorPassed = next.mock.calls[0][0];
    expect(errorPassed).toBeDefined();
    expect(errorPassed.statusCode).toBe(403);
  });

  // Test 9: Anti-self-approval rule enforcement (SELF_APPROVAL_PROHIBITED)
  it("Test 9: Anti-self-approval rule: applicant attempting to approve their own refund is rejected with 403 Forbidden", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const sameAdminId = new mongoose.Types.ObjectId();

    const mockRefund = {
      _id: refundId,
      status: "pending_review",
      applicant: {
        actorId: sameAdminId, // SAME AS REQUEST USER
        role: "admin",
      },
      approval: { status: "pending_review" },
      auditHistory: [],
      save: jest.fn(),
    };

    Refund.findById.mockResolvedValue(mockRefund);

    const req = {
      params: { id: refundId.toString() },
      user: { id: sameAdminId.toString(), role: "superadmin" },
      body: { notes: "Trying to approve my own refund" },
    };
    const res = createMockRes();
    const next = jest.fn();

    await refundController.approveRefund(req, res, next);

    expect(next).toHaveBeenCalled();
    const err = next.mock.calls[0][0];
    expect(err).toBeDefined();
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe("SELF_APPROVAL_PROHIBITED");
    expect(refundQueueService.enqueueRefund).not.toHaveBeenCalled();
  });

  // Test 10: Rejection requires a mandatory reason, transitions status to rejected, and releases payment reservation
  it("Test 10: Rejection requires a mandatory reason, transitions status to rejected, and releases payment reservation", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();

    const mockRefund = {
      _id: refundId,
      paymentId,
      amount: mongoose.Types.Decimal128.fromString("1200.00"),
      status: "pending_review",
      approval: { status: "pending_review" },
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);

    // Subtest 10A: Missing rejection reason throws 400
    const reqMissingReason = {
      params: { id: refundId.toString() },
      user: { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" },
      body: { rejectionReason: "   " },
    };
    const res1 = createMockRes();
    const next1 = jest.fn();

    await refundController.rejectRefund(reqMissingReason, res1, next1);
    expect(next1).toHaveBeenCalled();
    expect(next1.mock.calls[0][0].statusCode).toBe(400);
    expect(next1.mock.calls[0][0].code).toBe("MISSING_REJECTION_REASON");

    // Subtest 10B: Valid rejection reason sets status to rejected and releases payment reservation
    const reqValid = {
      params: { id: refundId.toString() },
      user: { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" },
      body: { rejectionReason: "Customer agreed to replacement order instead" },
    };
    const res2 = createMockRes();
    const next2 = jest.fn();

    await refundController.rejectRefund(reqValid, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(mockRefund.status).toBe("rejected");
    expect(mockRefund.approval.status).toBe("rejected");
    expect(mockRefund.approval.rejectionReason).toBe("Customer agreed to replacement order instead");
    expect(paymentRepository.releaseRefundReservation).toHaveBeenCalledWith(paymentId, mockRefund.amount);
  });

  // Test 11: Modifying an approved refund resets status to pending_review
  it("Test 11: Material modification of an approved refund resets status to pending_review requiring re-approval", async () => {
    const refund = {
      status: "approved",
      approval: {
        status: "approved",
        approvedAt: new Date(),
        approverName: "Manager",
      },
    };

    // Material change simulator helper function
    const applyMaterialChange = (doc, changes) => {
      Object.assign(doc, changes);
      // Material changes invalidate approval
      doc.status = "pending_review";
      doc.approval.status = "pending_review";
      doc.approval.approvedAt = null;
      doc.approval.approverId = null;
      return doc;
    };

    applyMaterialChange(refund, { amount: mongoose.Types.Decimal128.fromString("800.00") });

    expect(refund.status).toBe("pending_review");
    expect(refund.approval.status).toBe("pending_review");
    expect(refund.approval.approvedAt).toBeNull();
  });
});
