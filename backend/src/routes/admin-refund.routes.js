const express = require("express");
const refundController = require("../controllers/refund.controller");
const { authenticateAdministrator } = require("../middlewares/authentication.middleware");
const { requirePermissions } = require("../middlewares/authorization.middleware");
const { PERMISSIONS } = require("../constants/permissions.constants");

const router = express.Router();

router.use(authenticateAdministrator);

// 1. List categorized refunds with filters & metrics
router.get(
  "/",
  requirePermissions(PERMISSIONS.REFUNDS_VIEW, PERMISSIONS.PAYMENTS_READ),
  refundController.listRefunds
);

// 2. Sequential Queue Dashboard & Controls (Must precede /:id)
router.get(
  "/queue/status",
  requirePermissions(PERMISSIONS.REFUNDS_VIEW, PERMISSIONS.PAYMENTS_READ),
  refundController.getQueueStatus
);

router.post(
  "/queue/pause",
  requirePermissions(PERMISSIONS.FINANCE_MANAGE, PERMISSIONS.REFUNDS_APPROVE),
  refundController.pauseQueue
);

router.post(
  "/queue/resume",
  requirePermissions(PERMISSIONS.FINANCE_MANAGE, PERMISSIONS.REFUNDS_APPROVE),
  refundController.resumeQueue
);

// 3. Create discretionary normal refund
router.post(
  "/normal",
  requirePermissions(PERMISSIONS.REFUNDS_CREATE, PERMISSIONS.PAYMENTS_MANAGE),
  refundController.createRefund
);

// 4. Get detailed refund with allocations, complete 8-section audit payload
router.get(
  "/:id",
  requirePermissions(PERMISSIONS.REFUNDS_VIEW, PERMISSIONS.PAYMENTS_READ),
  refundController.getRefundById
);

// 5. Approve pending review / manual review refund (Enforces Anti-Self-Approval & Enqueues)
router.post(
  "/:id/approve",
  requirePermissions(PERMISSIONS.REFUNDS_APPROVE, PERMISSIONS.PAYMENTS_MANAGE),
  refundController.approveRefund
);

// 6. Reject pending refund application (Mandatory reason, releases reservation)
router.post(
  "/:id/reject",
  requirePermissions(PERMISSIONS.REFUNDS_APPROVE, PERMISSIONS.PAYMENTS_MANAGE),
  refundController.rejectRefund
);

// 7. Flag refund for manual review
router.post(
  "/:id/manual-review",
  requirePermissions(PERMISSIONS.REFUNDS_APPROVE, PERMISSIONS.PAYMENTS_MANAGE),
  refundController.manualReviewRefund
);

// 8. Reconcile uncertain refund with gateway
router.post(
  "/:id/reconcile",
  requirePermissions(PERMISSIONS.FINANCE_MANAGE, PERMISSIONS.REFUNDS_APPROVE),
  refundController.reconcileRefund
);

module.exports = router;
