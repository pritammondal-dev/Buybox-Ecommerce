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
const razorpayRefundProvider = require("../src/integrations/payments/razorpay-refund.provider");
const paypalProvider = require("../src/integrations/payments/paypal.provider");
const paymentRepository = require("../src/repositories/payment.repository");
const financialLedgerService = require("../src/services/financial-ledger.service");
const vendorRecoveryService = require("../src/services/vendor-recovery.service");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/Refund");
jest.mock("../src/models/Order");
jest.mock("../src/models/Payment");
jest.mock("../src/integrations/payments/razorpay-refund.provider");
jest.mock("../src/integrations/payments/paypal.provider");
jest.mock("../src/repositories/payment.repository");
jest.mock("../src/services/financial-ledger.service");
jest.mock("../src/services/vendor-recovery.service");
jest.mock("../src/services/notification", () => ({
  sendRefundConfirmation: jest.fn().mockResolvedValue({}),
}));

describe("Refund Gateway FSM, Timeout, and Manual Review Policy", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("successfully transitions from created to processed upon gateway confirmation", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const mockRefund = {
      _id: refundId,
      status: "created",
      gateway: "razorpay",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
      currency: "INR",
      allocations: [],
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    Order.findById.mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      save: jest.fn().mockResolvedValue(true),
    });
    Payment.findById.mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      gatewayPaymentId: "pay_test_123",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
    });

    razorpayRefundProvider.createRefund.mockResolvedValue({
      id: "rfnd_test_rzp_999",
      status: "processed",
      acquirer_data: { arn: "ARN-100000000001" },
    });

    paymentRepository.finalizeRefundReservation.mockResolvedValue(true);

    const result = await unifiedRefundOrchestratorService.executeGatewayRefund(refundId);

    expect(result.status).toBe("processed");
    expect(result.success).toBe(true);
    expect(mockRefund.status).toBe("processed");
    expect(mockRefund.gatewayRefundId).toBe("rfnd_test_rzp_999");
    expect(mockRefund.gatewayArn).toBe("ARN-100000000001");
    expect(paymentRepository.finalizeRefundReservation).toHaveBeenCalled();
  });

  it("transitions to gateway_pending on timeout without retrying or releasing reservation", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const mockRefund = {
      _id: refundId,
      status: "created",
      gateway: "razorpay",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
      currency: "INR",
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    Order.findById.mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
    Payment.findById.mockResolvedValue({ _id: new mongoose.Types.ObjectId(), gatewayPaymentId: "pay_123" });

    const timeoutErr = new Error("Gateway connection timed out");
    timeoutErr.code = "ETIMEDOUT";
    razorpayRefundProvider.createRefund.mockRejectedValue(timeoutErr);

    const result = await unifiedRefundOrchestratorService.executeGatewayRefund(refundId);

    expect(result.status).toBe("gateway_pending");
    expect(result.requiresReconciliation).toBe(true);
    expect(mockRefund.status).toBe("gateway_pending");
    expect(paymentRepository.releaseRefundReservation).not.toHaveBeenCalled();
    expect(paymentRepository.finalizeRefundReservation).not.toHaveBeenCalled();
  });

  it("releases reservation and marks failed upon explicit gateway rejection", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const mockRefund = {
      _id: refundId,
      status: "created",
      gateway: "razorpay",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
      currency: "INR",
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    Order.findById.mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      save: jest.fn().mockResolvedValue(true),
    });
    Payment.findById.mockResolvedValue({ _id: new mongoose.Types.ObjectId(), gatewayPaymentId: "pay_123" });

    const rejectionErr = new Error("Payment was charged back; refund rejected");
    rejectionErr.code = "BAD_REQUEST_ERROR";
    razorpayRefundProvider.createRefund.mockRejectedValue(rejectionErr);

    const result = await unifiedRefundOrchestratorService.executeGatewayRefund(refundId);

    expect(result.status).toBe("failed");
    expect(mockRefund.status).toBe("failed");
    expect(paymentRepository.releaseRefundReservation).toHaveBeenCalled();
  });

  it("authoritatively reconciles an uncertain refund via gateway fetch", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const mockRefund = {
      _id: refundId,
      status: "gateway_pending",
      gateway: "razorpay",
      gatewayRefundId: "rfnd_existing_555",
      amount: mongoose.Types.Decimal128.fromString("500.00"),
      currency: "INR",
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    razorpayRefundProvider.fetchRefund.mockResolvedValue({
      id: "rfnd_existing_555",
      status: "processed",
      acquirer_data: { arn: "ARN-CONFIRMED-999" },
    });

    Order.findById.mockResolvedValue({ _id: new mongoose.Types.ObjectId(), save: jest.fn().mockResolvedValue(true) });
    Payment.findById.mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
    paymentRepository.finalizeRefundReservation.mockResolvedValue(true);

    const recon = await unifiedRefundOrchestratorService.reconcileRefundWithGateway(refundId);

    expect(recon.status).toBe("processed");
    expect(mockRefund.status).toBe("processed");
  });
});
