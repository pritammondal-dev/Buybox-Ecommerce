/**
 * Root Forwarder for Coupon Redemption Slot Migration
 * File: scripts/migrations/backfill-coupon-redemption-slots.js
 *
 * Delegates execution to backend/scripts/migrations/backfill-coupon-redemption-slots.js
 */

const migration = require("../../backend/scripts/migrations/backfill-coupon-redemption-slots.js");

if (require.main === module) {
  migration
    .runMigration()
    .then(() => {
      console.log("Process completed successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("FATAL MIGRATION ERROR:", err.message);
      process.exit(1);
    });
}

module.exports = migration;
