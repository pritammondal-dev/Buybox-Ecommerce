const mongoose = require("mongoose");
const vendorRecoveryService = require("../src/services/vendor-recovery.service");
const VendorRecoveryObligation = require("../src/models/VendorRecoveryObligation");
const FINANCE_CONFIG = require("../src/config/finance.config");

jest.mock("../src/models/VendorRecoveryObligation");

describe("Vendor Recovery Sub-Ledger & Contractual Authority Gating", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("enforces contractual gating flags: all automated enforcement flags are strictly false", () => {
    expect(FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_LISTING_SUSPENSION).toBe(false);
    expect(FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_PAYOUT_HOLD).toBe(false);
    expect(FINANCE_CONFIG.VENDOR_RECOVERY.ENABLE_AUTOMATED_SETTLEMENT_OFFSET).toBe(false);
    expect(FINANCE_CONFIG.VENDOR_RECOVERY.CEILING_THRESHOLD_MINOR).toBe(2500000); // ₹25,000
  });

  it("calculates active unrecovered obligations and evaluates recovery ceiling", async () => {
    const vendorId = new mongoose.Types.ObjectId();

    // Mock finding obligations that sum to ₹30,000 (breaching the ₹25,000 ceiling)
    const mockObligations = [
      {
        _id: new mongoose.Types.ObjectId(),
        outstandingBalance: mongoose.Types.Decimal128.fromString("15000.00"),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        outstandingBalance: mongoose.Types.Decimal128.fromString("15000.00"),
      },
    ];

    VendorRecoveryObligation.find.mockReturnValue({
      session: jest.fn().mockResolvedValue(mockObligations),
    });

    const status = await vendorRecoveryService.evaluateRecoveryCeiling(vendorId);

    expect(status.totalUnrecoveredMinor).toBe(3000000); // ₹30,000
    expect(status.ceilingMinor).toBe(2500000); // ₹25,000
    expect(status.isBreached).toBe(true);
    expect(status.automatedSuspensionEnabled).toBe(false);
  });

  it("prevents automated payout hold when contractual feature flag is disabled", async () => {
    const vendorId = new mongoose.Types.ObjectId();

    VendorRecoveryObligation.countDocuments.mockReturnValue({
      session: jest.fn().mockResolvedValue(2), // 2 active debt obligations
    });

    // When ENABLE_AUTOMATED_PAYOUT_HOLD is false, assertPayoutPermitted returns true instead of throwing
    const allowed = await vendorRecoveryService.assertPayoutPermitted(vendorId);
    expect(allowed).toBe(true);
  });

  it("blocks automated settlement offset when contractual gating flag is disabled", async () => {
    const vendorId = new mongoose.Types.ObjectId();
    const maturingAmountMinor = 500000; // ₹5,000

    const result = await vendorRecoveryService.interceptSettlementForRecovery(
      vendorId,
      maturingAmountMinor,
      new mongoose.Types.ObjectId()
    );

    expect(result.interceptedMinor).toBe(0);
    expect(result.remainingEarningMinor).toBe(maturingAmountMinor);
    expect(result.status).toBe("BLOCKED_PENDING_CONTRACTUAL_APPROVAL");
  });
});
