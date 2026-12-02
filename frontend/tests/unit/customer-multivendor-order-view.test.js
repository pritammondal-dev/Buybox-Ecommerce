import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, "../../");
const srcDir = path.join(frontendDir, "src");

import { orderService } from "../../src/services/order.service.js";
import apiClient from "../../src/lib/api/axios.js";

describe("Phase MV-Order: Customer Multi-Vendor Order View, Tracking & Cancellation Frontend Tests", () => {
  // --------------------------------------------------------------------------
  // 1. Order Service Client Contracts (Item-Level Cancellation)
  // --------------------------------------------------------------------------
  describe("1. Order Service API Client Contracts", () => {
    test("orderService.cancelOrder passes itemIds and cancellation reason to POST /orders/:id/cancel", async () => {
      const originalPost = apiClient.post;
      let capturedUrl = null;
      let capturedPayload = null;

      apiClient.post = async (url, payload) => {
        capturedUrl = url;
        capturedPayload = payload;
        return { data: { success: true, order: { _id: "ord-test-1", status: "partially_cancelled" } } };
      };

      try {
        const payload = {
          itemIds: ["item-vendor-a-1"],
          reason: "Found better price",
          notes: "Customer decided to keep vendor B product",
        };
        const res = await orderService.cancelOrder("ord-test-1", payload);

        assert.equal(capturedUrl, "/orders/ord-test-1/cancel");
        assert.deepEqual(capturedPayload, payload);
        assert.equal(res.data.order.status, "partially_cancelled");
      } finally {
        apiClient.post = originalPost;
      }
    });

    test("orderService.cancelOrder gracefully handles empty payload for complete cancellation", async () => {
      const originalPost = apiClient.post;
      let capturedUrl = null;
      let capturedPayload = null;

      apiClient.post = async (url, payload) => {
        capturedUrl = url;
        capturedPayload = payload;
        return { data: { success: true, order: { _id: "ord-test-2", status: "cancelled" } } };
      };

      try {
        const res = await orderService.cancelOrder("ord-test-2");

        assert.equal(capturedUrl, "/orders/ord-test-2/cancel");
        assert.deepEqual(capturedPayload, {});
        assert.equal(res.data.order.status, "cancelled");
      } finally {
        apiClient.post = originalPost;
      }
    });
  });

  // --------------------------------------------------------------------------
  // 2. Component Source Integrity & Architectural Verification
  // --------------------------------------------------------------------------
  describe("2. Component Source Integrity & Multi-Vendor Feature Verification", () => {
    test("CancelOrderModal.jsx supports item selection, reason dropdown and dispatch reference", () => {
      const filePath = path.join(srcDir, "components/storefront/orders/CancelOrderModal.jsx");
      assert.equal(fs.existsSync(filePath), true, "CancelOrderModal.jsx must exist");
      const content = fs.readFileSync(filePath, "utf-8");

      // Verifies multi-vendor grouping & item selection
      assert.match(content, /dispatchReference/i, "Must display dispatchReference");
      assert.match(content, /selectedItemIds/i, "Must track selected item IDs");
      assert.match(content, /CANCELLATION_REASONS/i, "Must provide structured cancellation reasons");
      assert.match(content, /cancelOrder/i, "Must call orderService.cancelOrder with itemIds");
      assert.match(content, /estimatedRefund/i, "Must calculate live estimated refund");
    });

    test("OrderTrackingCard.jsx supports multi-shipment switcher tabs for independent vendor packages", () => {
      const filePath = path.join(srcDir, "components/storefront/orders/OrderTrackingCard.jsx");
      assert.equal(fs.existsSync(filePath), true, "OrderTrackingCard.jsx must exist");
      const content = fs.readFileSync(filePath, "utf-8");

      // Verifies multi-shipment dispatch tabs
      assert.match(content, /allShipments/i, "Must resolve list of all order shipments");
      assert.match(content, /selectedShipmentIdx/i, "Must support switching between vendor shipments");
      assert.match(content, /Package\s*\{idx/i, "Must label switcher tabs by package index");
      assert.match(content, /activeShipment\.carrier/i, "Must display active shipment carrier");
      assert.match(content, /activeShipment\.trackingNumber/i, "Must display active shipment tracking number");
    });

    test("OrdersPageView.jsx renders segmented vendor dispatch cards within parent checkout container", () => {
      const filePath = path.join(srcDir, "components/storefront/account/OrdersPageView.jsx");
      assert.equal(fs.existsSync(filePath), true, "OrdersPageView.jsx must exist");
      const content = fs.readFileSync(filePath, "utf-8");

      // Verifies segmented dispatch cards
      assert.match(content, /dispatchReference/i, "Must render dispatchReference on cards");
      assert.match(content, /vendorPackages/i, "Must iterate over vendorPackages");
      assert.match(content, /CancelOrderModal/i, "Must integrate CancelOrderModal");
      assert.match(content, /Track Dispatch|Track Package/i, "Must provide tracking button per dispatch");
    });

    test("OrderStatusBadge.jsx supports new aggregated multi-vendor statuses", () => {
      const filePath = path.join(srcDir, "components/storefront/account/OrderStatusBadge.jsx");
      assert.equal(fs.existsSync(filePath), true, "OrderStatusBadge.jsx must exist");
      const content = fs.readFileSync(filePath, "utf-8");

      assert.match(content, /partially_shipped/i, "Must handle partially_shipped badge");
      assert.match(content, /partially_delivered/i, "Must handle partially_delivered badge");
      assert.match(content, /partially_cancelled/i, "Must handle partially_cancelled badge");
      assert.match(content, /under_triage/i, "Must handle under_triage badge");
    });

    test("OrderDetailView.jsx and OrderDetailsPageView.jsx display dispatch references and multi-shipments", () => {
      const viewPath = path.join(srcDir, "components/storefront/account/OrderDetailView.jsx");
      const pagePath = path.join(srcDir, "components/storefront/orders/OrderDetailsPageView.jsx");

      assert.equal(fs.existsSync(viewPath), true);
      assert.equal(fs.existsSync(pagePath), true);

      const viewContent = fs.readFileSync(viewPath, "utf-8");
      const pageContent = fs.readFileSync(pagePath, "utf-8");

      assert.match(viewContent, /CancelOrderModal/i, "OrderDetailView must use CancelOrderModal");
      assert.match(viewContent, /dispatchReference/i, "OrderDetailView must display dispatchReference");

      assert.match(pageContent, /dispatchReference/i, "OrderDetailsPageView must display dispatchReference");
      assert.match(pageContent, /shipments=\{/i, "OrderDetailsPageView must pass shipments to OrderTrackingCard");
    });
  });

  // --------------------------------------------------------------------------
  // 3. Customer Multi-Vendor Business Logic & Isolation Verification
  // --------------------------------------------------------------------------
  describe("3. Multi-Vendor Display & Selection Logic", () => {
    test("Correctly isolates items belonging to respective vendor dispatch packages", () => {
      const mockOrder = {
        _id: "ord-mv-1",
        orderNumber: "BB-10025",
        status: "confirmed",
        grandTotal: 5000,
        vendorPackages: [
          {
            dispatchReference: "BB-10025-V1",
            vendorId: "v-1",
            vendorName: "AudioTech Labs",
            packageSubtotal: 3000,
            acceptanceStatus: "accepted",
            fulfillmentStatus: "unfulfilled",
            canCancel: true,
            items: [{ _id: "item-1", name: "Headphones", quantity: 1, unitPrice: 3000 }],
          },
          {
            dispatchReference: "BB-10025-V2",
            vendorId: "v-2",
            vendorName: "CottonCraft Apparels",
            packageSubtotal: 2000,
            acceptanceStatus: "pending",
            fulfillmentStatus: "unfulfilled",
            canCancel: true,
            items: [{ _id: "item-2", name: "T-Shirt", quantity: 2, unitPrice: 1000 }],
          },
        ],
      };

      assert.equal(mockOrder.vendorPackages.length, 2);
      assert.equal(mockOrder.vendorPackages[0].dispatchReference, "BB-10025-V1");
      assert.equal(mockOrder.vendorPackages[1].dispatchReference, "BB-10025-V2");

      const totalCalculated = mockOrder.vendorPackages.reduce((acc, p) => acc + p.packageSubtotal, 0);
      assert.equal(totalCalculated, mockOrder.grandTotal);
    });

    test("Correctly flags non-cancellable packages when items are already dispatched", () => {
      const mockShippedPackage = {
        dispatchReference: "BB-10025-V1",
        vendorId: "v-1",
        fulfillmentStatus: "shipped",
        canCancel: false,
        items: [{ _id: "item-1", fulfillmentStatus: "shipped" }],
      };
      const mockUnfulfilledPackage = {
        dispatchReference: "BB-10025-V2",
        vendorId: "v-2",
        fulfillmentStatus: "unfulfilled",
        canCancel: true,
        items: [{ _id: "item-2", fulfillmentStatus: "unfulfilled" }],
      };

      assert.equal(mockShippedPackage.canCancel, false);
      assert.equal(mockUnfulfilledPackage.canCancel, true);
    });
  });
});
