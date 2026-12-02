/**
 * BUYBOX-STAGING-COUPON-MIGRATION-IMPLEMENTATION-02
 * Automated Test Suite: Coupon Redemption Slot Backfill & Concurrency Protection
 *
 * Verifies all 12 operational scenarios in an isolated test database:
 * 1. Empty collection
 * 2. Legacy records without slots
 * 3. Existing slot 1 with an unslotted legacy record
 * 4. Existing slots 1, 2, and 5 (sparse slots)
 * 5. Multiple coupons belonging to one customer
 * 6. Multiple customers using one coupon
 * 7. Duplicate existing slot detection (preflight collision)
 * 8. Partial migration recovery
 * 9. Repeated execution (idempotency)
 * 10. Concurrent-write protection (maintenance gate)
 * 11. Unique index verification (E11000 rejection)
 * 12. Invalid environment rejection (production safety gate)
 */

const mongoose = require("mongoose");
const {
  backfillCouponRedemptionSlots,
  acquireMigrationLock,
  releaseMigrationLock,
  checkExistingSlotDuplicates,
  runMigration,
  TARGET_INDEX_NAME,
} = require("../scripts/migrations/backfill-coupon-redemption-slots");
const couponRedemptionService = require("../src/services/coupon-redemption.service");
const Coupon = require("../src/models/Coupon");
const Customer = require("../src/models/Customer");
const User = require("../src/models/User");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace(/\/buybox.*(\?|$)/, "/buybox_coupon_migration_test$1")
  : "mongodb://127.0.0.1:27017/buybox_coupon_migration_test?replicaSet=rs0";

describe("BUYBOX-STAGING-COUPON-MIGRATION-IMPLEMENTATION-02: Isolated Migration Test Suite", () => {
  jest.setTimeout(45000);

  let connection;
  let db;

  beforeAll(async () => {
    // Connect to isolated test database
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: false });
    }
    db = mongoose.connection.db;
  });

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  // Helper to generate distinct ObjectIds
  const newId = () => new mongoose.Types.ObjectId();

  // Helper to create a fresh isolated collection per test
  const getTestCol = (name) => db.collection(`test_couponredemptions_${name}_${Date.now()}`);

  // --------------------------------------------------------------------------
  // Scenario 1: Empty Collection
  // --------------------------------------------------------------------------
  test("1. Empty collection: executes cleanly, updates 0 docs, provisions unique index", async () => {
    const col = getTestCol("scenario1_empty");
    await col.deleteMany({});

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.preflight.totalUnslottedDocuments).toBe(0);
    expect(report.execution.documentsUpdated).toBe(0);
    expect(report.execution.indexCreated).toBe(true);
    expect(report.validation.remainingUnslotted).toBe(0);
    expect(report.validation.indexVerified).toBe(true);
    expect(report.validation.status).toBe("SUCCESS");

    // Verify index exists on collection
    const indexes = await col.indexes();
    const hasTarget = indexes.some((idx) => idx.name === TARGET_INDEX_NAME && idx.unique);
    expect(hasTarget).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Legacy Records Without Slots
  // --------------------------------------------------------------------------
  test("2. Legacy records without slots: assigns sequential slots in chronological order", async () => {
    const col = getTestCol("scenario2_legacy");
    const couponId = newId();
    const customerId = newId();

    const t1 = new Date(Date.now() - 30000);
    const t2 = new Date(Date.now() - 20000);
    const t3 = new Date(Date.now() - 10000);

    const doc1 = { couponId, customerId, orderId: newId(), createdAt: t1 };
    const doc2 = { couponId, customerId, orderId: newId(), createdAt: t2 };
    const doc3 = { couponId, customerId, orderId: newId(), createdAt: t3 };

    await col.insertMany([doc2, doc1, doc3]); // Insert unordered

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.preflight.totalUnslottedDocuments).toBe(3);
    expect(report.execution.documentsUpdated).toBe(3);
    expect(report.validation.remainingUnslotted).toBe(0);
    expect(report.validation.indexVerified).toBe(true);

    const r1 = await col.findOne({ orderId: doc1.orderId });
    const r2 = await col.findOne({ orderId: doc2.orderId });
    const r3 = await col.findOne({ orderId: doc3.orderId });

    expect(r1.redemptionSlot).toBe(1);
    expect(r2.redemptionSlot).toBe(2);
    expect(r3.redemptionSlot).toBe(3);
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Existing Slot 1 with an Unslotted Legacy Record
  // --------------------------------------------------------------------------
  test("3. Existing slot 1 with unslotted record: allocates slot 2 without collision", async () => {
    const col = getTestCol("scenario3_existing_slot1");
    const couponId = newId();
    const customerId = newId();

    // Existing modern record with redemptionSlot: 1
    await col.insertOne({
      couponId,
      customerId,
      orderId: newId(),
      redemptionSlot: 1,
      createdAt: new Date(Date.now() - 50000),
    });

    // Legacy unslotted record
    const legacyOrderId = newId();
    await col.insertOne({
      couponId,
      customerId,
      orderId: legacyOrderId,
      createdAt: new Date(Date.now() - 10000),
    });

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.preflight.totalUnslottedDocuments).toBe(1);
    expect(report.execution.documentsUpdated).toBe(1);
    expect(report.validation.remainingUnslotted).toBe(0);
    expect(report.validation.indexVerified).toBe(true);

    const updatedLegacy = await col.findOne({ orderId: legacyOrderId });
    expect(updatedLegacy.redemptionSlot).toBe(2); // Must be 2, not colliding with 1
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Existing Slots 1, 2, and 5 (Sparse Slots)
  // --------------------------------------------------------------------------
  test("4. Existing sparse slots (1, 2, 5): allocates slot 6 based on maximum existing slot", async () => {
    const col = getTestCol("scenario4_sparse");
    const couponId = newId();
    const customerId = newId();

    await col.insertMany([
      { couponId, customerId, orderId: newId(), redemptionSlot: 1, createdAt: new Date() },
      { couponId, customerId, orderId: newId(), redemptionSlot: 2, createdAt: new Date() },
      { couponId, customerId, orderId: newId(), redemptionSlot: 5, createdAt: new Date() },
    ]);

    const legacyOrderId = newId();
    await col.insertOne({
      couponId,
      customerId,
      orderId: legacyOrderId,
      createdAt: new Date(),
    });

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.execution.documentsUpdated).toBe(1);
    const updatedLegacy = await col.findOne({ orderId: legacyOrderId });
    expect(updatedLegacy.redemptionSlot).toBe(6); // max(5) + 1 = 6
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Multiple Coupons Belonging to One Customer
  // --------------------------------------------------------------------------
  test("5. Multiple coupons for one customer: tracks slots independently per coupon", async () => {
    const col = getTestCol("scenario5_multi_coupon");
    const customerId = newId();
    const couponA = newId();
    const couponB = newId();

    const orderA1 = newId();
    const orderA2 = newId();
    const orderB1 = newId();

    await col.insertMany([
      { couponId: couponA, customerId, orderId: orderA1, createdAt: new Date(1000) },
      { couponId: couponA, customerId, orderId: orderA2, createdAt: new Date(2000) },
      { couponId: couponB, customerId, orderId: orderB1, createdAt: new Date(1500) },
    ]);

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.execution.documentsUpdated).toBe(3);

    const docA1 = await col.findOne({ orderId: orderA1 });
    const docA2 = await col.findOne({ orderId: orderA2 });
    const docB1 = await col.findOne({ orderId: orderB1 });

    expect(docA1.redemptionSlot).toBe(1);
    expect(docA2.redemptionSlot).toBe(2);
    expect(docB1.redemptionSlot).toBe(1); // Coupon B starts at 1 independently
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Multiple Customers Using One Coupon
  // --------------------------------------------------------------------------
  test("6. Multiple customers using one coupon: tracks slots independently per customer", async () => {
    const col = getTestCol("scenario6_multi_customer");
    const couponId = newId();
    const customer1 = newId();
    const customer2 = newId();

    const orderC1 = newId();
    const orderC2 = newId();

    await col.insertMany([
      { couponId, customerId: customer1, orderId: orderC1, createdAt: new Date(1000) },
      { couponId, customerId: customer2, orderId: orderC2, createdAt: new Date(2000) },
    ]);

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.execution.documentsUpdated).toBe(2);

    const docC1 = await col.findOne({ orderId: orderC1 });
    const docC2 = await col.findOne({ orderId: orderC2 });

    expect(docC1.redemptionSlot).toBe(1);
    expect(docC2.redemptionSlot).toBe(1); // Both customers receive slot 1
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Duplicate Existing Slot Detection
  // --------------------------------------------------------------------------
  test("7. Duplicate existing slot detection: aborts before mutating data on pre-existing corruption", async () => {
    const col = getTestCol("scenario7_duplicates");
    const couponId = newId();
    const customerId = newId();

    // Corrupted pre-existing records: two documents already sharing slot 1
    await col.insertMany([
      { couponId, customerId, orderId: newId(), redemptionSlot: 1, createdAt: new Date(1000) },
      { couponId, customerId, orderId: newId(), redemptionSlot: 1, createdAt: new Date(2000) },
    ]);

    await expect(
      backfillCouponRedemptionSlots({
        db,
        collectionName: col.collectionName,
        isApply: true,
        skipLock: true,
      })
    ).rejects.toThrow(/PREFLIGHT_COLLISION_ERROR/);
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Partial Migration Recovery
  // --------------------------------------------------------------------------
  test("8. Partial migration recovery: resumes seamlessly without resetting or colliding slots", async () => {
    const col = getTestCol("scenario8_partial");
    const couponId = newId();
    const customerId = newId();

    const o1 = newId();
    const o2 = newId();
    const o3 = newId();
    const o4 = newId();

    // Simulate state where 2 docs were updated in run 1, but 2 remained unslotted
    await col.insertMany([
      { couponId, customerId, orderId: o1, redemptionSlot: 1, createdAt: new Date(1000) },
      { couponId, customerId, orderId: o2, redemptionSlot: 2, createdAt: new Date(2000) },
      { couponId, customerId, orderId: o3, createdAt: new Date(3000) },
      { couponId, customerId, orderId: o4, createdAt: new Date(4000) },
    ]);

    const report = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    expect(report.preflight.totalUnslottedDocuments).toBe(2);
    expect(report.execution.documentsUpdated).toBe(2);

    const doc3 = await col.findOne({ orderId: o3 });
    const doc4 = await col.findOne({ orderId: o4 });

    expect(doc3.redemptionSlot).toBe(3);
    expect(doc4.redemptionSlot).toBe(4);
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Repeated Execution (Idempotency)
  // --------------------------------------------------------------------------
  test("9. Repeated execution: second run makes zero modifications and reports clean validation", async () => {
    const col = getTestCol("scenario9_idempotency");
    const couponId = newId();
    const customerId = newId();

    await col.insertOne({
      couponId,
      customerId,
      orderId: newId(),
      createdAt: new Date(),
    });

    // Run 1: Applies updates and builds index
    const report1 = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });
    expect(report1.execution.documentsUpdated).toBe(1);
    expect(report1.execution.indexCreated).toBe(true);

    // Run 2: Re-run immediately
    const report2 = await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });
    expect(report2.preflight.totalUnslottedDocuments).toBe(0);
    expect(report2.execution.documentsUpdated).toBe(0);
    expect(report2.execution.indexAlreadyExisted).toBe(true);
    expect(report2.execution.indexCreated).toBe(false);
    expect(report2.validation.remainingUnslotted).toBe(0);
    expect(report2.validation.indexVerified).toBe(true);
    expect(report2.validation.status).toBe("SUCCESS");
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Concurrent-Write Protection (Maintenance Gate)
  // --------------------------------------------------------------------------
  test("10. Concurrent-write protection: maintenance gate blocks redeemCoupon during migration", async () => {
    // Clean prior locks in test database
    await db.collection("_migration_locks").deleteMany({});

    // 10A: Acquire migration lock
    await acquireMigrationLock(db, null, { ttlMs: 60000 });

    // Assert that maintenance lock is active
    const isActive = await couponRedemptionService.isCouponMigrationLockActive();
    expect(isActive).toBe(true);

    // 10B: Attempting coupon redemption throws 503 COUPON_REDEMPTION_MAINTENANCE
    await expect(
      couponRedemptionService.redeemCoupon({
        couponId: newId(),
        customerId: newId(),
        orderId: newId(),
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "COUPON_REDEMPTION_MAINTENANCE",
    });

    // 10C: Release migration lock
    await releaseMigrationLock(db, null);

    // Assert lock is no longer active
    const isNowActive = await couponRedemptionService.isCouponMigrationLockActive();
    expect(isNowActive).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Unique Index Verification
  // --------------------------------------------------------------------------
  test("11. Unique index verification: MongoDB rejects duplicate slot insertion with E11000", async () => {
    const col = getTestCol("scenario11_unique_enforcement");
    const couponId = newId();
    const customerId = newId();

    await col.insertOne({
      couponId,
      customerId,
      orderId: newId(),
      createdAt: new Date(),
    });

    // Run migration to apply slot 1 and create unique index
    await backfillCouponRedemptionSlots({
      db,
      collectionName: col.collectionName,
      isApply: true,
      skipLock: true,
    });

    // Attempt direct insertion of duplicate (couponId, customerId, redemptionSlot: 1)
    await expect(
      col.insertOne({
        couponId,
        customerId,
        orderId: newId(),
        redemptionSlot: 1, // Duplicate slot!
        createdAt: new Date(),
      })
    ).rejects.toMatchObject({
      code: 11000,
    });
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Invalid Environment Rejection
  // --------------------------------------------------------------------------
  test("12. Invalid environment rejection: rejects production --apply without --confirm-production", async () => {
    // Calling runMigration in production without confirmation should exit or throw
    const originalExit = process.exit;
    let exitCode = null;
    process.exit = (code) => {
      exitCode = code;
      throw new Error(`PROCESS_EXIT_${code}`);
    };

    try {
      await expect(
        runMigration({
          env: "production",
          isApply: true,
          confirmProduction: false,
          args: ["--apply"],
        })
      ).rejects.toThrow(/PROCESS_EXIT_1/);

      expect(exitCode).toBe(1);
    } finally {
      process.exit = originalExit;
    }
  });
});
