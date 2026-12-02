"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Users,
  UserX,
  Search,
  CheckCircle,
  AlertTriangle,
  RefreshCw,
  Eye,
  RotateCcw,
  Trash2,
  Calendar,
  Shield,
  Clock,
  User,
  ArrowRight,
} from "lucide-react";
import { adminCustomerService } from "@/services/admin/customer.service.js";
import { ReasonConfirmModal } from "@/components/admin/ReasonConfirmModal.jsx";
import { useAdminAuthStore } from "@/stores/admin-auth.store.js";
import { toast } from "sonner";

export default function AdminDeactivatedCustomersPage() {
  const currentUser = useAdminAuthStore((state) => state.user);
  const isSuperAdmin =
    ["super_admin", "SUPER_ADMIN", "superadmin"].includes(currentUser?.role) ||
    currentUser?.roles?.includes("super_admin");

  const hasPermission = useAdminAuthStore((state) => state.hasPermission);
  const canSuspend = hasPermission("customers.suspend");

  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [modalError, setModalError] = useState(null);
  const [search, setSearch] = useState("");
  const [pagination, setPagination] = useState({ page: 1, total: 0, totalPages: 1 });
  const [activeCount, setActiveCount] = useState(null);
  const [deactivatedCount, setDeactivatedCount] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  // Modals state
  const [reactivateTarget, setReactivateTarget] = useState(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);

  const fetchDeactivatedCustomers = async (page = 1) => {
    setLoading(true);
    setError(null);
    try {
      const params = { page, limit: 20, status: "deactivated" };
      if (search.trim()) params.search = search.trim();

      const result = await adminCustomerService.list(params);
      setCustomers(result?.customers || []);
      setPagination({
        page: result?.page || 1,
        total: result?.total || 0,
        totalPages: result?.totalPages || 1,
      });
      if (result?.activeCount !== undefined) {
        setActiveCount(result.activeCount);
      }
      if (result?.deactivatedCount !== undefined) {
        setDeactivatedCount(result.deactivatedCount);
      }
    } catch (err) {
      setError(
        err?.response?.data?.message ||
          err?.message ||
          "Failed to load deactivated customers"
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDeactivatedCustomers(1);
  }, []);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    fetchDeactivatedCustomers(1);
  };

  // Reactivate Confirmation
  const handleConfirmReactivate = async ({ reason }) => {
    if (!reactivateTarget) return;

    setActionLoading(true);
    setModalError(null);
    try {
      await adminCustomerService.reactivate(reactivateTarget.id, reason);
      const msg = `Customer ${reactivateTarget.firstName} ${reactivateTarget.lastName} has been reactivated successfully.`;
      toast.success(msg);
      setActionSuccess(msg);
      setTimeout(() => setActionSuccess(null), 4000);
      setReactivateTarget(null);
      fetchDeactivatedCustomers(pagination.page);
    } catch (err) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to reactivate customer";
      setModalError(msg);
      toast.error(msg);
    } finally {
      setActionLoading(false);
    }
  };

  // Permanent Delete Confirmation (Super Admin Only)
  const handleConfirmPermanentDelete = async ({ reason }) => {
    if (!permanentDeleteTarget) return;

    setActionLoading(true);
    setModalError(null);
    try {
      await adminCustomerService.permanentDelete(
        permanentDeleteTarget.id,
        reason
      );
      const msg = `Customer account ${permanentDeleteTarget.firstName} ${permanentDeleteTarget.lastName} permanently deleted. Personal records purged and financial records anonymized.`;
      toast.success(msg);
      setActionSuccess(msg);
      setTimeout(() => setActionSuccess(null), 4000);

      // Optimistically remove customer from list immediately
      setCustomers((prev) =>
        prev.filter((c) => c.id !== permanentDeleteTarget.id)
      );
      setPagination((prev) => ({
        ...prev,
        total: Math.max(0, prev.total - 1),
      }));
      setDeactivatedCount((prev) => (prev !== null ? Math.max(0, prev - 1) : null));
      setPermanentDeleteTarget(null);

      // Refetch page
      fetchDeactivatedCustomers(pagination.page);
    } catch (err) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to permanently delete customer account";
      setModalError(msg);
      toast.error(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const formatCurrency = (val) => {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 0,
    }).format(val || 0);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-xs">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
            <UserX className="size-6 text-rose-600" />
            <span>Deactivated Customers</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Review soft-deactivated customer accounts for administrative reactivation or permanent deletion
          </p>
        </div>

        <div className="text-xs text-rose-700 font-semibold bg-rose-50 px-3.5 py-2 rounded-xl border border-rose-200">
          Deactivated Accounts:{" "}
          <span className="text-rose-950 font-bold">
            {deactivatedCount !== null ? deactivatedCount : pagination.total}
          </span>
        </div>
      </div>

      {/* View Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200">
        <Link
          href="/administrator/customers"
          className="pb-3 px-4 text-xs font-bold transition-colors border-b-2 flex items-center gap-2 border-transparent text-slate-500 hover:text-slate-800"
        >
          <Users className="size-4" />
          <span>Active Customers</span>
          {activeCount !== null && (
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-slate-100 text-slate-700 font-semibold">
              {activeCount}
            </span>
          )}
        </Link>
        <Link
          href="/administrator/customers/deactivated"
          className="pb-3 px-4 text-xs font-bold transition-colors border-b-2 flex items-center gap-2 border-rose-600 text-rose-700"
        >
          <UserX className="size-4" />
          <span>Deactivated Customers</span>
          <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-100 text-rose-700 font-bold">
            {deactivatedCount !== null ? deactivatedCount : pagination.total}
          </span>
        </Link>
      </div>

      {actionSuccess && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center gap-2.5 shadow-xs">
          <CheckCircle className="size-4 text-emerald-600" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center gap-2.5 shadow-xs">
          <AlertTriangle className="size-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search & Actions Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="relative flex-1 max-w-md">
          <Search className="size-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search deactivated customers by name, email, or phone..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-rose-500"
          />
        </form>

        <button
          onClick={() => fetchDeactivatedCustomers(pagination.page)}
          className="p-2 text-slate-500 hover:text-slate-800 bg-slate-100 rounded-xl transition-colors self-end md:self-auto"
          title="Refresh"
        >
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Customer Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50/80 text-slate-500 uppercase tracking-wider font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3.5">Customer</th>
                <th className="px-6 py-3.5">Contact</th>
                <th className="px-6 py-3.5">Deactivated On</th>
                <th className="px-6 py-3.5">Deactivated By</th>
                <th className="px-6 py-3.5">Reason</th>
                <th className="px-6 py-3.5">Status</th>
                <th className="px-6 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan="7" className="text-center py-12 text-slate-400">
                    <div className="flex items-center justify-center gap-2">
                      <RefreshCw className="size-4 animate-spin text-rose-600" />
                      <span>Loading deactivated customers...</span>
                    </div>
                  </td>
                </tr>
              ) : customers.length > 0 ? (
                customers.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="size-9 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-700 font-bold text-xs shrink-0">
                          {c.firstName?.[0]}
                          {c.lastName?.[0]}
                        </div>
                        <div>
                          <div className="font-semibold text-slate-900">
                            {c.firstName} {c.lastName}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            ID: #{String(c.id).slice(-8).toUpperCase()}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      <div className="text-slate-700 font-medium">{c.email}</div>
                      <div className="text-slate-400 text-[11px]">{c.phone || "No phone"}</div>
                    </td>

                    <td className="px-6 py-4 text-slate-600">
                      <div className="flex items-center gap-1.5 font-medium">
                        <Calendar className="size-3.5 text-slate-400" />
                        <span>
                          {c.deactivatedAt || c.deletedAt
                            ? new Date(c.deactivatedAt || c.deletedAt).toLocaleDateString("en-IN", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              })
                            : "—"}
                        </span>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      {c.deactivatedBy ? (
                        <div>
                          <div className="font-semibold text-slate-800 flex items-center gap-1">
                            <Shield className="size-3 text-slate-400" />
                            <span>{c.deactivatedBy.name || "Administrator"}</span>
                          </div>
                          {c.deactivatedBy.email && (
                            <div className="text-[11px] text-slate-400 truncate max-w-[140px]">
                              {c.deactivatedBy.email}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Administrator</span>
                      )}
                    </td>

                    <td className="px-6 py-4 max-w-xs">
                      <p className="text-slate-600 truncate text-[11px]" title={c.deactivationReason || "Administrative deactivation"}>
                        {c.deactivationReason || "Administrative deactivation"}
                      </p>
                    </td>

                    <td className="px-6 py-4">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-semibold text-[11px] bg-slate-100 text-slate-700 border border-slate-200">
                        <span className="size-1.5 rounded-full bg-slate-500" />
                        Deactivated
                      </span>
                    </td>

                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Link
                          href={`/administrator/customers/${c.id}`}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors inline-flex items-center gap-1"
                          title="Inspect profile"
                        >
                          <Eye className="size-3" />
                          <span>Inspect</span>
                        </Link>

                        {canSuspend && (
                          <button
                            onClick={() => {
                              setModalError(null);
                              setReactivateTarget(c);
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors inline-flex items-center gap-1"
                            title="Reactivate customer account"
                          >
                            <RotateCcw className="size-3" />
                            <span>Reactivate</span>
                          </button>
                        )}

                        {isSuperAdmin && (
                          <button
                            onClick={() => {
                              setModalError(null);
                              setPermanentDeleteTarget(c);
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 border border-rose-700 transition-colors inline-flex items-center gap-1 shadow-xs"
                            title="Permanently and irreversibly delete account"
                          >
                            <Trash2 className="size-3" />
                            <span>Permanent Delete</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="7" className="text-center py-14 px-4">
                    <div className="max-w-md mx-auto space-y-3">
                      <div className="size-12 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 mx-auto">
                        <Shield className="size-6 text-slate-400" />
                      </div>
                      <div className="text-sm font-bold text-slate-900">
                        No Deactivated Customers Found
                      </div>
                      <p className="text-xs text-slate-500 leading-relaxed">
                        {search
                          ? `No deactivated customer accounts match "${search}".`
                          : "There are currently no customer accounts in deactivated status. When customer accounts are deactivated, they will appear here for review, reactivation, or permanent deletion."}
                      </p>
                      <div className="pt-2">
                        <Link
                          href="/administrator/customers"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#004D38] bg-emerald-50 hover:bg-emerald-100 rounded-xl border border-emerald-200 transition-colors"
                        >
                          <span>View Active Customers</span>
                          <ArrowRight className="size-3.5" />
                        </Link>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="p-4 border-t border-slate-200/80 flex items-center justify-between text-xs bg-slate-50/50">
            <span className="text-slate-500">
              Showing page <span className="font-semibold text-slate-800">{pagination.page}</span> of{" "}
              <span className="font-semibold text-slate-800">{pagination.totalPages}</span> ({pagination.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={pagination.page <= 1}
                onClick={() => fetchDeactivatedCustomers(pagination.page - 1)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 font-medium text-slate-700"
              >
                Previous
              </button>
              <button
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => fetchDeactivatedCustomers(pagination.page + 1)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 font-medium text-slate-700"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Reactivate Account Confirmation Modal */}
      <ReasonConfirmModal
        isOpen={Boolean(reactivateTarget)}
        onClose={() => {
          setReactivateTarget(null);
          setModalError(null);
        }}
        onConfirm={handleConfirmReactivate}
        isLoading={actionLoading}
        errorMessage={modalError}
        targetIdentity={`${reactivateTarget?.firstName || ""} ${reactivateTarget?.lastName || ""} (${reactivateTarget?.email || ""})`.trim()}
        actionType="reactivate"
        title="Reactivate Customer Account"
        description="Reactivating this customer account clears the deactivation timestamp, restores active account status, increments authentication version, and allows the customer to sign in and place new marketplace orders."
        confirmLabel="Confirm Account Reactivation"
      />

      {/* Super Admin Permanent Deletion Modal */}
      <ReasonConfirmModal
        isOpen={Boolean(permanentDeleteTarget)}
        onClose={() => {
          setPermanentDeleteTarget(null);
          setModalError(null);
        }}
        onConfirm={handleConfirmPermanentDelete}
        isLoading={actionLoading}
        errorMessage={modalError}
        targetIdentity={`${permanentDeleteTarget?.firstName || ""} ${permanentDeleteTarget?.lastName || ""} (${permanentDeleteTarget?.email || ""})`.trim()}
        actionType="deactivate"
        isDestructive={true}
        requireAcknowledgment={true}
        acknowledgmentText="I acknowledge that this action is IRREVERSIBLE. All personal identifiers, addresses, wishlists, and active tokens will be permanently purged, and historical order records will be permanently anonymized for statutory tax and financial compliance."
        title="Permanently Delete Deactivated Customer Account"
        description="WARNING: This is a permanent, irreversible Super Admin operation. The customer account and all personal data across all systems will be physically erased. Pursuant to legal retention mandates, completed financial transactions and orders will be preserved in an anonymized state."
        confirmLabel="Irreversibly Delete Customer Account"
      />
    </div>
  );
}

