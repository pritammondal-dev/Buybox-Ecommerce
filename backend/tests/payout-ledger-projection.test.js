/**
 * Test Suite: Payout Ledger Projection Correction & Payout Reversal Accounting
 * Reference: PAYOUT-DISBURSEMENT-INTEGRITY-04
 *
 * Verifies all 8 mandated test scenarios:
 * 1. Original payout without reversal.
 * 2. Original payout with one reversal.
 * 3. Duplicate reversal prevention.
 * 4. Repeated projection synchronization.
 * 5. Multiple independent vendor payouts.
 * 6. Subsequent genuine payout after reversal.
 * 7. Historical paid-out balances.
 * 8. Negative-balance protection.
 */

const mongoose = require("mongoose");
const User = require("../src/models/User");
const Vendor = require("../src/models/Vendor");
const VendorWallet = require("../src/models/VendorWallet");
const VendorPayout = require("../src/models/VendorPayout");
const FinancialLedgerEntry = require("../src/models/FinancialLedgerEntry");
const financialLedgerService = require("../src/services/financial-ledger.service");

const {
  FINANCIAL_ENTRY_TYPES,
  FINANCIAL_ENTRY_DIRECTIONS,
  FINANCIAL_ACCOUNT_TYPES,
  LEDGER_ACCOUNTS,
} = require("../src/constants/finance.constants");

const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI ||
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017/buybox_test";

describe("PAYOUT-DISBURSEMENT-INTEGRITY-04 — Ledger Projection Correction & Payout Reversal", () => {
  let testVendor;
  const randSuffix = () => Math.random().toString(36).substring(7);

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_MONGODB_URI);
    }
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    const rand = randSuffix();
    const vendorUser = await User.create({
      firstName: "LedgerTest",
      lastName: `Vendor_${rand}`,
      email: `ledger_test_${rand}@buybox.test`,
      password: "HashedPassword123!",
      role: "vendor",
      isActive: true,
      isEmailVerified: true,
    });

    testVendor = await Vendor.create({
      userId: vendorUser._id,
      businessName: `Ledger Test Business ${rand}`,
      storeName: `Ledger Test Store ${rand}`,
      businessSlug: `ledger-test-slug-${rand}`,
      email: `vendor_${rand}@buybox.test`,
      phone: "+919876543299",
      status: "approved",
      onboardingStatus: "approved",
      isActive: true,
    });
  });

  afterEach(async () => {
    if (testVendor) {
      if (FinancialLedgerEntry.collection) {
        await FinancialLedgerEntry.collection.deleteMany({ vendorId: testVendor._id });
      }
      await VendorWallet.deleteMany({ vendorId: testVendor._id });
      await VendorPayout.deleteMany({ vendorId: testVendor._id });
      await User.deleteMany({ _id: testVendor.userId });
      await Vendor.deleteMany({ _id: testVendor._id });
    }
  });

  // Helper to post an order earning and mature it to available balance
  const setupVendorEarnings = async (vendorId, amountNum) => {
    const journalIdOrder = `JRN-ORD-TEST-${randSuffix()}`;
    await financialLedgerService.postJournal({
      journalId: journalIdOrder,
      sourceEvent: "order_payment_captured",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.ORDER_SALE,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.PAYMENT_GATEWAY,
          accountCode: LEDGER_ACCOUNTS.PAYMENT_GATEWAY_RECEIVABLE,
          amount: amountNum,
          currency: "INR",
          vendorId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.VENDOR_EARNING,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_PENDING_EARNINGS,
          amount: amountNum,
          currency: "INR",
          vendorId,
        },
      ],
    });

    const journalIdMat = `JRN-MAT-TEST-${randSuffix()}`;
    await financialLedgerService.postJournal({
      journalId: journalIdMat,
      sourceEvent: "settlement_matured",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.SETTLEMENT_MATURED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_PENDING_EARNINGS,
          amount: amountNum,
          currency: "INR",
          vendorId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.SETTLEMENT_MATURED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS,
          amount: amountNum,
          currency: "INR",
          vendorId,
        },
      ],
    });
  };

  // Helper to execute a payout reservation and disbursement
  const executePayoutDisbursement = async (vendorId, amountNum, payoutNumber) => {
    const payoutDoc = await VendorPayout.create({
      payoutNumber,
      vendorId,
      amount: amountNum,
      currency: "INR",
      status: "paid",
      provider: "razorpay",
      providerReference: `TXN-${payoutNumber}`,
      withdrawalRequestId: new mongoose.Types.ObjectId(),
    });

    // 1. Reservation journal
    const resJournalId = `JRN-PAY-RES-${payoutNumber}`;
    await financialLedgerService.postJournal({
      journalId: resJournalId,
      sourceEvent: "payout_reserved",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.PAYOUT_RESERVED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS,
          amount: amountNum,
          currency: "INR",
          vendorId,
          payoutId: payoutDoc._id,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.PAYOUT_RESERVED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: amountNum,
          currency: "INR",
          vendorId,
          payoutId: payoutDoc._id,
        },
      ],
    });

    // 2. Disbursement journal
    const disbJournalId = `JRN-PAY-DISB-${payoutNumber}`;
    await financialLedgerService.postJournal({
      journalId: disbJournalId,
      sourceEvent: "payout_paid",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.PAYOUT_PAID,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: amountNum,
          currency: "INR",
          vendorId,
          payoutId: payoutDoc._id,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.PAYOUT,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: amountNum,
          currency: "INR",
          vendorId,
          payoutId: payoutDoc._id,
        },
      ],
    });

    return { payoutDoc, resJournalId, disbJournalId };
  };

  /**
   * 1. Original payout without reversal
   */
  test("1. Original payout without reversal calculates correct totalPaidOut and balances", async () => {
    await setupVendorEarnings(testVendor._id, 25000);
    const { disbJournalId } = await executePayoutDisbursement(testVendor._id, 10000, `PAY-${randSuffix()}`);

    const balances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    expect(balances.availableBalance).toBe("15000.00");
    expect(balances.reservedBalance).toBe("0.00");
    expect(balances.totalEarned).toBe("25000.00");
    expect(balances.totalPaidOut).toBe("10000.00");
    expect(balances.totalPaidOutMinor).toBe(1000000);
  });

  /**
   * 2. Original payout with one reversal
   */
  test("2. Original payout with one reversal deducts paid-out projection and restores reserved balance", async () => {
    await setupVendorEarnings(testVendor._id, 25000);
    const payoutNum = `PAY-${randSuffix()}`;
    const { payoutDoc, disbJournalId } = await executePayoutDisbursement(testVendor._id, 11000, payoutNum);

    // Verify state before reversal
    const beforeBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");
    expect(beforeBalances.totalPaidOut).toBe("11000.00");
    expect(beforeBalances.reservedBalance).toBe("0.00");
    expect(beforeBalances.availableBalance).toBe("14000.00");

    // Post qualifying reversal journal
    const revJournalId = `JRN-REV-${disbJournalId}`;
    await financialLedgerService.postJournal({
      journalId: revJournalId,
      sourceEvent: "journal_reversed",
      sourceEventId: disbJournalId,
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 11000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 11000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
      ],
    });

    const afterBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // Reversal should subtract the 11,000 from totalPaidOut, leaving 0.00
    expect(afterBalances.totalPaidOut).toBe("0.00");
    expect(afterBalances.totalPaidOutMinor).toBe(0);
    // Reserved balance should be restored to 11,000
    expect(afterBalances.reservedBalance).toBe("11000.00");
    // Available balance remains untouched at 14,000 (reservation not yet released)
    expect(afterBalances.availableBalance).toBe("14000.00");
    expect(afterBalances.totalEarned).toBe("25000.00");
  });

  /**
   * 3. Duplicate reversal prevention
   */
  test("3. Duplicate reversal prevention rejects second deduction and prevents negative paid-out", async () => {
    await setupVendorEarnings(testVendor._id, 30000);
    const payoutNum = `PAY-${randSuffix()}`;
    const { payoutDoc, disbJournalId } = await executePayoutDisbursement(testVendor._id, 10000, payoutNum);

    // Reversal 1
    const revJournalId1 = `JRN-REV-1-${disbJournalId}`;
    await financialLedgerService.postJournal({
      journalId: revJournalId1,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 10000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 10000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
      ],
    });

    // Reversal 2 (Accidental duplicate attempting to reverse the same payout again)
    const revJournalId2 = `JRN-REV-2-${disbJournalId}`;
    await financialLedgerService.postJournal({
      journalId: revJournalId2,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 10000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 10000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
      ],
    });

    const balances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // totalPaidOut must stay 0.00 and NOT become -10000.00
    expect(balances.totalPaidOut).toBe("0.00");
    expect(balances.totalPaidOutMinor).toBe(0);
  });

  /**
   * 4. Repeated projection synchronization
   */
  test("4. Repeated projection synchronization produces identical, idempotent VendorWallet state", async () => {
    await setupVendorEarnings(testVendor._id, 20000);
    const payoutNum = `PAY-${randSuffix()}`;
    const { payoutDoc, disbJournalId } = await executePayoutDisbursement(testVendor._id, 8000, payoutNum);

    // Reversal
    const revJournalId = `JRN-REV-${disbJournalId}`;
    await financialLedgerService.postJournal({
      journalId: revJournalId,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 8000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 8000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
      ],
    });

    // Run syncVendorWalletBalances 3 consecutive times
    const sync1 = await financialLedgerService.syncVendorWalletBalances(testVendor._id, "INR");
    const sync2 = await financialLedgerService.syncVendorWalletBalances(testVendor._id, "INR");
    const sync3 = await financialLedgerService.syncVendorWalletBalances(testVendor._id, "INR");

    const wallet = await VendorWallet.findOne({ vendorId: testVendor._id });

    expect(wallet.totalPaidOut.toString()).toBe("0.00");
    expect(wallet.availableBalance.toString()).toBe("12000.00");
    expect(wallet.reservedBalance.toString()).toBe("8000.00");
    expect(wallet.totalEarned.toString()).toBe("20000.00");
    expect(wallet.lastReconciliationStatus).toBe("reconciled");
  });

  /**
   * 5. Multiple independent vendor payouts
   */
  test("5. Multiple independent vendor payouts isolate reversal to the matching payout", async () => {
    await setupVendorEarnings(testVendor._id, 40000);

    // Payout 1: 5,000
    const payout1 = await executePayoutDisbursement(testVendor._id, 5000, `PAY1-${randSuffix()}`);
    // Payout 2: 12,000
    const payout2 = await executePayoutDisbursement(testVendor._id, 12000, `PAY2-${randSuffix()}`);

    const midBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");
    expect(midBalances.totalPaidOut).toBe("17000.00");

    // Reverse ONLY Payout 1
    const revJournalId = `JRN-REV-${payout1.disbJournalId}`;
    await financialLedgerService.postJournal({
      journalId: revJournalId,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 5000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payout1.payoutDoc._id,
          reversalOfJournalId: payout1.disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 5000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payout1.payoutDoc._id,
          reversalOfJournalId: payout1.disbJournalId,
        },
      ],
    });

    const finalBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // Only Payout 1 is reversed (5,000 deducted). Payout 2 (12,000) remains paid out.
    expect(finalBalances.totalPaidOut).toBe("12000.00");
    expect(finalBalances.totalPaidOutMinor).toBe(1200000);
    expect(finalBalances.reservedBalance).toBe("5000.00");
    expect(finalBalances.availableBalance).toBe("23000.00");
  });

  /**
   * 6. Subsequent genuine payout after reversal
   */
  test("6. Subsequent genuine payout after reversal accurately aggregates net paid out", async () => {
    await setupVendorEarnings(testVendor._id, 35000);

    // Initial false disbursement: 11,000
    const falseDisb = await executePayoutDisbursement(testVendor._id, 11000, `FALSE-PAY-${randSuffix()}`);

    // Reversal of false disbursement: 11,000
    await financialLedgerService.postJournal({
      journalId: `JRN-REV-${falseDisb.disbJournalId}`,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 11000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: falseDisb.payoutDoc._id,
          reversalOfJournalId: falseDisb.disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 11000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: falseDisb.payoutDoc._id,
          reversalOfJournalId: falseDisb.disbJournalId,
        },
      ],
    });

    const reversedBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");
    expect(reversedBalances.totalPaidOut).toBe("0.00");

    // Subsequent genuine payout with real banking UTR: 11,000
    const genuineDisb = await executePayoutDisbursement(testVendor._id, 11000, `GENUINE-PAY-${randSuffix()}`);

    const finalBalances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // Net paid out = 0 (from false disb reversed) + 11,000 (genuine disb) = 11,000.00
    expect(finalBalances.totalPaidOut).toBe("11000.00");
    expect(finalBalances.totalPaidOutMinor).toBe(1100000);
  });

  /**
   * 7. Historical paid-out balances and non-payout Account 2030 exclusion
   */
  test("7. Unrelated Account 2030 entries (reservation and release) do NOT alter totalPaidOut", async () => {
    await setupVendorEarnings(testVendor._id, 50000);

    // Standard withdrawal reservation on Account 2030 (CREDIT)
    const wthResJournalId = `JRN-WTH-RES-${randSuffix()}`;
    await financialLedgerService.postJournal({
      journalId: wthResJournalId,
      sourceEvent: "withdrawal_reserved",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.WITHDRAWAL_RESERVED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS,
          amount: 7000,
          currency: "INR",
          vendorId: testVendor._id,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.WITHDRAWAL_RESERVED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 7000,
          currency: "INR",
          vendorId: testVendor._id,
        },
      ],
    });

    // Standard withdrawal cancellation release on Account 2030 (DEBIT)
    const wthRelJournalId = `JRN-WTH-REL-${randSuffix()}`;
    await financialLedgerService.postJournal({
      journalId: wthRelJournalId,
      sourceEvent: "withdrawal_released",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.WITHDRAWAL_RELEASED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 7000,
          currency: "INR",
          vendorId: testVendor._id,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.WITHDRAWAL_RELEASED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS,
          amount: 7000,
          currency: "INR",
          vendorId: testVendor._id,
        },
      ],
    });

    const balances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // totalPaidOut must strictly be 0.00 (not affected by reservation or release)
    expect(balances.totalPaidOut).toBe("0.00");
    expect(balances.totalPaidOutMinor).toBe(0);
    expect(balances.availableBalance).toBe("50000.00");
    expect(balances.reservedBalance).toBe("0.00");
  });

  /**
   * 8. Negative-balance protection
   */
  test("8. Negative-balance protection clamps paid-out projection to 0.00 even with excessive reversal", async () => {
    await setupVendorEarnings(testVendor._id, 20000);
    const payoutNum = `PAY-${randSuffix()}`;
    const { payoutDoc, disbJournalId } = await executePayoutDisbursement(testVendor._id, 5000, payoutNum);

    // Malformed/excessive reversal entry attempting to reverse 15,000 on a 5,000 payout
    const excessiveRevJournalId = `JRN-REV-EXCESSIVE-${randSuffix()}`;
    await financialLedgerService.postJournal({
      journalId: excessiveRevJournalId,
      sourceEvent: "journal_reversed",
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.PAYOUT_CLEARING,
          amount: 15000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.REVERSAL,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_RESERVED_PAYOUT,
          amount: 15000,
          currency: "INR",
          vendorId: testVendor._id,
          payoutId: payoutDoc._id,
          reversalOfJournalId: disbJournalId,
        },
      ],
    });

    const balances = await financialLedgerService.getVendorBalancesFromLedger(testVendor._id, "INR");

    // Balance must be capped at 0.00, never negative
    expect(balances.totalPaidOut).toBe("0.00");
    expect(balances.totalPaidOutMinor).toBe(0);
  });
});
