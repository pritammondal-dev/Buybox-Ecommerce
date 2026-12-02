const mongoose = require("mongoose");
const Order = require("../models/Order");
const Shipment = require("../models/Shipment");
const Inventory = require("../models/Inventory");
const InventoryTransaction = require("../models/InventoryTransaction");
const AuditLog = require("../models/AuditLog");
const inventoryService = require("./inventory.service");
const logger = require("../config/logger");
const AppError = require("../errors/AppError");

/**
 * Historical Inventory Reconciliation Service
 * Audits and reconciles orders with mismatched inventory states.
 */
class OrderInventoryReconciliationService {
  /**
   * Audit an order's inventory state without mutations.
   *
   * @param {string|mongoose.Types.ObjectId} orderIdentifier - Order ID or orderNumber
   * @param {Object} options
   * @returns {Promise<Object>} Audit report with discrepancy analysis and proposed operations
   */
  async auditOrderInventory(orderIdentifier, options = {}) {
    if (!orderIdentifier) {
      throw new AppError("Order identifier is required", 400, "MISSING_ORDER_IDENTIFIER");
    }

    const query = mongoose.Types.ObjectId.isValid(orderIdentifier)
      ? { _id: new mongoose.Types.ObjectId(orderIdentifier) }
      : { orderNumber: String(orderIdentifier).trim() };

    let orderQuery = Order.findOne(query);
    if (options.session) orderQuery = orderQuery.session(options.session);
    const order = await orderQuery;

    if (!order) {
      throw new AppError(`Order not found for identifier '${orderIdentifier}'`, 404, "ORDER_NOT_FOUND");
    }

    // 1. Shipment History
    let shipmentQuery = Shipment.find({ orderId: order._id });
    if (options.session) shipmentQuery = shipmentQuery.session(options.session);
    const shipments = await shipmentQuery.lean();

    // 2. Inventory Ledger / Transactions
    let txQuery = InventoryTransaction.find({
      $or: [{ referenceId: order._id.toString() }, { referenceId: order._id }],
    });
    if (options.session) txQuery = txQuery.session(options.session);
    const transactions = await txQuery.lean();

    const saleTransactions = transactions.filter((t) => t.type === "sale");
    const reservationTransactions = transactions.filter((t) => t.type === "reservation");

    // 3. Item Level Analysis
    const itemAudits = [];
    let hasDiscrepancy = false;
    let proposedOperations = [];

    const isOrderTerminalFulfilled = ["shipped", "delivered", "completed"].includes(order.status);
    const isOrderCancelled = order.status === "cancelled";

    for (const item of order.items || []) {
      const isPhysical = !item.isVirtual && !item.isDownloadable && item.inventoryStatus !== "not_required";
      if (!isPhysical) {
        continue;
      }

      // Check current DB inventory counters
      let invQuery = Inventory.findOne({
        productVariantId: item.productVariantId,
        warehouseId: item.warehouseId,
      });
      if (options.session) invQuery = invQuery.session(options.session);
      const inventory = await invQuery.lean();

      // Check if item has a corresponding sale transaction
      const canonicalIdempotencyKey = `order-item-deduct-${order._id.toString()}-${item._id.toString()}`;
      const itemSaleTx = saleTransactions.find(
        (t) =>
          t.idempotencyKey === canonicalIdempotencyKey ||
          (t.productVariantId?.toString() === item.productVariantId?.toString() &&
            t.warehouseId?.toString() === item.warehouseId?.toString())
      );

      const isDeductedInItem = item.inventoryStatus === "deducted";
      const isDeductedInLedger = Boolean(itemSaleTx);

      let itemDiscrepancy = null;

      if (isOrderTerminalFulfilled) {
        if (item.fulfillmentStatus === "cancelled") {
          continue;
        }
        if (!isDeductedInItem || !isDeductedInLedger) {
          hasDiscrepancy = true;
          itemDiscrepancy = {
            type: "UNFULFILLED_RESERVATION_LEAK",
            description: `Order is '${order.status}' but item '${item.sku}' inventoryStatus is '${item.inventoryStatus}' (ledger sale tx exists: ${isDeductedInLedger})`,
            currentOnHand: inventory ? inventory.onHand : null,
            currentReserved: inventory ? inventory.reserved : null,
            currentAvailable: inventory ? inventory.onHand - inventory.reserved : null,
            quantityToDeduct: item.quantity,
            proposedOnHandAfter: inventory ? inventory.onHand - item.quantity : null,
            proposedReservedAfter: inventory ? Math.max(0, inventory.reserved - item.quantity) : null,
            proposedAvailableAfter: inventory
              ? inventory.onHand - item.quantity - Math.max(0, inventory.reserved - item.quantity)
              : null,
          };

          proposedOperations.push({
            operation: "DEDUCT_RESERVED_STOCK",
            inventoryId: inventory ? inventory._id.toString() : null,
            productVariantId: item.productVariantId.toString(),
            warehouseId: item.warehouseId ? item.warehouseId.toString() : null,
            sku: item.sku,
            quantity: item.quantity,
            idempotencyKey: canonicalIdempotencyKey,
            onHandBefore: inventory ? inventory.onHand : null,
            onHandAfter: inventory ? inventory.onHand - item.quantity : null,
            reservedBefore: inventory ? inventory.reserved : null,
            reservedAfter: inventory ? Math.max(0, inventory.reserved - item.quantity) : null,
            updateItemStatus: {
              itemId: item._id.toString(),
              field: "inventoryStatus",
              from: item.inventoryStatus,
              to: "deducted",
            },
          });
        }
      } else if (isOrderCancelled) {
        const isLeaked =
          item.inventoryStatus === "reserved" ||
          (item.inventoryStatus !== "released" && item.inventoryStatus !== "deducted");

        if (isLeaked) {
          hasDiscrepancy = true;
          const releaseKey = `order-reservation-release-${order._id.toString()}-${item.productVariantId.toString()}-${item.warehouseId ? item.warehouseId.toString() : "digital"}`;
          itemDiscrepancy = {
            type: "CANCELLED_ORDER_RESERVATION_LEAK",
            description: `Order is 'cancelled' but item '${item.sku}' inventoryStatus is '${item.inventoryStatus}' (reserved stock retained in inventory: ${inventory ? inventory.reserved : 0})`,
            currentOnHand: inventory ? inventory.onHand : null,
            currentReserved: inventory ? inventory.reserved : null,
            currentAvailable: inventory ? inventory.onHand - inventory.reserved : null,
            quantityToRelease: item.quantity,
            proposedOnHandAfter: inventory ? inventory.onHand : null,
            proposedReservedAfter: inventory ? Math.max(0, inventory.reserved - item.quantity) : null,
            proposedAvailableAfter: inventory
              ? (inventory.onHand - Math.max(0, inventory.reserved - item.quantity))
              : null,
          };

          proposedOperations.push({
            operation: "RELEASE_RESERVED_STOCK",
            inventoryId: inventory ? inventory._id.toString() : null,
            productVariantId: item.productVariantId.toString(),
            warehouseId: item.warehouseId ? item.warehouseId.toString() : null,
            sku: item.sku,
            quantity: item.quantity,
            idempotencyKey: releaseKey,
            onHandBefore: inventory ? inventory.onHand : null,
            onHandAfter: inventory ? inventory.onHand : null,
            reservedBefore: inventory ? inventory.reserved : null,
            reservedAfter: inventory ? Math.max(0, inventory.reserved - item.quantity) : null,
            updateItemStatus: {
              itemId: item._id.toString(),
              field: "inventoryStatus",
              from: item.inventoryStatus,
              to: "released",
            },
          });
        }
      }

      itemAudits.push({
        itemId: item._id.toString(),
        sku: item.sku,
        productName: item.productName,
        quantity: item.quantity,
        fulfillmentStatus: item.fulfillmentStatus,
        inventoryStatus: item.inventoryStatus,
        warehouseId: item.warehouseId?.toString() || null,
        inventoryExists: Boolean(inventory),
        ledgerSaleTxExists: isDeductedInLedger,
        discrepancy: itemDiscrepancy,
      });
    }

    if (isOrderCancelled && order.inventoryStatus !== "released" && !hasDiscrepancy) {
      hasDiscrepancy = true;
      proposedOperations.push({
        operation: "UPDATE_ORDER_INVENTORY_STATUS",
        field: "inventoryStatus",
        from: order.inventoryStatus,
        to: "released",
      });
    }

    let isAlreadyReconciled = false;
    if (isOrderTerminalFulfilled) {
      isAlreadyReconciled = !hasDiscrepancy && order.inventoryStatus === "deducted";
    } else if (isOrderCancelled) {
      isAlreadyReconciled = !hasDiscrepancy && order.inventoryStatus === "released";
    } else {
      isAlreadyReconciled = !hasDiscrepancy;
    }

    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      orderInventoryStatus: order.inventoryStatus,
      shipmentCount: shipments.length,
      shipments: shipments.map((s) => ({
        id: s._id.toString(),
        shipmentNumber: s.shipmentNumber,
        status: s.status,
        inventoryStatus: s.inventoryStatus,
      })),
      ledgerTransactions: {
        total: transactions.length,
        sales: saleTransactions.length,
        reservations: reservationTransactions.length,
      },
      hasDiscrepancy,
      isAlreadyReconciled,
      itemAudits,
      proposedOperations,
    };
  }

  /**
   * Reconcile an order's inventory state.
   * Default is dryRun = true (no mutations).
   *
   * @param {string|mongoose.Types.ObjectId} orderIdentifier
   * @param {Object} options
   * @param {boolean} [options.dryRun=true]
   * @param {Object} [options.actor]
   * @returns {Promise<Object>} Execution result
   */
  async reconcileOrder(orderIdentifier, { dryRun = true, actor = {} } = {}) {
    const auditReport = await this.auditOrderInventory(orderIdentifier);

    if (!auditReport.hasDiscrepancy) {
      return {
        executed: false,
        dryRun,
        message: "Order inventory is already consistent. No reconciliation needed.",
        report: auditReport,
      };
    }

    if (dryRun) {
      return {
        executed: false,
        dryRun: true,
        message: "DRY-RUN completed. No mutations performed. Proposed operations calculated.",
        report: auditReport,
      };
    }

    // Explicit execution authorized
    const order = await Order.findById(auditReport.orderId);
    if (!order) {
      throw new AppError("Order not found during execution", 404, "ORDER_NOT_FOUND");
    }

    const session = await mongoose.startSession();
    try {
      let executionSummary = null;
      await session.withTransaction(async () => {
        const rawActorId = actor?.userId || actor?._id || actor?.id;
        const actorUserId = rawActorId && mongoose.Types.ObjectId.isValid(rawActorId)
          ? new mongoose.Types.ObjectId(rawActorId)
          : null;
        const auditActorId = actorUserId || order._id;

        const hasReleaseOps = auditReport.proposedOperations.some(
          (op) => op.operation === "RELEASE_RESERVED_STOCK"
        );
        const hasDeductOps = auditReport.proposedOperations.some(
          (op) => op.operation === "DEDUCT_RESERVED_STOCK"
        );

        if (order.status === "cancelled" || hasReleaseOps) {
          const releases = [];
          for (const op of auditReport.proposedOperations) {
            if (op.operation === "RELEASE_RESERVED_STOCK" && op.inventoryId && op.quantity > 0) {
              const released = await inventoryService.releaseStockInTransaction(
                op.inventoryId,
                op.quantity,
                {
                  referenceType: "order",
                  referenceId: order.orderNumber,
                  idempotencyKey: op.idempotencyKey,
                  actorUserId,
                  notes: `Historical inventory reconciliation reservation release for order ${order.orderNumber}`,
                },
                session
              );

              releases.push({
                sku: op.sku,
                quantity: op.quantity,
                inventoryId: op.inventoryId,
                reservedAfter: released ? released.reserved : op.reservedAfter,
              });

              // Mark item in order.items as released
              const oItem = (order.items || []).find(
                (it) => it._id?.toString() === op.updateItemStatus?.itemId ||
                        (it.productVariantId?.toString() === op.productVariantId && it.inventoryStatus === "reserved")
              );
              if (oItem) {
                oItem.inventoryStatus = "released";
                oItem.inventoryReleasedAt = new Date();
                if (oItem.fulfillmentStatus !== "cancelled") {
                  oItem.fulfillmentStatus = "cancelled";
                  oItem.cancelledAt = new Date();
                }
              }
            }
          }

          // Cancel and release non-terminal shipments
          if (Shipment && typeof Shipment.updateMany === "function") {
            await Shipment.updateMany(
              { orderId: order._id, status: { $nin: ["cancelled", "delivered", "returned"] } },
              {
                $set: {
                  status: "cancelled",
                  cancelledAt: new Date(),
                  inventoryStatus: "released",
                  inventoryReleasedAt: new Date(),
                  dispatchBlocked: true,
                },
              },
              { session }
            );

            await Shipment.updateMany(
              { orderId: order._id, inventoryStatus: "reserved" },
              { $set: { inventoryStatus: "released", inventoryReleasedAt: new Date() } },
              { session }
            );
          }

          order.inventoryStatus = "released";
          order.inventoryReleasedAt = new Date();
          order.cancellationStatus = "completed";

          await order.save({ session });

          executionSummary = {
            type: "RELEASE_RESERVED_STOCK",
            releasesCount: releases.length,
            releases,
          };

          // AuditLog record
          const AuditLog = require("../models/AuditLog");
          if (AuditLog && typeof AuditLog.create === "function") {
            await AuditLog.create(
              [
                {
                  actorId: auditActorId,
                  performedBy: auditActorId,
                  targetId: order._id,
                  entityId: order._id,
                  action: "INVENTORY_RECONCILIATION_RELEASE_EXECUTED",
                  entityType: "Order",
                  targetModel: "Order",
                  role: actor?.role || "superadmin",
                  beforeState: { inventoryStatus: auditReport.orderInventoryStatus },
                  afterState: { inventoryStatus: "released", releases },
                  reason: `Executed historical reconciliation reservation release for order ${order.orderNumber}`,
                },
              ],
              { session }
            );
          }
        } else if (hasDeductOps || ["shipped", "delivered", "completed"].includes(order.status)) {
          const deductionSummary = await inventoryService.deductOrderInventory({
            orderId: order._id,
            order,
            source: "historical_reconciliation",
            actor,
            notes: `Historical inventory reconciliation for order ${order.orderNumber}`,
            session,
          });

          executionSummary = {
            type: "DEDUCT_RESERVED_STOCK",
            ...deductionSummary,
          };

          // AuditLog record
          const AuditLog = require("../models/AuditLog");
          if (AuditLog && typeof AuditLog.create === "function") {
            await AuditLog.create(
              [
                {
                  actorId: auditActorId,
                  performedBy: auditActorId,
                  targetId: order._id,
                  entityId: order._id,
                  action: "INVENTORY_RECONCILIATION_EXECUTED",
                  entityType: "Order",
                  targetModel: "Order",
                  role: actor?.role || "superadmin",
                  beforeState: { inventoryStatus: order.inventoryStatus },
                  afterState: { inventoryStatus: "deducted", deductions: deductionSummary.deductions },
                  reason: `Executed historical reconciliation for ${order.orderNumber}`,
                },
              ],
              { session }
            );
          }
        }
      });

      // Post-reconciliation verification
      const postAudit = await this.auditOrderInventory(order._id);

      return {
        executed: true,
        dryRun: false,
        message: `Successfully reconciled inventory for order ${order.orderNumber}.`,
        summary: executionSummary,
        postReconciliationAudit: postAudit,
      };
    } finally {
      await session.endSession();
    }
  }

  /**
   * Scan all historical orders for inventory discrepancies.
   *
   * @param {Object} options
   * @returns {Promise<Object>} Scan results
   */
  async scanDiscrepancies({ limit = 100, statusList = ["shipped", "delivered", "completed", "cancelled"] } = {}) {
    const candidates = await Order.find({
      status: { $in: statusList },
      $or: [
        { status: { $in: ["shipped", "delivered", "completed"] }, inventoryStatus: { $ne: "deducted" } },
        { status: "cancelled", inventoryStatus: { $ne: "released" } },
        { "items.inventoryStatus": "reserved" },
      ],
    })
      .limit(limit)
      .lean();

    const results = [];
    for (const ord of candidates) {
      const audit = await this.auditOrderInventory(ord._id);
      if (audit.hasDiscrepancy) {
        results.push(audit);
      }
    }

    return {
      totalScanned: candidates.length,
      discrepancyCount: results.length,
      discrepancies: results,
    };
  }
}

module.exports = new OrderInventoryReconciliationService();

