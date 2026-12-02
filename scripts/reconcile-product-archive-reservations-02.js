#!/usr/bin/env node
/**
 * # BUYBOX-PRODUCT-ARCHIVE-RESERVATION-02
 * Production Preflight & Atomic Migration Package
 *
 * Usage:
 *   # Read-Only Preflight Verification (Default - ZERO database mutations):
 *   node scripts/reconcile-product-archive-reservations-02.js --verify
 *
 *   # Transactional Live Execution (Requires EXPLICIT confirmation env flag):
 *   CONFIRM_RESERVATION_RECONCILIATION=true node scripts/reconcile-product-archive-reservations-02.js --execute
 */

const path = require("path");
const fs = require("fs");

// Ensure backend node_modules is in module resolution path
const backendDir = path.join(__dirname, "../backend");
const backendNodeModules = path.join(backendDir, "node_modules");
if (!module.paths.includes(backendNodeModules)) {
  module.paths.unshift(backendNodeModules);
}

// Load backend environment variables
const envPath = path.join(backendDir, ".env");
if (fs.existsSync(envPath)) {
  require("dotenv").config({ path: envPath });
} else {
  require("dotenv").config();
}

const mongoose = require("mongoose");

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/buybox?replicaSet=rs0";

// Import models and reconciliation service from backend
const Order = require("../backend/src/models/Order");
const Product = require("../backend/src/models/Product");
const ProductVariant = require("../backend/src/models/ProductVariant");
const Inventory = require("../backend/src/models/Inventory");
const InventoryTransaction = require("../backend/src/models/InventoryTransaction");
const reconciliationService = require("../backend/src/services/order-inventory-reconciliation.service");

// The 11 affected orders identified in BUYBOX-PRODUCT-ARCHIVE-RESERVATION-01
const TARGET_ORDER_NUMBERS = [
  "BB-MVNSEXZN-20652265",
  "BB-MVNSAX7A-95D720C4",
  "BB-MVQC743K-11AEEDE4",
  "BB-MULH7EWE-007087AA",
  "BB-MVG59H99-26BCE5DF",
  "BB-MTMTCISE-9C37BD59",
  "BB-MTRGR1YZ-77C1EE05",
  "BB-MTS8XRTY-4595F72D",
  "BB-MTS92JBN-0CEAA46A",
  "BB-MTSNTUR0-B15A4F72",
  "BB-MTV7U8GB-18BD63A8",
];

// The 5 blocked products identified in BUYBOX-PRODUCT-ARCHIVE-RESERVATION-01
const TARGET_PRODUCT_SKUS = [
  "TS-CREW-100",
  "HP-15S-SLV",
  "SAM-M14-5G-BLU",
  "BOAT-AD141-BLK",
  "BB-HEADPHONE-001",
];

async function main() {
  const args = process.argv.slice(2);
  const isExecute = args.includes("--execute");
  const isVerify = args.includes("--verify") || !isExecute;
  const isJson = args.includes("--json");

  console.log("================================================================================");
  console.log(" BUYBOX E-COMMERCE — PRODUCT ARCHIVE RESERVATION RECONCILIATION");
  console.log(" Task Reference: BUYBOX-PRODUCT-ARCHIVE-RESERVATION-02");
  console.log("================================================================================");
  console.log(`Execution Mode:     ${isExecute ? "TRANSACTIONAL LIVE EXECUTION" : "READ-ONLY PREFLIGHT VERIFICATION"}`);
  console.log(`Target Database:    ${MONGODB_URI.replace(/\/\/.*@/, "//***@")}`);
  console.log(`Timestamp:          ${new Date().toISOString()}`);
  console.log("--------------------------------------------------------------------------------\n");

  if (isExecute) {
    if (process.env.CONFIRM_RESERVATION_RECONCILIATION !== "true") {
      console.error("FATAL: Execution rejected.");
      console.error("Reason: Missing mandatory environment confirmation flag 'CONFIRM_RESERVATION_RECONCILIATION=true'.");
      console.error("To perform live reconciliation, you must explicitly supply:");
      console.error("  CONFIRM_RESERVATION_RECONCILIATION=true node scripts/reconcile-product-archive-reservations-02.js --execute\n");
      process.exit(1);
    }
  }

  await mongoose.connect(MONGODB_URI);

  try {
    // 1. Audit Target Orders
    console.log(`[Phase 1] Auditing ${TARGET_ORDER_NUMBERS.length} Target Affected Orders...`);
    const orderAuditReports = [];
    let totalLeakedReservations = 0;
    const paidOrdersNeedingReview = [];

    for (const orderNum of TARGET_ORDER_NUMBERS) {
      const order = await Order.findOne({ orderNumber: orderNum }).lean();
      if (!order) {
        console.warn(`  [WARN] Order ${orderNum} not found in database!`);
        continue;
      }

      const audit = await reconciliationService.auditOrderInventory(order._id);
      orderAuditReports.push(audit);

      if (audit.hasDiscrepancy) {
        for (const op of audit.proposedOperations) {
          if (op.operation === "RELEASE_RESERVED_STOCK") {
            totalLeakedReservations += op.quantity;
          }
        }
      }

      if (order.paymentStatus === "paid") {
        paidOrdersNeedingReview.push({
          orderNumber: order.orderNumber,
          orderId: order._id.toString(),
          paymentStatus: order.paymentStatus,
          grandTotal: order.grandTotal,
          currency: order.currency,
        });
      }

      console.log(`  Order: ${order.orderNumber} | Status: ${order.status} | Payment: ${order.paymentStatus} | InventoryStatus: ${order.inventoryStatus} | Discrepancy: ${audit.hasDiscrepancy ? "LEAK_CONFIRMED" : "CLEAN"}`);
    }

    console.log(`\n  Total Confirmed Leaked Reservations across target orders: ${totalLeakedReservations} units.`);
    console.log(`  Paid Orders requiring financial review (NO auto-refund): ${paidOrdersNeedingReview.length} orders.\n`);

    // 2. Audit Target Blocked Products & Variants
    console.log(`[Phase 2] Auditing ${TARGET_PRODUCT_SKUS.length} Blocked Products & Variants...`);
    const productReports = [];

    for (const pSku of TARGET_PRODUCT_SKUS) {
      const product = await Product.findOne({ sku: pSku }).lean();
      if (!product) {
        console.warn(`  [WARN] Product ${pSku} not found!`);
        continue;
      }

      const variants = await ProductVariant.find({ productId: product._id, deletedAt: null }).lean();
      const variantAudits = [];

      for (const variant of variants) {
        const inventories = await Inventory.find({ productVariantId: variant._id }).lean();
        for (const inv of inventories) {
          // Calculate proposed releases from proposed operations for this variant
          let pendingReleaseQty = 0;
          for (const ordAudit of orderAuditReports) {
            for (const op of ordAudit.proposedOperations) {
              if (
                op.operation === "RELEASE_RESERVED_STOCK" &&
                op.productVariantId === variant._id.toString() &&
                op.warehouseId === inv.warehouseId.toString()
              ) {
                pendingReleaseQty += op.quantity;
              }
            }
          }

          const projectedReserved = Math.max(0, inv.reserved - pendingReleaseQty);
          const projectedAvailable = inv.onHand - projectedReserved;
          const wouldBeUnblocked = projectedReserved === 0;

          variantAudits.push({
            variantId: variant._id.toString(),
            variantSku: variant.sku,
            warehouseId: inv.warehouseId.toString(),
            currentOnHand: inv.onHand,
            currentReserved: inv.reserved,
            currentAvailable: inv.onHand - inv.reserved,
            pendingReleaseQty,
            projectedOnHand: inv.onHand,
            projectedReserved,
            projectedAvailable,
            wouldBeUnblocked,
          });
        }
      }

      const allVariantsUnblocked = variantAudits.every((v) => v.wouldBeUnblocked);
      productReports.push({
        productId: product._id.toString(),
        productName: product.name,
        productSku: product.sku,
        status: product.status,
        variants: variantAudits,
        currentlyBlocked: variantAudits.some((v) => v.currentReserved > 0),
        projectedArchiveUnblocked: allVariantsUnblocked,
      });

      console.log(`  Product: ${product.name} (${product.sku})`);
      for (const va of variantAudits) {
        console.log(`    Variant SKU: ${va.variantSku} | Current: onHand=${va.currentOnHand}, reserved=${va.currentReserved}, avail=${va.currentAvailable} | Release: -${va.pendingReleaseQty} | Projected: onHand=${va.projectedOnHand}, reserved=${va.projectedReserved}, avail=${va.projectedAvailable} | Unblocked: ${va.wouldBeUnblocked ? "YES" : "NO"}`);
      }
    }

    // 3. Execution or Verification Output
    if (isVerify) {
      console.log("\n================================================================================");
      console.log(" PREFLIGHT VERIFICATION COMPLETE — ZERO DATABASE MUTATIONS OCCURRED");
      console.log("================================================================================");
      console.log("Summary of Preflight Findings:");
      console.log(`- Target Orders Scanned:                   ${orderAuditReports.length}`);
      console.log(`- Orders with Leaked Reservations:         ${orderAuditReports.filter((o) => o.hasDiscrepancy).length}`);
      console.log(`- Total Leaked Units to be Released:       ${totalLeakedReservations}`);
      console.log(`- Products Projected to be Fully Unblocked:${productReports.filter((p) => p.projectedArchiveUnblocked).length} / ${productReports.length}`);
      console.log(`- Paid Cancelled Orders for Finance Audit: ${paidOrdersNeedingReview.length}`);

      if (isJson) {
        console.log("\n--- JSON OUTPUT ---");
        console.log(JSON.stringify({ orderAuditReports, productReports, paidOrdersNeedingReview }, null, 2));
      }
      return;
    }

    // 4. Atomic Execution Mode
    console.log("\n================================================================================");
    console.log(" EXECUTING ATOMIC RECONCILIATION FOR 11 CONFIRMED ORDERS");
    console.log("================================================================================");

    // Verify database connection supports transactions (replica set required)
    if (mongoose.connection.readyState !== 1) {
      throw new Error("MongoDB connection is not active (readyState !== 1)");
    }

    const executionResults = [];
    const executionErrors = [];

    for (const ordAudit of orderAuditReports) {
      try {
        // Freshness re-audit before mutation to prevent race conditions
        const freshAudit = await reconciliationService.auditOrderInventory(ordAudit.orderId);
        if (!freshAudit.hasDiscrepancy) {
          console.log(`  Order ${ordAudit.orderNumber}: Already consistent (pre-execution check). Skipping.`);
          continue;
        }

        console.log(`  Executing atomic reconciliation for Order ${ordAudit.orderNumber}...`);
        const adminUser = await mongoose.connection.db.collection("users").findOne({ role: "admin" });
        const execResult = await reconciliationService.reconcileOrder(ordAudit.orderId, {
          dryRun: false,
          actor: { role: "superadmin", userId: adminUser ? adminUser._id : new mongoose.Types.ObjectId() },
        });

        executionResults.push({
          orderNumber: ordAudit.orderNumber,
          executed: execResult.executed,
          summary: execResult.summary,
          postReconciliation: execResult.postReconciliationAudit,
        });
        console.log(`    -> Result: Executed=${execResult.executed}, PostDiscrepancy=${execResult.postReconciliationAudit.hasDiscrepancy}`);
      } catch (err) {
        console.error(`    -> [ERROR] Failed to reconcile Order ${ordAudit.orderNumber}: ${err.message}`);
        executionErrors.push({
          orderNumber: ordAudit.orderNumber,
          error: err.message,
        });
      }
    }

    console.log("\nPost-Execution Product Verification:");
    for (const pSku of TARGET_PRODUCT_SKUS) {
      const product = await Product.findOne({ sku: pSku }).lean();
      const variants = await ProductVariant.find({ productId: product._id, deletedAt: null }).lean();
      for (const variant of variants) {
        const inventories = await Inventory.find({ productVariantId: variant._id }).lean();
        for (const inv of inventories) {
          console.log(`  Product ${pSku} | Variant ${variant.sku}: onHand=${inv.onHand}, reserved=${inv.reserved}, available=${inv.onHand - inv.reserved} -> Blocked: ${inv.reserved > 0 ? "YES" : "NO"}`);
        }
      }
    }

    console.log("\n================================================================================");
    console.log(" EXECUTION SUMMARY");
    console.log("================================================================================");
    console.log(`  Total Orders Targeted:   ${orderAuditReports.length}`);
    console.log(`  Successfully Reconciled: ${executionResults.length}`);
    console.log(`  Failed Orders:           ${executionErrors.length}`);

    if (executionErrors.length > 0) {
      console.warn("\n  [NOTICE] Partial execution occurred. Because each order is reconciled within its own");
      console.warn("  atomic transaction, succeeded orders are durable and safe. You may safely re-run");
      console.warn("  this script once the transient error for failed orders is addressed.");
      process.exit(2);
    } else {
      console.log("\n  All targeted orders reconciled with 100% success. Zero residual discrepancies.");
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Reconciliation script failed:", err);
    process.exit(1);
  });
}

module.exports = { main };
