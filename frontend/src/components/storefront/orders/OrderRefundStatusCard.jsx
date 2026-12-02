"use client";

import React from "react";
import PropTypes from "prop-types";
import {
  Receipt,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ArrowRight,
  ShieldCheck,
  Building2,
} from "lucide-react";
import { formatCurrency } from "../../../utils/formatCurrency.js";

export function OrderRefundStatusCard({ refunds = [] }) {
  if (!refunds || refunds.length === 0) return null;

  return (
    <div className="space-y-4">
      {refunds.map((refund) => {
        const isProcessed = refund.status === "processed";
        const isFailed = refund.status === "failed";
        const isPending = refund.status === "processing" || refund.status === "gateway_pending";

        const categoryLabel =
          refund.category === "CANCELLED_ORDER"
            ? "Order Cancellation Refund"
            : refund.category === "RETURNED_PRODUCT"
            ? "Product Return Refund"
            : "Customer Refund";

        return (
          <div
            key={refund.id}
            className="rounded-2xl border border-emerald-200/80 bg-white p-5 shadow-xs space-y-4"
          >
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex size-9 items-center justify-center rounded-xl bg-emerald-50 text-[#004D38]">
                  <Receipt className="size-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900 tracking-tight">
                      {categoryLabel}
                    </h3>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${
                        isProcessed
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : isFailed
                          ? "bg-rose-50 text-rose-700 border border-rose-200"
                          : "bg-amber-50 text-amber-700 border border-amber-200"
                      }`}
                    >
                      {refund.statusLabel || refund.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Original Payment Method Reversal • Ref: {refund.id?.slice(-8).toUpperCase()}
                  </p>
                </div>
              </div>

              <div className="text-right">
                <div className="text-base font-extrabold text-slate-900">
                  {formatCurrency(Number(refund.amount || 0))}
                </div>
                <div className="text-[10px] font-medium text-slate-400 uppercase">
                  Refund Amount
                </div>
              </div>
            </div>

            {/* Stepper Progress */}
            <div className="relative py-2">
              <div className="grid grid-cols-3 gap-2 text-center">
                {/* Step 1: Initiated */}
                <div className="space-y-1.5 flex flex-col items-center">
                  <div className="flex size-7 items-center justify-center rounded-full bg-emerald-600 text-white shadow-2xs">
                    <CheckCircle2 className="size-3.5" />
                  </div>
                  <div className="text-[11px] font-bold text-slate-900">Refund Initiated</div>
                  <div className="text-[10px] text-slate-400">Order Cancelled / Approved</div>
                </div>

                {/* Step 2: Bank Processing */}
                <div className="space-y-1.5 flex flex-col items-center">
                  <div
                    className={`flex size-7 items-center justify-center rounded-full text-white shadow-2xs ${
                      refund.step >= 2 && !isFailed
                        ? "bg-emerald-600"
                        : isFailed
                        ? "bg-rose-600"
                        : "bg-slate-200 text-slate-400"
                    }`}
                  >
                    {isFailed ? (
                      <AlertTriangle className="size-3.5" />
                    ) : refund.step >= 2 ? (
                      <CheckCircle2 className="size-3.5" />
                    ) : (
                      <Clock className="size-3.5" />
                    )}
                  </div>
                  <div className="text-[11px] font-bold text-slate-900">
                    {isFailed ? "Review by Operations" : "Bank Processing"}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {isFailed ? "Under Investigation" : "Transmitted to Gateway"}
                  </div>
                </div>

                {/* Step 3: Credited */}
                <div className="space-y-1.5 flex flex-col items-center">
                  <div
                    className={`flex size-7 items-center justify-center rounded-full text-white shadow-2xs ${
                      refund.step === 3
                        ? "bg-emerald-600"
                        : "bg-slate-200 text-slate-400"
                    }`}
                  >
                    <CheckCircle2 className="size-3.5" />
                  </div>
                  <div className="text-[11px] font-bold text-slate-900">Credited to Account</div>
                  <div className="text-[10px] text-slate-400">
                    {refund.step === 3 ? "Settled by Issuing Bank" : "5-7 Business Days"}
                  </div>
                </div>
              </div>
            </div>

            {/* Authoritative ARN / Gateway Settlement Banner */}
            {refund.arn && (
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-semibold text-emerald-900 flex items-center gap-1.5">
                    <ShieldCheck className="size-4 text-emerald-700" />
                    <span>Bank Acquirer Reference Number (ARN)</span>
                  </div>
                  <p className="text-[11px] text-emerald-700">
                    Quote this authoritative tracking number to your card-issuing bank to trace settlement.
                  </p>
                </div>
                <div className="font-mono font-bold text-slate-900 bg-white px-3 py-1.5 rounded-lg border border-emerald-200 shrink-0 text-center">
                  {refund.arn}
                </div>
              </div>
            )}

            {isFailed && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800 flex items-center gap-2">
                <AlertTriangle className="size-4 text-rose-600 shrink-0" />
                <span>
                  Our finance team has flagged this refund for manual verification. Funds will be re-submitted upon review.
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

OrderRefundStatusCard.propTypes = {
  refunds: PropTypes.array,
};

export default OrderRefundStatusCard;

