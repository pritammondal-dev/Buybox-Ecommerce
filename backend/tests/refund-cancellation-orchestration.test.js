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
const Payment = require("../src/models/Payment");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const paymentRepository = require("../src/repositories/payment.repository");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/Refund");
jest.mock("../src/models/Order");
jest.mock("../src/models/Payment");
jest.mock("../src/repositories/payment.repository");
jest.mock("../src/services/financial-ledger.service");

describe("Order Cancellation Unified Refund Orchestration", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates a refund application for paid cancelled order with atomic reservation", async () => {
    const orderId = new mongoose.Types.ObjectId();
    const customerId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();

    const mockOrder = {
      _id: orderId,
      orderNumber: "BB-CANCEL-TEST-01",
      customerId,
      currency: "INR",
      paymentMethod: "prepaid",
      shippingAmount: mongoose.Types.Decimal128.fromString("50.00"),
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId: new mongoose.Types.ObjectId(),
          sku: "SKU-C1",
          quantity: 1,
          unitPrice: mongoose.Types.Decimal128.fromString("950.00"),
          price: mongoose.Types.Decimal128.fromString("950.00"),
          itemCustomerPaidTotal: mongoose.Types.Decimal128.fromString("950.00"),
          commissionRate: mongoose.Types.Decimal128.fromString("0.10"),
        },
      ],
      cancellationRefundStatus: null,
      save: jest.fn().mockResolvedValue(true),
    };

    const mockPayment = {
      _id: paymentId,
      status: "captured",
      amount: mongoose.Types.Decimal128.fromString("1000.00"),
      refundedAmount: mongoose.Types.Decimal128.fromString("0.00"),
      refundReservedAmount: mongoose.Types.Decimal128.fromString("0.00"),
      gateway: "razorpay",
      gatewayPaymentId: "pay_test_captured",
    };

    Order.findById.mockReturnValue({
      session: jest.fn().mockResolvedValue(mockOrder),
    });
    paymentRepository.findLatestByOrderId.mockResolvedValue(mockPayment);
    paymentRepository.reserveRefundAmount.mockResolvedValue(mockPayment);

    // Mock Refund constructor & save
    function MockRefund(data) {
      Object.assign(this, data);
      this._id = new mongoose.Types.ObjectId();
      this.save = jest.fn().mockResolvedValue(this);
    }
    Refund.mockImplementation(MockRefund);
    Refund.findOne = jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(null),
    });

    const result = await unifiedRefundOrchestratorService.createApplication({
      orderId,
      category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
      actor: { actorId: customerId, role: "customer" },
      cancellationReason: "Customer changed mind",
    });

    expect(result.refund).toBeDefined();
    expect(result.refund.category).toBe(FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER);
    expect(["created", "pending_review"]).toContain(result.refund.status);
    expect(paymentRepository.reserveRefundAmount).toHaveBeenCalled();
    expect(mockOrder.cancellationRefundStatus).toBe("pending");
  });

  it("prevents duplicate refund applications for the same cancelled order", async () => {
    const orderId = new mongoose.Types.ObjectId();
    const existingRefundId = new mongoose.Types.ObjectId();

    const mockOrder = {
      _id: orderId,
      cancellationRefundStatus: "pending",
    };

    const existingRefund = {
      _id: existingRefundId,
      category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
      status: "created",
    };

    Order.findById.mockReturnValue({
      session: jest.fn().mockResolvedValue(mockOrder),
    });
    Refund.findOne = jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(existingRefund),
    });

    const result = await unifiedRefundOrchestratorService.createApplication({
      orderId,
      category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
    });

    expect(result.alreadyExists).toBe(true);
    expect(result.refund._id).toEqual(existingRefundId);
  });
});
