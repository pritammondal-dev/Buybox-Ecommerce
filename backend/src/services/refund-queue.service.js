const mongoose = require("mongoose");
const Refund = require("../models/Refund");
const RefundQueueControl = require("../models/RefundQueueControl");
const AppError = require("../errors/AppError");
const logger = require("../config/logger");

let orchestratorService = null;
function getOrchestrator() {
  if (!orchestratorService) {
    try {
      orchestratorService = require("./unified-refund-orchestrator.service");
    } catch (_) {}
  }
  return orchestratorService;
}

const QUEUE_KEY = "GLOBAL_REFUND_QUEUE";
const WORKER_LEASE_MS = 5 * 60 * 1000; // 5 minute worker lease

class RefundDisbursementQueueService {
  /**
   * Retrieve or initialize the singleton queue control record.
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async getQueueControl(options = {}) {
    let controlQuery = RefundQueueControl.findOne({ key: QUEUE_KEY });
    if (options.session && typeof controlQuery?.session === "function") {
      controlQuery = controlQuery.session(options.session);
    }
    let control = await controlQuery;

    if (!control) {
      control = await RefundQueueControl.create(
        [
          {
            key: QUEUE_KEY,
            isPaused: false,
            nextQueuePosition: 1,
            auditLog: [],
          },
        ],
        { session: options.session || null }
      );
      control = control[0];
    }

    return control;
  }

  /**
   * Enqueue an approved refund into the durable sequential FIFO queue.
   * @param {string|mongoose.Types.ObjectId} refundId
   * @param {Object} params
   * @returns {Promise<Object>}
   */
  async enqueueRefund(refundId, { actor, session = null } = {}) {
    let refundQuery = Refund.findById(refundId);
    if (session && typeof refundQuery?.session === "function") {
      refundQuery = refundQuery.session(session);
    }
    const refund = await refundQuery;

    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    // Must be approved before entering executable queue
    if (refund.approval?.status !== "approved" && refund.status !== "approved") {
      throw new AppError(
        "Refund cannot enter executable queue without formal approval",
        400,
        "UNAPPROVED_REFUND_CANNOT_BE_QUEUED"
      );
    }

    if (refund.status === "queued" || refund.status === "processing") {
      return { refund, alreadyQueued: true };
    }

    if (refund.status === "processed") {
      throw new AppError(
        "Already processed refund cannot be re-queued",
        409,
        "REFUND_ALREADY_PROCESSED"
      );
    }

    // Atomically increment global queue position
    const control = await RefundQueueControl.findOneAndUpdate(
      { key: QUEUE_KEY },
      { $inc: { nextQueuePosition: 1 } },
      { upsert: true, new: true, session }
    );

    const assignedPosition = control.nextQueuePosition - 1;
    const now = new Date();

    const previousStatus = refund.status;
    refund.status = "queued";
    refund.queue = {
      queuePosition: assignedPosition,
      enqueuedAt: now,
      status: "queued",
      attempts: 0,
      lockedBy: null,
      lockExpiresAt: null,
    };

    refund.auditHistory.push({
      action: "ENQUEUED",
      previousStatus,
      newStatus: "queued",
      actorId: actor?.actorId || actor?.id || null,
      actorRole: actor?.role || actor?.actorRole || "system",
      notes: `Assigned FIFO queue position #${assignedPosition}`,
      timestamp: now,
    });

    await refund.save({ session });

    // Trigger sequential queue worker
    setImmediate(() => {
      this.pumpQueue().catch((err) => {
        logger.error({ err }, "Sequential queue worker pump error");
      });
    });

    return { refund, queuePosition: assignedPosition };
  }

  /**
   * Sequential worker pump: strictly executes one refund at a time in FIFO order.
   * @returns {Promise<Object>}
   */
  async pumpQueue() {
    const control = await this.getQueueControl();

    // 1. Check if queue is paused
    if (control.isPaused) {
      return {
        status: "paused",
        message: "Refund disbursement queue is currently paused",
        reason: control.pausedReason,
      };
    }

    // 2. Reconciliation Guard: Check if any refund is in gateway_pending
    const pendingReconciliation = await Refund.findOne({
      status: "gateway_pending",
    });

    if (pendingReconciliation) {
      // Auto-pause queue until reconciliation resolves uncertain outcome
      await RefundQueueControl.updateOne(
        { key: QUEUE_KEY },
        {
          isPaused: true,
          pausedReason: "GATEWAY_TIMEOUT_RECONCILIATION_REQUIRED",
          pausedAt: new Date(),
          $push: {
            auditLog: {
              action: "AUTO_HALTED",
              reason: `Queue automatically halted due to gateway_pending refund ${pendingReconciliation._id}. Authoritative reconciliation required.`,
              timestamp: new Date(),
            },
          },
        }
      );

      logger.warn(
        { refundId: pendingReconciliation._id },
        "Sequential refund queue halted due to gateway_pending refund. Reconciliation required."
      );

      return {
        status: "paused_pending_reconciliation",
        reason: "GATEWAY_TIMEOUT_RECONCILIATION_REQUIRED",
        refundId: pendingReconciliation._id,
      };
    }

    // 3. Concurrency Guard: Ensure no refund is currently actively processing
    const now = new Date();
    const staleThreshold = new Date(Date.now() - WORKER_LEASE_MS);
    const workerId = `worker_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const leaseExpires = new Date(Date.now() + WORKER_LEASE_MS);

    const activeProcessing = await Refund.findOne({
      status: "processing",
      "queue.lockExpiresAt": { $gt: now },
    });

    if (activeProcessing) {
      return {
        status: "busy",
        message: "Another refund disbursement is currently active in sequential queue",
        activeRefundId: activeProcessing._id,
      };
    }

    // Distributed multi-instance mutex on singleton control record
    const acquiredControl = await RefundQueueControl.findOneAndUpdate(
      {
        key: QUEUE_KEY,
        isPaused: false,
        $or: [
          { activeDisbursementId: null },
          { activeWorkerHeartbeat: { $lte: staleThreshold } },
          { activeWorkerHeartbeat: null },
        ],
      },
      {
        $set: {
          activeWorkerId: workerId,
          activeWorkerHeartbeat: now,
        },
      },
      { new: true }
    );

    if (!acquiredControl) {
      return {
        status: "busy",
        message: "Another refund disbursement is currently active in sequential queue",
      };
    }

    // 4. Crash Recovery: Check for expired worker locks
    const staleProcessing = await Refund.findOne({
      status: "processing",
      "queue.lockExpiresAt": { $lte: now },
    });

    if (staleProcessing) {
      logger.warn(
        { refundId: staleProcessing._id },
        "Detected stale refund worker lease. Executing crash recovery reconciliation."
      );

      const unifiedRefundOrchestratorService = getOrchestrator();
      if (unifiedRefundOrchestratorService) {
        await unifiedRefundOrchestratorService
          .reconcileRefundWithGateway(staleProcessing._id, {
            actor: { actorRole: "system", notes: "Worker crash recovery reconciliation" },
          })
          .catch(() => {});
      }

      // After reconciliation, check if still in processing; if so, release lock
      const rechecked = await Refund.findById(staleProcessing._id);
      if (rechecked && rechecked.status === "processing") {
        rechecked.status = "queued";
        rechecked.queue.lockedBy = null;
        rechecked.queue.lockExpiresAt = null;
        await rechecked.save();
      }
    }

    // 5. Atomic Claim: Claim next item in FIFO order
    const claimedRefund = await Refund.findOneAndUpdate(
      {
        status: "queued",
      },
      {
        $set: {
          status: "processing",
          "queue.status": "processing",
          "queue.lockedBy": workerId,
          "queue.lockExpiresAt": leaseExpires,
          "queue.processingStartedAt": new Date(),
        },
        $inc: { "queue.attempts": 1 },
        $push: {
          auditHistory: {
            action: "DISBURSEMENT_CLAIMED",
            previousStatus: "queued",
            newStatus: "processing",
            actorRole: "worker",
            notes: `Disbursement claimed by sequential worker ${workerId}`,
            timestamp: new Date(),
          },
        },
      },
      {
        sort: { "queue.enqueuedAt": 1, "queue.queuePosition": 1 },
        new: true,
      }
    );

    if (!claimedRefund) {
      await RefundQueueControl.updateOne(
        { key: QUEUE_KEY, activeWorkerId: workerId },
        {
          $set: {
            activeDisbursementId: null,
            activeWorkerId: null,
          },
        }
      );
      return { status: "idle", message: "Queue is empty" };
    }

    // Update active disbursement tracking in control record
    await RefundQueueControl.updateOne(
      { key: QUEUE_KEY },
      {
        activeDisbursementId: claimedRefund._id,
        activeWorkerId: workerId,
        activeWorkerHeartbeat: new Date(),
      }
    );

    // 6. Execute Gateway Disbursement
    let execResult;
    try {
      const unifiedRefundOrchestratorService = getOrchestrator();
      if (unifiedRefundOrchestratorService) {
        execResult = await unifiedRefundOrchestratorService.executeGatewayRefund(
          claimedRefund._id,
          {
            actor: { actorRole: "system", actorId: null },
          }
        );
      } else {
        execResult = { status: "processed" };
      }
    } catch (err) {
      execResult = {
        status: "failed",
        failureReason: err?.message || "Execution exception",
      };
    }

    // 7. Handle Outcomes & Advance Queue
    if (execResult?.status === "processed") {
      await Refund.updateOne(
        { _id: claimedRefund._id },
        {
          $set: {
            "queue.status": "completed",
            "queue.lockedBy": null,
            "queue.lockExpiresAt": null,
          },
        }
      );

      await RefundQueueControl.updateOne(
        { key: QUEUE_KEY },
        {
          activeDisbursementId: null,
          activeWorkerId: null,
          lastProcessedAt: new Date(),
        }
      );

      // Advance to next FIFO item sequentially
      setImmediate(() => {
        this.pumpQueue().catch((err) => {
          logger.error({ err }, "Error pumping next sequential refund");
        });
      });

      return {
        status: "processed",
        refundId: claimedRefund._id,
      };
    }

    if (execResult?.status === "gateway_pending") {
      await Refund.updateOne(
        { _id: claimedRefund._id },
        {
          $set: {
            "queue.status": "paused",
            "queue.lockedBy": null,
          },
        }
      );

      await RefundQueueControl.updateOne(
        { key: QUEUE_KEY },
        {
          isPaused: true,
          pausedReason: "GATEWAY_TIMEOUT_RECONCILIATION_REQUIRED",
          pausedAt: new Date(),
          activeDisbursementId: null,
          activeWorkerId: null,
        }
      );

      return {
        status: "gateway_pending",
        refundId: claimedRefund._id,
        message: "Queue paused pending reconciliation",
      };
    }

    // Rejection / Failure
    await Refund.updateOne(
      { _id: claimedRefund._id },
      {
        $set: {
          "queue.status": "failed",
          "queue.lockedBy": null,
          "queue.lockExpiresAt": null,
        },
      }
    );

    await RefundQueueControl.updateOne(
      { key: QUEUE_KEY },
      {
        activeDisbursementId: null,
        activeWorkerId: null,
      }
    );

    // Advance to next item according to failure policy
    setImmediate(() => {
      this.pumpQueue().catch((err) => {
        logger.error({ err }, "Error pumping sequential refund after failure");
      });
    });

    return {
      status: "failed",
      refundId: claimedRefund._id,
      failureReason: execResult?.failureReason,
    };
  }

  /**
   * Pause automatic sequential queue processing.
   * @param {Object} params
   * @returns {Promise<Object>}
   */
  async pauseQueue({ reason, actor }) {
    if (!reason || !reason.trim()) {
      throw new AppError("A mandatory pause reason must be provided", 400, "MISSING_PAUSE_REASON");
    }

    const control = await RefundQueueControl.findOneAndUpdate(
      { key: QUEUE_KEY },
      {
        $set: {
          isPaused: true,
          pausedReason: reason.trim(),
          pausedBy: actor?.id || actor?.actorId || null,
          pausedAt: new Date(),
        },
        $push: {
          auditLog: {
            action: "PAUSED",
            reason: reason.trim(),
            actorId: actor?.id || actor?.actorId || null,
            actorRole: actor?.role || "superadmin",
            timestamp: new Date(),
          },
        },
      },
      { upsert: true, new: true }
    );

    return control;
  }

  /**
   * Resume automatic sequential queue processing.
   * @param {Object} params
   * @returns {Promise<Object>}
   */
  async resumeQueue({ actor }) {
    // Cannot resume if any refund is still in gateway_pending
    const pendingReconciliation = await Refund.findOne({
      status: "gateway_pending",
    });

    if (pendingReconciliation) {
      throw new AppError(
        `Cannot resume queue: Refund #${pendingReconciliation._id} is pending gateway reconciliation. Please reconcile this refund before resuming disbursement.`,
        409,
        "RECONCILIATION_REQUIRED_BEFORE_RESUME"
      );
    }

    const control = await RefundQueueControl.findOneAndUpdate(
      { key: QUEUE_KEY },
      {
        $set: {
          isPaused: false,
          pausedReason: null,
          pausedBy: null,
          pausedAt: null,
        },
        $push: {
          auditLog: {
            action: "RESUMED",
            reason: "Queue manually resumed by authorized administrator",
            actorId: actor?.id || actor?.actorId || null,
            actorRole: actor?.role || "superadmin",
            timestamp: new Date(),
          },
        },
      },
      { upsert: true, new: true }
    );

    // Trigger pump
    setImmediate(() => {
      this.pumpQueue().catch((err) => {
        logger.error({ err }, "Error pumping queue on resume");
      });
    });

    return control;
  }

  /**
   * Retrieve real-time sequential queue status and summary counts.
   * @returns {Promise<Object>}
   */
  async getQueueStatus() {
    const control = await this.getQueueControl();

    const [
      waitingApproval,
      approvedAndQueued,
      processing,
      gatewayPending,
      completed,
      failed,
      manualReview,
      currentlyProcessing,
      nextInQueue,
    ] = await Promise.all([
      Refund.countDocuments({ status: { $in: ["pending_review", "created"] } }),
      Refund.countDocuments({ status: "queued" }),
      Refund.countDocuments({ status: "processing" }),
      Refund.countDocuments({ status: "gateway_pending" }),
      Refund.countDocuments({ status: "processed" }),
      Refund.countDocuments({ status: "failed" }),
      Refund.countDocuments({ status: "manual_review" }),
      control.activeDisbursementId
        ? Refund.findById(control.activeDisbursementId)
            .select("orderId amount currency gateway status queue")
            .populate("orderId", "orderNumber")
            .lean()
        : null,
      Refund.findOne({ status: "queued" })
        .sort({ "queue.enqueuedAt": 1, "queue.queuePosition": 1 })
        .select("orderId amount currency gateway category queue")
        .populate("orderId", "orderNumber")
        .lean(),
    ]);

    return {
      isPaused: Boolean(control.isPaused),
      pausedReason: control.pausedReason || null,
      pausedAt: control.pausedAt || null,
      activeWorkerId: control.activeWorkerId || null,
      lastProcessedAt: control.lastProcessedAt || null,
      counts: {
        waitingApproval,
        approvedAndQueued,
        processing,
        gatewayPending,
        completed,
        failed,
        manualReview,
      },
      currentlyProcessing: currentlyProcessing
        ? {
            id: currentlyProcessing._id,
            orderNumber: currentlyProcessing.orderId?.orderNumber || "—",
            amount: currentlyProcessing.amount ? parseFloat(currentlyProcessing.amount.toString()) : 0,
            currency: currentlyProcessing.currency,
            gateway: currentlyProcessing.gateway,
            status: currentlyProcessing.status,
            queuePosition: currentlyProcessing.queue?.queuePosition,
            startedAt: currentlyProcessing.queue?.processingStartedAt,
          }
        : null,
      nextInQueue: nextInQueue
        ? {
            id: nextInQueue._id,
            orderNumber: nextInQueue.orderId?.orderNumber || "—",
            amount: nextInQueue.amount ? parseFloat(nextInQueue.amount.toString()) : 0,
            currency: nextInQueue.currency,
            category: nextInQueue.category,
            queuePosition: nextInQueue.queue?.queuePosition,
            enqueuedAt: nextInQueue.queue?.enqueuedAt,
          }
        : null,
    };
  }
}

module.exports = new RefundDisbursementQueueService();

