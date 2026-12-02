"use client";

import React from "react";
import Link from "next/link";
import { CalendarOff, Sparkles, AlertTriangle, ArrowRight, ShoppingBag, RefreshCw } from "lucide-react";

/**
 * Branded Empty / Unavailable / Expired / Error State for Storefront Campaigns & Events
 *
 * Ensures customers never see a raw Next.js 404 or leaked draft metadata,
 * and provides direct navigation to active promotions and shopping.
 */
export function CampaignUnavailableState({
  state = "unavailable", // "expired" | "unavailable" | "error"
  entityLabel = "Campaign", // "Campaign" | "Event"
}) {
  const isExpired = state === "expired";
  const isError = state === "error";

  const config = isError
    ? {
        icon: AlertTriangle,
        iconBg: "bg-amber-50 text-amber-600 border-amber-200",
        badge: "Temporary Service Issue",
        badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
        title: `Unable to Load This ${entityLabel}`,
        description:
          "We encountered a temporary connection issue while loading this promotion. Please try again in a moment or continue browsing our active deals.",
      }
    : isExpired
    ? {
        icon: CalendarOff,
        iconBg: "bg-slate-100 text-slate-600 border-slate-200",
        badge: `${entityLabel} Ended`,
        badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
        title: `This ${entityLabel} Has Ended`,
        description:
          `This limited-time ${entityLabel.toLowerCase()} is no longer active. Explore our current campaigns and daily deals for the latest offers.`,
      }
    : {
        icon: Sparkles,
        iconBg: "bg-emerald-50 text-[#007A55] border-emerald-200",
        badge: `${entityLabel} Unavailable`,
        badgeClass: "bg-emerald-50 text-[#007A55] border-emerald-200",
        title: `${entityLabel} Currently Unavailable`,
        description:
          `The ${entityLabel.toLowerCase()} you are looking for is not currently active or could not be found. Discover live promotions and featured products below.`,
      };

  const Icon = config.icon;

  return (
    <section
      aria-label={`${entityLabel} status notice`}
      data-testid={`campaign-state-${state}`}
      className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-16 sm:py-24"
    >
      <div className="rounded-3xl border border-slate-200 bg-white p-8 sm:p-12 text-center shadow-xs space-y-6">
        <div
          className={`mx-auto flex size-16 items-center justify-center rounded-2xl border ${config.iconBg}`}
        >
          <Icon className="size-8" aria-hidden="true" />
        </div>

        <div className="space-y-3">
          <span
            className={`inline-block rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider ${config.badgeClass}`}
          >
            {config.badge}
          </span>

          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
            {config.title}
          </h1>

          <p className="mx-auto max-w-lg text-sm sm:text-base text-slate-600 leading-relaxed">
            {config.description}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          {isError ? (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#007A55] px-6 py-3 text-xs font-bold text-white shadow-sm hover:bg-[#006346] transition-all cursor-pointer"
            >
              <RefreshCw className="size-4" />
              <span>Try Again</span>
            </button>
          ) : (
            <Link
              href="/campaigns"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#007A55] px-6 py-3 text-xs font-bold text-white shadow-sm hover:bg-[#006346] transition-all"
            >
              <span>Browse Active Campaigns</span>
              <ArrowRight className="size-4" />
            </Link>
          )}

          <Link
            href="/deals"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full border border-slate-200 bg-white px-6 py-3 text-xs font-bold text-slate-800 hover:bg-slate-50 transition-all"
          >
            <span>Explore Today&apos;s Deals</span>
          </Link>

          <Link
            href="/shop"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-6 py-3 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-all"
          >
            <ShoppingBag className="size-4" />
            <span>Continue Shopping</span>
          </Link>
        </div>
      </div>
    </section>
  );
}

export default CampaignUnavailableState;
