#!/usr/bin/env node
/**
 * Historical Order Inventory Reconciliation CLI Utility
 *
 * Usage:
 *   # Dry-run audit for single order (no database changes):
 *   node scripts/reconcile-order-inventory.js --order BB-MVO43ZLX-1ED0A0AC --dry-run
 *
 *   # Scan all historical orders for discrepancies (dry-run):
 *   node scripts/reconcile-order-inventory.js --scan --dry-run
 *
 *   # Execute reconciliation (explicit authorization required):
 *   node scripts/reconcile-order-inventory.js --order BB-MVO43ZLX-1ED0A0AC --execute
 */

const mongoose = require("mongoose");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const reconciliationService = require("../src/services/order-inventory-reconciliation.service");

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/buybox?replicaSet=rs0";

async function main() {
  const args = process.argv.slice(2);
  const orderFlagIdx = args.indexOf("--order");
  const orderIdentifier = orderFlagIdx !== -1 ? args[orderFlagIdx + 1] : null;
  const isExecute = args.includes("--execute");
  const isScan = args.includes("--scan");
  const isDryRun = !isExecute;

  console.log("================================================================================");
  console.log(" BUYBOX E-COMMERCE — HISTORICAL ORDER INVENTORY RECONCILIATION");
  console.log("================================================================================");
  console.log(`Execution Mode: ${isDryRun ? "DRY-RUN (READ-ONLY)" : "LIVE EXECUTION (TRANSACTIONAL)"}`);
  console.log(`Target Database: ${MONGODB_URI.replace(/\/\/.*@/, "//***@")}`);
  console.log("--------------------------------------------------------------------------------\n");

  await mongoose.connect(MONGODB_URI);

  try {
    if (isScan) {
      console.log("Scanning historical orders for inventory discrepancies...\n");
      const scanResult = await reconciliationService.scanDiscrepancies({ limit: 200 });
      console.log(`Scanned: ${scanResult.totalScanned} candidates. Found ${scanResult.discrepancyCount} discrepancy(ies).\n`);

      for (const disc of scanResult.discrepancies) {
        console.log(`Order: ${disc.orderNumber} (ID: ${disc.orderId})`);
        console.log(`  Status: ${disc.orderStatus}, Fulfillment: ${disc.fulfillmentStatus}, Payment: ${disc.paymentStatus}`);
        console.log(`  Order inventoryStatus: ${disc.orderInventoryStatus}`);
        console.log(`  Shipments: ${disc.shipmentCount}, Ledger sales: ${disc.ledgerTransactions.sales}`);
        console.log(`  Proposed Operations: ${disc.proposedOperations.length}`);
        for (const op of disc.proposedOperations) {
          console.log(`    - SKU: ${op.sku}, Qty: ${op.quantity}`);
          console.log(`      onHand: ${op.onHandBefore} -> ${op.onHandAfter}`);
          console.log(`      reserved: ${op.reservedBefore} -> ${op.reservedAfter}`);
          console.log(`      idempotencyKey: ${op.idempotencyKey}`);
        }
        console.log("");
      }
      return;
    }

    if (!orderIdentifier) {
      console.error("Error: --order <orderNumberOrId> or --scan is required.");
      console.log("\nExamples:");
      console.log("  node scripts/reconcile-order-inventory.js --order BB-MVO43ZLX-1ED0A0AC --dry-run");
      console.log("  node scripts/reconcile-order-inventory.js --scan --dry-run");
      process.exit(1);
    }

    console.log(`Auditing target order: ${orderIdentifier} ...\n`);

    if (isDryRun) {
      const dryRunReport = await reconciliationService.reconcileOrder(orderIdentifier, { dryRun: true });
      const report = dryRunReport.report;

      console.log("DRY-RUN REPORT SUMMARY:");
      console.log(`  Order Number:           ${report.orderNumber}`);
      console.log(`  Order ID:               ${report.orderId}`);
      console.log(`  Order Status:           ${report.orderStatus}`);
      console.log(`  Payment Status:         ${report.paymentStatus}`);
      console.log(`  Fulfillment Status:     ${report.fulfillmentStatus}`);
      console.log(`  Current InventoryStatus:${report.orderInventoryStatus}`);
      console.log(`  Shipments Booked:       ${report.shipmentCount}`);
      console.log(`  Ledger Sales Tx Count:  ${report.ledgerTransactions.sales}`);
      console.log(`  Discrepancy Detected:   ${report.hasDiscrepancy ? "YES (LEAK DETECTED)" : "NO"}`);
      console.log(`  Already Reconciled:     ${report.isAlreadyReconciled ? "YES" : "NO"}\n`);

      if (report.proposedOperations.length > 0) {
        console.log("PROPOSED ATOMIC OPERATIONS:");
        for (const op of report.proposedOperations) {
          console.log(`  Operation: ${op.operation}`);
          console.log(`    SKU:                 ${op.sku}`);
          console.log(`    Variant ID:          ${op.productVariantId}`);
          console.log(`    Warehouse ID:        ${op.warehouseId}`);
          console.log(`    Inventory ID:        ${op.inventoryId}`);
          console.log(`    Quantity to Deduct:  ${op.quantity}`);
          console.log(`    onHand:              ${op.onHandBefore} -> ${op.onHandAfter} (decrement ${op.quantity})`);
          console.log(`    reserved:            ${op.reservedBefore} -> ${op.reservedAfter} (decrement ${op.quantity})`);
          console.log(`    available:           ${op.onHandBefore - op.reservedBefore} -> ${op.onHandAfter - op.reservedAfter} (unchanged)`);
          console.log(`    idempotencyKey:      ${op.idempotencyKey}`);
          console.log(`    orderItem Status:    ${op.updateItemStatus.from} -> ${op.updateItemStatus.to}`);
        }
        console.log("\n[SAFETY NOTICE]: Dry-run only. Zero changes written to database.");
        console.log("To execute live reconciliation, run with explicit authorization: --execute");
      } else {
        console.log("No proposed operations. Order inventory is already consistent.");
      }
    } else {
      console.log("LIVE EXECUTION AUTHORIZED. Applying atomic reconciliation in MongoDB transaction...\n");
      const result = await reconciliationService.reconcileOrder(orderIdentifier, {
        dryRun: false,
        actor: { role: "superadmin", userId: "cli_reconciliation_utility" },
      });

      console.log("EXECUTION RESULT:");
      console.log(`  Message: ${result.message}`);
      if (result.deductionSummary) {
        console.log(`  Items Deducted: ${result.deductionSummary.deductedCount}`);
        console.log(`  Items Skipped:  ${result.deductionSummary.skippedCount}`);
        for (const d of result.deductionSummary.deductions) {
          console.log(`    - SKU: ${d.sku}, Qty: ${d.quantity}, onHandAfter: ${d.onHandAfter}, reservedAfter: ${d.reservedAfter}`);
        }
      }
      const hasDiscrepancy = result.postReconciliationAudit
        ? result.postReconciliationAudit.hasDiscrepancy
        : (result.report ? result.report.hasDiscrepancy : false);
      console.log(`\nPost-Reconciliation Discrepancy Status: ${hasDiscrepancy ? "FAILED" : "VERIFIED CONSISTENT (0 DISCREPANCIES)"}`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error("Reconciliation script error:", err);
  process.exit(1);
});

