const mongoose = require("mongoose");
const VendorRecoveryObligation = require("../models/VendorRecoveryObligation");
const FINANCE_CONFIG = require("../config/finance.config");
const AppError = require("../errors/AppError");
const logger = require("../config/logger");

const toMinorUnits = (val) => {
  if (val === null || val === undefined) return 0;
  const num = Number(val?.toString ? val.toString() : String(val));
  return Math.round(num * 100);
};

const toDecimal128 = (minor) => {
  return mongoose.Types.Decimal128.fromString((minor / 100).toFixed(2));
};

/**
 * Vendor Recovery Sub-Ledger Service
 *
 * Implements Workstream F & Phase 2.2 Governance:
 * 1. Tracks separate recovery liabilities independently of ordinary wallet balances.
 * 2. Manages ₹25,000 ceiling threshold monitoring.
 * 3. Enforces BLOCKED_PENDING_CONTRACTUAL_APPROVAL gating on automated enforcement.
 */
class VendorRecoveryService {
  /**
   * Instantiates an auditable recovery obligation when a refund causes a vendor deficit
   */
  async recordRecoveryObligation({
    vendorId,
    orderId,
    refundId,
    returnRequestId = null,
    deficitAmountMinor,
    currency = "INR",
    session = null,
  }) {
    if (!vendorId || !orderId || !refundId) {
      throw new AppError("Vendor, order, and refund references are required for recovery obligation", 400, "INVALID_RECOVERY_PARAMS");
    }

    const minor = Number(deficitAmountMinor || 0);
    if (minor <= 0) {
      return null;
    }

    // Check for existing obligation
    const existing = await VendorRecoveryObligation.findOne({
      refundId,
      vendorId,
    }).session(session);

    if (existing) {
      return existing;
    }

    const decimalAmount = toDecimal128(minor);

    const obligation = new VendorRecoveryObligation({
      vendorId,
      orderId,
      refundId,
      returnRequestId,
      currency,
      originalDeficitAmount: decimalAmount,
      outstandingBalance: decimalAmount,
      recoveredAmount: mongoose.Types.Decimal128.fromString("0.00"),
      status: "active",
    });

    await obligation.save({ session });

    logger.info("Vendor recovery obligation recorded", {
      obligationId: obligation._id,
      vendorId,
      deficitMinor: minor,
    });

    // Evaluate ceiling threshold (₹25,000 = 2,500,000 paise)
    await this.evaluateRecoveryCeiling(vendorId, { session });

    return obligation;
  }

  /**
   * Evaluates aggregate unrecovered debt against the ₹25,000 ceiling
   */
  async evaluateRecoveryCeiling(vendorId, { session = null } = {}) {
    // Exclude disputed, unverified, reversed, or satisfied obligations
    const activeObligations = await VendorRecoveryObligation.find({
      vendorId,
      status: { $in: ["active", "recovering"] },
      "disputeDetails.isDisputed": { $ne: true },
    }).session(session);

    const totalUnrecoveredMinor = activeObligations.reduce((sum, ob) => {
      return sum + toMinorUnits(ob.outstandingBalance);
    }, 0);

    const ceiling = FINANCE_CONFIG.VENDOR_RECOVERY.CEILING_THRESHOLD_MINOR;
    const isBreached = totalUnrecoveredMinor >= ceiling;

    if (isBreached) {
      logger.warn("VENDOR_RECOVERY_CEILING_BREACHED", {
        vendorId,
        totalUnrecoveredMinor,
        ceilingMinor: ceiling,
        breachedAt: new Date(),
      });

      // Contractual gating check
      if (FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_LISTING_SUSPENSION) {
        // Gated: only executes if legally ratified
        const Product = require("../models/Product");
        await Product.updateMany(
          { vendorId, status: "active" },
          { $set: { status: "paused", suspensionReason: "RECOVERY_CEILING_BREACHED" } },
          { session }
        );
      } else {
        logger.info("Automated listing suspension blocked pending contractual approval", {
          vendorId,
          status: "BLOCKED_PENDING_CONTRACTUAL_APPROVAL",
        });
      }
    }

    return {
      totalUnrecoveredMinor,
      ceilingMinor: ceiling,
      isBreached,
      automatedSuspensionEnabled: FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_LISTING_SUSPENSION,
    };
  }

  /**
   * Checks if a vendor is permitted to execute withdrawal payouts
   */
  async assertPayoutPermitted(vendorId, { session = null } = {}) {
    const activeObligations = await VendorRecoveryObligation.countDocuments({
      vendorId,
      status: { $in: ["active", "recovering"] },
      "disputeDetails.isDisputed": { $ne: true },
    }).session(session);

    if (activeObligations > 0) {
      if (FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_PAYOUT_HOLD) {
        throw new AppError(
          "Vendor has active recovery obligations. Withdrawal payouts are on hold.",
          409,
          "VENDOR_RECOVERY_HOLD_ACTIVE"
        );
      } else {
        logger.warn("Payout hold active debt detected but enforcement is gated pending contractual approval", {
          vendorId,
          activeObligations,
          status: "BLOCKED_PENDING_CONTRACTUAL_APPROVAL",
        });
      }
    }

    return true;
  }

  /**
   * Intercepts maturing settlement earnings to pay down active obligations
   */
  async interceptSettlementForRecovery(
    vendorId,
    maturingAmountMinor,
    settlementId,
    { session = null } = {}
  ) {
    if (!FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_SETTLEMENT_OFFSET) {
      logger.info("Settlement offset blocked pending contractual approval", {
        vendorId,
        status: "BLOCKED_PENDING_CONTRACTUAL_APPROVAL",
      });
      return {
        interceptedMinor: 0,
        remainingEarningMinor: maturingAmountMinor,
        status: "BLOCKED_PENDING_CONTRACTUAL_APPROVAL",
      };
    }

    let remainingMaturing = maturingAmountMinor;
    let totalIntercepted = 0;
    const satisfied = [];

    const debts = await VendorRecoveryObligation.find({
      vendorId,
      status: { $in: ["active", "recovering"] },
      "disputeDetails.isDisputed": { $ne: true },
    })
      .sort({ createdAt: 1 })
      .session(session);

    for (const debt of debts) {
      if (remainingMaturing <= 0) break;

      const debtOutstanding = toMinorUnits(debt.outstandingBalance);
      const offsetAmount = Math.min(debtOutstanding, remainingMaturing);

      remainingMaturing -= offsetAmount;
      totalIntercepted += offsetAmount;

      const newOutstanding = debtOutstanding - offsetAmount;
      const currentRecovered = toMinorUnits(debt.recoveredAmount);
      const newRecovered = currentRecovered + offsetAmount;

      debt.outstandingBalance = toDecimal128(newOutstanding);
      debt.recoveredAmount = toDecimal128(newRecovered);
      debt.status = newOutstanding === 0 ? "satisfied" : "recovering";
      if (newOutstanding === 0) {
        debt.resolvedAt = new Date();
      }

      debt.recoveryAuditTrail.push({
        settlementId,
        recoveredAmount: toDecimal128(offsetAmount),
        journalId: `JRN-REC-${settlementId}-${debt._id}`,
        recoveredAt: new Date(),
        notes: `Automated settlement offset from settlement ${settlementId}`,
      });

      await debt.save({ session });
      satisfied.push({ debtId: debt._id, offsetAmount });
    }

    return {
      interceptedMinor: totalIntercepted,
      remainingEarningMinor: remainingMaturing,
      satisfied,
    };
  }

  /**
   * Query obligations for administrative and vendor views
   */
  async listObligations(filter = {}, { page = 1, limit = 20, session = null } = {}) {
    const skip = (Number(page) - 1) * Number(limit);
    const [obligations, total] = await Promise.all([
      VendorRecoveryObligation.find(filter)
        .populate("vendorId", "businessName storeName email")
        .populate("orderId", "orderNumber")
        .populate("refundId", "amount category status")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(Number(limit))
        .session(session)
        .lean(),
      VendorRecoveryObligation.countDocuments(filter).session(session),
    ]);

    return {
      obligations,
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit)),
    };
  }
}

module.exports = new VendorRecoveryService();

