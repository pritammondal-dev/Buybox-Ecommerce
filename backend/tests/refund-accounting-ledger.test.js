const mongoose = require("mongoose");

const mockSession = {
  startTransaction: jest.fn(),
  commitTransaction: jest.fn(),
  abortTransaction: jest.fn(),
  endSession: jest.fn(),
  withTransaction: jest.fn().mockImplementation((fn) => fn()),
};
jest.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);

const financialLedgerService = require("../src/services/financial-ledger.service");
const financialLedgerRepository = require("../src/repositories/financial-ledger.repository");
const {
  FINANCIAL_ENTRY_TYPES,
  FINANCIAL_ENTRY_DIRECTIONS,
  FINANCIAL_ACCOUNT_TYPES,
  LEDGER_ACCOUNTS,
} = require("../src/constants/finance.constants");

jest.mock("../src/repositories/financial-ledger.repository");
jest.mock("../src/models/VendorWallet", () => ({
  findOneAndUpdate: jest.fn().mockReturnValue({
    session: jest.fn().mockResolvedValue({}),
    then: (resolve) => Promise.resolve({}).then(resolve),
  }),
}));
jest.mock("../src/models/FinancialLedgerEntry", () => ({
  create: jest.fn().mockImplementation((entries) => Promise.resolve(entries)),
  findOne: jest.fn().mockImplementation(() => ({
    session: jest.fn().mockResolvedValue(null),
    then: (resolve) => Promise.resolve(null).then(resolve),
  })),
  find: jest.fn().mockImplementation(() => ({
    session: jest.fn().mockResolvedValue([]),
    lean: jest.fn().mockResolvedValue([]),
    then: (resolve) => Promise.resolve([]).then(resolve),
  })),
}));

describe("Double-Entry Refund Accounting Ledger Balancing", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    financialLedgerRepository.findByJournalId.mockResolvedValue([]);
    financialLedgerRepository.createMany.mockImplementation((entries) => Promise.resolve(entries));
    financialLedgerRepository.findVendorAllEntries.mockResolvedValue([]);
  });

  it("posts strictly balanced reversal entries for pre-settlement refund", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const vendorId = new mongoose.Types.ObjectId();
    const orderId = new mongoose.Types.ObjectId();

    const mockRefundDoc = {
      _id: refundId,
      orderId,
      amount: mongoose.Types.Decimal128.fromString("1000.00"),
      currency: "INR",
    };

    let postedJournal = null;
    financialLedgerRepository.createMany.mockImplementation((entries) => {
      postedJournal = entries;
      return Promise.resolve(entries);
    });

    await financialLedgerService.postRefundReversalJournal(mockRefundDoc, {
      vendorId,
      isSettled: false,
      reversalCalc: {
        reversedCommissionAmount: "100.00",
        vendorNetAdjustment: "900.00",
        totalRefundAmount: "1000.00",
      },
    });

    expect(postedJournal).toBeDefined();
    expect(postedJournal.length).toBe(3);

    // Sum of Debits
    const debits = postedJournal
      .filter((e) => e.direction === FINANCIAL_ENTRY_DIRECTIONS.DEBIT)
      .reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);

    // Sum of Credits
    const credits = postedJournal
      .filter((e) => e.direction === FINANCIAL_ENTRY_DIRECTIONS.CREDIT)
      .reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);

    // Exact Zero-Imbalance Invariant: sum(Debits) === sum(Credits)
    expect(debits).toBe(100000); // 1000.00
    expect(credits).toBe(100000); // 1000.00
    expect(debits - credits).toBe(0);

    // Verify account types
    const commEntry = postedJournal.find((e) => e.entryType === FINANCIAL_ENTRY_TYPES.COMMISSION_REVERSAL);
    expect(commEntry.accountCode).toBe(LEDGER_ACCOUNTS.COMMISSION_REVERSAL);
    expect(Number(commEntry.amount)).toBe(100.00);

    const vendorEntry = postedJournal.find((e) => e.entryType === FINANCIAL_ENTRY_TYPES.REFUND_REVERSAL);
    expect(vendorEntry.accountCode).toBe(LEDGER_ACCOUNTS.VENDOR_PENDING_EARNINGS);
    expect(Number(vendorEntry.amount)).toBe(900.00);

    const refundEntry = postedJournal.find((e) => e.entryType === FINANCIAL_ENTRY_TYPES.REFUND);
    expect(refundEntry.accountCode).toBe(LEDGER_ACCOUNTS.REFUND_CLEARING);
    expect(Number(refundEntry.amount)).toBe(1000.00);
  });

  it("posts strictly balanced reversal entries targeting available earnings for post-settlement refund", async () => {
    const refundId = new mongoose.Types.ObjectId();
    const vendorId = new mongoose.Types.ObjectId();

    const mockRefundDoc = {
      _id: refundId,
      amount: mongoose.Types.Decimal128.fromString("800.00"),
      currency: "INR",
    };

    let postedJournal = null;
    financialLedgerRepository.createMany.mockImplementation((entries) => {
      postedJournal = entries;
      return Promise.resolve(entries);
    });

    await financialLedgerService.postRefundReversalJournal(mockRefundDoc, {
      vendorId,
      isSettled: true, // Post-settlement: hits VENDOR_AVAILABLE_EARNINGS
      reversalCalc: {
        reversedCommissionAmount: "120.00",
        vendorNetAdjustment: "680.00",
        totalRefundAmount: "800.00",
      },
    });

    expect(postedJournal).toBeDefined();

    const debits = postedJournal
      .filter((e) => e.direction === FINANCIAL_ENTRY_DIRECTIONS.DEBIT)
      .reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);

    const credits = postedJournal
      .filter((e) => e.direction === FINANCIAL_ENTRY_DIRECTIONS.CREDIT)
      .reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);

    expect(debits).toBe(80000);
    expect(credits).toBe(80000);
    expect(debits - credits).toBe(0);

    const vendorEntry = postedJournal.find((e) => e.entryType === FINANCIAL_ENTRY_TYPES.REFUND_REVERSAL);
    expect(vendorEntry.accountCode).toBe(LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS);
    expect(Number(vendorEntry.amount)).toBe(680.00);
  });
});
