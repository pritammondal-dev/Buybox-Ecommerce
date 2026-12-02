/**
 * scripts/execute-archive-reservation-06-packages.js
 *
 * Controlled execution script for:
 * - PACKAGE 1: Order Metadata Alignment (Orders 10 & 11)
 * - PACKAGE 3: Existing Refund Record Synchronization (Order 3 / rfnd_TvIqMfPGX938eN)
 *
 * Operational Mode:
 *   --dry-run (default): Simulates all checks and displays proposed operations.
 *   --execute: Requires confirmation environment variable CONFIRM_PHASE6_EXECUTION="YES_EXECUTE_PACKAGES_1_AND_3".
 */

module.paths.unshift(require("path").resolve(__dirname, "../backend/node_modules"));
const mongoose = require("mongoose");
const env = require("../backend/src/config/env");
const { razorpay } = require("../backend/src/config/payment");
const Order = require("../backend/src/models/Order");
const Payment = require("../backend/src/models/Payment");
const Refund = require("../backend/src/models/Refund");
const Inventory = require("../backend/src/models/Inventory");
const InventoryTransaction = require("../backend/src/models/InventoryTransaction");
const reconciliationService = require("../backend/src/services/order-inventory-reconciliation.service");
const { processRefundWebhook } = require("../backend/src/services/refund-webhook.service");

const isExecute = process.argv.includes("--execute");
const isDryRun = !isExecute || process.argv.includes("--dry-run");

async function main() {
  console.log("================================================================================");
  console.log(" BUYBOX-PRODUCT-ARCHIVE-RESERVATION-06: CONTROLLED PACKAGES 1 & 3 EXECUTION");
  console.log(" Mode:", isDryRun ? "DRY-RUN (SIMULATION)" : "LIVE EXECUTION");
  console.log(" Timestamp:", new Date().toISOString());
  console.log("================================================================================\n");

  if (!isDryRun) {
    if (process.env.CONFIRM_PHASE6_EXECUTION !== "YES_EXECUTE_PACKAGES_1_AND_3") {
      console.error("FATAL: Live execution requested but CONFIRM_PHASE6_EXECUTION is not set to 'YES_EXECUTE_PACKAGES_1_AND_3'.");
      console.error("Aborting immediately.");
      process.exit(1);
    }
  }

  await mongoose.connect(env.MONGODB_URI);
  console.log("Connected to MongoDB:", env.MONGODB_URI.replace(/\/\/.*@/, "//***@"));

  // Baseline Inventory & Transaction counts
  const targetWarehouseId = new mongoose.Types.ObjectId("6a996ce0eb04c3d288d7e535");
  const targetVariantId = new mongoose.Types.ObjectId("6a993fae0a3e4ada3ad75f69");

  const baselineInventory = await Inventory.findOne({
    warehouseId: targetWarehouseId,
    productVariantId: targetVariantId,
  }).lean();

  const baselineTxCount = await InventoryTransaction.countDocuments();
  console.log("\n--- BASELINE INVENTORY METRICS ---");
  console.log("SKU: BB-HEADPHONE-BLK");
  console.log("OnHand:", baselineInventory.onHand, "| Reserved:", baselineInventory.reserved, "| Available:", baselineInventory.onHand - baselineInventory.reserved);
  console.log("Total InventoryTransaction records in DB:", baselineTxCount);

  // ============================================================================
  // PACKAGE 1: Order Metadata Alignment (Orders 10 & 11)
  // ============================================================================
  console.log("\n================================================================================");
  console.log(" EXECUTION: PACKAGE 1 — Order Metadata Alignment (Orders 10 & 11)");
  console.log("================================================================================");

  const targetOrders = [
    { orderNumber: "BB-MTSNTUR0-B15A4F72", id: "6aa002ce8c526546c1d35e48" },
    { orderNumber: "BB-MTV7U8GB-18BD63A8", id: "6aa25e7dd3099ca5ae4fcb97" },
  ];

  const pkg1Results = [];

  for (const target of targetOrders) {
    console.log(`\nInspecting Order ${target.orderNumber} (${target.id})...`);
    const beforeOrder = await Order.findById(target.id).lean();

    if (!beforeOrder) {
      throw new Error(`Order ${target.orderNumber} not found!`);
    }

    console.log("BEFORE State:");
    console.log("  Order status:", beforeOrder.status);
    console.log("  inventoryStatus:", beforeOrder.inventoryStatus);
    console.log("  cancellationStatus:", beforeOrder.cancellationStatus);
    console.log("  items count:", beforeOrder.items?.length);
    console.log("  item[0] SKU:", beforeOrder.items?.[0]?.sku, "| inventoryStatus:", beforeOrder.items?.[0]?.inventoryStatus, "| fulfillmentStatus:", beforeOrder.items?.[0]?.fulfillmentStatus);
    console.log("  timeline events count:", beforeOrder.timeline?.length || 0);

    const alreadyAligned = (beforeOrder.timeline || []).some(
      (ev) => ev.event === "INVENTORY_RECONCILIATION_ZERO_DELTA"
    );

    if (alreadyAligned && beforeOrder.inventoryStatus === "released") {
      console.log(`  [IDEMPOTENCY NOTICE] Order ${target.orderNumber} is ALREADY aligned. No update required.`);
      pkg1Results.push({ target, status: "SKIPPED_ALREADY_ALIGNED", before: beforeOrder, after: beforeOrder });
      continue;
    }

    const now = new Date();
    const updateDoc = {
      $set: {
        inventoryStatus: "released",
        inventoryReleasedAt: now,
        cancellationStatus: "completed",
        "items.$[elem].inventoryStatus": "released",
        "items.$[elem].inventoryReleasedAt": now,
        "items.$[elem].fulfillmentStatus": "cancelled",
        "items.$[elem].cancelledAt": now,
      },
      $push: {
        timeline: {
          event: "INVENTORY_RECONCILIATION_ZERO_DELTA",
          title: "Inventory Reservation Cleared (Zero Delta)",
          description: "Reservation hold closed without inventory deduction. Stock was historically absorbed by prior ledger operations (Tx 3 and Tx 37).",
          timestamp: now,
          actor: { actorType: "admin", actorId: "6a7f0df8e7638062837bc559" },
          metadata: {
            method: "ZERO_DELTA_HISTORICAL_EXHAUSTION",
            variantSku: "BB-HEADPHONE-BLK",
            quantity: 1,
            inventoryTransactionCreated: false,
            physicalStockMutated: false,
            reason: "Avoid negative reserved balance while aligning order cancellation lifecycle",
          },
        },
      },
    };

    if (isDryRun) {
      console.log("  [DRY-RUN] Would execute conditional updateOne with filter: { _id, 'timeline.event': { $ne: 'INVENTORY_RECONCILIATION_ZERO_DELTA' } }");
      pkg1Results.push({ target, status: "DRY_RUN_PENDING", before: beforeOrder });
    } else {
      const updateResult = await Order.updateOne(
        {
          _id: new mongoose.Types.ObjectId(target.id),
          "timeline.event": { $ne: "INVENTORY_RECONCILIATION_ZERO_DELTA" },
        },
        updateDoc,
        {
          arrayFilters: [{ "elem.sku": "BB-HEADPHONE-BLK" }],
        }
      );

      console.log("  Update result: matchedCount =", updateResult.matchedCount, ", modifiedCount =", updateResult.modifiedCount);

      const afterOrder = await Order.findById(target.id).lean();
      console.log("AFTER State:");
      console.log("  inventoryStatus:", afterOrder.inventoryStatus);
      console.log("  cancellationStatus:", afterOrder.cancellationStatus);
      console.log("  item[0] inventoryStatus:", afterOrder.items?.[0]?.inventoryStatus, "| fulfillmentStatus:", afterOrder.items?.[0]?.fulfillmentStatus);
      console.log("  timeline events count:", afterOrder.timeline?.length);
      const lastEvent = afterOrder.timeline?.[afterOrder.timeline.length - 1];
      console.log("  last timeline event:", lastEvent?.event, "-", lastEvent?.title);

      pkg1Results.push({ target, status: "COMMITTED", before: beforeOrder, after: afterOrder, updateResult });
    }
  }

  // ============================================================================
  // PACKAGE 3: Existing Refund Record Synchronization (Order 3 / rfnd_TvIqMfPGX938eN)
  // ============================================================================
  console.log("\n================================================================================");
  console.log(" EXECUTION: PACKAGE 3 — Existing Refund Record Synchronization (Order 3)");
  console.log("================================================================================");

  const targetRefundId = new mongoose.Types.ObjectId("6ae87e990a3a2c07347e79ad");
  const targetPaymentId = new mongoose.Types.ObjectId("6ae04c367e550cdf38cd64ea");
  const targetOrderId = new mongoose.Types.ObjectId("6ae04c367e550cdf38cd64d2");

  const beforeRefund = await Refund.findById(targetRefundId).lean();
  const beforePayment = await Payment.findById(targetPaymentId).lean();
  const beforeOrder3 = await Order.findById(targetOrderId).lean();

  console.log("\nBEFORE State for Order 3:");
  console.log("  Refund:", {
    _id: beforeRefund._id,
    status: beforeRefund.status,
    amount: beforeRefund.amount?.toString(),
    gatewayRefundId: beforeRefund.gatewayRefundId,
    processedAt: beforeRefund.processedAt,
  });
  console.log("  Payment:", {
    _id: beforePayment._id,
    status: beforePayment.status,
    amount: beforePayment.amount?.toString(),
    refundedAmount: beforePayment.refundedAmount?.toString(),
    refundReservedAmount: beforePayment.refundReservedAmount?.toString(),
  });
  console.log("  Order:", {
    _id: beforeOrder3._id,
    orderNumber: beforeOrder3.orderNumber,
    paymentStatus: beforeOrder3.paymentStatus,
    status: beforeOrder3.status,
  });

  // Step 1: Reconfirm Gateway Evidence Immediately
  console.log("\nStep 1: Reconfirming authoritative gateway evidence from Razorpay...");
  const gwRefund = await razorpay.refunds.fetch(beforeRefund.gatewayRefundId);
  console.log("  Gateway Refund fetched:");
  console.log("    ID:", gwRefund.id);
  console.log("    Payment ID:", gwRefund.payment_id);
  console.log("    Amount (paise):", gwRefund.amount, `(₹${gwRefund.amount / 100})`);
  console.log("    Status:", gwRefund.status);
  console.log("    ARN:", gwRefund.acquirer_data?.arn);
  console.log("    Created At:", new Date(gwRefund.created_at * 1000).toISOString());

  if (gwRefund.status !== "processed") {
    throw new Error(`CRITICAL: Gateway refund status is not 'processed'! Status: '${gwRefund.status}'. Aborting synchronization.`);
  }
  if (gwRefund.payment_id !== beforePayment.gatewayPaymentId) {
    throw new Error(`CRITICAL: Gateway payment ID mismatch! Expected ${beforePayment.gatewayPaymentId}, got ${gwRefund.payment_id}. Aborting.`);
  }

  console.log("  Gateway evidence 100% verified.");

  let pkg3Result = null;

  if (isDryRun) {
    console.log("\n[DRY-RUN] Would invoke processRefundWebhook with eventType: 'refund.processed' and verified payload.");
    pkg3Result = { status: "DRY_RUN_PENDING" };
  } else {
    console.log("\nStep 2: Invoking canonical processRefundWebhook synchronization...");
    const webhookPayload = {
      event: "refund.processed",
      payload: {
        refund: {
          entity: gwRefund,
        },
      },
    };

    const syncOutput = await processRefundWebhook({
      eventType: "refund.processed",
      payload: webhookPayload,
    });

    console.log("  processRefundWebhook output:", syncOutput);

    // Also ensure the ARN from gateway is recorded in Refund metadata if missing
    if (gwRefund.acquirer_data?.arn) {
      await Refund.updateOne(
        { _id: targetRefundId },
        {
          $set: {
            "metadata.arn": String(gwRefund.acquirer_data.arn),
            "metadata.reconciledVia": "CANONICAL_GATEWAY_WEBHOOK_SYNC",
          },
        }
      );
    }

    const afterRefund = await Refund.findById(targetRefundId).lean();
    const afterPayment = await Payment.findById(targetPaymentId).lean();
    const afterOrder3 = await Order.findById(targetOrderId).lean();

    console.log("\nAFTER State for Order 3:");
    console.log("  Refund:", {
      _id: afterRefund._id,
      status: afterRefund.status,
      amount: afterRefund.amount?.toString(),
      gatewayRefundId: afterRefund.gatewayRefundId,
      processedAt: afterRefund.processedAt,
      metadata: afterRefund.metadata,
    });
    console.log("  Payment:", {
      _id: afterPayment._id,
      status: afterPayment.status,
      amount: afterPayment.amount?.toString(),
      refundedAmount: afterPayment.refundedAmount?.toString(),
      refundReservedAmount: afterPayment.refundReservedAmount?.toString(),
    });
    console.log("  Order:", {
      _id: afterOrder3._id,
      orderNumber: afterOrder3.orderNumber,
      paymentStatus: afterOrder3.paymentStatus,
      status: afterOrder3.status,
    });

    pkg3Result = {
      status: "COMMITTED",
      syncOutput,
      before: { refund: beforeRefund, payment: beforePayment, order: beforeOrder3 },
      after: { refund: afterRefund, payment: afterPayment, order: afterOrder3 },
    };
  }

  // ============================================================================
  // POST-EXECUTION VERIFICATIONS & AUDIT CHECKS
  // ============================================================================
  console.log("\n================================================================================");
  console.log(" POST-EXECUTION VERIFICATION & AUDIT INTEGRITY CHECKS");
  console.log("================================================================================");

  // 1. Confirm Zero Inventory Mutations
  const finalInventory = await Inventory.findOne({
    warehouseId: targetWarehouseId,
    productVariantId: targetVariantId,
  }).lean();
  const finalTxCount = await InventoryTransaction.countDocuments();

  console.log("\n1. Inventory Integrity Verification:");
  console.log("  SKU: BB-HEADPHONE-BLK");
  console.log("  OnHand: Baseline =", baselineInventory.onHand, "--> Current =", finalInventory.onHand, "(Delta: 0)");
  console.log("  Reserved: Baseline =", baselineInventory.reserved, "--> Current =", finalInventory.reserved, "(Delta: 0)");
  console.log("  InventoryTransaction Count: Baseline =", baselineTxCount, "--> Current =", finalTxCount, "(Delta: 0)");

  if (finalInventory.onHand !== baselineInventory.onHand || finalInventory.reserved !== baselineInventory.reserved || finalTxCount !== baselineTxCount) {
    console.error("CRITICAL SAFETY BREACH: Inventory or Transaction count was modified during execution!");
    process.exit(1);
  }
  console.log("  [PASS] Zero physical or reserved inventory mutations verified.");
  console.log("  [PASS] Zero InventoryTransaction records created.");

  // 2. Read-Only Order Reconciliation Audit
  console.log("\n2. Read-Only Reconciliation Service Audit on Target Orders:");
  for (const oNum of ["BB-MTSNTUR0-B15A4F72", "BB-MTV7U8GB-18BD63A8", "BB-MVQC743K-11AEEDE4"]) {
    const audit = await reconciliationService.auditOrderInventory(oNum);
    console.log(`  Order ${oNum}:`);
    console.log("    hasDiscrepancy:", audit.hasDiscrepancy);
    console.log("    isAlreadyReconciled:", audit.isAlreadyReconciled);
    console.log("    proposedOperations count:", audit.proposedOperations.length);
  }

  console.log("\n================================================================================");
  console.log(" EXECUTION COMPLETED SUCCESSFULLY");
  console.log("================================================================================");

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("\nFATAL EXECUTION ERROR:", err);
  process.exit(1);
});
