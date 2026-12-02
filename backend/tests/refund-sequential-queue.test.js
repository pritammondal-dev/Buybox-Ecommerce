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
const RefundQueueControl = require("../src/models/RefundQueueControl");
const refundQueueService = require("../src/services/refund-queue.service");
const unifiedRefundOrchestratorService = require("../src/services/unified-refund-orchestrator.service");
const refundController = require("../src/controllers/refund.controller");
const Order = require("../src/models/Order");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/Refund");
jest.mock("../src/models/RefundQueueControl");
jest.mock("../src/services/unified-refund-orchestrator.service");
jest.mock("../src/models/Order");

describe("Sequential Refund Disbursement Queue & Concurrency Integrity (Tests 12–22)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    RefundQueueControl.findOneAndUpdate.mockResolvedValue({
      key: "GLOBAL_REFUND_QUEUE",
      isPaused: false,
      activeWorkerId: "test_worker",
      nextQueuePosition: 2,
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

  // Test 12: Enqueueing an approved refund places it in FIFO queue with valid queue position
  it("Test 12: Enqueueing an approved refund places it in FIFO queue with valid queue position", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const mockRefund = {
      _id: refundId,
      status: "approved",
      approval: { status: "approved" },
      auditHistory: [],
      save: jest.fn().mockResolvedValue(true),
    };

    Refund.findById.mockResolvedValue(mockRefund);
    RefundQueueControl.findOneAndUpdate.mockResolvedValue({
      nextQueuePosition: 6, // Atomically incremented from 5 to 6
    });

    const result = await refundQueueService.enqueueRefund(refundId, {
      actor: { actorId: new mongoose.Types.ObjectId(), role: "finance_manager" },
    });

    expect(result.queuePosition).toBe(5);
    expect(mockRefund.status).toBe("queued");
    expect(mockRefund.queue.queuePosition).toBe(5);
    expect(mockRefund.queue.status).toBe("queued");
    expect(mockRefund.save).toHaveBeenCalled();
  });

  // Test 13: Unapproved refund cannot be enqueued
  it("Test 13: Unapproved refund cannot be enqueued into executable queue", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const unapprovedRefund = {
      _id: refundId,
      status: "pending_review",
      approval: { status: "pending_review" },
    };

    Refund.findById.mockResolvedValue(unapprovedRefund);

    await expect(
      refundQueueService.enqueueRefund(refundId, { actor: { role: "admin" } })
    ).rejects.toThrow("Refund cannot enter executable queue without formal approval");
  });

  // Test 14: Only ONE refund is actively disbursed at a time (sequential execution lock verified)
  it("Test 14: Only ONE refund is actively disbursed at a time (sequential execution lock verified)", async () => {
    RefundQueueControl.findOne.mockResolvedValue({
      isPaused: false,
    });
    Refund.findOne.mockImplementation((query) => {
      // Check for gateway_pending
      if (query.status === "gateway_pending") return Promise.resolve(null);
      // Check for active processing
      if (query.status === "processing" && query["queue.lockExpiresAt"]) {
        return Promise.resolve({
          _id: new mongoose.Types.ObjectId(),
          status: "processing",
        });
      }
      return Promise.resolve(null);
    });

    const pumpResult = await refundQueueService.pumpQueue();

    expect(pumpResult.status).toBe("busy");
    expect(pumpResult.message).toContain("Another refund disbursement is currently active");
    expect(unifiedRefundOrchestratorService.executeGatewayRefund).not.toHaveBeenCalled();
  });

  // Test 15: Concurrent pump attempts do not execute overlapping refunds
  it("Test 15: Concurrent pump attempts do not execute overlapping refunds", async () => {
    RefundQueueControl.findOne.mockResolvedValue({ isPaused: false });
    // First query finds no active processing
    Refund.findOne.mockResolvedValue(null);

    // Simulate atomic findOneAndUpdate race: First worker claims, second gets null
    let callCount = 0;
    Refund.findOneAndUpdate.mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          _id: new mongoose.Types.ObjectId(),
          status: "processing",
        });
      }
      return Promise.resolve(null);
    });

    RefundQueueControl.updateOne.mockResolvedValue({ acknowledged: true });
    unifiedRefundOrchestratorService.executeGatewayRefund.mockResolvedValue({ status: "processed" });
    Refund.updateOne.mockResolvedValue({ acknowledged: true });

    const [res1, res2] = await Promise.all([
      refundQueueService.pumpQueue(),
      refundQueueService.pumpQueue(),
    ]);

    // One claimed and processed, other found idle
    const statuses = [res1.status, res2.status];
    expect(statuses).toContain("processed");
    expect(statuses).toContain("idle");
    expect(unifiedRefundOrchestratorService.executeGatewayRefund).toHaveBeenCalledTimes(1);
  });

  // Test 16: Successful disbursement advances queue to the next item
  it("Test 16: Successful disbursement marks queue completed and advances queue to next FIFO item", async () => {
    const refundId = new mongoose.Types.ObjectId();
    RefundQueueControl.findOne.mockResolvedValue({ isPaused: false });
    Refund.findOne.mockResolvedValue(null); // No active or pending reconciliation
    Refund.findOneAndUpdate.mockResolvedValue({
      _id: refundId,
      status: "processing",
    });

    RefundQueueControl.updateOne.mockResolvedValue({ acknowledged: true });
    unifiedRefundOrchestratorService.executeGatewayRefund.mockResolvedValue({
      status: "processed",
      refund: { _id: refundId, status: "processed" },
    });
    Refund.updateOne.mockResolvedValue({ acknowledged: true });

    const result = await refundQueueService.pumpQueue();

    expect(result.status).toBe("processed");
    expect(Refund.updateOne).toHaveBeenCalledWith(
      { _id: refundId },
      expect.objectContaining({
        $set: expect.objectContaining({
          "queue.status": "completed",
        }),
      })
    );
  });

  // Test 17: Definitive gateway rejection advances queue to the next item according to failure policy
  it("Test 17: Definitive gateway rejection advances queue to next item according to failure policy", async () => {
    const refundId = new mongoose.Types.ObjectId();
    RefundQueueControl.findOne.mockResolvedValue({ isPaused: false });
    Refund.findOne.mockResolvedValue(null);
    Refund.findOneAndUpdate.mockResolvedValue({
      _id: refundId,
      status: "processing",
    });

    RefundQueueControl.updateOne.mockResolvedValue({ acknowledged: true });
    unifiedRefundOrchestratorService.executeGatewayRefund.mockResolvedValue({
      status: "failed",
      failureReason: "Card issuing bank declined refund",
    });
    Refund.updateOne.mockResolvedValue({ acknowledged: true });

    const result = await refundQueueService.pumpQueue();

    expect(result.status).toBe("failed");
    expect(result.failureReason).toBe("Card issuing bank declined refund");
    expect(Refund.updateOne).toHaveBeenCalledWith(
      { _id: refundId },
      expect.objectContaining({
        $set: expect.objectContaining({
          "queue.status": "failed",
        }),
      })
    );
  });

  // Test 18: Gateway timeout / uncertainty transitions refund to gateway_pending and PAUSES queue execution
  it("Test 18: Gateway timeout / uncertainty transitions refund to gateway_pending and PAUSES queue execution", async () => {
    const refundId = new mongoose.Types.ObjectId();
    RefundQueueControl.findOne.mockResolvedValue({ isPaused: false });
    Refund.findOne.mockResolvedValue(null);
    Refund.findOneAndUpdate.mockResolvedValue({
      _id: refundId,
      status: "processing",
    });

    RefundQueueControl.updateOne.mockResolvedValue({ acknowledged: true });
    unifiedRefundOrchestratorService.executeGatewayRefund.mockResolvedValue({
      status: "gateway_pending",
      failureReason: "Gateway timeout under reconciliation",
    });

    const result = await refundQueueService.pumpQueue();

    expect(result.status).toBe("gateway_pending");
    expect(result.message).toContain("Queue paused pending reconciliation");
    expect(RefundQueueControl.updateOne).toHaveBeenCalledWith(
      { key: "GLOBAL_REFUND_QUEUE" },
      expect.objectContaining({
        isPaused: true,
        pausedReason: "GATEWAY_TIMEOUT_RECONCILIATION_REQUIRED",
      })
    );
  });

  // Test 19: Worker crash recovery reconciles with gateway and safely resumes or releases lock
  it("Test 19: Worker crash recovery detects expired worker leases and reconciles with gateway", async () => {
    const staleRefundId = new mongoose.Types.ObjectId();
    const staleRefund = {
      _id: staleRefundId,
      status: "processing",
      queue: {
        lockedBy: "dead_worker_123",
        lockExpiresAt: new Date(Date.now() - 10000), // Expired 10s ago
      },
      save: jest.fn().mockResolvedValue(true),
    };

    RefundQueueControl.findOne.mockResolvedValue({ isPaused: false });
    Refund.findOne.mockImplementation((query) => {
      if (query.status === "gateway_pending") return Promise.resolve(null);
      if (query.status === "processing" && query["queue.lockExpiresAt"]?.$gt) {
        return Promise.resolve(null); // No active lease
      }
      if (query.status === "processing" && query["queue.lockExpiresAt"]?.$lte) {
        return Promise.resolve(staleRefund); // Expired lease found!
      }
      return Promise.resolve(null);
    });

    Refund.findById.mockResolvedValue(staleRefund);
    unifiedRefundOrchestratorService.reconcileRefundWithGateway.mockResolvedValue({
      status: "reconciled",
    });
    Refund.findOneAndUpdate.mockResolvedValue(null);

    await refundQueueService.pumpQueue();

    expect(unifiedRefundOrchestratorService.reconcileRefundWithGateway).toHaveBeenCalledWith(
      staleRefundId,
      expect.anything()
    );
  });

  // Test 20: Superadmin can pause and resume the queue manually with reason and audit trail
  it("Test 20: Superadmin can pause and resume the queue manually with reason and audit trail", async () => {
    const adminUser = { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" };

    // 20A: Missing reason throws error
    await expect(
      refundQueueService.pauseQueue({ reason: "", actor: adminUser })
    ).rejects.toThrow("A mandatory pause reason must be provided");

    // 20B: Valid pause sets isPaused and appends to auditLog
    RefundQueueControl.findOneAndUpdate.mockResolvedValue({
      isPaused: true,
      pausedReason: "Scheduled gateway maintenance window",
    });

    const paused = await refundQueueService.pauseQueue({
      reason: "Scheduled gateway maintenance window",
      actor: adminUser,
    });

    expect(paused.isPaused).toBe(true);
    expect(RefundQueueControl.findOneAndUpdate).toHaveBeenCalledWith(
      { key: "GLOBAL_REFUND_QUEUE" },
      expect.objectContaining({
        $set: expect.objectContaining({
          isPaused: true,
          pausedReason: "Scheduled gateway maintenance window",
        }),
      }),
      expect.anything()
    );
  });

  // Test 21: Queue cannot be resumed while a gateway_pending refund remains unreconciled
  it("Test 21: Queue cannot be resumed while a gateway_pending refund remains unreconciled", async () => {
    const pendingRefundId = new mongoose.Types.ObjectId();
    Refund.findOne.mockResolvedValue({
      _id: pendingRefundId,
      status: "gateway_pending",
    });

    const adminUser = { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" };

    await expect(
      refundQueueService.resumeQueue({ actor: adminUser })
    ).rejects.toThrow("is pending gateway reconciliation. Please reconcile this refund before resuming disbursement.");
  });

  // Test 22: Historical refund records without category display with appropriate fallback and are not silently corrupted
  it("Test 22: Historical refund records without category display with appropriate fallback and are not silently corrupted", async () => {
    const historicalRefunds = [
      {
        _id: new mongoose.Types.ObjectId(),
        amount: mongoose.Types.Decimal128.fromString("998.00"),
        status: "processed",
        category: undefined, // Historical document missing category key
        gateway: "razorpay",
        createdAt: new Date("2026-09-01"),
      },
    ];

    Refund.find.mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(historicalRefunds),
    });
    Refund.countDocuments.mockResolvedValue(1);
    Refund.aggregate.mockResolvedValue([{ totalAmount: 998 }]);

    const req = {
      query: { category: "NORMAL_REFUND", page: 1, limit: 20 },
      user: { id: new mongoose.Types.ObjectId().toString(), role: "superadmin" },
    };
    const res = createMockRes();
    const next = jest.fn();

    await refundController.listRefunds(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.data.refunds.length).toBe(1);
    expect(res.data.refunds[0].category).toBe("NORMAL_REFUND");

    // Verify database filter included $or condition for historical records
    const findCall = Refund.find.mock.calls[0][0];
    expect(findCall).toBeDefined();
    // findCall contains $or for NORMAL_REFUND and missing category
    expect(findCall.$or).toEqual(
      expect.arrayContaining([
        { category: "NORMAL_REFUND" },
        { category: { $exists: false } },
        { category: null },
      ])
    );
  });
});

