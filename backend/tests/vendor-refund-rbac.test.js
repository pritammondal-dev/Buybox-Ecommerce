const mongoose = require("mongoose");

const mockSession = {
  startTransaction: jest.fn(),
  commitTransaction: jest.fn(),
  abortTransaction: jest.fn(),
  endSession: jest.fn(),
  withTransaction: jest.fn().mockImplementation((fn) => fn()),
};
jest.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);

jest.mock("../src/middlewares/vendor.middleware", () => ({
  resolveApprovedVendor: jest.fn().mockImplementation((userId) =>
    Promise.resolve({ _id: userId, storeName: "Test Store" })
  ),
}));

jest.mock("../src/models/Refund", () => ({
  findById: jest.fn().mockResolvedValue(null),
  findOne: jest.fn().mockResolvedValue(null),
}));

jest.mock("../src/models/VendorWallet", () => ({
  findOneAndUpdate: jest.fn().mockReturnValue({
    session: jest.fn().mockResolvedValue({}),
    then: (resolve) => Promise.resolve({}).then(resolve),
  }),
}));

jest.mock("../src/models/AuditLog", () => ({
  create: jest.fn().mockResolvedValue({}),
}));

jest.mock("../src/models/CreditNote", () => ({
  create: jest.fn().mockResolvedValue({ issuedAt: new Date() }),
  countDocuments: jest.fn().mockResolvedValue(0),
}));

const returnRequestService = require("../src/services/return-request.service");
const ReturnRequest = require("../src/models/ReturnRequest");
const Order = require("../src/models/Order");
const paymentRepository = require("../src/repositories/payment.repository");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/ReturnRequest");
jest.mock("../src/models/Order");
jest.mock("../src/repositories/payment.repository");
jest.mock("../src/services/unified-refund-orchestrator.service");

describe("Vendor Return Refund RBAC & Realignment Boundary", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("vendor calling processReturnRefund records approval only (refund_pending) without executing gateway refund", async () => {
    const returnId = new mongoose.Types.ObjectId();
    const vendorUserId = new mongoose.Types.ObjectId();

    const mockReturn = {
      _id: returnId,
      returnNumber: "RET-202611-V01",
      orderId: new mongoose.Types.ObjectId(),
      vendorId: vendorUserId,
      vendorIds: [vendorUserId],
      items: [{ vendorId: vendorUserId }],
      status: "inspected",
      refundAmount: mongoose.Types.Decimal128.fromString("499.00"),
      timeline: [],
      save: jest.fn().mockResolvedValue(true),
    };

    ReturnRequest.findById.mockResolvedValue(mockReturn);
    Order.findById.mockResolvedValue({
      _id: mockReturn.orderId,
      items: [{ vendorId: vendorUserId }],
    });

    const mockRefundDoc = {
      _id: new mongoose.Types.ObjectId(),
      status: "pending_review",
    };

    unifiedRefundOrchestratorService.createApplication.mockResolvedValue({
      refund: mockRefundDoc,
    });

    // Execute with isAdmin: false (Vendor actor)
    const result = await returnRequestService.processReturnRefund({
      userId: vendorUserId,
      returnId,
      isAdmin: false,
    });

    expect(result.status).toBe("refund_pending");
    expect(result.refundId).toEqual(mockRefundDoc._id);

    // Vendor MUST NOT trigger executeGatewayRefund
    expect(unifiedRefundOrchestratorService.executeGatewayRefund).not.toHaveBeenCalled();

    // Verify refund application created with category RETURNED_PRODUCT
    expect(unifiedRefundOrchestratorService.createApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        category: FINANCE_CONFIG.REFUND_CATEGORIES.RETURNED_PRODUCT,
        returnRequestId: returnId,
      })
    );
  });

  it("administrator calling processReturnRefund executes gateway disbursement and finalizes to refunded", async () => {
    const returnId = new mongoose.Types.ObjectId();
    const adminUserId = new mongoose.Types.ObjectId();
    const refundDocId = new mongoose.Types.ObjectId();

    const mockReturn = {
      _id: returnId,
      returnNumber: "RET-202611-A01",
      orderId: new mongoose.Types.ObjectId(),
      status: "refund_pending",
      refundAmount: mongoose.Types.Decimal128.fromString("499.00"),
      timeline: [],
      save: jest.fn().mockResolvedValue(true),
    };

    ReturnRequest.findById.mockResolvedValue(mockReturn);
    Order.findById.mockResolvedValue({
      _id: mockReturn.orderId,
      items: [],
      save: jest.fn().mockResolvedValue(true),
    });
    paymentRepository.findLatestByOrderId.mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      gatewayPaymentId: "pay_test_123",
      gateway: "razorpay",
    });

    unifiedRefundOrchestratorService.createApplication.mockResolvedValue({
      refund: { _id: refundDocId, status: "pending_review" },
    });

    unifiedRefundOrchestratorService.executeGatewayRefund.mockResolvedValue({
      status: "processed",
      success: true,
    });

    // Execute with isAdmin: true (Admin actor)
    const result = await returnRequestService.processReturnRefund({
      userId: adminUserId,
      returnId,
      isAdmin: true,
    });

    expect(result.status).toBe("refunded");
    expect(unifiedRefundOrchestratorService.executeGatewayRefund).toHaveBeenCalledWith(
      refundDocId,
      expect.anything()
    );
  });
});
