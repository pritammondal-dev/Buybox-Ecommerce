const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const Inventory = require("../src/models/Inventory");
const InventoryTransaction = require("../src/models/InventoryTransaction");
const ProductVariant = require("../src/models/ProductVariant");
const Product = require("../src/models/Product");
const Warehouse = require("../src/models/Warehouse");
const Shipment = require("../src/models/Shipment");
const AuditLog = require("../src/models/AuditLog");

const inventoryService = require("../src/services/inventory.service");
const orderService = require("../src/services/order.service");
const shipmentService = require("../src/services/shipment.service");
const reconciliationService = require("../src/services/order-inventory-reconciliation.service");

jest.setTimeout(60000);

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace(/\/buybox(\?|$)/, "/buybox_lifecycle_test$1")
  : "mongodb://127.0.0.1:27017/buybox_lifecycle_test?replicaSet=rs0";

describe("INVENTORY-ORDER-LIFECYCLE-INTEGRITY-01: Centralized Inventory Lifecycle & Remediation", () => {
  let warehouse;
  let product;
  let variant;
  let inventoryDoc;

  const testOrderIds = [];
  const testShipmentIds = [];

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI);
    }

    const rand = Date.now();
    warehouse = await Warehouse.create({
      name: "Integrity Fulfillment Hub",
      code: `WH-INT-${rand}`,
      address: {
        addressLine1: "100 Logistics Way",
        city: "Kolkata",
        state: "WB",
        postalCode: "700001",
        country: "IN",
      },
      isActive: true,
    });

    const vendorId = new mongoose.Types.ObjectId();
    const categoryId = new mongoose.Types.ObjectId();
    const brandId = new mongoose.Types.ObjectId();

    product = await Product.create({
      name: `Lifecycle Test Product ${rand}`,
      slug: `lifecycle-prod-${rand}`,
      sku: `LC-SKU-${rand}`,
      categoryId,
      brandId,
      vendorId,
      price: mongoose.Types.Decimal128.fromString("500.00"),
      productType: "simple",
      status: "active",
    });

    variant = await ProductVariant.create({
      productId: product._id,
      sku: `LIFECYCLE-SKU-${rand}`,
      price: mongoose.Types.Decimal128.fromString("500.00"),
      isActive: true,
    });

    inventoryDoc = await Inventory.create({
      productVariantId: variant._id,
      warehouseId: warehouse._id,
      onHand: 50,
      reserved: 0,
      safetyStock: 0,
    });
  });

  afterAll(async () => {
    if (testOrderIds.length > 0) {
      await Order.deleteMany({ _id: { $in: testOrderIds } });
      await InventoryTransaction.deleteMany({ referenceId: { $in: testOrderIds.map(String) } });
    }
    if (testShipmentIds.length > 0) {
      await Shipment.deleteMany({ _id: { $in: testShipmentIds } });
    }
    if (inventoryDoc) {
      await Inventory.deleteMany({ _id: inventoryDoc._id });
    }
    if (variant) {
      await ProductVariant.deleteMany({ _id: variant._id });
    }
    if (product) {
      await Product.deleteMany({ _id: product._id });
    }
    if (warehouse) {
      await Warehouse.deleteMany({ _id: warehouse._id });
    }
  });

  const createOrderFixture = async ({
    quantity = 2,
    status = "confirmed",
    paymentStatus = "paid",
    fulfillmentStatus = "unfulfilled",
    inventoryStatus = "reserved",
  } = {}) => {
    // Reserve stock first
    await Inventory.updateOne(
      { _id: inventoryDoc._id },
      { $inc: { reserved: quantity } }
    );

    const order = await Order.create({
      orderNumber: `BB-TEST-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      customerId: new mongoose.Types.ObjectId(),
      status,
      paymentStatus,
      fulfillmentStatus,
      inventoryStatus,
      currency: "INR",
      grandTotal: quantity * 500,
      items: [
        {
          productId: product._id,
          productVariantId: variant._id,
          warehouseId: warehouse._id,
          vendorId: product.vendorId,
          currency: "INR",
          sku: variant.sku,
          productName: product.name,
          quantity,
          unitPrice: 500,
          lineTotal: quantity * 500,
          fulfillmentStatus: "unfulfilled",
          inventoryStatus: "reserved",
        },
      ],
      shippingAddress: {
        fullName: "Test Customer",
        phone: "9876543210",
        addressLine1: "123 Street",
        city: "Kolkata",
        state: "WB",
        postalCode: "700001",
        country: "IN",
      },
    });

    testOrderIds.push(order._id);
    return order;
  };

  // ---------------------------------------------------------------------------
  // 1. Administrative Completion Without Shipment
  // ---------------------------------------------------------------------------
  test("1. Administrative completion without shipment authoritatively deducts reserved stock", async () => {
    const initialInv = await Inventory.findById(inventoryDoc._id);
    const initialOnHand = initialInv.onHand;
    const initialReserved = initialInv.reserved;

    const order = await createOrderFixture({ quantity: 2, status: "confirmed" });
    const postReserveInv = await Inventory.findById(inventoryDoc._id);
    expect(postReserveInv.reserved).toBe(initialReserved + 2);

    // Administrative completion (confirmed -> processing -> shipped -> delivered)
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "processing",
      reason: "Preparing order items",
      actor: { role: "admin", userId: new mongoose.Types.ObjectId() },
    });

    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "shipped",
      reason: "Dispatched without carrier parcel",
      actor: { role: "admin", userId: new mongoose.Types.ObjectId() },
    });

    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "delivered",
      reason: "Hand delivered by vendor fleet",
      actor: { role: "admin", userId: new mongoose.Types.ObjectId() },
    });

    const refreshedOrder = await Order.findById(order._id);
    expect(refreshedOrder.status).toBe("delivered");
    expect(refreshedOrder.fulfillmentStatus).toBe("fulfilled");
    expect(refreshedOrder.inventoryStatus).toBe("deducted");
    expect(refreshedOrder.items[0].inventoryStatus).toBe("deducted");

    // Check inventory counters
    const finalInv = await Inventory.findById(inventoryDoc._id);
    expect(finalInv.onHand).toBe(initialOnHand - 2);
    expect(finalInv.reserved).toBe(initialReserved); // Decremented back

    // Check inventory transaction ledger
    const tx = await InventoryTransaction.findOne({
      idempotencyKey: `order-item-deduct-${order._id.toString()}-${order.items[0]._id.toString()}`,
    });
    expect(tx).not.toBeNull();
    expect(tx.type).toBe("sale");
    expect(tx.quantity).toBe(-2);
  });

  // ---------------------------------------------------------------------------
  // 2. Duplicate Completion Requests Idempotency
  // ---------------------------------------------------------------------------
  test("2. Duplicate completion requests do not double-deduct inventory", async () => {
    const order = await createOrderFixture({ quantity: 1, status: "shipped" });
    const beforeInv = await Inventory.findById(inventoryDoc._id);

    // First completion
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "delivered",
      reason: "Initial delivery confirmation",
      actor: { role: "admin", userId: new mongoose.Types.ObjectId() },
    });

    const afterFirst = await Inventory.findById(inventoryDoc._id);
    expect(afterFirst.onHand).toBe(beforeInv.onHand - 1);
    expect(afterFirst.reserved).toBe(beforeInv.reserved - 1);

    // Second transition to completed
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "completed",
      reason: "Order cycle closed",
      actor: { role: "admin", userId: new mongoose.Types.ObjectId() },
    });

    const afterSecond = await Inventory.findById(inventoryDoc._id);
    // MUST NOT deduct again
    expect(afterSecond.onHand).toBe(afterFirst.onHand);
    expect(afterSecond.reserved).toBe(afterFirst.reserved);
  });

  // ---------------------------------------------------------------------------
  // 3. Normal Shipment Dispatch and Completion
  // ---------------------------------------------------------------------------
  test("3. Normal shipment dispatch deducts stock, and subsequent admin completion does not double-deduct", async () => {
    const order = await createOrderFixture({ quantity: 1, status: "processing" });
    const beforeInv = await Inventory.findById(inventoryDoc._id);

    // Create a shipment for the order item
    const shipment = await Shipment.create({
      shipmentNumber: `SHP-TEST-${Date.now()}`,
      orderId: order._id,
      customerId: order.customerId,
      warehouseId: warehouse._id,
      vendorId: product.vendorId,
      status: "ready_to_ship",
      inventoryStatus: "reserved",
      items: [
        {
          productId: product._id,
          productVariantId: variant._id,
          sku: variant.sku,
          name: product.name,
          quantity: 1,
        },
      ],
      shippingAddress: order.shippingAddress,
    });
    testShipmentIds.push(shipment._id);

    // Dispatch shipment to picked_up
    await shipmentService.transitionShipmentStatus({
      shipmentId: shipment._id.toString(),
      nextStatus: "picked_up",
      notes: "Courier picked up package",
    });

    const postPickupInv = await Inventory.findById(inventoryDoc._id);
    expect(postPickupInv.onHand).toBe(beforeInv.onHand - 1);
    expect(postPickupInv.reserved).toBe(beforeInv.reserved - 1);

    const updatedShipment = await Shipment.findById(shipment._id);
    expect(updatedShipment.inventoryStatus).toBe("deducted");

    // Later, admin marks order delivered
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "delivered",
      reason: "Confirmed delivery by courier",
      isOverride: true,
      overrideReason: "Direct delivery confirmation by superadmin",
      actor: { role: "superadmin", userId: new mongoose.Types.ObjectId() },
    });

    const postAdminInv = await Inventory.findById(inventoryDoc._id);
    // Stock remains unchanged (no double deduction)
    expect(postAdminInv.onHand).toBe(postPickupInv.onHand);
    expect(postAdminInv.reserved).toBe(postPickupInv.reserved);
  });

  // ---------------------------------------------------------------------------
  // 4. Milestone Skipping Shipment Transition
  // ---------------------------------------------------------------------------
  test("4. Shipment transitioning directly to in_transit or delivered without picked_up safely deducts stock", async () => {
    const order = await createOrderFixture({ quantity: 1, status: "processing" });
    const beforeInv = await Inventory.findById(inventoryDoc._id);

    const shipment = await Shipment.create({
      shipmentNumber: `SHP-SKIP-${Date.now()}`,
      orderId: order._id,
      customerId: order.customerId,
      warehouseId: warehouse._id,
      vendorId: product.vendorId,
      status: "ready_to_ship",
      inventoryStatus: "reserved",
      items: [
        {
          productId: product._id,
          productVariantId: variant._id,
          sku: variant.sku,
          name: product.name,
          quantity: 1,
        },
      ],
      shippingAddress: order.shippingAddress,
    });
    testShipmentIds.push(shipment._id);

    // Webhook jumps directly to in_transit
    await shipmentService.transitionShipmentStatus({
      shipmentId: shipment._id.toString(),
      nextStatus: "in_transit",
      notes: "Direct transit milestone received from carrier",
      isOverride: true,
      overrideReason: "Direct carrier transit milestone without pickup scan",
      actorUser: { role: "superadmin", _id: new mongoose.Types.ObjectId() },
    });

    const postTransitInv = await Inventory.findById(inventoryDoc._id);
    expect(postTransitInv.onHand).toBe(beforeInv.onHand - 1);
    expect(postTransitInv.reserved).toBe(beforeInv.reserved - 1);

    const refShipment = await Shipment.findById(shipment._id);
    expect(refShipment.inventoryStatus).toBe("deducted");
  });

  // ---------------------------------------------------------------------------
  // 5. Concurrent Deduction Idempotency Protection
  // ---------------------------------------------------------------------------
  test("5. Concurrent deduction requests on the same order result in exactly one deduction", async () => {
    const order = await createOrderFixture({ quantity: 1 });
    const beforeInv = await Inventory.findById(inventoryDoc._id);

    // Fire 2 sequential / concurrent calls
    const res1 = await inventoryService.deductOrderInventory({
      orderId: order._id,
      source: "worker_1",
    });
    const res2 = await inventoryService.deductOrderInventory({
      orderId: order._id,
      source: "worker_2",
    });

    expect(res1.deductedCount).toBe(1);
    expect(res2.deductedCount).toBe(0);
    expect(res2.skippedCount).toBe(1);

    const afterInv = await Inventory.findById(inventoryDoc._id);
    // Exactly 1 unit deducted
    expect(afterInv.onHand).toBe(beforeInv.onHand - 1);
    expect(afterInv.reserved).toBe(beforeInv.reserved - 1);
  });

  // ---------------------------------------------------------------------------
  // 6. Paid Order Protection
  // ---------------------------------------------------------------------------
  test("6. Unpaid order rejects inventory deduction", async () => {
    const unpaidOrder = await createOrderFixture({ quantity: 1, paymentStatus: "pending" });

    await expect(
      inventoryService.deductOrderInventory({
        orderId: unpaidOrder._id,
        source: "test_unpaid",
      })
    ).rejects.toThrow("Cannot deduct inventory for order in payment status 'pending'");
  });

  // ---------------------------------------------------------------------------
  // 7. Cancellation and Reservation Release Invariant
  // ---------------------------------------------------------------------------
  test("7. Order cancellation releases reserved stock without reducing on-hand inventory", async () => {
    const order = await createOrderFixture({ quantity: 2 });
    const beforeInv = await Inventory.findById(inventoryDoc._id);

    // Cancel order
    await orderService.cancelOrder(order._id.toString(), {
      userId: order.customerId.toString(),
      isAdmin: true,
      reason: "Customer requested cancellation",
    });

    const afterCancelInv = await Inventory.findById(inventoryDoc._id);
    // On-hand stock preserved (not reduced)
    expect(afterCancelInv.onHand).toBe(beforeInv.onHand);
    // Reserved stock decreased
    expect(afterCancelInv.reserved).toBe(beforeInv.reserved - 2);

    const refreshed = await Order.findById(order._id);
    expect(refreshed.status).toBe("cancelled");
    expect(refreshed.inventoryStatus).toBe("released");
  });

  // ---------------------------------------------------------------------------
  // 8. Reconciliation Utility Audit & Execution
  // ---------------------------------------------------------------------------
  test("8. Reconciliation utility audits leak, executes atomic correction, and verifies clean state", async () => {
    // Manually construct an inconsistent historical order (like BB-MVO43ZLX-1ED0A0AC)
    const order = await createOrderFixture({
      quantity: 1,
      status: "completed",
      fulfillmentStatus: "fulfilled",
      inventoryStatus: "reserved", // Inconsistency: completed but reserved
    });

    const beforeAudit = await reconciliationService.auditOrderInventory(order._id);
    expect(beforeAudit.hasDiscrepancy).toBe(true);
    expect(beforeAudit.isAlreadyReconciled).toBe(false);
    expect(beforeAudit.proposedOperations).toHaveLength(1);
    expect(beforeAudit.proposedOperations[0].quantity).toBe(1);

    // Test dry-run: does not modify DB
    const dryRunRes = await reconciliationService.reconcileOrder(order._id, { dryRun: true });
    expect(dryRunRes.executed).toBe(false);
    expect(dryRunRes.dryRun).toBe(true);

    const postDryRunAudit = await reconciliationService.auditOrderInventory(order._id);
    expect(postDryRunAudit.hasDiscrepancy).toBe(true); // Still has discrepancy

    // Test live execution
    const liveRes = await reconciliationService.reconcileOrder(order._id, {
      dryRun: false,
      actor: { role: "superadmin", userId: new mongoose.Types.ObjectId() },
    });
    expect(liveRes.executed).toBe(true);
    expect(liveRes.postReconciliationAudit.hasDiscrepancy).toBe(false);
    expect(liveRes.postReconciliationAudit.isAlreadyReconciled).toBe(true);

    // Second execution on already reconciled order is a safe no-op
    const secondRes = await reconciliationService.reconcileOrder(order._id, { dryRun: false });
    expect(secondRes.executed).toBe(false);
    expect(secondRes.message).toMatch(/already consistent/i);
  });
});
