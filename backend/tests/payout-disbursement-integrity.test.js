/**
 * Test Suite: Payout Disbursement Integrity & False-Disbursement Prevention
 * Reference: PAYOUT-DISBURSEMENT-INTEGRITY-02
 *
 * Verifies all 15 mandated integrity scenarios:
 * 1. Attempting sandbox payout execution in NODE_ENV=production throws 500 / SANDBOX_PAYOUT_PROHIBITED_IN_PRODUCTION.
 * 2. Sandbox payout succeeds in NODE_ENV=test or development.
 * 3. Rejecting manual settlement with invalid/arbitrary banking reference (e.g. ajshfkjsahjkfhsdf).
 * 4. Accepting manual settlement with valid Indian UTR format.
 * 5. Rejecting duplicate UTR across different payouts.
 * 6. Requiring Superadmin authorization for manual settlement (regular finance manager gets 403).
 * 7. Separation of duties: beneficiary admin cannot settle their own withdrawal.
 * 8. State machine prevents illegal transition (e.g., direct requested -> completed).
 * 9. Double-completion prevented (cannot mark already-completed withdrawal paid again).
 * 10. Double-entry ledger atomicity: failure during disbursement rolls back completely.
 * 11. Payout status lifecycle: requested -> approved -> processing -> pending_confirmation -> completed.
 * 12. Reconciliation required state prevents automatic re-disbursement.
 * 13. Audit log created with full settlement metadata (UTR, proof ref, admin ID, date).
 * 14. Vendor wallet projection stays in sync with ledger throughout lifecycle.
 * 15. Unverified payout does NOT post disbursement journal.
 */

const mongoose = require("mongoose");
const request = require("supertest");
const app = require("../src/app");
const { hashPassword } = require("../src/utils/password");
const {
  generateAccessToken,
  TOKEN_CONTEXTS,
  TOKEN_AUDIENCES,
} = require("../src/services/token.service");

const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const Vendor = require("../src/models/Vendor");
const VendorWallet = require("../src/models/VendorWallet");
const VendorBankAccount = require("../src/models/VendorBankAccount");
const WithdrawalRequest = require("../src/models/WithdrawalRequest");
const VendorPayout = require("../src/models/VendorPayout");
const FinancialLedgerEntry = require("../src/models/FinancialLedgerEntry");
const AuditLog = require("../src/models/AuditLog");

const financialLedgerService = require("../src/services/financial-ledger.service");
const withdrawalRequestService = require("../src/services/withdrawal-request.service");
const payoutSandboxAdapter = require("../src/integrations/payments/payout-sandbox.adapter");

const {
  WITHDRAWAL_STATUSES,
  FINANCIAL_ENTRY_TYPES,
  FINANCIAL_ENTRY_DIRECTIONS,
  FINANCIAL_ACCOUNT_TYPES,
  LEDGER_ACCOUNTS,
} = require("../src/constants/finance.constants");
const {
  PAYMENT_GATEWAYS,
  PAYOUT_PROVIDERS,
} = require("../src/constants/payment.constants");
const { ROLES } = require("../src/constants/auth.constants");
const { PERMISSIONS } = require("../src/constants/permissions.constants");

const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI ||
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017/buybox_test";

describe("PAYOUT-DISBURSEMENT-INTEGRITY-02 — Production Payout Safety & Disbursement Integrity", () => {
  let superadminUser;
  let superadminToken;
  let financeAdminUser;
  let financeAdminToken;
  let vendorUser;
  let vendorToken;
  let vendorDoc;
  let vendorBank;

  const randSuffix = () => Math.random().toString(36).substring(7);

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_MONGODB_URI);
    }

    if (FinancialLedgerEntry.collection) {
      await FinancialLedgerEntry.collection.deleteMany({});
    }
    await VendorWallet.deleteMany({});
    await WithdrawalRequest.deleteMany({});
    await VendorPayout.deleteMany({});

    await WithdrawalRequest.init();
    await VendorPayout.init();
    await VendorWallet.init();

    const rand = randSuffix();

    // 1. Superadmin User
    superadminUser = await User.findOne({
      role: ROLES.SUPER_ADMIN,
      isActive: true,
    });

    if (!superadminUser) {
      superadminUser = await User.create({
        firstName: "Platform",
        lastName: "Superadmin",
        name: `SuperAdmin PDI ${rand}`,
        email: `superadmin_pdi_${rand}@buybox.test`,
        password: await hashPassword("SuperAdminPass123!"),
        role: ROLES.SUPER_ADMIN,
        roles: [ROLES.SUPER_ADMIN],
        permissions: [PERMISSIONS.FINANCE_READ, PERMISSIONS.FINANCE_MANAGE],
        isActive: true,
        isEmailVerified: true,
      });

      await Employee.create({
        userId: superadminUser._id,
        jobTitle: "Platform Superadmin",
        department: "Treasury",
        employeeNumber: `EMP-SA-${rand.toUpperCase()}`,
        isActive: true,
        status: "active",
      });
    }

    superadminToken = generateAccessToken(
      {
        sub: superadminUser._id.toString(),
        role: ROLES.SUPER_ADMIN,
        roles: [ROLES.SUPER_ADMIN],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.ADMINISTRATOR,
        audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      }
    );

    // 2. Finance Admin (With FINANCE_MANAGE but not Superadmin)
    financeAdminUser = await User.create({
      firstName: "Finance",
      lastName: "Manager",
      name: `Finance Manager ${rand}`,
      email: `finance_manager_${rand}@buybox.test`,
      password: await hashPassword("FinanceMgrPass123!"),
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      permissions: [PERMISSIONS.FINANCE_READ, PERMISSIONS.FINANCE_MANAGE],
      isActive: true,
      isEmailVerified: true,
    });

    await Employee.create({
      userId: financeAdminUser._id,
      jobTitle: "Finance Manager",
      department: "Finance Operations",
      employeeNumber: `EMP-FM-${rand.toUpperCase()}`,
      isActive: true,
      status: "active",
    });

    financeAdminToken = generateAccessToken(
      {
        sub: financeAdminUser._id.toString(),
        role: ROLES.ADMIN,
        roles: [ROLES.ADMIN],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.ADMINISTRATOR,
        audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      }
    );

    // 3. Vendor User & Profile
    vendorUser = await User.create({
      firstName: "Smriti",
      lastName: "Crafts",
      name: `Smriti Crafts ${rand}`,
      email: `smriti_crafts_${rand}@buybox.test`,
      password: await hashPassword("VendorPass123!"),
      role: ROLES.VENDOR,
      roles: [ROLES.VENDOR],
      isActive: true,
      isEmailVerified: true,
    });

    vendorDoc = await Vendor.create({
      userId: vendorUser._id,
      businessName: `Smriti Organic Crafts ${rand}`,
      storeName: `Smriti Store ${rand}`,
      businessSlug: `smriti-crafts-${rand}`,
      email: `smriti_${rand}@buybox.test`,
      phone: "+919876543299",
      status: "approved",
      onboardingStatus: "approved",
      isActive: true,
      commissionRate: mongoose.Types.Decimal128.fromString("0.10"),
    });

    vendorToken = generateAccessToken(
      {
        sub: vendorUser._id.toString(),
        role: ROLES.VENDOR,
        roles: [ROLES.VENDOR],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.PORTAL,
        audience: TOKEN_AUDIENCES.VENDOR,
      }
    );

    vendorBank = await VendorBankAccount.create({
      vendorId: vendorDoc._id,
      submittedBy: vendorUser._id,
      accountHolderName: "Smriti Organic Crafts",
      bankName: "State Bank of India",
      accountNumberEncrypted: "enc_4321",
      accountNumberHash: `hmac_smriti_${rand}`,
      accountNumberMasked: "••••••••4321",
      ifscCode: "SBIS0987654",
      branchName: "MG Road Branch",
      accountType: "current",
      status: "approved",
      isActive: true,
    });

    // Seed ₹100,000 available earnings for the vendor via balanced double-entry journal
    await financialLedgerService.postJournal({
      journalId: `JRN-SEED-PDI-${rand}`,
      sourceEvent: "settlement_matured",
      sourceEventId: new mongoose.Types.ObjectId(),
      idempotencyKey: `seed_pdi_${rand}`,
      currency: "INR",
      entries: [
        {
          entryType: FINANCIAL_ENTRY_TYPES.VENDOR_EARNING,
          direction: FINANCIAL_ENTRY_DIRECTIONS.DEBIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.CLEARING,
          accountCode: LEDGER_ACCOUNTS.CUSTOMER_PAYMENT_CLEARING,
          accountReference: "SEED_TREASURY",
          amount: "100000.00",
          currency: "INR",
          idempotencyKey: `seed_pdi_${rand}_debit`,
          description: "Initial seed liquidity for PDI test suite",
        },
        {
          entryType: FINANCIAL_ENTRY_TYPES.SETTLEMENT_MATURED,
          direction: FINANCIAL_ENTRY_DIRECTIONS.CREDIT,
          accountType: FINANCIAL_ACCOUNT_TYPES.VENDOR,
          accountCode: LEDGER_ACCOUNTS.VENDOR_AVAILABLE_EARNINGS,
          accountReference: String(vendorDoc._id),
          amount: "100000.00",
          currency: "INR",
          vendorId: vendorDoc._id,
          idempotencyKey: `seed_pdi_${rand}_credit`,
          description: "Matured available earnings for Smriti Crafts",
        },
      ],
    });

    await financialLedgerService.syncVendorWalletBalances(vendorDoc._id, "INR");
  });

  describe("1. Environment-Level Sandbox Payout Protection (Phase A)", () => {
    it("1. Attempting sandbox payout execution in NODE_ENV=production throws 500 / SANDBOX_PAYOUT_PROHIBITED_IN_PRODUCTION", async () => {
      const prevEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";

        // Direct adapter call in production must throw
        await expect(
          payoutSandboxAdapter.initiateTransfer({
            payoutId: new mongoose.Types.ObjectId(),
            amount: 11000,
            currency: "INR",
            bankSnapshot: {
              accountHolderName: "Smriti Organic Crafts",
              accountNumberMasked: "••••••••4321",
              ifscCode: "SBIS0987654",
            },
          })
        ).rejects.toMatchObject({
          statusCode: 500,
          code: "SANDBOX_PAYOUT_PROHIBITED_IN_PRODUCTION",
        });

        // Direct adapter checkTransferStatus in production must also throw
        await expect(
          payoutSandboxAdapter.checkTransferStatus({
            payoutId: new mongoose.Types.ObjectId(),
            providerReference: "SANDBOX-UTR-12345",
          })
        ).rejects.toMatchObject({
          statusCode: 500,
          code: "SANDBOX_PAYOUT_PROHIBITED_IN_PRODUCTION",
        });
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    it("2. Sandbox payout succeeds in NODE_ENV=test or development", async () => {
      expect(process.env.NODE_ENV).toBe("test");

      const result = await payoutSandboxAdapter.initiateTransfer({
        payoutId: new mongoose.Types.ObjectId(),
        amount: 5000,
        currency: "INR",
        bankSnapshot: {
          accountHolderName: "Smriti Organic Crafts",
          accountNumberMasked: "••••••••4321",
          ifscCode: "SBIS0987654",
        },
      });

      expect(result.success).toBe(true);
      expect(result.mode).toBe("sandbox_adapter");
      expect(result.provider).toBe("SANDBOX_MOCK");
      expect(result.providerReference).toBeDefined();
    });
  });

  describe("2. Banking Reference Validation & Anti-Mash Protection (Phase B)", () => {
    let pendingWth;

    beforeAll(async () => {
      pendingWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 11000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_val_${Date.now()}`,
        actorId: vendorUser._id,
      });

      const appRes = await withdrawalRequestService.approveWithdrawal({
        withdrawalId: pendingWth._id,
        actorId: superadminUser._id,
      });
      pendingWth = appRes.withdrawal;
    });

    it("3. Rejecting manual settlement with invalid/arbitrary banking reference (e.g. ajshfkjsahjkfhsdf)", async () => {
      // 3.1 Home-row keyboard mash with 0 digits (the exact incident pattern from WTH-20261115-OWI3BC)
      const res1 = await request(app)
        .post(`/api/v1/finance/withdrawals/${pendingWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: "ajshfkjsahjkfhsdf",
        })
        .expect(400);

      expect(res1.body.success).toBe(false);

      // 3.2 Repeated single character string
      const res2 = await request(app)
        .post(`/api/v1/finance/withdrawals/${pendingWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: "111111111111",
        })
        .expect(400);

      expect(res2.body.success).toBe(false);

      // 3.3 Empty string
      const res3 = await request(app)
        .post(`/api/v1/finance/withdrawals/${pendingWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: "   ",
        })
        .expect(400);

      expect(res3.body.success).toBe(false);
    });

    it("4. Accepting manual settlement with valid Indian UTR format", async () => {
      const validUtr = `SBIN00192847123456`; // 18-char NEFT/RTGS UTR
      const res = await request(app)
        .post(`/api/v1/finance/withdrawals/${pendingWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: validUtr,
          transferProofRef: "BATCH-20261115-01",
          bankTransferDate: new Date().toISOString(),
          confirmationNote: "Verified against State Bank of India settlement portal",
          confirmedByTreasury: true,
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe(WITHDRAWAL_STATUSES.COMPLETED);
      expect(res.body.data.disbursementJournalId).toMatch(/^JRN-PAY-DISB-/);

      const payout = await VendorPayout.findById(pendingWth.payoutId);
      expect(payout.status).toBe("paid");
      expect(payout.provider).toBe(PAYMENT_GATEWAYS.MANUAL_BANK_TRANSFER);
      expect(payout.providerReference).toBe(validUtr);
      expect(payout.bankReference).toBe(validUtr);
      expect(payout.transferProofRef).toBe("BATCH-20261115-01");
      expect(payout.verificationSource).toBe("superadmin_manual_settlement");
    });

    it("5. Rejecting duplicate UTR across different payouts", async () => {
      // Create a second approved withdrawal
      const secondWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 5000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_dup_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: secondWth._id,
        actorId: superadminUser._id,
      });

      // Attempt to reuse the identical UTR from test 4
      const res = await request(app)
        .post(`/api/v1/finance/withdrawals/${secondWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: "SBIN00192847123456", // Already used
          confirmedByTreasury: true,
        })
        .expect(409);

      expect(res.body.errorCode).toBe("DUPLICATE_PROVIDER_REFERENCE");
    });
  });

  describe("3. Authorization & Separation of Duties (Phase A & B)", () => {
    let testWth;

    beforeEach(async () => {
      testWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 3000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_auth_${randSuffix()}_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: testWth._id,
        actorId: superadminUser._id,
      });
    });

    it("6. Requiring Superadmin authorization for manual settlement (regular finance manager gets 403)", async () => {
      // Finance manager has FINANCE_MANAGE permission but role is admin, not superadmin
      const res = await request(app)
        .post(`/api/v1/finance/withdrawals/${testWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${financeAdminToken}`)
        .send({
          providerReference: "HDFC00012345678901",
          confirmedByTreasury: true,
        })
        .expect(403);

      expect(res.body.success).toBe(false);
      expect(res.body.errorCode).toBe("FORBIDDEN");
    });

    it("7. Separation of duties: beneficiary admin cannot settle their own withdrawal", async () => {
      // If service is invoked where actorId is the vendor's user ID
      await expect(
        withdrawalRequestService.markWithdrawalPaid({
          withdrawalId: testWth._id,
          providerReference: "ICIC00098765432101",
          actorId: vendorUser._id, // Beneficiary user ID
          actor: { role: ROLES.SUPER_ADMIN, isSuperAdmin: true },
        })
      ).rejects.toMatchObject({
        statusCode: 403,
        code: "SELF_DISBURSEMENT_PROHIBITED",
      });
    });
  });

  describe("4. State Machine Integrity & Double-Completion Prevention (Phase C)", () => {
    it("8. State machine prevents illegal transition (e.g., direct requested -> completed)", async () => {
      // Create a fresh withdrawal in pending_review
      const requestedWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 2500,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_statemach_${Date.now()}`,
        actorId: vendorUser._id,
      });

      expect(requestedWth.status).toBe(WITHDRAWAL_STATUSES.PENDING_REVIEW);

      // Attempting to mark paid directly from pending_review must fail
      const res = await request(app)
        .post(`/api/v1/finance/withdrawals/${requestedWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: "UTIB00012345678901",
          confirmedByTreasury: true,
        })
        .expect(409);

      expect(res.body.errorCode).toBe("INVALID_WITHDRAWAL_STATUS");
    });

    it("9. Double-completion prevented (cannot mark already-completed withdrawal paid again)", async () => {
      const completedWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 2000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_dbl_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: completedWth._id,
        actorId: superadminUser._id,
      });

      const utr = `UTR-${Date.now()}-FIRST-DISB`;
      await request(app)
        .post(`/api/v1/finance/withdrawals/${completedWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: utr,
          confirmedByTreasury: true,
        })
        .expect(200);

      // Attempt second completion on the already-completed withdrawal
      const res2 = await request(app)
        .post(`/api/v1/finance/withdrawals/${completedWth._id}/mark-paid`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          providerReference: `UTR-${Date.now()}-SECOND-ATTEMPT`,
          confirmedByTreasury: true,
        })
        .expect(409);

      expect(res2.body.errorCode).toBe("WITHDRAWAL_ALREADY_COMPLETED");
    });
  });

  describe("5. Double-Entry Ledger Atomicity & Lifecycle Parity (Phase D)", () => {
    it("10. Double-entry ledger atomicity: failure during disbursement rolls back completely", async () => {
      const atomWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 3500,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_atomic_${Date.now()}`,
        actorId: vendorUser._id,
      });

      const appAtom = await withdrawalRequestService.approveWithdrawal({
        withdrawalId: atomWth._id,
        actorId: superadminUser._id,
      });
      const approvedAtomWth = appAtom.withdrawal;

      // Spy on postPayoutDisbursementJournal to simulate ledger failure
      const postJournalSpy = jest
        .spyOn(financialLedgerService, "postPayoutDisbursementJournal")
        .mockImplementationOnce(() => {
          throw new Error("SIMULATED_LEDGER_STORAGE_FAILURE");
        });

      try {
        await expect(
          withdrawalRequestService.markWithdrawalPaid({
            withdrawalId: approvedAtomWth._id,
            providerReference: "KKBK00012345678901",
            actor: superadminUser,
            actorId: superadminUser._id,
          })
        ).rejects.toThrow("SIMULATED_LEDGER_STORAGE_FAILURE");

        // Verify withdrawal was NOT committed as COMPLETED
        const reloadedWth = await WithdrawalRequest.findById(approvedAtomWth._id);
        expect(reloadedWth.status).toBe(WITHDRAWAL_STATUSES.APPROVED);
        expect(reloadedWth.disbursementJournalId).toBeNull();

        // Verify payout was NOT committed as PAID
        const reloadedPayout = await VendorPayout.findById(approvedAtomWth.payoutId);
        expect(reloadedPayout.status).toBe("pending");
      } finally {
        postJournalSpy.mockRestore();
      }
    });

    it("11. Payout status lifecycle: requested -> approved -> processing -> pending_confirmation -> completed", async () => {
      // Step 1: requested
      const wth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 4000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_lifecycle_${Date.now()}`,
        actorId: vendorUser._id,
      });
      expect(wth.status).toBe(WITHDRAWAL_STATUSES.PENDING_REVIEW);

      // Step 2: approved
      const appRes = await withdrawalRequestService.approveWithdrawal({
        withdrawalId: wth._id,
        actorId: superadminUser._id,
      });
      expect(appRes.withdrawal.status).toBe(WITHDRAWAL_STATUSES.APPROVED);

      // Step 3: processing
      const procRes = await withdrawalRequestService.processWithdrawalPayout({
        withdrawalId: wth._id,
        actorId: superadminUser._id,
      });
      expect(procRes.status).toBe(WITHDRAWAL_STATUSES.PROCESSING);

      // Step 4: pending_confirmation
      const confRes = await withdrawalRequestService.markWithdrawalPendingConfirmation({
        withdrawalId: wth._id,
        actorId: superadminUser._id,
      });
      expect(confRes.status).toBe(WITHDRAWAL_STATUSES.PENDING_CONFIRMATION);

      // Step 5: completed
      const doneRes = await withdrawalRequestService.markWithdrawalPaid({
        withdrawalId: wth._id,
        providerReference: "BARB00012345678901",
        actor: superadminUser,
        actorId: superadminUser._id,
      });
      expect(doneRes.status).toBe(WITHDRAWAL_STATUSES.COMPLETED);
    });

    it("12. Reconciliation required state prevents automatic re-disbursement", async () => {
      const reconWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 1500,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_recon_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: reconWth._id,
        actorId: superadminUser._id,
      });

      // Mark as reconciliation_required
      await withdrawalRequestService.markWithdrawalReconciliationRequired({
        withdrawalId: reconWth._id,
        reason: "Suspected duplicate provider callback requiring banking audit",
        actorId: superadminUser._id,
      });

      const reloaded = await WithdrawalRequest.findById(reconWth._id);
      expect(reloaded.status).toBe(WITHDRAWAL_STATUSES.RECONCILIATION_REQUIRED);

      // Attempting to dispatch automated processing must be rejected
      await expect(
        withdrawalRequestService.processWithdrawalPayout({
          withdrawalId: reconWth._id,
          actorId: superadminUser._id,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_WITHDRAWAL_STATUS",
      });
    });

    it("13. Audit log created with full settlement metadata (UTR, proof ref, admin ID, date)", async () => {
      const auditedWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 6000,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_audit_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: auditedWth._id,
        actorId: superadminUser._id,
      });

      const testUtr = "CBIN00012345678901";
      await withdrawalRequestService.markWithdrawalPaid({
        withdrawalId: auditedWth._id,
        providerReference: testUtr,
        transferProofRef: "BATCH-PROOF-8899",
        bankTransferDate: new Date(),
        confirmationNote: "Certified by treasury manager",
        confirmedByTreasury: true,
        actor: superadminUser,
        actorId: superadminUser._id,
      });

      const auditEntries = await AuditLog.find({
        targetId: auditedWth._id,
        action: "WITHDRAWAL_COMPLETED",
      });

      expect(auditEntries.length).toBeGreaterThanOrEqual(1);
      const latestAudit = auditEntries[auditEntries.length - 1];
      expect(latestAudit.actorId.toString()).toBe(superadminUser._id.toString());
      const afterStateObj = latestAudit.afterState;
      expect(afterStateObj.providerReference || afterStateObj.bankReference).toBe(testUtr);
      expect(afterStateObj.transferProofRef).toBe("BATCH-PROOF-8899");
    });

    it("14. Vendor wallet projection stays in sync with ledger throughout lifecycle", async () => {
      // Check wallet balances match ledger balances
      const ledgerBalances = await financialLedgerService.getVendorBalancesFromLedger(
        vendorDoc._id,
        "INR"
      );
      const wallet = await VendorWallet.findOne({ vendorId: vendorDoc._id });

      expect(Number(wallet.availableBalance.toString())).toBe(
        Number(ledgerBalances.availableBalance)
      );
      expect(Number(wallet.reservedBalance.toString())).toBe(
        Number(ledgerBalances.reservedBalance)
      );
      expect(Number(wallet.totalPaidOut.toString())).toBe(
        Number(ledgerBalances.totalPaidOut)
      );
    });

    it("15. Unverified payout does NOT post disbursement journal", async () => {
      const unverifiedWth = await withdrawalRequestService.requestWithdrawal({
        vendorId: vendorDoc._id,
        amount: 7500,
        bankAccountId: vendorBank._id.toString(),
        idempotencyKey: `wth_pdi_unverified_${Date.now()}`,
        actorId: vendorUser._id,
      });

      await withdrawalRequestService.approveWithdrawal({
        withdrawalId: unverifiedWth._id,
        actorId: superadminUser._id,
      });

      // Dispatch to processing
      await withdrawalRequestService.processWithdrawalPayout({
        withdrawalId: unverifiedWth._id,
        actorId: superadminUser._id,
      });

      // Status is PROCESSING, but NOT yet authoritatively verified/marked paid
      const currentDoc = await WithdrawalRequest.findById(unverifiedWth._id);
      expect(currentDoc.status).toBe(WITHDRAWAL_STATUSES.PROCESSING);
      expect(currentDoc.disbursementJournalId).toBeNull();

      // Confirm no disbursement journal exists in the double-entry ledger for this payout
      const disbEntries = await FinancialLedgerEntry.find({
        payoutId: unverifiedWth.payoutId,
        entryType: FINANCIAL_ENTRY_TYPES.PAYOUT_PAID,
      });

      expect(disbEntries).toHaveLength(0);
    });
  });
});
