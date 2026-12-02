"use client";

import React, { useState, useMemo } from "react";
import PropTypes from "prop-types";
import {
  Truck,
  ExternalLink,
  Copy,
  Check,
  Calendar,
  AlertCircle,
  Package,
  Info,
} from "lucide-react";
import { toast } from "sonner";
import { getOrderDeliveryEstimate } from "../../../constants/order.constants.js";
import { STOREFRONT_BUSINESS_POLICIES } from "../../../config/business-policies.config.js";

export function OrderTrackingCard({ order, shipment, shipments: incomingShipments }) {
  const [copied, setCopied] = useState(false);
  const [selectedShipmentIdx, setSelectedShipmentIdx] = useState(0);

  // Normalize list of shipments
  const allShipments = useMemo(() => {
    if (Array.isArray(incomingShipments) && incomingShipments.length > 0) {
      return incomingShipments;
    }
    if (Array.isArray(order?.shipments) && order.shipments.length > 0) {
      return order.shipments;
    }
    return shipment ? [shipment] : [];
  }, [incomingShipments, order?.shipments, shipment]);

  const activeShipment = allShipments[selectedShipmentIdx] || allShipments[0] || shipment;

  // Compute authoritative delivery estimate following strict 3-tier hierarchy
  const estimate = getOrderDeliveryEstimate({
    order,
    shipment: activeShipment,
    policy: STOREFRONT_BUSINESS_POLICIES,
  });

  const handleCopyTrackingNumber = () => {
    if (!activeShipment?.trackingNumber) return;
    navigator.clipboard.writeText(activeShipment.trackingNumber);
    setCopied(true);
    toast.success("Tracking number copied to clipboard");
    setTimeout(() => setCopied(false), 2000);
  };

  const hasShipment = Boolean(activeShipment && activeShipment.trackingNumber);

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-xs space-y-4">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-2">
          <Truck className="size-4 text-slate-400" />
          Shipment & Logistics {allShipments.length > 1 && `(${allShipments.length} Dispatches)`}
        </h3>
        {hasShipment ? (
          <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-black uppercase text-indigo-700">
            {activeShipment.status?.replace(/_/g, " ") || "In Transit"}
          </span>
        ) : (
          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-black uppercase text-amber-800">
            Fulfillment in progress
          </span>
        )}
      </div>

      {/* Multi-Shipment Switcher Tabs (when order has multiple independent dispatches) */}
      {allShipments.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {allShipments.map((s, idx) => {
            const isSelected = selectedShipmentIdx === idx;
            const carrierLabel = s.carrier || `Shipment ${idx + 1}`;
            return (
              <button
                key={s._id || s.shipmentNumber || idx}
                type="button"
                onClick={() => setSelectedShipmentIdx(idx)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all shrink-0 cursor-pointer ${
                  isSelected
                    ? "bg-[#007A55] text-white shadow-2xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                Package {idx + 1}: {carrierLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* Delivery Estimate Box - Sourced from strict priority */}
      <div
        className={`rounded-xl p-3.5 border ${
          estimate.isGenericPolicy
            ? "bg-slate-50/80 border-slate-200/80 text-slate-700"
            : "bg-emerald-50/80 border-emerald-200/80 text-[#007A55]"
        }`}
      >
        <div className="flex items-start gap-2.5">
          <Calendar className="size-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <span className="text-[10px] font-black uppercase tracking-wider block opacity-75">
              {estimate.label}
            </span>
            <p className="text-xs sm:text-sm font-bold leading-snug">
              {estimate.formatted}
            </p>
            {estimate.isGenericPolicy && (
              <p className="text-[10px] text-slate-500 pt-0.5">
                Note: This is a general storefront policy guideline. Your verified delivery date will be issued once the logistics partner accepts the package.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Real Shipment Details or Truthful Fulfillment Status */}
      {hasShipment ? (
        <div className="space-y-3 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {activeShipment.carrier && (
              <div className="rounded-xl bg-slate-50 p-3">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">
                  Logistics Carrier
                </span>
                <span className="font-bold text-slate-900 mt-0.5 block">
                  {activeShipment.carrier}
                  {activeShipment.serviceLevel ? ` (${activeShipment.serviceLevel})` : ""}
                </span>
              </div>
            )}

            <div className="rounded-xl bg-slate-50 p-3">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                Tracking Number / AWB
              </span>
              <div className="flex items-center justify-between mt-0.5">
                <span className="font-mono font-bold text-slate-900">
                  {activeShipment.trackingNumber}
                </span>
                <button
                  type="button"
                  onClick={handleCopyTrackingNumber}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#007A55] hover:underline cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="size-3" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {activeShipment.trackingUrl && (
            <div className="pt-2">
              <a
                href={activeShipment.trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 w-full rounded-xl border border-slate-200 bg-white hover:bg-slate-50 py-2.5 px-4 text-xs font-bold text-slate-800 transition-colors shadow-2xs"
              >
                Track on Carrier Website
                <ExternalLink className="size-3.5 text-slate-500" />
              </a>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-600 space-y-1.5">
          <div className="flex items-center gap-2 font-bold text-slate-800">
            <Package className="size-4 text-[#007A55]" />
            <span>Fulfillment Center Processing</span>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Your items are being inspected, packed, and prepared for carrier handover. As soon as the shipment is assigned an Air Waybill (AWB) number, live tracking milestones will activate here.
          </p>
        </div>
      )}
    </div>
  );
}

OrderTrackingCard.propTypes = {
  order: PropTypes.object,
  shipment: PropTypes.object,
  shipments: PropTypes.array,
};

export default OrderTrackingCard;