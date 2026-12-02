"use client";

import React, { useEffect, useState, useMemo, useCallback } from "react";
import Link from "next/link";
import {
  Receipt,
  RefreshCw,
  Search,
  CheckCircle,
  AlertTriangle,
  Clock,
  ExternalLink,
  DollarSign,
  Filter,
  ShieldAlert,
  ArrowUpRight,
  FileText,
  X,
  CreditCard,
  Building2,
  PauseCircle,
  PlayCircle,
  UserCheck,
  Ban,
  Check,
  Info,
  Layers,
  ArrowRight,
  Lock,
} from "lucide-react";
import { adminOperationsService } from "@/services/admin/admin.service.js";
import { useAdminAuth } from "@/hooks/useAdminAuth.js";

const CATEGORY_TABS = [
  { key: "ALL", label: "All Refunds" },
  { key: "CANCELLED_ORDER", label: "Cancelled Orders" },
  { key: "RETURNED_PRODUCT", label: "Returned Products" },
  { key: "NORMAL_REFUND", label: "Normal / Discretionary" },
];

export default function AdminRefundsPage() {
  const { user: currentUser } = useAdminAuth();

  const [activeTab, setActiveTab] = useState("ALL");
  const [refunds, setRefunds] = useState([]);
  const [metrics, setMetrics] = useState({
    totalCount: 0,
    totalAmount: 0,
    waitingApprovalCount: 0,
    queuedCount: 0,
    processingCount: 0,
    gatewayPendingCount: 0,
    processedCount: 0,
    failedCount: 0,
    manualReviewCount: 0,
    pendingCount: 0,
  });
  const [queueStatus, setQueueStatus] = useState({
    isPaused: false,
    pausedReason: null,
    activeWorkerId: null,
    currentlyProcessing: null,
    nextInQueue: null,
  });

  const [loading, setLoading] = useState(true);
  const [queueLoading, setQueueLoading] = useState(false);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  // Selected Refund & Detail Drawer State
  const [selectedRefund, setSelectedRefund] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  // Modals
  const [showPauseModal, setShowPauseModal] = useState(false);
  const [pauseReason, setPauseReason] = useState("");
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [rejectingRefundId, setRejectingRefundId] = useState(null);
  const [showManualReviewModal, setShowManualReviewModal] = useState(false);
  const [manualReviewNotes, setManualReviewNotes] = useState("");
  const [manualReviewRefundId, setManualReviewRefundId] = useState(null);

  const fetchQueueStatus = useCallback(async () => {
    try {
      setQueueLoading(true);
      const res = await adminOperationsService.getRefundQueueStatus();
      if (res) {
        setQueueStatus(res);
      }
    } catch (_) {
      // Non-blocking for queue banner
    } finally {
      setQueueLoading(false);
    }
  }, []);

  const fetchRefunds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = {};
      if (activeTab !== "ALL") {
        params.category = activeTab;
      }
      if (statusFilter !== "all") {
        params.status = statusFilter;
      }
      if (search.trim()) {
        params.search = search.trim();
      }

      const res = await adminOperationsService.listRefunds(params);
      const list = res?.refunds || res?.data?.refunds || res?.data || res || [];
      setRefunds(Array.isArray(list) ? list : []);
      if (res?.metrics) {
        setMetrics(res.metrics);
      }
    } catch (err) {
      setError(
        err?.response?.data?.message ||
          err?.message ||
          "Failed to load processed refunds"
      );
    } finally {
      setLoading(false);
    }
  }, [activeTab, statusFilter, search]);

  useEffect(() => {
    fetchRefunds();
    fetchQueueStatus();
  }, [fetchRefunds, fetchQueueStatus]);

  const openRefundDetails = async (refundId) => {
    try {
      setDetailLoading(true);
      setSelectedRefund(null);
      const res = await adminOperationsService.getRefund(refundId);
      const data = res?.data || res;
      setSelectedRefund(data);
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to load refund details");
    } finally {
      setDetailLoading(false);
    }
  };

  const handleApprove = async (id) => {
    try {
      setActionLoading(true);
      await adminOperationsService.approveRefund(id, "Superadmin approved for sequential disbursement");
      await fetchRefunds();
      await fetchQueueStatus();
      if (selectedRefund && (selectedRefund.id === id || selectedRefund._id === id)) {
        await openRefundDetails(id);
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to approve refund");
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenReject = (id) => {
    setRejectingRefundId(id);
    setRejectionReason("");
    setShowRejectModal(true);
  };

  const handleConfirmReject = async () => {
    if (!rejectionReason.trim()) {
      alert("A mandatory rejection reason must be provided.");
      return;
    }
    try {
      setActionLoading(true);
      await adminOperationsService.rejectRefund(rejectingRefundId, rejectionReason.trim());
      setShowRejectModal(false);
      setRejectingRefundId(null);
      setRejectionReason("");
      await fetchRefunds();
      await fetchQueueStatus();
      if (selectedRefund && (selectedRefund.id === rejectingRefundId || selectedRefund._id === rejectingRefundId)) {
        await openRefundDetails(rejectingRefundId);
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to reject refund");
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenManualReview = (id) => {
    setManualReviewRefundId(id);
    setManualReviewNotes("");
    setShowManualReviewModal(true);
  };

  const handleConfirmManualReview = async () => {
    if (!manualReviewNotes.trim()) {
      alert("Mandatory notes must be provided when flagging for manual review.");
      return;
    }
    try {
      setActionLoading(true);
      await adminOperationsService.manualReviewRefund(manualReviewRefundId, manualReviewNotes.trim());
      setShowManualReviewModal(false);
      setManualReviewRefundId(null);
      setManualReviewNotes("");
      await fetchRefunds();
      await fetchQueueStatus();
      if (selectedRefund && (selectedRefund.id === manualReviewRefundId || selectedRefund._id === manualReviewRefundId)) {
        await openRefundDetails(manualReviewRefundId);
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to flag for manual review");
    } finally {
      setActionLoading(false);
    }
  };

  const handleReconcile = async (id) => {
    try {
      setActionLoading(true);
      await adminOperationsService.reconcileRefund(id);
      await fetchRefunds();
      await fetchQueueStatus();
      if (selectedRefund && (selectedRefund.id === id || selectedRefund._id === id)) {
        await openRefundDetails(id);
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to reconcile refund");
    } finally {
      setActionLoading(false);
    }
  };

  const handlePauseQueue = async () => {
    if (!pauseReason.trim()) {
      alert("A mandatory reason must be provided to pause the sequential queue.");
      return;
    }
    try {
      setActionLoading(true);
      await adminOperationsService.pauseRefundQueue(pauseReason.trim());
      setShowPauseModal(false);
      setPauseReason("");
      await fetchQueueStatus();
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to pause refund queue");
    } finally {
      setActionLoading(false);
    }
  };

  const handleResumeQueue = async () => {
    if (!window.confirm("Resume sequential refund disbursement? The queue will execute strictly one disbursement at a time.")) return;
    try {
      setActionLoading(true);
      await adminOperationsService.resumeRefundQueue();
      await fetchQueueStatus();
    } catch (err) {
      alert(err.response?.data?.message || err.message || "Failed to resume refund queue");
    } finally {
      setActionLoading(false);
    }
  };

  const formatCurrency = (val) => {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(val || 0);
  };

  const filtered = useMemo(() => {
    return refunds.filter((r) => {
      if (activeTab !== "ALL" && r.category !== activeTab) return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (!search.trim()) return true;
      const s = search.toLowerCase();
      const ordNum = r.order?.orderNumber || "";
      const gatewayId = r.gatewayRefundId || "";
      const arn = r.gatewayArn || "";
      const custEmail = r.customer?.email || "";
      return (
        ordNum.toLowerCase().includes(s) ||
        gatewayId.toLowerCase().includes(s) ||
        arn.toLowerCase().includes(s) ||
        custEmail.toLowerCase().includes(s)
      );
    });
  }, [refunds, activeTab, statusFilter, search]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
            <Receipt className="size-6 text-[#004D38]" />
            <span>Unified Refunds & Sequential Disbursement</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Authoritative finance approval, sequential FIFO disbursement queue, and multi-vendor ledger integrity
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              fetchRefunds();
              fetchQueueStatus();
            }}
            disabled={loading || actionLoading || queueLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`size-3.5 ${loading || queueLoading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Sequential Disbursement Queue Status Dashboard Banner */}
      <div
        className={`p-5 rounded-3xl border transition-all ${
          queueStatus.isPaused
            ? "bg-amber-50/70 border-amber-200 text-amber-900"
            : "bg-emerald-950 text-white border-emerald-900 shadow-sm"
        }`}
      >
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div
              className={`p-2.5 rounded-2xl ${
                queueStatus.isPaused
                  ? "bg-amber-100 text-amber-700"
                  : "bg-emerald-800 text-emerald-300"
              }`}
            >
              {queueStatus.isPaused ? (
                <PauseCircle className="size-6" />
              ) : (
                <PlayCircle className="size-6 animate-pulse" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider">
                  Sequential Disbursement Queue
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    queueStatus.isPaused
                      ? "bg-amber-200 text-amber-900"
                      : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                  }`}
                >
                  {queueStatus.isPaused ? "Paused" : "Active (Running)"}
                </span>
              </div>
              <p
                className={`text-xs mt-0.5 ${
                  queueStatus.isPaused ? "text-amber-800" : "text-emerald-300/80"
                }`}
              >
                {queueStatus.isPaused
                  ? `Execution paused: ${queueStatus.pausedReason || "Superadmin manual halt"}`
                  : "Strict sequential execution active: Only 1 disbursement executing at a time across platform"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {queueStatus.isPaused ? (
              <button
                onClick={handleResumeQueue}
                disabled={actionLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                <PlayCircle className="size-4" />
                <span>Resume Queue</span>
              </button>
            ) : (
              <button
                onClick={() => {
                  setPauseReason("");
                  setShowPauseModal(true);
                }}
                disabled={actionLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-emerald-100 bg-emerald-900/60 hover:bg-emerald-900 border border-emerald-700/60 rounded-xl transition-colors cursor-pointer"
              >
                <PauseCircle className="size-4" />
                <span>Pause Queue</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Queue Counts Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-4 text-xs">
          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Waiting Approval</div>
            <div className="text-base font-bold mt-1">
              {metrics.waitingApprovalCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">In FIFO Queue</div>
            <div className="text-base font-bold mt-1 text-emerald-400">
              {metrics.queuedCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Actively Executing</div>
            <div className="text-base font-bold mt-1 text-amber-300">
              {metrics.processingCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Gateway Pending</div>
            <div className="text-base font-bold mt-1 text-indigo-300">
              {metrics.gatewayPendingCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Completed Settled</div>
            <div className="text-base font-bold mt-1 text-teal-300">
              {metrics.processedCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Failed / Rejected</div>
            <div className="text-base font-bold mt-1 text-rose-300">
              {metrics.failedCount ?? 0}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl ${
              queueStatus.isPaused ? "bg-white/80" : "bg-emerald-900/50"
            }`}
          >
            <div className="text-[10px] uppercase font-bold opacity-75">Manual Review</div>
            <div className="text-base font-bold mt-1 text-yellow-300">
              {metrics.manualReviewCount ?? 0}
            </div>
          </div>
        </div>

        {/* Currently Processing Callout if any */}
        {queueStatus.currentlyProcessing && (
          <div className="mt-4 p-3 rounded-2xl bg-emerald-900/70 border border-emerald-700/50 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <RefreshCw className="size-3.5 animate-spin text-amber-300" />
              <span>
                Actively executing: <strong>{queueStatus.currentlyProcessing.gateway}</strong> refund for Order{" "}
                <strong>#{queueStatus.currentlyProcessing.orderNumber}</strong> ({formatCurrency(queueStatus.currentlyProcessing.amount)})
              </span>
            </div>
            <span className="font-mono text-[11px] text-emerald-300">
              Queue Position #{queueStatus.currentlyProcessing.queuePosition || 1}
            </span>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center gap-2">
          <AlertTriangle className="size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Tabs & Table */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
        {/* Category Tabs */}
        <div className="flex border-b border-slate-100 bg-slate-50/50 overflow-x-auto">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-5 py-3.5 text-xs font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                activeTab === tab.key
                  ? "border-[#004D38] text-[#004D38] bg-white font-bold"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Filters and Search Bar */}
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="relative flex-1 w-full max-w-md">
            <Search className="size-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Order #, Gateway ID, ARN, or customer..."
              className="w-full text-xs pl-10 pr-4 py-2 rounded-xl border border-slate-200 focus:outline-hidden focus:ring-2 focus:ring-[#004D38]"
            />
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <Filter className="size-3.5 text-slate-400" />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="text-xs px-3 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 focus:outline-hidden focus:ring-2 focus:ring-[#004D38]"
            >
              <option value="all">All Statuses</option>
              <option value="pending_review">Pending Review (Awaiting Approval)</option>
              <option value="approved">Approved</option>
              <option value="queued">Queued in FIFO</option>
              <option value="processing">Processing Disbursement</option>
              <option value="gateway_pending">Gateway Pending (Reconcile)</option>
              <option value="processed">Processed (Settled)</option>
              <option value="manual_review">Manual Review</option>
              <option value="rejected">Rejected</option>
              <option value="failed">Failed</option>
            </select>
            <div className="text-xs text-slate-500 font-semibold ml-2">
              {filtered.length} found
            </div>
          </div>
        </div>

        {/* Refunds Table */}
        {loading ? (
          <div className="p-12 text-center text-xs text-slate-400">
            Loading unified refunds ledger...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-slate-400 space-y-2">
            <Receipt className="size-8 mx-auto text-slate-300" />
            <p className="text-sm font-medium">No refunds recorded under this filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">Refund / Gateway</th>
                  <th className="py-3.5 px-4">Category</th>
                  <th className="py-3.5 px-4">Order</th>
                  <th className="py-3.5 px-4">Customer</th>
                  <th className="py-3.5 px-4">Amount</th>
                  <th className="py-3.5 px-4">Status & Queue</th>
                  <th className="py-3.5 px-4">Date</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                {filtered.map((ref) => {
                  const refId = ref.id || ref._id;
                  const isProcessed = ref.status === "processed";
                  const isPendingReview = ref.status === "pending_review" || ref.status === "created";
                  const isQueued = ref.status === "queued";
                  const isProcessing = ref.status === "processing";
                  const isGatewayPending = ref.status === "gateway_pending";
                  const isManualReview = ref.status === "manual_review";
                  const isRejected = ref.status === "rejected";

                  return (
                    <tr key={refId} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="font-mono font-bold text-slate-900">
                          {ref.gatewayRefundId || `REF-${refId.slice(-8).toUpperCase()}`}
                        </div>
                        <div className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                          <span>{ref.gateway || "Razorpay"}</span>
                          {ref.gatewayArn && (
                            <span className="text-emerald-700 font-mono font-semibold">
                              ARN: {ref.gatewayArn}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                            ref.category === "CANCELLED_ORDER"
                              ? "bg-purple-50 text-purple-700 border border-purple-200"
                              : ref.category === "RETURNED_PRODUCT"
                              ? "bg-blue-50 text-blue-700 border border-blue-200"
                              : "bg-slate-100 text-slate-700 border border-slate-200"
                          }`}
                        >
                          {ref.category === "CANCELLED_ORDER"
                            ? "Cancelled"
                            : ref.category === "RETURNED_PRODUCT"
                            ? "Return"
                            : "Normal"}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-800">
                        {ref.order?.orderNumber ? (
                          <Link
                            href={`/administrator/orders/${ref.order.id || ref.order._id || ref.order.orderNumber}`}
                            className="hover:underline text-[#004D38] font-bold"
                          >
                            #{ref.order.orderNumber}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        <div>{ref.customer?.name || "Customer"}</div>
                        <div className="text-[11px] text-slate-400">{ref.customer?.email}</div>
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900 text-sm">
                        {formatCurrency(ref.amount)}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1 items-start">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                              isProcessed
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : isPendingReview
                                ? "bg-amber-50 text-amber-700 border border-amber-200"
                                : isQueued
                                ? "bg-sky-50 text-sky-700 border border-sky-200"
                                : isProcessing
                                ? "bg-blue-50 text-blue-700 border border-blue-200"
                                : isGatewayPending
                                ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                                : isManualReview
                                ? "bg-yellow-50 text-yellow-800 border border-yellow-200"
                                : isRejected || ref.status === "failed"
                                ? "bg-rose-50 text-rose-700 border border-rose-200"
                                : "bg-slate-100 text-slate-600 border border-slate-200"
                            }`}
                          >
                            {ref.status}
                          </span>
                          {ref.queue?.queuePosition && (
                            <span className="text-[10px] font-mono text-slate-400">
                              Queue #{ref.queue.queuePosition}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-500">
                        {new Date(ref.createdAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-1">
                        {isGatewayPending && (
                          <button
                            onClick={() => handleReconcile(refId)}
                            disabled={actionLoading}
                            className="px-2.5 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors cursor-pointer"
                          >
                            Reconcile
                          </button>
                        )}
                        <button
                          onClick={() => openRefundDetails(refId)}
                          className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Comprehensive 8-Section Refund Details Drawer */}
      {selectedRefund && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex justify-end">
          <div className="bg-white w-full max-w-4xl h-full shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
            {/* Drawer Header */}
            <div className="p-6 border-b border-slate-200 flex items-center justify-between bg-slate-50/50 shrink-0">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-bold text-slate-900">
                    Comprehensive Refund Details
                  </h2>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                      selectedRefund.status === "processed"
                        ? "bg-emerald-100 text-emerald-800"
                        : selectedRefund.status === "pending_review"
                        ? "bg-amber-100 text-amber-800"
                        : selectedRefund.status === "queued"
                        ? "bg-sky-100 text-sky-800"
                        : "bg-slate-200 text-slate-800"
                    }`}
                  >
                    {selectedRefund.status}
                  </span>
                </div>
                <p className="text-xs text-slate-500 font-mono">
                  Refund ID: {selectedRefund.id || selectedRefund._id}
                </p>
              </div>

              <button
                onClick={() => setSelectedRefund(null)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="size-5" />
              </button>
            </div>

            {/* Anti-Self-Approval Alert Banner (if applicant matches logged-in user) */}
            {selectedRefund.sectionG_approvalHistory?.selfApprovalProhibited && (
              <div className="p-4 bg-amber-50 border-b border-amber-200 flex items-center gap-3 text-amber-900 text-xs">
                <ShieldAlert className="size-5 text-amber-600 shrink-0" />
                <div>
                  <span className="font-bold">Anti-Self-Approval Policy Enforced: </span>
                  You initiated this order cancellation or refund application. Under Buybox financial governance rules, you cannot approve your own refund. Another authorized Superadmin or Finance Manager must approve this disbursement.
                </div>
              </div>
            )}

            {/* Drawer Body - Sections A through H */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* SECTION A: Refund Identification */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Receipt className="size-4 text-[#004D38]" />
                  <span>Section A: Refund Identification</span>
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Category</span>
                    <div className="font-bold text-slate-800 mt-0.5">
                      {selectedRefund.sectionA_identification?.category || selectedRefund.category}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Order Number</span>
                    <div className="font-bold text-[#004D38] mt-0.5 font-mono">
                      #{selectedRefund.sectionA_identification?.orderNumber || selectedRefund.order?.orderNumber || "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Created Timestamp</span>
                    <div className="font-medium text-slate-700 mt-0.5">
                      {new Date(selectedRefund.createdAt).toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Settlement Date</span>
                    <div className="font-medium text-slate-700 mt-0.5">
                      {selectedRefund.processedAt
                        ? new Date(selectedRefund.processedAt).toLocaleString("en-IN")
                        : "Awaiting Settlement"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Gateway Refund ID</span>
                    <div className="font-mono text-slate-800 mt-0.5">
                      {selectedRefund.gatewayRefundId || "Not yet assigned"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Gateway ARN</span>
                    <div className="font-mono text-emerald-700 font-bold mt-0.5">
                      {selectedRefund.gatewayArn || "Pending settlement"}
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION B: Customer Information */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <UserCheck className="size-4 text-blue-600" />
                  <span>Section B: Customer Information</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Customer Name</span>
                    <div className="font-bold text-slate-800 mt-0.5">
                      {selectedRefund.sectionB_customer?.name || "Customer"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Email Address</span>
                    <div className="font-medium text-slate-700 mt-0.5">
                      {selectedRefund.sectionB_customer?.email || "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Masked Phone</span>
                    <div className="font-mono text-slate-700 mt-0.5">
                      {selectedRefund.sectionB_customer?.maskedPhone || "—"}
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION C: Original Payment Information */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <CreditCard className="size-4 text-indigo-600" />
                  <span>Section C: Original Payment Information</span>
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Payment Method</span>
                    <div className="font-bold text-slate-800 mt-0.5 capitalize">
                      {selectedRefund.sectionC_originalPayment?.paymentMethod || "Prepaid"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Gateway</span>
                    <div className="font-bold text-slate-800 mt-0.5 capitalize">
                      {selectedRefund.sectionC_originalPayment?.gateway || "Razorpay"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Gateway Payment ID</span>
                    <div className="font-mono text-slate-800 mt-0.5">
                      {selectedRefund.sectionC_originalPayment?.transactionId || "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Total Captured</span>
                    <div className="font-bold text-slate-900 mt-0.5 text-sm">
                      {formatCurrency(selectedRefund.sectionC_originalPayment?.capturedAmount)}
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION D: Refund Destination Information */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Building2 className="size-4 text-emerald-600" />
                  <span>Section D: Refund Destination Information</span>
                </h3>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Destination Type</span>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {selectedRefund.sectionD_refundDestination?.destinationType === "ORIGINAL_PAYMENT_METHOD"
                          ? "Original Payment Instrument (Prepaid Source)"
                          : "Customer Verified Bank Transfer / UPI (COD Return)"}
                      </div>
                    </div>
                    {selectedRefund.sectionD_refundDestination?.isVerified && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        <CheckCircle className="size-3" />
                        <span>Verified Account</span>
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Beneficiary Name</span>
                      <div className="font-medium text-slate-800 mt-0.5">
                        {selectedRefund.sectionD_refundDestination?.beneficiaryName || "Customer on File"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Account / UPI VPA</span>
                      <div className="font-mono font-bold text-slate-800 mt-0.5">
                        {selectedRefund.sectionD_refundDestination?.maskedAccountOrVpa}
                      </div>
                    </div>
                    {selectedRefund.sectionD_refundDestination?.ifscMasked && (
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase">IFSC Code</span>
                        <div className="font-mono text-slate-800 mt-0.5">
                          {selectedRefund.sectionD_refundDestination.ifscMasked}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] text-slate-500 italic bg-white p-2.5 rounded-xl border border-slate-200/60">
                    * Policy Notice: Disbursements are strictly remitted to the verified banking/UPI destination or original payment instrument. Platform wallet or store credits are disabled.
                  </div>
                </div>
              </div>

              {/* SECTION E: Refund Reason & Application Source */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <FileText className="size-4 text-slate-600" />
                  <span>Section E: Refund Reason & Application Source</span>
                </h3>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3 text-xs">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Application Source</span>
                    <div className="font-bold text-slate-900 mt-0.5">
                      {selectedRefund.sectionE_reasonAndSource?.applicationSource}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Applicant / Initiator</span>
                      <div className="font-semibold text-slate-800 mt-0.5">
                        {selectedRefund.sectionE_reasonAndSource?.applicant?.name || "System"} ({selectedRefund.sectionE_reasonAndSource?.applicant?.role || "system"})
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Application Date</span>
                      <div className="font-medium text-slate-700 mt-0.5">
                        {new Date(selectedRefund.sectionE_reasonAndSource?.appliedAt || selectedRefund.createdAt).toLocaleString("en-IN")}
                      </div>
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">Reason / Stated Notes</span>
                    <div className="text-slate-800 mt-0.5 bg-white p-2.5 rounded-xl border border-slate-200/60">
                      {selectedRefund.sectionE_reasonAndSource?.primaryReason || selectedRefund.reason}
                      {selectedRefund.sectionE_reasonAndSource?.notes && (
                        <span className="block text-slate-500 mt-1">
                          Notes: {selectedRefund.sectionE_reasonAndSource.notes}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION F: Transparent Itemized Financial Calculation & Multi-Vendor Breakdown */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <DollarSign className="size-4 text-emerald-600" />
                  <span>Section F: Transparent Itemized Financial Calculation</span>
                </h3>
                <div className="border border-slate-200/80 rounded-2xl overflow-hidden bg-white text-xs">
                  <div className="p-4 bg-slate-50 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Total Captured</span>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {formatCurrency(selectedRefund.sectionF_financialCalculation?.totalCapturedAmount)}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Items Subtotal</span>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {formatCurrency(selectedRefund.sectionF_financialCalculation?.itemsSubtotalRefunded)}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Tax Refunded</span>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {formatCurrency(selectedRefund.sectionF_financialCalculation?.taxRefunded)}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Net Payable Refund</span>
                      <div className="font-bold text-emerald-700 text-sm mt-0.5">
                        {formatCurrency(selectedRefund.sectionF_financialCalculation?.netRefundPayable || selectedRefund.amount)}
                      </div>
                    </div>
                  </div>

                  {/* Multi-Vendor Allocation Table */}
                  {selectedRefund.sectionF_financialCalculation?.multiVendorBreakdown &&
                    selectedRefund.sectionF_financialCalculation.multiVendorBreakdown.length > 0 && (
                      <div className="p-4 space-y-2">
                        <div className="font-bold text-slate-900 text-[11px] uppercase tracking-wider">
                          Proportional Vendor Allocation
                        </div>
                        <div className="border border-slate-200 rounded-xl overflow-hidden">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[10px] uppercase">
                              <tr>
                                <th className="py-2 px-3">Vendor</th>
                                <th className="py-2 px-3">Item Price</th>
                                <th className="py-2 px-3">Commission Clawback</th>
                                <th className="py-2 px-3">Vendor Debit</th>
                                <th className="py-2 px-3">Settlement</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {selectedRefund.sectionF_financialCalculation.multiVendorBreakdown.map((a, i) => (
                                <tr key={i}>
                                  <td className="py-2 px-3 font-semibold text-slate-800">{a.storeName}</td>
                                  <td className="py-2 px-3">{formatCurrency(a.itemPrice)}</td>
                                  <td className="py-2 px-3 text-emerald-700">+{formatCurrency(a.commissionAmount)}</td>
                                  <td className="py-2 px-3 text-rose-700 font-bold">-{formatCurrency(a.vendorDebitAmount)}</td>
                                  <td className="py-2 px-3">
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[9px] font-semibold uppercase ${
                                        a.isSettled ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600"
                                      }`}
                                    >
                                      {a.isSettled ? "Post-Settlement" : "Pre-Settlement"}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                </div>
              </div>

              {/* SECTION G: Approval History */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <ShieldAlert className="size-4 text-purple-600" />
                  <span>Section G: Governance Approval History</span>
                </h3>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Approval Status</span>
                      <div className="font-bold text-slate-800 mt-0.5 uppercase">
                        {selectedRefund.sectionG_approvalHistory?.approvalStatus}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Approver Name</span>
                      <div className="font-bold text-slate-800 mt-0.5">
                        {selectedRefund.sectionG_approvalHistory?.approverName || "Pending Review"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Approver Role</span>
                      <div className="font-medium text-slate-700 mt-0.5 capitalize">
                        {selectedRefund.sectionG_approvalHistory?.approverRole || "—"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Approved Date</span>
                      <div className="font-medium text-slate-700 mt-0.5">
                        {selectedRefund.sectionG_approvalHistory?.approvedAt
                          ? new Date(selectedRefund.sectionG_approvalHistory.approvedAt).toLocaleString("en-IN")
                          : "Awaiting Approval"}
                      </div>
                    </div>
                  </div>

                  {selectedRefund.sectionG_approvalHistory?.notes && (
                    <div className="pt-2 border-t border-slate-200 text-slate-600">
                      <strong>Approval Notes: </strong>
                      {selectedRefund.sectionG_approvalHistory.notes}
                    </div>
                  )}

                  {selectedRefund.sectionG_approvalHistory?.rejectionReason && (
                    <div className="pt-2 border-t border-rose-200 text-rose-700 font-semibold">
                      <strong>Rejection Reason: </strong>
                      {selectedRefund.sectionG_approvalHistory.rejectionReason}
                    </div>
                  )}
                </div>
              </div>

              {/* SECTION H: Disbursement & Sequential Queue History */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Layers className="size-4 text-sky-600" />
                  <span>Section H: Disbursement & Sequential Queue History</span>
                </h3>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-4 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">FIFO Queue Position</span>
                      <div className="font-bold text-sky-700 mt-0.5 text-sm">
                        {selectedRefund.sectionH_disbursementHistory?.queuePosition
                          ? `#${selectedRefund.sectionH_disbursementHistory.queuePosition}`
                          : "Not in queue"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Disbursement Status</span>
                      <div className="font-bold text-slate-800 mt-0.5 uppercase">
                        {selectedRefund.sectionH_disbursementHistory?.disbursementStatus}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Attempt Count</span>
                      <div className="font-medium text-slate-700 mt-0.5">
                        {selectedRefund.sectionH_disbursementHistory?.attempts || 0} attempts
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Enqueued Date</span>
                      <div className="font-medium text-slate-700 mt-0.5">
                        {selectedRefund.sectionH_disbursementHistory?.enqueuedAt
                          ? new Date(selectedRefund.sectionH_disbursementHistory.enqueuedAt).toLocaleString("en-IN")
                          : "—"}
                      </div>
                    </div>
                  </div>

                  {/* Audit Trail Timeline */}
                  {selectedRefund.sectionH_disbursementHistory?.auditTrail &&
                    selectedRefund.sectionH_disbursementHistory.auditTrail.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-slate-200">
                        <div className="font-bold text-slate-900 text-[11px] uppercase tracking-wider">
                          Full State Transition Audit Trail
                        </div>
                        <div className="space-y-1.5 max-h-48 overflow-y-auto bg-white p-3 rounded-xl border border-slate-200">
                          {selectedRefund.sectionH_disbursementHistory.auditTrail.map((entry, idx) => (
                            <div
                              key={idx}
                              className="flex items-start justify-between text-[11px] py-1 border-b border-slate-100 last:border-b-0"
                            >
                              <div>
                                <span className="font-bold text-slate-800">{entry.action}</span>
                                <span className="text-slate-400 mx-1.5">•</span>
                                <span className="text-slate-600">
                                  {entry.notes || `Transitioned to ${entry.newStatus}`}
                                </span>
                                <span className="text-slate-400 ml-2 font-mono text-[10px]">
                                  ({entry.actorRole})
                                </span>
                              </div>
                              <span className="text-slate-400 shrink-0 font-mono">
                                {new Date(entry.timestamp).toLocaleString("en-IN")}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              </div>
            </div>

            {/* Drawer Actions Footer */}
            <div className="p-5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-slate-500">
                Amount: <strong className="text-slate-900">{formatCurrency(selectedRefund.amount)}</strong>
              </div>

              <div className="flex items-center gap-2">
                {/* Pending Review / Created Actions */}
                {["pending_review", "created"].includes(selectedRefund.status) && (
                  <>
                    <button
                      onClick={() => handleOpenReject(selectedRefund.id || selectedRefund._id)}
                      disabled={actionLoading}
                      className="px-4 py-2 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors cursor-pointer"
                    >
                      Reject Application
                    </button>

                    <button
                      onClick={() => handleOpenManualReview(selectedRefund.id || selectedRefund._id)}
                      disabled={actionLoading}
                      className="px-4 py-2 text-xs font-bold text-yellow-800 bg-yellow-50 hover:bg-yellow-100 border border-yellow-200 rounded-xl transition-colors cursor-pointer"
                    >
                      Flag Manual Review
                    </button>

                    <button
                      onClick={() => handleApprove(selectedRefund.id || selectedRefund._id)}
                      disabled={
                        actionLoading ||
                        selectedRefund.sectionG_approvalHistory?.selfApprovalProhibited
                      }
                      title={
                        selectedRefund.sectionG_approvalHistory?.selfApprovalProhibited
                          ? "Self-approval is strictly prohibited"
                          : "Approve & Enqueue for Disbursement"
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-[#004D38] hover:bg-[#003829] rounded-xl shadow-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Check className="size-4" />
                      <span>Approve & Enqueue</span>
                    </button>
                  </>
                )}

                {/* Gateway Pending Reconcile Action */}
                {selectedRefund.status === "gateway_pending" && (
                  <button
                    onClick={() => handleReconcile(selectedRefund.id || selectedRefund._id)}
                    disabled={actionLoading}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-xs transition-colors cursor-pointer"
                  >
                    <RefreshCw className="size-4" />
                    <span>Reconcile with Gateway</span>
                  </button>
                )}

                <button
                  onClick={() => setSelectedRefund(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pause Queue Modal */}
      {showPauseModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-md w-full p-6 shadow-xl space-y-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Pause Sequential Queue</h3>
              <p className="text-xs text-slate-500 mt-1">
                Halt automatic sequential disbursements across the platform. A mandatory reason is required for the financial audit trail.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Mandatory Pause Reason
              </label>
              <textarea
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
                placeholder="e.g., Scheduled gateway maintenance, investigating batch discrepancy..."
                rows={3}
                className="w-full text-xs p-3 rounded-xl border border-slate-200 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowPauseModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handlePauseQueue}
                disabled={actionLoading || !pauseReason.trim()}
                className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
              >
                Confirm Pause
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Refund Modal */}
      {showRejectModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-md w-full p-6 shadow-xl space-y-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Reject Refund Application</h3>
              <p className="text-xs text-slate-500 mt-1">
                Reject this refund application and release any held payment reservations. A mandatory rejection reason is required.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Mandatory Rejection Reason
              </label>
              <textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g., Duplicate request, customer agreed to replacement, fraudulent claim..."
                rows={3}
                className="w-full text-xs p-3 rounded-xl border border-slate-200 focus:outline-hidden focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowRejectModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmReject}
                disabled={actionLoading || !rejectionReason.trim()}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
              >
                Reject Refund
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Flag Manual Review Modal */}
      {showManualReviewModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-md w-full p-6 shadow-xl space-y-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Flag for Manual Review</h3>
              <p className="text-xs text-slate-500 mt-1">
                Remove from automatic queue and flag for senior financial controller intervention. Mandatory notes required.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Controller Review Notes
              </label>
              <textarea
                value={manualReviewNotes}
                onChange={(e) => setManualReviewNotes(e.target.value)}
                placeholder="e.g., Needs verification with warehouse manager on damaged goods..."
                rows={3}
                className="w-full text-xs p-3 rounded-xl border border-slate-200 focus:outline-hidden focus:ring-2 focus:ring-yellow-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowManualReviewModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmManualReview}
                disabled={actionLoading || !manualReviewNotes.trim()}
                className="px-4 py-2 text-xs font-bold text-white bg-yellow-600 hover:bg-yellow-700 rounded-xl shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
              >
                Confirm Flag
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
