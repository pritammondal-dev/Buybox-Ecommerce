"use client";

import React, { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import {
  AlertTriangle,
  X,
  Loader2,
  ShieldAlert,
  CheckSquare,
  Square,
  Package,
  Store,
  HelpCircle,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { orderService } from "../../../services/order.service.js";
import { formatCurrency, parsePrice } from "../../../utils/formatCurrency.js";

const CANCELLATION_REASONS = [
  { value: "mistake", label: "Order placed by mistake" },
  { value: "cheaper_alternative", label: "Found a better price elsewhere" },
  { value: "delivery_delayed", label: "Estimated delivery time is too long" },
  { value: "address_change", label: "Need to change shipping address or details" },
  { value: "changed_mind", label: "Decided not to purchase / changed mind" },
  { value: "other", label: "Other reason" },
];

export function CancelOrderModal({
  order,
  isOpen,
  onClose,
  onCancelled,
  initialTargetVendorId = null,
  initialTargetItemId = null,
}) {
  const [selectedItemIds, setSelectedItemIds] = useState(new Set());
  const [selectedReason, setSelectedReason] = useState(CANCELLATION_REASONS[0].label);
  const [customNotes, setCustomNotes] = useState("");
  const [isCancelling, setIsCancelling] = useState(false);

  // Derive vendor packages and group items
  const dispatches = useMemo(() => {
    if (!order || !Array.isArray(order.items)) return [];

    const items = order.items;
    const vendorPackages = Array.isArray(order.vendorPackages) ? order.vendorPackages : [];
    const shipments = Array.isArray(order.shipments) ? order.shipments : [];

    // Map vendor packages by vendorId
    const pkgMap = new Map();
    vendorPackages.forEach((pkg, idx) => {
      const vId = pkg.vendorId ? String(pkg.vendorId) : `v-${idx}`;
      pkgMap.set(vId, pkg);
    });

    // Group items by vendorId
    const groups = new Map();
    items.forEach((item, itemIdx) => {
      const vId = item.vendorId ? String(item.vendorId) : "general";
      if (!groups.has(vId)) {
        const pkgInfo = pkgMap.get(vId);
        const refIndex = groups.size + 1;
        const fallbackRef = `${order.orderNumber || "BB"}-V${refIndex}`;

        groups.set(vId, {
          vendorId: vId,
          dispatchReference: pkgInfo?.dispatchReference || pkgInfo?.vendorPackageId || fallbackRef,
          vendorName: pkgInfo?.vendorName || pkgInfo?.merchantName || item.vendorName || "Merchant Partner",
          carrier: pkgInfo?.carrier || pkgInfo?.assignedShipmentPartner?.partnerName || null,
          items: [],
        });
      }

      // Check item eligibility
      const isAlreadyCancelled = item.fulfillmentStatus === "cancelled";
      const isAlreadyDelivered = item.fulfillmentStatus === "delivered" || order.status === "delivered";
      const isItemShipped = item.fulfillmentStatus === "shipped";

      // Check if shipment containing this item has dispatched
      const isDispatched = shipments.some(
        (s) =>
          ["picked_up", "in_transit", "out_for_delivery", "delivered"].includes(s.status) &&
          (s.items || []).some(
            (si) =>
              String(si.orderItemId || "") === String(item._id || "") ||
              String(si.productVariantId || "") === String(item.productVariantId || "")
          )
      );

      const isEligible = !isAlreadyCancelled && !isAlreadyDelivered && !isItemShipped && !isDispatched;
      let ineligibilityReason = null;
      if (isAlreadyCancelled) ineligibilityReason = "Already cancelled";
      else if (isAlreadyDelivered) ineligibilityReason = "Delivered (use Return / Exchange)";
      else if (isItemShipped || isDispatched) ineligibilityReason = "Already dispatched with courier";

      groups.get(vId).items.push({
        ...item,
        itemId: item._id ? String(item._id) : `item-${itemIdx}`,
        isEligible,
        ineligibilityReason,
      });
    });

    return Array.from(groups.values());
  }, [order]);

  // Pre-select eligible items on modal open
  useEffect(() => {
    if (!isOpen || dispatches.length === 0) return;

    const initial = new Set();
    if (initialTargetItemId) {
      initial.add(String(initialTargetItemId));
    } else if (initialTargetVendorId) {
      const targetGroup = dispatches.find((d) => d.vendorId === String(initialTargetVendorId));
      if (targetGroup) {
        targetGroup.items.filter((it) => it.isEligible).forEach((it) => initial.add(it.itemId));
      }
    } else {
      // Default: select all eligible items across order
      dispatches.forEach((grp) => {
        grp.items.filter((it) => it.isEligible).forEach((it) => initial.add(it.itemId));
      });
    }

    setSelectedItemIds(initial);
  }, [isOpen, dispatches, initialTargetVendorId, initialTargetItemId]);

  if (!isOpen || !order) return null;

  const orderId = order._id || order.id;
  const orderNumber = order.orderNumber || orderId;

  // Toggle single item
  const handleToggleItem = (itemId, isEligible) => {
    if (!isEligible) return;
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  // Toggle all items in a dispatch
  const handleToggleDispatch = (grp) => {
    const eligibleItems = grp.items.filter((it) => it.isEligible);
    const allSelected = eligibleItems.every((it) => selectedItemIds.has(it.itemId));

    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        eligibleItems.forEach((it) => next.delete(it.itemId));
      } else {
        eligibleItems.forEach((it) => next.add(it.itemId));
      }
      return next;
    });
  };

  // Toggle all eligible items in entire checkout
  const handleToggleAll = () => {
    const allEligible = dispatches.flatMap((d) => d.items.filter((it) => it.isEligible));
    const allSelected = allEligible.length > 0 && allEligible.every((it) => selectedItemIds.has(it.itemId));

    if (allSelected) {
      setSelectedItemIds(new Set());
    } else {
      setSelectedItemIds(new Set(allEligible.map((it) => it.itemId)));
    }
  };

  // Calculate estimated refund for selected items
  const allEligibleCount = dispatches.flatMap((d) => d.items.filter((it) => it.isEligible)).length;
  const selectedCount = selectedItemIds.size;
  const isFullCancellation = selectedCount === allEligibleCount && allEligibleCount > 0;

  const estimatedRefund = Array.from(selectedItemIds).reduce((acc, itemId) => {
    for (const d of dispatches) {
      const found = d.items.find((it) => it.itemId === itemId);
      if (found) {
        const lineVal = parsePrice(found.lineTotal || found.unitPrice * (found.quantity || 1));
        return acc + lineVal;
      }
    }
    return acc;
  }, 0);

  const handleConfirmCancel = async () => {
    if (selectedItemIds.size === 0) {
      toast.error("Please select at least one eligible product to cancel.");
      return;
    }

    setIsCancelling(true);
    try {
      const reasonText = customNotes.trim()
        ? `${selectedReason}: ${customNotes.trim()}`
        : selectedReason;

      const payload = {
        itemIds: Array.from(selectedItemIds),
        reason: reasonText,
      };

      const res = await orderService.cancelOrder(orderId, payload);
      const updatedOrder = res?.data?.order || res?.data;

      if (isFullCancellation) {
        toast.success(`Order #${orderNumber} has been successfully cancelled.`);
      } else {
        toast.success(`${selectedCount} item(s) from order #${orderNumber} cancelled successfully.`);
      }

      if (typeof onCancelled === "function") {
        onCancelled(updatedOrder);
      }
      onClose();
    } catch (err) {
      const errorMessage =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to cancel order items. Please verify fulfillment status.";
      toast.error(errorMessage);
    } finally {
      setIsCancelling(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-hidden flex flex-col rounded-2xl bg-white shadow-2xl border"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-order-title"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between p-5 border-b shrink-0 bg-white">
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-full bg-rose-100 text-rose-600 shrink-0">
              <AlertTriangle className="size-5" />
            </div>
            <div>
              <h2 id="cancel-order-title" className="text-base font-black text-slate-900">
                Cancel Items — Order #{orderNumber}
              </h2>
              <p className="text-xs text-slate-500">
                Select individual products or whole dispatches to cancel independently.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isCancelling}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Quick Selection Toolbar */}
          <div className="flex items-center justify-between text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-200/70">
            <span className="font-semibold text-slate-700">
              Selected: <strong className="text-[#007A55]">{selectedCount}</strong> of {allEligibleCount} eligible item(s)
            </span>
            <button
              type="button"
              onClick={handleToggleAll}
              className="text-xs font-bold text-[#007A55] hover:underline cursor-pointer"
            >
              {selectedCount === allEligibleCount && allEligibleCount > 0
                ? "Deselect All"
                : "Select All Eligible"}
            </button>
          </div>

          {/* Grouped Dispatches & Products */}
          <div className="space-y-4">
            {dispatches.map((grp) => {
              const eligibleInGroup = grp.items.filter((it) => it.isEligible);
              const allGroupSelected =
                eligibleInGroup.length > 0 &&
                eligibleInGroup.every((it) => selectedItemIds.has(it.itemId));

              return (
                <div
                  key={grp.vendorId}
                  className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-2xs"
                >
                  {/* Dispatch Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100/70 px-3.5 py-2.5 border-b border-slate-200 text-xs">
                    <div className="flex items-center gap-2">
                      <Store className="size-3.5 text-[#007A55]" />
                      <span className="font-extrabold text-slate-900">{grp.vendorName}</span>
                      <span className="font-mono text-[11px] text-slate-500 font-medium">
                        ({grp.dispatchReference})
                      </span>
                    </div>

                    {eligibleInGroup.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleDispatch(grp)}
                        className="text-[11px] font-bold text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        {allGroupSelected ? "Deselect Package" : "Select Package"}
                      </button>
                    )}
                  </div>

                  {/* Items in Dispatch */}
                  <div className="divide-y divide-slate-100 p-2">
                    {grp.items.map((it) => {
                      const isSelected = selectedItemIds.has(it.itemId);
                      const unitPrice = parsePrice(it.unitPrice || 0);
                      const linePrice = parsePrice(it.lineTotal || unitPrice * (it.quantity || 1));

                      return (
                        <div
                          key={it.itemId}
                          onClick={() => handleToggleItem(it.itemId, it.isEligible)}
                          className={`flex items-start gap-3 p-2.5 rounded-lg transition-colors ${
                            it.isEligible
                              ? "cursor-pointer hover:bg-slate-50"
                              : "opacity-60 bg-slate-50/50 cursor-not-allowed"
                          }`}
                        >
                          <div className="pt-0.5 shrink-0">
                            {it.isEligible ? (
                              isSelected ? (
                                <CheckSquare className="size-4 text-rose-600 fill-rose-50" />
                              ) : (
                                <Square className="size-4 text-slate-400" />
                              )
                            ) : (
                              <Square className="size-4 text-slate-300" />
                            )}
                          </div>

                          <div className="flex-1 min-w-0 text-xs">
                            <div className="flex justify-between items-start gap-2">
                              <p className={`font-bold ${isSelected ? "text-slate-900" : "text-slate-700"}`}>
                                {it.quantity}× {it.productName || it.name || "Product Item"}
                              </p>
                              <span className="font-bold text-slate-900 shrink-0">
                                {formatCurrency(linePrice)}
                              </span>
                            </div>

                            {it.variantName && (
                              <p className="text-[11px] text-muted-foreground">{it.variantName}</p>
                            )}

                            {!it.isEligible && (
                              <span className="inline-block mt-1 text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                {it.ineligibilityReason}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Cancellation Reason Dropdown */}
          <div className="space-y-1.5 pt-1">
            <label htmlFor="cancel-reason-select" className="text-xs font-bold text-slate-700 block">
              Reason for Cancellation <span className="text-rose-500">*</span>
            </label>
            <select
              id="cancel-reason-select"
              value={selectedReason}
              onChange={(e) => setSelectedReason(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 shadow-2xs focus:border-[#007A55] focus:outline-none"
            >
              {CANCELLATION_REASONS.map((r) => (
                <option key={r.value} value={r.label}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          {/* Optional Notes */}
          <div className="space-y-1.5">
            <label htmlFor="cancel-notes" className="text-xs font-bold text-slate-700 block">
              Additional Details / Comments (Optional)
            </label>
            <textarea
              id="cancel-notes"
              rows={2}
              value={customNotes}
              onChange={(e) => setCustomNotes(e.target.value)}
              placeholder="Provide details about your cancellation request..."
              className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs text-slate-800 shadow-2xs focus:border-[#007A55] focus:outline-none placeholder:text-slate-400"
            />
          </div>

          {/* Financial Preview & Safe Terms Banner */}
          <div className="rounded-xl border border-rose-100 bg-rose-50/70 p-3.5 text-xs text-rose-900 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold flex items-center gap-1.5 text-rose-800">
                <ShieldAlert className="size-4 shrink-0 text-rose-600" />
                Cancellation Summary
              </span>
              {selectedCount > 0 && (
                <span className="font-extrabold text-sm text-rose-700">
                  Refund: {formatCurrency(estimatedRefund)}
                </span>
              )}
            </div>
            <ul className="list-disc pl-4 space-y-1 text-[11px] text-rose-700">
              <li>Stock will be immediately returned to warehouse inventory for cancelled items.</li>
              <li>Only selected products will be cancelled. Unselected vendor products remain active.</li>
              <li>If paid online, refund will be automatically allocated and credited to your original payment method.</li>
            </ul>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between gap-3 p-4 border-t bg-slate-50 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isCancelling}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Keep Order
          </button>
          <button
            type="button"
            onClick={handleConfirmCancel}
            disabled={isCancelling || selectedCount === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-rose-700 active:scale-95 transition-all shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isCancelling ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                Cancelling Selected ({selectedCount})...
              </>
            ) : (
              `Confirm Cancellation (${selectedCount} Item${selectedCount !== 1 ? "s" : ""})`
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

CancelOrderModal.propTypes = {
  order: PropTypes.object,
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCancelled: PropTypes.func.isRequired,
  initialTargetVendorId: PropTypes.string,
  initialTargetItemId: PropTypes.string,
};

export default CancelOrderModal;
