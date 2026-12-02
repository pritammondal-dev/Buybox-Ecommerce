#!/usr/bin/env node
/**
 * # BUYBOX-PRODUCT-ARCHIVE-RESERVATION-02
 * Production Preflight & Atomic Migration Package (backend/scripts wrapper)
 */

const { main } = require("../../scripts/reconcile-product-archive-reservations-02");

if (require.main === module) {
  main().catch((err) => {
    console.error("Reconciliation script failed:", err);
    process.exit(1);
  });
}

