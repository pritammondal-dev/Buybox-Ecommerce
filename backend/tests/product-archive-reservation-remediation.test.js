const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const Inventory = require("../src/models/Inventory");
const InventoryTransaction = require("../src/models/InventoryTransaction");
const ProductVariant = require("../src/models/ProductVariant");
const Product = require("../src/models/Product");
const Warehouse = require("../src/models/Warehouse");
const Shipment = require("../src/models/Shipment");
const Customer = require("../src/models/Customer");
const User = require("../src/models/User");

const inventoryService = require("../src/services/inventory.service");
const orderService = require("../src/services/order.service");
const reconciliationService = require("../src/services/order-inventory-reconciliation.service");

jest.setTimeout(60000);

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace(/\/buybox(\?|$)/, "/buybox_remediation_test$1")
  : "mongodb://127.0.0.1:27017/buybox_remediation_test?replicaSet=rs0";

describe("BUYBOX-PRODUCT-ARCHIVE-RESERVATION-02: Atomic Reservation Lifecycle Remediation", () => {
  let warehouse;
  let product1;
  let variant1;
  let inventoryDoc1;
  let product2;
  let variant2;
  let inventoryDoc2;
  let testCustomer;
  let testUser;

  const testOrderIds = [];
  const testShipmentIds = [];
  const adminActor = { role: "superadmin", userId: new mongoose.Types.ObjectId() };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI);
    }

    const rand = Date.now();
    warehouse = await Warehouse.create({
      name: "Remediation Central Hub",
      code: `WH-REM-${rand}`,
      address: {
        addressLine1: "500 Remediation Way",
        city: "Bengaluru",
        state: "KA",
        postalCode: "560001",
        country: "IN",
      },
      isActive: true,
    });

    const vendorId = new mongoose.Types.ObjectId();
    const categoryId = new mongoose.Types.ObjectId();
    const brandId = new mongoose.Types.ObjectId();

    testUser = await User.create({
      firstName: "Test",
      lastName: "Buyer",
      email: `customer-${rand}@buybox.test`,
      passwordHash: "hash123",
      role: "customer",
    });

    testCustomer = await Customer.create({
      userId: testUser._id,
      firstName: "Test",
      lastName: "Buyer",
      email: testUser.email,
      phone: "9876543210",
    });

    product1 = await Product.create({
      name: `Remediation Product 1 ${rand}`,
      slug: `rem-prod-1-${rand}`,
      sku: `REM-SKU-1-${rand}`,
      categoryId,
      brandId,
      vendorId,
      price: mongoose.Types.Decimal128.fromString("500.00"),
      productType: "simple",
      status: "active",
    });

    variant1 = await ProductVariant.create({
      productId: product1._id,
      sku: `REM-V1-${rand}`,
      price: mongoose.Types.Decimal128.fromString("500.00"),
      isActive: true,
    });

    inventoryDoc1 = await Inventory.create({
      productVariantId: variant1._id,
      warehouseId: warehouse._id,
      onHand: 100,
      reserved: 0,
      safetyStock: 0,
    });

    product2 = await Product.create({
      name: `Remediation Product 2 ${rand}`,
      slug: `rem-prod-2-${rand}`,
      sku: `REM-SKU-2-${rand}`,
      categoryId,
      brandId,
      vendorId,
      price: mongoose.Types.Decimal128.fromString("800.00"),
      productType: "simple",
      status: "active",
    });

    variant2 = await ProductVariant.create({
      productId: product2._id,
      sku: `REM-V2-${rand}`,
      price: mongoose.Types.Decimal128.fromString("800.00"),
      isActive: true,
    });

    inventoryDoc2 = await Inventory.create({
      productVariantId: variant2._id,
      warehouseId: warehouse._id,
      onHand: 100,
      reserved: 0,
      safetyStock: 0,
    });
  });

  afterAll(async () => {
    if (testOrderIds.length > 0) {
      await Order.deleteMany({ _id: { $in: testOrderIds } });
      await InventoryTransaction.deleteMany({
        $or: [
          { referenceId: { $in: testOrderIds.map(String) } },
          { referenceId: { $in: testOrderIds } },
        ],
      });
    }
    if (testShipmentIds.length > 0) {
      await Shipment.deleteMany({ _id: { $in: testShipmentIds } });
    }
    if (inventoryDoc1) await Inventory.deleteMany({ _id: inventoryDoc1._id });
    if (inventoryDoc2) await Inventory.deleteMany({ _id: inventoryDoc2._id });
    if (variant1) await ProductVariant.deleteMany({ _id: variant1._id });
    if (variant2) await ProductVariant.deleteMany({ _id: variant2._id });
    if (product1) await Product.deleteMany({ _id: product1._id });
    if (product2) await Product.deleteMany({ _id: product2._id });
    if (warehouse) await Warehouse.deleteMany({ _id: warehouse._id });
    if (testCustomer) await Customer.deleteMany({ _id: testCustomer._id });
    if (testUser) await User.deleteMany({ _id: testUser._id });
  });

  const createOrderFixture = async ({
    quantity = 2,
    status = "confirmed",
    paymentStatus = "paid",
    fulfillmentStatus = "unfulfilled",
    inventoryStatus = "reserved",
    items = null,
  } = {}) => {
    const orderItems = items || [
      {
        productId: product1._id,
        productVariantId: variant1._id,
        warehouseId: warehouse._id,
        vendorId: product1.vendorId,
        currency: "INR",
        sku: variant1.sku,
        productName: product1.name,
        quantity,
        unitPrice: 500,
        lineTotal: quantity * 500,
        fulfillmentStatus: "unfulfilled",
        inventoryStatus: "reserved",
      },
    ];

    // Atomically reserve inventory counters for items
    for (const it of orderItems) {
      if (it.inventoryStatus === "reserved") {
        await Inventory.updateOne(
          { productVariantId: it.productVariantId, warehouseId: it.warehouseId },
          { $inc: { reserved: it.quantity } }
        );
      }
    }

    const order = await Order.create({
      orderNumber: `BB-REM-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      customerId: testCustomer._id,
      status,
      paymentStatus,
      fulfillmentStatus,
      inventoryStatus,
      currency: "INR",
      grandTotal: orderItems.reduce((acc, it) => acc + (it.lineTotal || it.quantity * it.unitPrice), 0),
      items: orderItems,
      shippingAddress: {
        fullName: "Test Customer",
        phone: "9876543210",
        addressLine1: "123 Street",
        city: "Bengaluru",
        state: "KA",
        postalCode: "560001",
        country: "IN",
      },
    });

    testOrderIds.push(order._id);
    return order;
  };

  // ---------------------------------------------------------------------------
  // 1. Admin cancellation releases reserved inventory
  // ---------------------------------------------------------------------------
  test("1. Admin cancellation releases reserved inventory", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);
    const order = await createOrderFixture({ quantity: 3, status: "confirmed" });

    const reservedInv = await Inventory.findById(inventoryDoc1._id);
    expect(reservedInv.reserved).toBe(beforeInv.reserved + 3);

    // Cancel order administratively
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "cancelled",
      reason: "Administrative order cancellation test",
      actor: adminActor,
    });

    const updatedOrder = await Order.findById(order._id);
    expect(updatedOrder.status).toBe("cancelled");
    expect(updatedOrder.inventoryStatus).toBe("released");
    expect(updatedOrder.items[0].inventoryStatus).toBe("released");
    expect(updatedOrder.items[0].fulfillmentStatus).toBe("cancelled");

    const afterInv = await Inventory.findById(inventoryDoc1._id);
    expect(afterInv.reserved).toBe(beforeInv.reserved);
    expect(afterInv.onHand).toBe(beforeInv.onHand);
    expect(afterInv.onHand - afterInv.reserved).toBe(beforeInv.onHand - beforeInv.reserved);
  });

  // ---------------------------------------------------------------------------
  // 2. Admin cancellation releases reservations atomically across multiple items
  // ---------------------------------------------------------------------------
  test("2. Admin cancellation releases reservations atomically across multiple items", async () => {
    const beforeInv1 = await Inventory.findById(inventoryDoc1._id);
    const beforeInv2 = await Inventory.findById(inventoryDoc2._id);

    const multiItemOrder = await createOrderFixture({
      items: [
        {
          productId: product1._id,
          productVariantId: variant1._id,
          warehouseId: warehouse._id,
          vendorId: product1.vendorId,
          currency: "INR",
          sku: variant1.sku,
          productName: product1.name,
          quantity: 2,
          unitPrice: 500,
          lineTotal: 1000,
          fulfillmentStatus: "unfulfilled",
          inventoryStatus: "reserved",
        },
        {
          productId: product2._id,
          productVariantId: variant2._id,
          warehouseId: warehouse._id,
          vendorId: product2.vendorId,
          currency: "INR",
          sku: variant2.sku,
          productName: product2.name,
          quantity: 4,
          unitPrice: 800,
          lineTotal: 3200,
          fulfillmentStatus: "unfulfilled",
          inventoryStatus: "reserved",
        },
      ],
    });

    const reservedInv1 = await Inventory.findById(inventoryDoc1._id);
    const reservedInv2 = await Inventory.findById(inventoryDoc2._id);
    expect(reservedInv1.reserved).toBe(beforeInv1.reserved + 2);
    expect(reservedInv2.reserved).toBe(beforeInv2.reserved + 4);

    await orderService.updateAdminOrderStatus({
      orderId: multiItemOrder._id.toString(),
      status: "cancelled",
      reason: "Multi-item administrative cancellation",
      actor: adminActor,
    });

    const updatedOrder = await Order.findById(multiItemOrder._id);
    expect(updatedOrder.status).toBe("cancelled");
    expect(updatedOrder.inventoryStatus).toBe("released");
    expect(updatedOrder.items[0].inventoryStatus).toBe("released");
    expect(updatedOrder.items[1].inventoryStatus).toBe("released");

    const afterInv1 = await Inventory.findById(inventoryDoc1._id);
    const afterInv2 = await Inventory.findById(inventoryDoc2._id);
    expect(afterInv1.reserved).toBe(beforeInv1.reserved);
    expect(afterInv2.reserved).toBe(beforeInv2.reserved);
  });

  // ---------------------------------------------------------------------------
  // 3. Repeated cancellation does not release stock twice (idempotency)
  // ---------------------------------------------------------------------------
  test("3. Repeated cancellation does not release stock twice (idempotency)", async () => {
    const order = await createOrderFixture({ quantity: 2, status: "confirmed" });

    // First cancellation
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "cancelled",
      reason: "Initial admin cancellation",
      actor: adminActor,
    });

    const invAfterFirst = await Inventory.findById(inventoryDoc1._id);

    // Second cancellation (repeated call)
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "cancelled",
      reason: "Repeated admin cancellation attempt",
      actor: adminActor,
    });

    const invAfterSecond = await Inventory.findById(inventoryDoc1._id);
    expect(invAfterSecond.reserved).toBe(invAfterFirst.reserved);
    expect(invAfterSecond.onHand).toBe(invAfterFirst.onHand);
  });

  // ---------------------------------------------------------------------------
  // 4. Failed transaction rolls back all related changes
  // ---------------------------------------------------------------------------
  test("4. Failed transaction rolls back all related changes", async () => {
    const nonExistentWarehouseId = new mongoose.Types.ObjectId();
    const brokenOrder = await createOrderFixture({
      items: [
        {
          productId: product1._id,
          productVariantId: variant1._id,
          warehouseId: nonExistentWarehouseId, // lookup will throw INVENTORY_NOT_FOUND
          vendorId: product1.vendorId,
          currency: "INR",
          sku: variant1.sku,
          productName: product1.name,
          quantity: 2,
          unitPrice: 500,
          lineTotal: 1000,
          fulfillmentStatus: "unfulfilled",
          inventoryStatus: "reserved",
        },
      ],
    });

    await expect(
      orderService.updateAdminOrderStatus({
        orderId: brokenOrder._id.toString(),
        status: "cancelled",
        reason: "Cancellation that triggers inventory error",
        actor: adminActor,
      })
    ).rejects.toThrow();

    const orderAfterRollback = await Order.findById(brokenOrder._id);
    expect(orderAfterRollback.status).toBe("confirmed");
    expect(orderAfterRollback.inventoryStatus).toBe("reserved");
  });

  // ---------------------------------------------------------------------------
  // 5. Customer cancellation remains correct
  // ---------------------------------------------------------------------------
  test("5. Customer cancellation remains correct", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);
    const order = await createOrderFixture({ quantity: 2, status: "pending", paymentStatus: "pending" });

    await orderService.cancelOrder(order._id.toString(), {
      userId: testUser._id.toString(),
      cancellationReason: "Customer cancelled",
      isAdmin: false,
    });

    const updatedOrder = await Order.findById(order._id);
    expect(updatedOrder.status).toBe("cancelled");
    expect(updatedOrder.inventoryStatus).toBe("released");

    const afterInv = await Inventory.findById(inventoryDoc1._id);
    expect(afterInv.reserved).toBe(beforeInv.reserved);
  });

  // ---------------------------------------------------------------------------
  // 6. Expired order cleanup remains correct
  // ---------------------------------------------------------------------------
  test("6. Expired order cleanup remains correct", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);
    const order = await createOrderFixture({ quantity: 3, status: "pending", paymentStatus: "pending" });

    await orderService.expirePendingOrder(order._id.toString());

    const updatedOrder = await Order.findById(order._id);
    expect(updatedOrder.status).toBe("cancelled");
    expect(updatedOrder.inventoryStatus).toBe("released");

    const afterInv = await Inventory.findById(inventoryDoc1._id);
    expect(afterInv.reserved).toBe(beforeInv.reserved);
  });

  // ---------------------------------------------------------------------------
  // 7. Repeated fulfillment does not deduct stock twice
  // ---------------------------------------------------------------------------
  test("7. Repeated fulfillment does not deduct stock twice", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);
    const order = await createOrderFixture({ quantity: 2, status: "confirmed", paymentStatus: "paid" });

    // Transition confirmed -> shipped
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "shipped",
      reason: "Shipped directly",
      actor: adminActor,
    });

    const invAfterShipped = await Inventory.findById(inventoryDoc1._id);
    expect(invAfterShipped.onHand).toBe(beforeInv.onHand - 2);
    expect(invAfterShipped.reserved).toBe(beforeInv.reserved);

    // Transition shipped -> delivered (subsequent fulfillment step)
    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "delivered",
      reason: "Delivered to customer",
      actor: adminActor,
    });

    const invAfterDelivered = await Inventory.findById(inventoryDoc1._id);
    expect(invAfterDelivered.onHand).toBe(beforeInv.onHand - 2); // Unchanged!
    expect(invAfterDelivered.reserved).toBe(beforeInv.reserved); // Unchanged!

    // Re-entrant direct deduction call
    const directResult = await inventoryService.deductOrderInventory({
      orderId: order._id.toString(),
      source: "re-entrant_test",
      actor: adminActor,
    });

    expect(directResult.deductedCount).toBe(0);
    const invAfterDirect = await Inventory.findById(inventoryDoc1._id);
    expect(invAfterDirect.onHand).toBe(beforeInv.onHand - 2);
  });

  // ---------------------------------------------------------------------------
  // 8. Concurrent fulfillment attempts remain safe
  // ---------------------------------------------------------------------------
  test("8. Concurrent fulfillment attempts remain safe", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);
    const order = await createOrderFixture({ quantity: 2, status: "confirmed", paymentStatus: "paid" });

    const results = await Promise.all([
      inventoryService.deductOrderInventory({ orderId: order._id.toString() }),
      inventoryService.deductOrderInventory({ orderId: order._id.toString() }),
      inventoryService.deductOrderInventory({ orderId: order._id.toString() }),
    ]);

    const totalDeductedCount = results.reduce((acc, r) => acc + (r.deductedCount || 0), 0);
    expect(totalDeductedCount).toBe(1);

    const invAfterConcurrent = await Inventory.findById(inventoryDoc1._id);
    expect(invAfterConcurrent.onHand).toBe(beforeInv.onHand - 2);
  });

  // ---------------------------------------------------------------------------
  // 9. Paid cancelled orders do not bypass refund safeguards
  // ---------------------------------------------------------------------------
  test("9. Paid cancelled orders do not bypass refund safeguards", async () => {
    const order = await createOrderFixture({
      quantity: 1,
      status: "confirmed",
      paymentStatus: "paid",
    });

    await orderService.updateAdminOrderStatus({
      orderId: order._id.toString(),
      status: "cancelled",
      reason: "Customer cancelled paid order via administrative console",
      actor: adminActor,
    });

    const updatedOrder = await Order.findById(order._id);
    expect(updatedOrder.status).toBe("cancelled");
    expect(updatedOrder.inventoryStatus).toBe("released");
    // CRITICAL: Payment status MUST NOT be falsely marked refunded!
    expect(updatedOrder.paymentStatus).toBe("paid");
  });

  // ---------------------------------------------------------------------------
  // 10. Reconciliation detects cancelled-order reservation leaks and fixes them
  // ---------------------------------------------------------------------------
  test("10. Reconciliation detects cancelled-order reservation leaks and fixes them", async () => {
    const beforeInv = await Inventory.findById(inventoryDoc1._id);

    // Create an order simulating the legacy bug: status is cancelled, but items have inventoryStatus: "reserved"
    const leakedOrder = await createOrderFixture({
      quantity: 3,
      status: "cancelled",
      fulfillmentStatus: "cancelled",
      inventoryStatus: "reserved",
    });

    const reservedInv = await Inventory.findById(inventoryDoc1._id);
    expect(reservedInv.reserved).toBe(beforeInv.reserved + 3);

    // 1. Audit check
    const auditReport = await reconciliationService.auditOrderInventory(leakedOrder._id);
    expect(auditReport.hasDiscrepancy).toBe(true);
    expect(auditReport.isAlreadyReconciled).toBe(false);
    expect(auditReport.proposedOperations.length).toBeGreaterThan(0);
    expect(auditReport.proposedOperations[0].operation).toBe("RELEASE_RESERVED_STOCK");
    expect(auditReport.proposedOperations[0].quantity).toBe(3);

    // 2. Dry-run execution
    const dryRunResult = await reconciliationService.reconcileOrder(leakedOrder._id, { dryRun: true });
    expect(dryRunResult.executed).toBe(false);
    expect(dryRunResult.dryRun).toBe(true);

    // 3. Authorized execution
    const execResult = await reconciliationService.reconcileOrder(leakedOrder._id, {
      dryRun: false,
      actor: adminActor,
    });
    expect(execResult.executed).toBe(true);
    expect(execResult.dryRun).toBe(false);

    const postInv = await Inventory.findById(inventoryDoc1._id);
    expect(postInv.reserved).toBe(beforeInv.reserved);

    const postAudit = await reconciliationService.auditOrderInventory(leakedOrder._id);
    expect(postAudit.hasDiscrepancy).toBe(false);
    expect(postAudit.isAlreadyReconciled).toBe(true);
  });
});
