/**
 * BUYBOX E-COMMERCE — PRODUCTION DATABASE MIGRATION
 * File: backend/scripts/migrations/backfill-coupon-redemption-slots.js
 *
 * Purpose:
 * Backfills sequential redemptionSlot numbers on legacy CouponRedemption documents
 * and provisions the compound unique index required for VULN-05 concurrency protection.
 *
 * Target Collection: couponredemptions
 * Target Index: { couponId: 1, customerId: 1, redemptionSlot: 1 } (unique: true)
 *
 * Operational Capabilities:
 * - Read-only dry-run mode (--dry-run)
 * - Safe live execution mode (--apply)
 * - Production safety gate requiring --confirm-production
 * - Application-level maintenance gate (concurrent-write lock)
 * - Existing maximum-slot awareness per (couponId, customerId)
 * - Preflight duplicate detection on existing slotted documents
 * - Safe idempotency and partial-failure recovery
 * - Post-migration validation and structured reporting
 *
 * Usage:
 *   node backend/scripts/migrations/backfill-coupon-redemption-slots.js --dry-run
 *   node backend/scripts/migrations/backfill-coupon-redemption-slots.js --apply
 *   node backend/scripts/migrations/backfill-coupon-redemption-slots.js --apply --confirm-production
 */

require("dotenv").config();
const os = require("os");
const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");
const env = require("../../src/config/env");

let defaultRedis = null;
try {
  defaultRedis = require("../../src/config/redis");
} catch {
  // Optional Redis
}

const TARGET_COLLECTION = "couponredemptions";
const TARGET_INDEX_SPEC = { couponId: 1, customerId: 1, redemptionSlot: 1 };
const TARGET_INDEX_NAME = "couponId_1_customerId_1_redemptionSlot_1";
const LOCK_COLLECTION = "_migration_locks";
const LOCK_ID = "coupon_redemption_migration";
const REDIS_LOCK_KEY = "lock:maintenance:coupon-migration";
const DEFAULT_LOCK_TTL_MS = 600000; // 10 minutes

/**
 * Safely masks MongoDB URI credentials for logging
 */
function maskMongoUri(uri) {
  if (!uri || typeof uri !== "string") return "";
  return uri.replace(/\/\/(?:([^:]+):([^@]+)@)/, "//***:***@");
}

/**
 * Normalizes index key object for comparison
 */
function serializeKey(keyObj) {
  if (!keyObj || typeof keyObj !== "object") return "";
  return Object.entries(keyObj)
    .map(([k, v]) => `${k}:${v}`)
    .join("_");
}

/**
 * Acquires application-level migration maintenance lock
 * Sets a durable lock in MongoDB and a distributed key in Redis.
 */
async function acquireMigrationLock(db, redisClient = defaultRedis, options = {}) {
  const ttlMs = options.ttlMs || DEFAULT_LOCK_TTL_MS;
  const lockCol = db.collection(LOCK_COLLECTION);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  // Check existing active lock in MongoDB
  const existingLock = await lockCol.findOne({
    _id: LOCK_ID,
    active: true,
    expiresAt: { $gt: now },
  });

  if (existingLock && existingLock.pid !== process.pid) {
    throw new Error(
      `MIGRATION_ALREADY_IN_PROGRESS: Active maintenance lock held by pid ${existingLock.pid} on host ${existingLock.hostname || "unknown"} until ${existingLock.expiresAt.toISOString()}`
    );
  }

  // Upsert lock document
  await lockCol.updateOne(
    { _id: LOCK_ID },
    {
      $set: {
        active: true,
        acquiredAt: now,
        expiresAt,
        pid: process.pid,
        hostname: os.hostname(),
        migration: "backfill-coupon-redemption-slots",
      },
    },
    { upsert: true }
  );

  // Set Redis maintenance key if available
  if (redisClient && (redisClient.status === "ready" || redisClient.status === "connect")) {
    try {
      await redisClient.set(REDIS_LOCK_KEY, `pid:${process.pid}`, "PX", ttlMs);
    } catch (err) {
      console.warn(`[WARN] Failed to set Redis maintenance lock key: ${err.message}`);
    }
  }

  return { active: true, expiresAt };
}

/**
 * Releases application-level migration maintenance lock
 */
async function releaseMigrationLock(db, redisClient = defaultRedis) {
  try {
    const lockCol = db.collection(LOCK_COLLECTION);
    await lockCol.updateOne(
      { _id: LOCK_ID },
      {
        $set: {
          active: false,
          releasedAt: new Date(),
        },
      }
    );
  } catch (err) {
    console.warn(`[WARN] Error releasing MongoDB migration lock: ${err.message}`);
  }

  if (redisClient && (redisClient.status === "ready" || redisClient.status === "connect")) {
    try {
      await redisClient.del(REDIS_LOCK_KEY);
    } catch (err) {
      console.warn(`[WARN] Error releasing Redis maintenance lock key: ${err.message}`);
    }
  }
}

/**
 * Preflight check: scans existing slotted records for pre-existing duplicate slot collisions.
 */
async function checkExistingSlotDuplicates(collection) {
  const pipeline = [
    {
      $match: {
        redemptionSlot: { $exists: true, $ne: null },
      },
    },
    {
      $group: {
        _id: {
          couponId: "$couponId",
          customerId: "$customerId",
          redemptionSlot: "$redemptionSlot",
        },
        count: { $sum: 1 },
        ids: { $push: "$_id" },
      },
    },
    {
      $match: {
        count: { $gt: 1 },
      },
    },
  ];

  const duplicates = await collection.aggregate(pipeline).toArray();
  return {
    hasDuplicates: duplicates.length > 0,
    duplicateCount: duplicates.length,
    duplicates,
  };
}

/**
 * Core Migration Engine:
 * Backfills sequential redemptionSlot numbers on legacy documents and provisions compound unique index.
 *
 * @param {Object} params
 * @param {import("mongodb").Db} params.db - Connected MongoDB Db instance
 * @param {boolean} [params.isApply=false] - Apply updates (true) or dry-run (false)
 * @param {boolean} [params.isDryRun=true] - Dry run mode
 * @param {number} [params.batchSize=500] - Batch size for updates
 * @param {string} [params.collectionName='couponredemptions'] - Target collection name
 * @param {boolean} [params.skipLock=false] - Skip maintenance locking (for isolated tests)
 * @param {Object} [params.redisClient] - Redis client for maintenance lock
 * @returns {Promise<Object>} Structured migration result report
 */
async function backfillCouponRedemptionSlots(params = {}) {
  const {
    db,
    isApply = false,
    isDryRun = !isApply,
    batchSize = 500,
    collectionName = TARGET_COLLECTION,
    skipLock = false,
    redisClient = defaultRedis,
  } = params;

  if (!db) {
    throw new Error("backfillCouponRedemptionSlots requires an active MongoDB db instance.");
  }

  const startTime = Date.now();
  const collection = db.collection(collectionName);

  const report = {
    timestamp: new Date().toISOString(),
    mode: isApply ? "APPLY" : "DRY-RUN",
    collection: collectionName,
    preflight: {
      existingSlotDuplicatesFound: 0,
      totalUnslottedDocuments: 0,
      uniquePairsFound: 0,
    },
    execution: {
      plannedUpdates: 0,
      documentsUpdated: 0,
      batchesProcessed: 0,
      indexCreated: false,
      indexAlreadyExisted: false,
      indexBuildDurationMs: 0,
    },
    validation: {
      remainingUnslotted: 0,
      indexVerified: false,
      status: "PENDING",
    },
    durationMs: 0,
  };

  // 1. Acquire Maintenance Gate if in live apply mode
  let lockAcquired = false;
  let heartbeatTimer = null;

  if (isApply && !skipLock) {
    await acquireMigrationLock(db, redisClient);
    lockAcquired = true;

    // Heartbeat auto-renewal every 30s
    heartbeatTimer = setInterval(async () => {
      try {
        await db.collection(LOCK_COLLECTION).updateOne(
          { _id: LOCK_ID, active: true },
          { $set: { expiresAt: new Date(Date.now() + DEFAULT_LOCK_TTL_MS) } }
        );
      } catch {
        // Heartbeat renewal warning
      }
    }, 30000);
    heartbeatTimer.unref();
  }

  try {
    // 2. Preflight Check: Inspect existing indexes on collection
    let existingIndexes = [];
    try {
      existingIndexes = await collection.indexes();
    } catch {
      existingIndexes = [];
    }
    const targetSerialized = serializeKey(TARGET_INDEX_SPEC);
    const existingTargetIndex = existingIndexes.find(
      (idx) => idx.name === TARGET_INDEX_NAME || serializeKey(idx.key) === targetSerialized
    );

    if (existingTargetIndex) {
      if (existingTargetIndex.unique) {
        report.execution.indexAlreadyExisted = true;
      } else {
        throw new Error(
          `CONFLICTING_INDEX: Index '${existingTargetIndex.name}' exists on ${collectionName} with matching keys but unique: false.`
        );
      }
    }

    // 3. Preflight Check: Detect existing slot collisions in database
    const preflightDuplicates = await checkExistingSlotDuplicates(collection);
    report.preflight.existingSlotDuplicatesFound = preflightDuplicates.duplicateCount;

    if (preflightDuplicates.hasDuplicates) {
      throw new Error(
        `PREFLIGHT_COLLISION_ERROR: Found ${preflightDuplicates.duplicateCount} duplicate slot combination(s) in existing data before migration! Duplicate combinations: ${JSON.stringify(preflightDuplicates.duplicates)}`
      );
    }

    // 4. Query all unslotted records (deterministic sort by createdAt ASC, _id ASC)
    const unslottedDocs = await collection
      .find({
        $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
      })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    report.preflight.totalUnslottedDocuments = unslottedDocs.length;

    // 5. Calculate slot allocations with max-existing-slot query per pair
    const slotTrackers = new Map();
    const plannedUpdates = [];

    for (const doc of unslottedDocs) {
      const key = `${doc.couponId}_${doc.customerId}`;

      if (!slotTrackers.has(key)) {
        // Query database for current highest slot assigned to this (couponId, customerId)
        const highestExisting = await collection
          .find({
            couponId: doc.couponId,
            customerId: doc.customerId,
            redemptionSlot: { $exists: true, $ne: null },
          })
          .sort({ redemptionSlot: -1 })
          .limit(1)
          .toArray();

        const currentMax =
          highestExisting.length > 0 && typeof highestExisting[0].redemptionSlot === "number"
            ? highestExisting[0].redemptionSlot
            : 0;

        slotTrackers.set(key, currentMax);
      }

      const nextSlot = slotTrackers.get(key) + 1;
      slotTrackers.set(key, nextSlot);

      plannedUpdates.push({
        _id: doc._id,
        couponId: doc.couponId,
        customerId: doc.customerId,
        assignedSlot: nextSlot,
      });
    }

    report.preflight.uniquePairsFound = slotTrackers.size;
    report.execution.plannedUpdates = plannedUpdates.length;

    // Dry-run returns planned summary without database mutations
    if (isDryRun) {
      report.validation.remainingUnslotted = unslottedDocs.length;
      report.validation.indexVerified = !!existingTargetIndex?.unique;
      report.validation.status = "DRY_RUN_COMPLETED";
      report.durationMs = Date.now() - startTime;
      return report;
    }

    // 6. Apply updates in batches
    if (plannedUpdates.length > 0) {
      let processed = 0;
      for (let i = 0; i < plannedUpdates.length; i += batchSize) {
        const batch = plannedUpdates.slice(i, i + batchSize);
        for (const update of batch) {
          // Use atomic filter ensuring document has not been updated concurrently
          const updateRes = await collection.updateOne(
            {
              _id: update._id,
              $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
            },
            {
              $set: {
                redemptionSlot: update.assignedSlot,
              },
            }
          );
          if (updateRes.modifiedCount > 0) {
            report.execution.documentsUpdated++;
          }
        }
        report.execution.batchesProcessed++;
      }
    }

    // 7. Post-backfill delta check: confirm no newly added unslotted documents exist
    let remainingUnslotted = await collection.countDocuments({
      $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
    });

    // If concurrent writes slipped through, loop to backfill them
    let deltaRounds = 0;
    while (remainingUnslotted > 0 && deltaRounds < 3) {
      deltaRounds++;
      const deltaDocs = await collection
        .find({
          $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
        })
        .sort({ createdAt: 1, _id: 1 })
        .toArray();

      for (const doc of deltaDocs) {
        const key = `${doc.couponId}_${doc.customerId}`;
        const maxDoc = await collection
          .find({
            couponId: doc.couponId,
            customerId: doc.customerId,
            redemptionSlot: { $exists: true, $ne: null },
          })
          .sort({ redemptionSlot: -1 })
          .limit(1)
          .toArray();
        const curMax = maxDoc.length > 0 ? maxDoc[0].redemptionSlot : 0;
        const nextSlot = curMax + 1;

        const deltaRes = await collection.updateOne(
          {
            _id: doc._id,
            $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
          },
          { $set: { redemptionSlot: nextSlot } }
        );
        if (deltaRes.modifiedCount > 0) {
          report.execution.documentsUpdated++;
        }
      }

      remainingUnslotted = await collection.countDocuments({
        $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
      });
    }

    if (remainingUnslotted > 0) {
      throw new Error(
        `CONCURRENT_WRITE_LEAK: ${remainingUnslotted} unslotted documents remain after delta processing.`
      );
    }

    // 8. Provision compound unique index
    if (report.execution.indexAlreadyExisted) {
      report.execution.indexCreated = false;
    } else {
      const indexStartTime = Date.now();
      await collection.createIndex(TARGET_INDEX_SPEC, {
        unique: true,
        name: TARGET_INDEX_NAME,
      });
      report.execution.indexBuildDurationMs = Date.now() - indexStartTime;
      report.execution.indexCreated = true;
    }

    // 9. Post-Migration Verification
    const finalIndexes = await collection.indexes();
    const verifiedIndex = finalIndexes.find(
      (idx) => idx.name === TARGET_INDEX_NAME || serializeKey(idx.key) === targetSerialized
    );
    const finalUnslotted = await collection.countDocuments({
      $or: [{ redemptionSlot: { $exists: false } }, { redemptionSlot: null }],
    });

    report.validation.remainingUnslotted = finalUnslotted;
    report.validation.indexVerified = !!verifiedIndex && verifiedIndex.unique === true;

    if (finalUnslotted !== 0) {
      throw new Error(`VALIDATION_FAILED: ${finalUnslotted} unslotted documents remain in ${collectionName}.`);
    }

    if (!report.validation.indexVerified) {
      throw new Error(`VALIDATION_FAILED: Unique index '${TARGET_INDEX_NAME}' was not verified on ${collectionName}.`);
    }

    report.validation.status = "SUCCESS";
    report.durationMs = Date.now() - startTime;
    return report;
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
    if (lockAcquired) {
      await releaseMigrationLock(db, redisClient);
    }
  }
}

/**
 * CLI Runner with environment and argument validation
 */
async function runMigration(options = {}) {
  const args = options.args || process.argv.slice(2);
  const isApply = options.isApply !== undefined ? options.isApply : args.includes("--apply");
  const isDryRun = options.isDryRun !== undefined ? options.isDryRun : (!isApply || args.includes("--dry-run"));
  const hasProdConfirm = options.confirmProduction !== undefined ? options.confirmProduction : args.includes("--confirm-production");
  const currentEnv = options.env || process.env.NODE_ENV || env.NODE_ENV || "development";
  const mongoUri = options.mongoUri || env.MONGODB_URI;
  const skipLock = options.skipLock || args.includes("--skip-lock");

  // Validate command line switches
  if (!isDryRun && !isApply) {
    console.error("ERROR: Must specify either --dry-run or --apply.");
    process.exit(1);
  }

  // Production safety guard
  if (currentEnv === "production" && isApply && !hasProdConfirm) {
    console.error("SAFETY ERROR: In production environment, --apply requires explicit --confirm-production.");
    process.exit(1);
  }

  console.log("================================================================================");
  console.log(`BUYBOX COUPON REDEMPTION MIGRATION [${isApply ? "APPLY MODE" : "READ-ONLY DRY-RUN"}]`);
  console.log(`- Environment:        ${currentEnv}`);
  console.log(`- Database:           ${maskMongoUri(mongoUri)}`);
  console.log(`- Target Collection:  ${TARGET_COLLECTION}`);
  console.log(`- Target Index:       ${JSON.stringify(TARGET_INDEX_SPEC)} (unique: true)`);
  console.log("================================================================================");

  // Connect using dedicated mongoose connection with autoIndex: false
  const conn = await mongoose.createConnection(mongoUri, { autoIndex: false }).asPromise();
  const db = conn.db;

  try {
    const report = await backfillCouponRedemptionSlots({
      db,
      isApply,
      isDryRun,
      skipLock,
    });

    console.log("\n--------------------------------------------------------------------------------");
    console.log(" MIGRATION EXECUTION REPORT");
    console.log("--------------------------------------------------------------------------------");
    console.log(`- Status:                       ${report.validation.status}`);
    console.log(`- Mode:                         ${report.mode}`);
    console.log(`- Unslotted Docs Found:         ${report.preflight.totalUnslottedDocuments}`);
    console.log(`- Planned Updates:              ${report.execution.plannedUpdates}`);
    console.log(`- Documents Updated:            ${report.execution.documentsUpdated}`);
    console.log(`- Index Created:                ${report.execution.indexCreated}`);
    console.log(`- Index Already Existed:        ${report.execution.indexAlreadyExisted}`);
    console.log(`- Index Verified (unique:true): ${report.validation.indexVerified ? "YES" : "NO"}`);
    console.log(`- Remaining Unslotted:          ${report.validation.remainingUnslotted}`);
    console.log(`- Duration:                     ${report.durationMs}ms`);
    console.log("--------------------------------------------------------------------------------");

    // Save report to disk if migration-reports directory exists
    const reportsDir = path.join(__dirname, "..", "migration-reports");
    if (fs.existsSync(reportsDir)) {
      const reportPath = path.join(reportsDir, `coupon_redemption_migration_${Date.now()}.json`);
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
      console.log(`Report written to: ${reportPath}`);
    }

    if (report.validation.status !== "SUCCESS" && report.validation.status !== "DRY_RUN_COMPLETED") {
      throw new Error(`Migration completed with abnormal status: ${report.validation.status}`);
    }

    return report;
  } finally {
    await conn.close();
  }
}

// CLI entry point
if (require.main === module) {
  runMigration()
    .then(() => {
      console.log("Process completed successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("FATAL MIGRATION ERROR:", err.message);
      process.exit(1);
    });
}

module.exports = {
  TARGET_COLLECTION,
  TARGET_INDEX_SPEC,
  TARGET_INDEX_NAME,
  LOCK_COLLECTION,
  LOCK_ID,
  REDIS_LOCK_KEY,
  maskMongoUri,
  serializeKey,
  acquireMigrationLock,
  releaseMigrationLock,
  checkExistingSlotDuplicates,
  backfillCouponRedemptionSlots,
  runMigration,
};
