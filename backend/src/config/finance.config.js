/**
 * Centralized Financial & Refund Configuration
 * Enforces integer minor units, recovery thresholds, and contractual feature gating.
 */

const FINANCE_CONFIG = Object.freeze({
  CURRENCY: "INR",
  MINOR_UNIT_SCALE: 100,

  REFUND_CATEGORIES: Object.freeze({
    CANCELLED_ORDER: "CANCELLED_ORDER",
    RETURNED_PRODUCT: "RETURNED_PRODUCT",
    NORMAL_REFUND: "NORMAL_REFUND",
  }),

  REFUND_STATUSES: Object.freeze({
    CREATED: "created",
    PENDING_REVIEW: "pending_review",
    APPROVED: "approved",
    QUEUED: "queued",
    PROCESSING: "processing",
    GATEWAY_PENDING: "gateway_pending",
    PROCESSED: "processed",
    FAILED: "failed",
    MANUAL_REVIEW: "manual_review",
    REJECTED: "rejected",
    CANCELLED: "cancelled",
  }),

  QUEUE_STATUSES: Object.freeze({
    NOT_QUEUED: "not_queued",
    QUEUED: "queued",
    PROCESSING: "processing",
    PAUSED: "paused",
    COMPLETED: "completed",
    FAILED: "failed",
  }),

  // Phase 2.2 Approved Business Decisions & Gated Enforcement
  VENDOR_RECOVERY: Object.freeze({
    // Approved ceiling: ₹25,000 = 2,500,000 paise in integer minor units
    CEILING_THRESHOLD_MINOR: 2500000,

    // Gated flags: BLOCKED_PENDING_CONTRACTUAL_APPROVAL
    // Set to true only after formal legal ratification of Merchant Terms of Service
    ENABLE_AUTOMATED_LISTING_SUSPENSION: false,
    ENABLE_AUTOMATED_PAYOUT_HOLD: false,
    ENABLE_AUTOMATED_SETTLEMENT_OFFSET: false,
  }),

  COD_POLICY: Object.freeze({
    ALLOWED_CHANNELS: Object.freeze(["bank_transfer", "upi"]),
    ALLOW_PROPRIETARY_WALLET_CREDIT: false,
    REQUIRE_IFSC_VALIDATION: true,
    REQUIRE_UPI_VPA_VERIFICATION: true,
    REQUIRE_DUAL_CONTROL_FINANCE_APPROVAL: true,
  }),

  OUTBOX_CONFIG: Object.freeze({
    MAX_INTERNAL_RETRIES: 3,
    INTERNAL_RETRY_BACKOFF_MS: [1000, 5000, 15000],
    GATEWAY_TIMEOUT_RECONCILIATION_INTERVALS_MS: [
      5 * 60 * 1000,    // 5 minutes
      15 * 60 * 1000,   // 15 minutes
      60 * 60 * 1000,   // 1 hour
      6 * 60 * 60 * 1000 // 6 hours
    ],
  }),
});

module.exports = FINANCE_CONFIG;

