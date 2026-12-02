"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  Package,
  ArrowRight,
  Clock,
  AlertCircle,
  CreditCard,
  XCircle,
  ChevronRight,
  Star,
  FileText,
  RotateCcw,
  Truck,
  Store,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { orderService } from "../../../services/order.service.js";
import { useAuth } from "../../../hooks/useAuth.js";
import { formatCurrency, parsePrice } from "../../../utils/formatCurrency.js";
import { AccountNav } from "./AccountNav.jsx";
import { OrderStatusBadge } from "./OrderStatusBadge.jsx";
import { Skeleton } from "../../ui/Skeleton.jsx";
import { WriteReviewModal } from "../review/WriteReviewModal.jsx";
import { CancelOrderModal } from "../orders/CancelOrderModal.jsx";

const STATUS_FILTERS = [
  { label: "All Orders", key: "all" },
  { label: "Pending", key: "pending" },
  { label: "Confirmed", key: "confirmed" },
  { label: "Processing", key: "processing" },
  { label: "Shipped", key: "shipped" },
  { label: "Delivered", key: "delivered" },
  { label: "Cancelled", key: "cancelled" },
];

export function OrdersPageView() {
  const { isAuthenticated } = useAuth();
  const [orders, setOrders] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState("all");

  const [showCancelModal, setShowCancelModal] = useState(false);
  const [selectedOrderToCancel, setSelectedOrderToCancel] = useState(null);
  const [cancelTargetVendorId, setCancelTargetVendorId] = useState(null);

  // Review Modal State
  const [reviewTarget, setReviewTarget] = useState(null);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);

  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const refetchOrders = () => setRefreshTrigger((prev) => prev + 1);

  useEffect(() => {
    let isMounted = true;

    async function loadOrders() {
      if (!isAuthenticated) {
        if (isMounted) setIsLoading(false);
        return;
      }

      try {
        const res = await orderService.getMyOrders();
        if (!isMounted) return;
        const list =
          res?.data?.orders || (Array.isArray(res?.data) ? res.data : []);
        setOrders(list);
      } catch (err) {
        if (!isMounted) return;
        setError(err?.message || "Failed to load orders.");
        setOrders([]);
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    loadOrders();

    return () => {
      isMounted = false;
    };
  }, [isAuthenticated, refreshTrigger]);

  const handleOpenCancelModal = (order, targetVendorId = null) => {
    setSelectedOrderToCancel(order);
    setCancelTargetVendorId(targetVendorId ? String(targetVendorId) : null);
    setShowCancelModal(true);
  };

  const handleCloseCancelModal = () => {
    setShowCancelModal(false);
    setSelectedOrderToCancel(null);
    setCancelTargetVendorId(null);
  };

  const filteredOrders = orders.filter((order) => {
    if (activeTab === "all") return true;
    const status = (order.status || "").toLowerCase();
    if (activeTab === "delivered") {
      return status === "delivered" || status === "completed";
    }
    return status === activeTab;
  });

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
      {/* Breadcrumbs */}
      <nav aria-label="Breadcrumb" className="mb-6 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Link href="/" className="hover:text-[#007A55] transition-colors">
          Home
        </Link>
        <span>/</span>
        <Link href="/account" className="hover:text-[#007A55] transition-colors">
          My Account
        </Link>
        <span>/</span>
        <span className="font-semibold text-foreground">Orders</span>
      </nav>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Account Nav (4 cols) */}
        <div className="lg:col-span-4">
          <AccountNav />
        </div>

        {/* Right: Orders List (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          <div className="rounded-2xl border bg-white p-6 shadow-xs space-y-6">
            <div className="pb-4 border-b">
              <h1 className="text-xl sm:text-2xl font-black text-slate-950 tracking-tight">
                My Orders
              </h1>
              <p className="text-xs text-muted-foreground mt-0.5">
                Track delivery status, review past purchases, or retry pending payments
              </p>
            </div>

            {/* Filter Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b scrollbar-none">
              {STATUS_FILTERS.map((tab) => {
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-bold shrink-0 transition-all cursor-pointer ${
                      isActive
                        ? "bg-[#007A55] text-white shadow-xs"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Content States */}
            {isLoading ? (
              <div className="space-y-4 pt-2">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-32 w-full rounded-2xl" />
                ))}
              </div>
            ) : error ? (
              <div className="py-12 text-center space-y-3">
                <AlertCircle className="size-10 text-rose-500 mx-auto" />
                <h3 className="text-sm font-bold text-slate-900">Failed to Load Orders</h3>
                <p className="text-xs text-muted-foreground max-w-sm mx-auto">{error}</p>
                <button
                  type="button"
                  onClick={refetchOrders}
                  className="rounded-full bg-[#007A55] text-white font-bold text-xs px-6 py-2 hover:bg-[#004D38] cursor-pointer"
                >
                  Retry Loading
                </button>
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="py-16 text-center space-y-3">
                <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                  <Package className="size-7 stroke-[1.5]" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {activeTab === "all" ? "No Orders Placed Yet" : `No ${activeTab} orders found`}
                </h3>
                <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                  {activeTab === "all"
                    ? "When you place an order on Buybox, its receipt and status will be tracked here."
                    : `You currently have no orders matching the "${activeTab}" filter.`}
                </p>
                {activeTab === "all" ? (
                  <div className="pt-2">
                    <Link
                      href="/shop"
                      className="inline-flex items-center gap-2 rounded-full bg-[#007A55] hover:bg-[#004D38] text-white font-bold text-xs px-6 py-2.5 shadow-xs transition-colors"
                    >
                      Start Shopping
                      <ArrowRight className="size-3.5" />
                    </Link>
                  </div>
                ) : (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setActiveTab("all")}
                      className="text-xs font-bold text-[#007A55] hover:underline cursor-pointer"
                    >
                      Show All Orders
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4 pt-2">
                {filteredOrders.map((order) => {
                  const id = order._id || order.id;
                  const orderNumber = order.orderNumber || `BB-${id?.slice(-8)?.toUpperCase()}`;
                  const grandTotal = parsePrice(order.grandTotal || order.totalAmount || 0);
                  const status = (order.status || "").toLowerCase();
                  const paymentStatus = (order.paymentStatus || "").toLowerCase();
                  const isPendingPayment =
                    status === "pending" && paymentStatus !== "paid";
                  const isCancellable =
                    ["pending", "confirmed", "processing"].includes(status);
                  const hasInvoice =
                    paymentStatus === "paid" ||
                    ["confirmed", "processing", "shipped", "delivered", "completed"].includes(status);

                  const vendorPackages =
                    Array.isArray(order.vendorPackages) && order.vendorPackages.length > 0
                      ? order.vendorPackages
                      : null;
                  const isMultiVendor = Boolean(vendorPackages && vendorPackages.length > 1);

                  return (
                    <div
                      key={id}
                      className="rounded-2xl border p-5 hover:border-slate-300 transition-all space-y-4 bg-white shadow-xs"
                    >
                      {/* Parent Checkout Header */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b">
                        <div className="space-y-0.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Order Number
                          </span>
                          <div className="flex items-center gap-2">
                            <p className="font-mono text-xs font-black text-slate-900">
                              {orderNumber}
                            </p>
                            {isMultiVendor && (
                              <span className="rounded-full bg-slate-100 text-slate-700 px-2 py-0.5 text-[10px] font-extrabold border border-slate-200">
                                Multi-Vendor ({vendorPackages.length} Dispatches)
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="space-y-0.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Date Placed
                          </span>
                          <p className="text-xs font-medium text-slate-800">
                            {order.createdAt
                              ? new Date(order.createdAt).toLocaleDateString(undefined, {
                                  year: "numeric",
                                  month: "short",
                                  day: "numeric",
                                })
                              : "Recent"}
                          </p>
                        </div>

                        <div className="space-y-0.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Grand Total
                          </span>
                          <p className="text-xs font-black text-[#007A55]">
                            {formatCurrency(grandTotal)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <OrderStatusBadge status={order.customerDisplayStatus || order.status} type="order" />
                          <OrderStatusBadge status={order.paymentStatus} type="payment" />
                        </div>
                      </div>

                      {/* Segmented Vendor Dispatch Cards */}
                      {vendorPackages ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-xs text-slate-500 font-bold uppercase tracking-wider">
                            <span className="flex items-center gap-1.5">
                              <Truck className="size-3.5 text-[#007A55]" />
                              Fulfillment Packages ({vendorPackages.length} {vendorPackages.length > 1 ? "Dispatches" : "Dispatch"})
                            </span>
                            {isMultiVendor && (
                              <span className="text-[10px] lowercase font-medium tracking-normal text-slate-400">
                                fulfilled independently by merchants
                              </span>
                            )}
                          </div>

                          <div className="space-y-3">
                            {vendorPackages.map((pkg, pIdx) => {
                              const pkgRef =
                                pkg.dispatchReference ||
                                pkg.vendorPackageId ||
                                `${orderNumber}-V${pIdx + 1}`;
                              const pkgItems =
                                Array.isArray(pkg.items) && pkg.items.length > 0
                                  ? pkg.items
                                  : (order.items || []).filter(
                                      (it) => String(it.vendorId) === String(pkg.vendorId)
                                    );
                              const isPkgDelivered =
                                pkg.fulfillmentStatus === "delivered" ||
                                order.status === "delivered";

                              return (
                                <div
                                  key={pkg.vendorId || pIdx}
                                  className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 space-y-3 shadow-2xs hover:border-slate-300 transition-colors"
                                >
                                  {/* Dispatch Header */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/60">
                                    <div className="flex items-center gap-2">
                                      <Store className="size-3.5 text-[#007A55]" />
                                      <span className="font-extrabold text-xs text-slate-900">
                                        {pkg.vendorName || pkg.merchantName || "Merchant Partner"}
                                      </span>
                                      <span className="font-mono text-[11px] font-bold text-slate-600 bg-white px-2 py-0.5 rounded-md border border-slate-200 shadow-2xs">
                                        {pkgRef}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-2">
                                      <OrderStatusBadge
                                        status={pkg.fulfillmentStatus || pkg.acceptanceStatus}
                                        type="order"
                                      />
                                    </div>
                                  </div>

                                  {/* Logistics & Estimate Details */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                                    <div className="flex items-center gap-1.5">
                                      <Clock className="size-3 text-slate-400" />
                                      <span>
                                        Estimate:{" "}
                                        {pkg.expectedDeliveryDate ? (
                                          <strong className="text-[#007A55] font-bold">
                                            {new Date(pkg.expectedDeliveryDate).toLocaleDateString(
                                              undefined,
                                              {
                                                month: "short",
                                                day: "numeric",
                                                year: "numeric",
                                              }
                                            )}
                                          </strong>
                                        ) : (
                                          <span className="text-slate-400 italic">
                                            Awaiting merchant schedule
                                          </span>
                                        )}
                                      </span>
                                    </div>

                                    {(pkg.carrier || pkg.assignedShipmentPartner?.partnerName) && (
                                      <div className="flex items-center gap-1.5">
                                        <Truck className="size-3 text-slate-400" />
                                        <span>
                                          Courier:{" "}
                                          <strong className="text-slate-800">
                                            {pkg.carrier ||
                                              pkg.assignedShipmentPartner?.partnerName}
                                          </strong>
                                        </span>
                                      </div>
                                    )}
                                  </div>

                                  {/* Items in this Dispatch */}
                                  {pkgItems.length > 0 && (
                                    <div className="space-y-1.5 pt-1">
                                      {pkgItems.map((item, iIdx) => (
                                        <div
                                          key={item._id || iIdx}
                                          className="flex justify-between items-center gap-2 text-xs"
                                        >
                                          <span className="truncate font-medium text-slate-700 flex-1">
                                            • {item.quantity} ×{" "}
                                            {item.productName || item.name || "Product Item"}
                                            {item.variantName && (
                                              <span className="text-muted-foreground ml-1.5">
                                                ({item.variantName})
                                              </span>
                                            )}
                                          </span>
                                          <div className="flex items-center gap-2 shrink-0">
                                            <span className="font-semibold text-slate-800 text-xs">
                                              {formatCurrency(
                                                parsePrice(
                                                  item.lineTotal ||
                                                    item.unitPrice * (item.quantity || 1)
                                                )
                                              )}
                                            </span>
                                            {isPkgDelivered && item.productId && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setReviewTarget({
                                                    orderId: id,
                                                    productId: item.productId,
                                                    productVariantId:
                                                      item.productVariantId || null,
                                                    productName:
                                                      item.productName || item.name || "Product",
                                                    orderNumber:
                                                      order.orderNumber || "BB-ORDER",
                                                  });
                                                  setIsReviewModalOpen(true);
                                                }}
                                                className="rounded-full border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 px-2 py-0.5 text-[10px] font-bold transition-colors cursor-pointer flex items-center gap-1 shadow-2xs"
                                              >
                                                <Star className="size-2.5 text-amber-500 fill-amber-500" />
                                                <span>Review</span>
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}

                                  {/* Dispatch Footer & Actions */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/50">
                                    <span className="text-[11px] font-bold text-slate-700">
                                      Dispatch Subtotal: {formatCurrency(parsePrice(pkg.subtotal || 0))}
                                    </span>

                                    <div className="flex items-center gap-2">
                                      {(pkg.trackingNumber || pkg.trackingUrl) && (
                                        <Link
                                          href={`/orders/${id}/tracking`}
                                          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-bold px-3 py-1 shadow-2xs transition-colors"
                                        >
                                          <Truck className="size-3 text-[#007A55]" />
                                          <span>Track Dispatch</span>
                                          {pkg.trackingUrl && (
                                            <ExternalLink className="size-2.5 text-slate-400" />
                                          )}
                                        </Link>
                                      )}

                                      {pkg.canCancel && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleOpenCancelModal(order, pkg.vendorId)
                                          }
                                          className="rounded-full border border-red-200 text-red-600 hover:bg-red-50 text-[11px] font-bold px-3 py-1 transition-colors cursor-pointer shadow-2xs"
                                        >
                                          Cancel Dispatch
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : (
                        /* Items Preview (Legacy fallback) */
                        order.items &&
                        order.items.length > 0 && (
                          <div className="space-y-1.5 text-xs text-slate-700 bg-slate-50/70 p-3 rounded-xl border border-slate-100">
                            {order.items.slice(0, 3).map((item, idx) => {
                              const isDelivered =
                                status === "delivered" || status === "completed";
                              return (
                                <div
                                  key={idx}
                                  className="flex justify-between items-center gap-2"
                                >
                                  <span className="truncate font-medium flex-1">
                                    • {item.quantity} ×{" "}
                                    {item.productName ||
                                      item.name ||
                                      "Product details unavailable"}
                                    {item.variantName && (
                                      <span className="text-muted-foreground ml-1.5">
                                        ({item.variantName})
                                      </span>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="font-semibold text-slate-800">
                                      {formatCurrency(
                                        parsePrice(
                                          item.lineTotal ||
                                            item.unitPrice * item.quantity ||
                                            0
                                        )
                                      )}
                                    </span>
                                    {isDelivered && item.productId && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setReviewTarget({
                                            orderId: id,
                                            productId: item.productId,
                                            productVariantId:
                                              item.productVariantId || null,
                                            productName:
                                              item.productName ||
                                              item.name ||
                                              "Product",
                                            orderNumber:
                                              order.orderNumber || "BB-ORDER",
                                          });
                                          setIsReviewModalOpen(true);
                                        }}
                                        className="rounded-full border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 px-2 py-0.5 text-[10px] font-bold transition-colors cursor-pointer flex items-center gap-1 shadow-2xs"
                                      >
                                        <Star className="size-2.5 text-amber-500 fill-amber-500" />
                                        <span>Review</span>
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                            {order.items.length > 3 && (
                              <p className="text-muted-foreground text-[11px] pt-1">
                                + {order.items.length - 3} more item(s) in this order
                              </p>
                            )}
                          </div>
                        )
                      )}

                      {/* Parent Checkout Actions */}
                      <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {isPendingPayment && (
                            <Link
                              href={`/account/orders/${id}`}
                              className="inline-flex items-center gap-1.5 rounded-full bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs px-4 py-2 transition-colors shadow-xs"
                            >
                              <CreditCard className="size-3.5" />
                              Pay Now with Razorpay
                            </Link>
                          )}

                          {isCancellable && (
                            <button
                              type="button"
                              onClick={() => handleOpenCancelModal(order)}
                              className="rounded-full border border-red-200 text-red-600 hover:bg-red-50 font-bold text-xs px-3.5 py-2 transition-colors cursor-pointer"
                            >
                              Cancel Order
                            </button>
                          )}

                          {hasInvoice && (
                            <Link
                              href={`/orders/${id}/invoice`}
                              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs px-3.5 py-2 transition-colors cursor-pointer shadow-2xs"
                              title="View and print tax invoice"
                            >
                              <FileText className="size-3.5 text-slate-500" />
                              <span>Invoice</span>
                            </Link>
                          )}

                          {(status === "delivered" || status === "completed") && (
                            <Link
                              href={`/orders/${id}/return`}
                              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-[#007A55] font-bold text-xs px-3.5 py-2 transition-colors cursor-pointer shadow-2xs"
                              title="Return or Exchange Delivered Items"
                            >
                              <RotateCcw className="size-3.5" />
                              <span>Return / Exchange</span>
                            </Link>
                          )}
                        </div>

                        <Link
                          href={`/account/orders/${id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs px-4 py-2 transition-colors ml-auto"
                        >
                          View Order Details
                          <ChevronRight className="size-3.5" />
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Cancellation Modal (Item-level & Dispatch-level) */}
      {showCancelModal && selectedOrderToCancel && (
        <CancelOrderModal
          order={selectedOrderToCancel}
          isOpen={showCancelModal}
          onClose={handleCloseCancelModal}
          onCancelled={() => {
            handleCloseCancelModal();
            refetchOrders();
          }}
          initialTargetVendorId={cancelTargetVendorId}
        />
      )}

      {/* Write Review Modal */}
      {isReviewModalOpen && reviewTarget && (
        <WriteReviewModal
          isOpen={isReviewModalOpen}
          onClose={() => {
            setIsReviewModalOpen(false);
            setReviewTarget(null);
          }}
          orderId={reviewTarget.orderId}
          productId={reviewTarget.productId}
          productVariantId={reviewTarget.productVariantId}
          productName={reviewTarget.productName}
          orderNumber={reviewTarget.orderNumber}
          onSuccess={() => {
            setIsReviewModalOpen(false);
            setReviewTarget(null);
          }}
        />
      )}
    </div>
  );
}

export default OrdersPageView;
