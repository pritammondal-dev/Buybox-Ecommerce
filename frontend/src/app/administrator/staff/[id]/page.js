"use client";

import React, { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  User as UserIcon,
  ArrowLeft,
  Shield,
  KeyRound,
  CheckCircle,
  AlertTriangle,
  Lock,
  Sliders,
  CheckSquare,
  Clock,
  Building,
  RefreshCw,
  LogOut,
  Laptop,
  Ban,
  UserCheck,
  UserX,
  Calendar,
  Mail,
  Phone,
  Briefcase,
  Layers,
  Edit,
  PlusCircle,
  Search,
  ExternalLink,
  History,
  AlertCircle,
  ShieldAlert,
  ChevronRight,
} from "lucide-react";
import { staffService, jobRoleService } from "@/services/admin/admin.service.js";
import { toast } from "sonner";
import { useAdminAuth } from "@/hooks/useAdminAuth.js";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog.jsx";

export default function StaffDetailPage() {
  const params = useParams();
  const router = useRouter();
  const staffId = params?.id;

  const { user: currentUser } = useAdminAuth();
  const isSuperadmin =
    ["super_admin", "SUPER_ADMIN", "superadmin"].includes(currentUser?.role) ||
    currentUser?.isSuperadmin;

  const [activeTab, setActiveTab] = useState("overview");
  const [staffMember, setStaffMember] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [activityLogs, setActivityLogs] = useState([]);
  const [jobRoles, setJobRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  // Search/Filter states
  const [permissionSearch, setPermissionSearch] = useState("");
  const [taskFilterStatus, setTaskFilterStatus] = useState("ALL");

  // Modals & Action Loaders
  const [revoking, setRevoking] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [showStatusConfirm, setShowStatusConfirm] = useState(false);
  const [showDeactivateModal, setShowDeactivateModal] = useState(false);
  const [deactivateReason, setDeactivateReason] = useState("");
  const [deactivating, setDeactivating] = useState(false);
  const [showRevokeConfirm, setShowRevokeConfirm] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);

  // Edit Profile Modal
  const [showEditModal, setShowEditModal] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [editForm, setEditForm] = useState({
    firstName: "",
    lastName: "",
    phone: "",
    jobTitle: "",
    department: "",
    jobRoleId: "",
  });

  // Assign Task Modal
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [taskLoading, setTaskLoading] = useState(false);
  const [taskForm, setTaskForm] = useState({
    title: "",
    description: "",
    priority: "MEDIUM",
    status: "TODO",
    dueDate: "",
  });

  // Update Task Modal
  const [selectedTask, setSelectedTask] = useState(null);
  const [showUpdateTaskModal, setShowUpdateTaskModal] = useState(false);
  const [taskUpdateLoading, setTaskUpdateLoading] = useState(false);
  const [taskUpdateForm, setTaskUpdateForm] = useState({
    status: "TODO",
    priority: "MEDIUM",
    note: "",
  });

  const fetchStaffDetails = async () => {
    if (!staffId) return;
    setLoading(true);
    setError(null);
    try {
      const [staffData, sessionsData, rolesData] = await Promise.allSettled([
        staffService.get(staffId),
        staffService.getSessions(staffId),
        jobRoleService.list({ limit: 50 }),
      ]);

      if (staffData.status === "fulfilled") {
        const raw = staffData.value;
        const staff = raw?.staff || raw?.data?.staff || raw?.data || raw;
        if (!staff || (!staff.id && !staff._id && !staff.email)) {
          throw new Error("Invalid staff profile payload returned from server");
        }
        setStaffMember(staff);
        setTasks(staff.tasks || staff.activeTasks || []);
        setActivityLogs(staff.activityLogs || []);
        setEditForm({
          firstName: staff.firstName || "",
          lastName: staff.lastName || "",
          phone: staff.phone || "",
          jobTitle: staff.employee?.jobTitle || "",
          department: staff.employee?.department || "",
          jobRoleId: staff.employee?.jobRoleId?._id || staff.employee?.jobRoleId || "",
        });
      } else {
        throw staffData.reason;
      }

      if (sessionsData.status === "fulfilled") {
        const rawSess = sessionsData.value;
        const s =
          rawSess?.sessions ||
          (Array.isArray(rawSess) ? rawSess : (rawSess?.data?.sessions || []));
        setSessions(Array.isArray(s) ? s : []);
      } else {
        console.warn("Failed to load staff sessions:", sessionsData.reason);
        const fallbackSessions = staff?.sessions || [];
        setSessions(Array.isArray(fallbackSessions) ? fallbackSessions : []);
      }

      if (rolesData.status === "fulfilled") {
        const rawRoles = rolesData.value;
        const r = rawRoles?.jobRoles || rawRoles?.roles || (Array.isArray(rawRoles) ? rawRoles : []);
        setJobRoles(Array.isArray(r) ? r : []);
      } else {
        console.warn("Failed to load job roles:", rolesData.reason);
      }
    } catch (err) {
      setError(
        err?.response?.data?.message || err?.message || "Failed to load staff details"
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setStaffMember(null);
    setTasks([]);
    setSessions([]);
    setActivityLogs([]);
    fetchStaffDetails();
  }, [staffId]);

  // Action: Toggle Suspend / Reactivate
  const handleToggleStatus = () => {
    setShowStatusConfirm(true);
  };

  const handleConfirmToggleStatus = async () => {
    const isCurrentlyActive =
      staffMember.accountStatus === "active" ||
      (staffMember.isActive && (!staffMember.employee || staffMember.employee.status === "active"));
    const action = isCurrentlyActive ? "suspend" : "reactivate";
    setStatusLoading(true);
    setError(null);
    try {
      if (isCurrentlyActive) {
        await staffService.suspend(staffId);
        toast.success("Staff member suspended successfully. Access tokens invalidated.");
        setSuccess("Staff member suspended successfully. Active sessions invalidated.");
      } else {
        await staffService.reactivate(staffId);
        toast.success("Staff member reactivated successfully. User may now log in.");
        setSuccess("Staff member reactivated successfully.");
      }
      setTimeout(() => setSuccess(null), 4000);
      await fetchStaffDetails();
      setShowStatusConfirm(false);
    } catch (err) {
      const msg = err?.response?.data?.message || `Failed to ${action} staff member`;
      toast.error(msg);
      setError(msg);
    } finally {
      setStatusLoading(false);
    }
  };

  // Action: Permanent Deactivate
  const handleConfirmDeactivate = async (e) => {
    e.preventDefault();
    setDeactivating(true);
    setError(null);
    try {
      await staffService.deactivate(staffId, { reason: deactivateReason });
      toast.success("Staff account deactivated. All active sessions and tokens immediately revoked.");
      setSuccess("Staff account deactivated permanently. Effective permissions purged.");
      setShowDeactivateModal(false);
      setDeactivateReason("");
      setTimeout(() => setSuccess(null), 5000);
      await fetchStaffDetails();
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to deactivate staff member";
      toast.error(msg);
      setError(msg);
    } finally {
      setDeactivating(false);
    }
  };

  // Action: Revoke Sessions
  const handleConfirmRevokeSessions = async () => {
    setRevoking(true);
    setError(null);
    try {
      await staffService.revokeSessions(staffId);
      toast.success("All active sessions revoked. In-flight tokens immediately invalidated.");
      setSuccess("All active sessions revoked. The user must authenticate again.");
      setTimeout(() => setSuccess(null), 4500);
      await fetchStaffDetails();
      setShowRevokeConfirm(false);
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to revoke active sessions";
      toast.error(msg);
      setError(msg);
    } finally {
      setRevoking(false);
    }
  };

  // Action: Reset Password
  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 8) {
      toast.error("Password must be at least 8 characters");
      return;
    }
    setPasswordLoading(true);
    setError(null);
    try {
      await staffService.resetPassword(staffId, newPassword);
      toast.success("Staff password has been reset securely");
      setSuccess("Staff password has been reset securely");
      setShowPasswordModal(false);
      setNewPassword("");
      setTimeout(() => setSuccess(null), 4000);
      await fetchStaffDetails();
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to reset password";
      toast.error(msg);
      setError(msg);
    } finally {
      setPasswordLoading(false);
    }
  };

  // Action: Update Profile Details
  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setEditLoading(true);
    setError(null);
    try {
      await staffService.update(staffId, editForm);
      toast.success("Staff profile updated successfully");
      setSuccess("Staff profile updated successfully");
      setShowEditModal(false);
      setTimeout(() => setSuccess(null), 4000);
      await fetchStaffDetails();
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to update profile";
      toast.error(msg);
      setError(msg);
    } finally {
      setEditLoading(false);
    }
  };

  // Action: Assign Task
  const handleAssignTask = async (e) => {
    e.preventDefault();
    if (!taskForm.title.trim()) {
      toast.error("Task title is required");
      return;
    }
    setTaskLoading(true);
    setError(null);
    try {
      await staffService.assignTask(staffId, taskForm);
      toast.success("New task assigned successfully");
      setSuccess("Task assigned to staff member");
      setShowTaskModal(false);
      setTaskForm({
        title: "",
        description: "",
        priority: "MEDIUM",
        status: "TODO",
        dueDate: "",
      });
      setTimeout(() => setSuccess(null), 4000);
      await fetchStaffDetails();
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to assign task";
      toast.error(msg);
      setError(msg);
    } finally {
      setTaskLoading(false);
    }
  };

  // Action: Update Task Status
  const handleOpenUpdateTask = (task) => {
    setSelectedTask(task);
    setTaskUpdateForm({
      status: task.status,
      priority: task.priority,
      note: "",
    });
    setShowUpdateTaskModal(true);
  };

  const handleUpdateTaskStatus = async (e) => {
    e.preventDefault();
    if (!selectedTask) return;
    setTaskUpdateLoading(true);
    try {
      await staffService.updateTask(staffId, selectedTask._id || selectedTask.id, taskUpdateForm);
      toast.success("Task updated successfully");
      setShowUpdateTaskModal(false);
      setSelectedTask(null);
      await fetchStaffDetails();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to update task");
    } finally {
      setTaskUpdateLoading(false);
    }
  };

  // Filtered effective permissions
  const filteredPermissions = useMemo(() => {
    if (!staffMember?.permissions) return [];
    if (!permissionSearch) return staffMember.permissions;
    return staffMember.permissions.filter((p) =>
      p.toLowerCase().includes(permissionSearch.toLowerCase())
    );
  }, [staffMember?.permissions, permissionSearch]);

  // Filtered tasks
  const filteredTasks = useMemo(() => {
    if (!tasks) return [];
    if (taskFilterStatus === "ALL") return tasks;
    return tasks.filter((t) => t.status === taskFilterStatus);
  }, [tasks, taskFilterStatus]);

  if (loading) {
    return (
      <div className="p-8 max-w-6xl mx-auto space-y-6">
        <div className="h-10 bg-slate-100 rounded-xl w-1/3 animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div className="h-24 bg-slate-100 rounded-2xl animate-pulse" />
          <div className="h-24 bg-slate-100 rounded-2xl animate-pulse" />
          <div className="h-24 bg-slate-100 rounded-2xl animate-pulse" />
          <div className="h-24 bg-slate-100 rounded-2xl animate-pulse" />
        </div>
        <div className="h-96 bg-slate-100 rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error && !staffMember) {
    return (
      <div className="p-8 max-w-xl mx-auto text-center space-y-4">
        <AlertTriangle className="w-12 h-12 text-rose-500 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Staff Member Not Found</h2>
        <p className="text-sm text-slate-500">{error}</p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            onClick={() => fetchStaffDetails()}
            className="px-4 py-2 text-sm font-semibold rounded-xl text-white bg-emerald-600 hover:bg-emerald-700 transition-colors shadow-2xs"
          >
            Retry
          </button>
          <Link
            href="/administrator/staff"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Staff Directory</span>
          </Link>
        </div>
      </div>
    );
  }

  const employee = staffMember.employee;
  const jobRole = employee?.jobRole;
  const tier = jobRole?.tier;

  // Authoritative status evaluation with strict precedence:
  // 1. Deactivated (Terminal)
  // 2. Terminated (Employment terminated)
  // 3. Suspended (Access paused)
  // 4. Active (Operational)
  const status =
    staffMember.accountStatus ||
    (Boolean(staffMember.deletedAt) || employee?.status === "deactivated"
      ? "deactivated"
      : employee?.status === "terminated"
      ? "terminated"
      : staffMember.isActive === false || employee?.status === "suspended"
      ? "suspended"
      : "active");

  const isDeactivated = status === "deactivated";
  const isTerminated = status === "terminated";
  const isSuspended = status === "suspended";
  const isActive = status === "active";

  const statusLabel = isDeactivated
    ? "Deactivated"
    : isTerminated
    ? "Terminated"
    : isSuspended
    ? "Suspended"
    : "Active";

  const statusBadgeClass = isDeactivated
    ? "bg-slate-100 text-slate-700 border-slate-300"
    : isTerminated
    ? "bg-zinc-100 text-zinc-700 border-zinc-300"
    : isSuspended
    ? "bg-rose-50 text-rose-700 border-rose-200"
    : "bg-emerald-50 text-emerald-700 border-emerald-200";

  const statusDotClass = isDeactivated
    ? "bg-slate-500"
    : isTerminated
    ? "bg-zinc-500"
    : isSuspended
    ? "bg-rose-500"
    : "bg-emerald-500";

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      {/* Top Breadcrumb & Status Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/administrator/staff"
            className="p-2 text-slate-400 hover:text-slate-600 rounded-xl hover:bg-slate-100 transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-100 border border-emerald-200 flex items-center justify-center font-bold text-emerald-800 text-lg shadow-2xs">
              {staffMember.firstName?.[0]}
              {staffMember.lastName?.[0]}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-2xl font-bold text-slate-900">
                  {staffMember.firstName} {staffMember.lastName}
                </h1>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${statusBadgeClass}`}>
                  {statusLabel}
                </span>
                {tier && (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    Tier {tier}
                  </span>
                )}
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 uppercase">
                  {staffMember.role}
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                <span className="flex items-center gap-1 font-mono">
                  <Mail className="size-3 text-slate-400" />
                  {staffMember.email}
                </span>
                {staffMember.phone && (
                  <>
                    <span>•</span>
                    <span className="flex items-center gap-1">
                      <Phone className="size-3 text-slate-400" />
                      {staffMember.phone}
                    </span>
                  </>
                )}
                {employee?.employeeNumber && (
                  <>
                    <span>•</span>
                    <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-[11px] text-slate-700">
                      {employee.employeeNumber}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Global Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Edit Profile */}
          <button
            onClick={() => setShowEditModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors shadow-2xs"
          >
            <Edit className="size-3.5" />
            <span>Edit Profile</span>
          </button>

          {/* Assign Task */}
          <button
            onClick={() => setShowTaskModal(true)}
            disabled={isDeactivated || isSuspended}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-2xs disabled:opacity-50"
          >
            <PlusCircle className="size-3.5" />
            <span>Assign Task</span>
          </button>

          {/* Reset Password (Superadmin only) */}
          {isSuperadmin && (
            <button
              onClick={() => setShowPasswordModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors shadow-2xs"
            >
              <Lock className="size-3.5" />
              <span>Password</span>
            </button>
          )}

          {/* Suspend / Reactivate */}
          {isSuperadmin && !isDeactivated && (
            <button
              onClick={handleToggleStatus}
              disabled={statusLoading}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border transition-colors shadow-2xs ${
                isActive
                  ? "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100"
                  : "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
              }`}
            >
              {isActive ? (
                <>
                  <Ban className="size-3.5" />
                  <span>Suspend</span>
                </>
              ) : (
                <>
                  <UserCheck className="size-3.5" />
                  <span>Reactivate</span>
                </>
              )}
            </button>
          )}

          {/* Deactivate Account (Terminal) */}
          {isSuperadmin && !isDeactivated && staffMember.role !== "super_admin" && (
            <button
              onClick={() => setShowDeactivateModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 rounded-xl hover:bg-rose-100 transition-colors shadow-2xs"
            >
              <UserX className="size-3.5" />
              <span>Deactivate</span>
            </button>
          )}
        </div>
      </div>

      {/* Notifications */}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center gap-2.5 shadow-2xs">
          <CheckCircle className="size-4 text-emerald-600 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs sm:text-sm flex items-center justify-between gap-2.5 shadow-2xs">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="size-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={() => fetchStaffDetails()}
            className="px-3 py-1 bg-white border border-rose-300 text-rose-700 hover:bg-rose-100 rounded-lg text-xs font-semibold shrink-0 transition-colors"
          >
            Retry
          </button>
        </div>
      )}

      {/* Deactivated Warning Alert Banner */}
      {isDeactivated && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-3 shadow-2xs">
          <ShieldAlert className="size-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <h4 className="font-bold text-sm">Account Deactivated — Access Terminated</h4>
            <p className="text-xs text-rose-700 mt-0.5">
              This staff member account was formally deactivated on{" "}
              <strong>{new Date(staffMember.deletedAt).toLocaleString("en-IN")}</strong>. All
              active sessions and refresh tokens have been permanently purged. Any in-flight JWT
              tokens are rejected by backend authentication middleware with <code>401 USER_INACTIVE</code>.
            </p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex border-b border-slate-200 overflow-x-auto gap-2">
        {[
          { id: "overview", label: "Overview", icon: Layers },
          { id: "employment", label: "Personal & Employment", icon: Briefcase },
          { id: "tasks", label: `Work & Tasks (${staffMember.taskCounts?.total || tasks.length})`, icon: CheckSquare },
          { id: "permissions", label: `Effective Permissions (${staffMember.permissions?.length || 0})`, icon: KeyRound },
          { id: "sessions", label: `Sessions (${sessions.length})`, icon: Laptop },
          { id: "activity", label: `Activity & Governance`, icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActiveTab = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 transition-all whitespace-nowrap ${
                isActiveTab
                  ? "border-emerald-600 text-emerald-700 bg-emerald-50/50"
                  : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
              }`}
            >
              <Icon className={`size-4 ${isActiveTab ? "text-emerald-600" : "text-slate-400"}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB CONTENT: 1. OVERVIEW */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* Quick Stats Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 bg-white rounded-2xl border border-slate-200 shadow-xs space-y-1">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Job Role &amp; Hierarchy
              </span>
              <div className="text-base font-bold text-slate-900 flex items-center gap-2">
                <span>{jobRole?.name || "Not Assigned"}</span>
                {tier && (
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    Tier {tier}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Department: {employee?.department || "Not Assigned"}
              </p>
            </div>

            <div className="p-5 bg-white rounded-2xl border border-slate-200 shadow-xs space-y-1">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Account Status
              </span>
              <div className="text-base font-bold text-slate-900 flex items-center gap-2">
                <span className={`inline-block size-2 rounded-full ${statusDotClass}`} />
                <span>{statusLabel}</span>
              </div>
              <p className="text-xs text-slate-500">
                Token Version: <strong>{staffMember.authVersion ? `v${staffMember.authVersion}` : "Not Available"}</strong>
              </p>
            </div>

            <div className="p-5 bg-white rounded-2xl border border-slate-200 shadow-xs space-y-1">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Assigned Workload
              </span>
              <div className="text-base font-bold text-slate-900">
                {staffMember.taskCounts?.inProgress || 0} In Progress / {staffMember.taskCounts?.total || tasks.length} Total
              </div>
              <p className="text-xs text-slate-500">
                {staffMember.taskCounts?.overdue ? (
                  <span className="text-rose-600 font-semibold">
                    {staffMember.taskCounts.overdue} Overdue Task(s)
                  </span>
                ) : (
                  "Zero overdue tasks"
                )}
              </p>
            </div>

            <div className="p-5 bg-white rounded-2xl border border-slate-200 shadow-xs space-y-1">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Active Sessions
              </span>
              <div className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Laptop className="size-4 text-slate-400" />
                <span>{sessions.length} Live Session(s)</span>
              </div>
              <p className="text-xs text-slate-500">
                {staffMember.adminLastActiveAt
                  ? `Last Active: ${new Date(staffMember.adminLastActiveAt).toLocaleTimeString("en-IN")}`
                  : staffMember.lastLoginAt
                  ? `Last Login: ${new Date(staffMember.lastLoginAt).toLocaleDateString("en-IN")}`
                  : "No recorded activity"}
              </p>
            </div>
          </div>

          {/* Subordinate & Manager Hierarchy Card */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Briefcase className="size-4 text-emerald-600" />
                <span>Organizational Structure &amp; Reporting Lines</span>
              </h3>
              <span className="text-xs text-slate-500">Dynamic database-backed hierarchy</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 space-y-2">
                <span className="font-bold text-slate-600 uppercase text-[10px] tracking-wider block">
                  Reporting Manager
                </span>
                {employee?.manager ? (
                  <div>
                    <div className="font-semibold text-slate-900 text-sm">{employee.manager.name}</div>
                    <div className="text-slate-500 font-mono text-xs">{employee.manager.email}</div>
                    <span className="inline-block mt-1 px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] uppercase font-bold">
                      {employee.manager.role}
                    </span>
                  </div>
                ) : (
                  <p className="text-slate-500 italic">
                    {staffMember.role === "super_admin" || tier === 1
                      ? "Top-tier platform authority (No reporting manager required)."
                      : "No direct reporting manager assigned."}
                  </p>
                )}
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 space-y-2">
                <span className="font-bold text-slate-600 uppercase text-[10px] tracking-wider block">
                  Management Scope &amp; Authority
                </span>
                <p className="text-slate-600">
                  {staffMember.role === "super_admin" || tier === 1 ? (
                    "Platform Executive Authority: Comprehensive jurisdiction over all system roles, staff accounts, and operational domains."
                  ) : jobRole?.managementScope?.length > 0 ? (
                    `Authorized to manage ${jobRole.managementScope.length} subordinate role(s) strictly at Tier > ${tier}.`
                  ) : (
                    "Individual Contributor: Scope limited to assigned operational tasks without direct subordinate authority."
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* Recent Tasks Preview */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <CheckSquare className="size-4 text-emerald-600" />
                <span>Active Work Tasks Preview</span>
              </h3>
              <button
                onClick={() => setActiveTab("tasks")}
                className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
              >
                <span>View All Tasks</span>
                <ChevronRight className="size-3" />
              </button>
            </div>

            {tasks.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {tasks.slice(0, 5).map((t) => (
                  <div key={t._id || t.id} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold text-slate-900">{t.title}</span>
                      <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-600">
                        {t.priority}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {t.isOverdue && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                          Overdue
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700">
                        {t.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic">No tasks currently assigned to this staff member.</p>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: 2. PERSONAL & EMPLOYMENT DETAILS */}
      {activeTab === "employment" && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Employment &amp; Identity Profile</h3>
                <p className="text-xs text-slate-500">Official staff personnel record stored in database</p>
              </div>
              <button
                onClick={() => setShowEditModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
              >
                <Edit className="size-3.5" />
                <span>Edit Information</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6 text-xs">
              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Full Name
                </span>
                <span className="font-bold text-slate-900 text-sm">
                  {staffMember.firstName} {staffMember.lastName}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Email Address
                </span>
                <div className="flex items-center gap-1 font-mono text-slate-900">
                  <span>{staffMember.email}</span>
                  {staffMember.isEmailVerified && (
                    <CheckCircle className="size-3.5 text-emerald-600 inline" title="Email Verified" />
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Phone Number
                </span>
                <span className="text-slate-900 font-mono">
                  {staffMember.phone || "—"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Employee Number
                </span>
                <span className="font-mono font-bold text-slate-900 text-sm">
                  {employee?.employeeNumber || "—"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Department
                </span>
                <span className="font-semibold text-slate-900">
                  {employee?.department || "Not Assigned"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Job Title
                </span>
                <span className="font-semibold text-slate-900">
                  {employee?.jobTitle || "Not Assigned"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Joining / Hire Date
                </span>
                <span className="text-slate-900">
                  {employee?.hiredAt ? new Date(employee.hiredAt).toLocaleDateString("en-IN") : "—"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Account Created
                </span>
                <span className="text-slate-900">
                  {staffMember.createdAt ? new Date(staffMember.createdAt).toLocaleString("en-IN") : "—"}
                </span>
              </div>

              <div className="space-y-1">
                <span className="text-slate-400 font-semibold uppercase text-[10px] tracking-wider block">
                  Security Role &amp; Context
                </span>
                <span className="font-semibold uppercase text-slate-900">
                  {staffMember.role} (Audience: administrator)
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT: 3. WORK MANAGEMENT & TASKS */}
      {activeTab === "tasks" && (
        <div className="space-y-6">
          {/* Header & Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-center gap-2 flex-wrap">
              {["ALL", "TODO", "IN_PROGRESS", "REVIEW", "COMPLETED"].map((st) => (
                <button
                  key={st}
                  onClick={() => setTaskFilterStatus(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                    taskFilterStatus === st
                      ? "bg-emerald-600 text-white shadow-2xs"
                      : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {st.replace("_", " ")}
                </button>
              ))}
            </div>

            <button
              onClick={() => setShowTaskModal(true)}
              disabled={isDeactivated || isSuspended}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl text-white bg-emerald-600 hover:bg-emerald-700 transition-colors shadow-2xs disabled:opacity-50"
            >
              <PlusCircle className="size-3.5" />
              <span>Assign New Task</span>
            </button>
          </div>

          {/* Task List */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs divide-y divide-slate-100 overflow-hidden">
            {filteredTasks.length > 0 ? (
              filteredTasks.map((t) => (
                <div
                  key={t._id || t.id}
                  className="p-4 hover:bg-slate-50/50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 text-sm">{t.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          t.priority === "URGENT"
                            ? "bg-rose-50 text-rose-700 border border-rose-200"
                            : t.priority === "HIGH"
                            ? "bg-amber-50 text-amber-700 border border-amber-200"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {t.priority}
                      </span>
                      {t.isOverdue && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                          Overdue
                        </span>
                      )}
                    </div>
                    {t.description && <p className="text-slate-500 text-xs">{t.description}</p>}
                    <div className="flex items-center gap-3 text-[11px] text-slate-400">
                      <span>Assigned: {new Date(t.createdAt).toLocaleDateString("en-IN")}</span>
                      {t.dueDate && (
                        <span>• Due: {new Date(t.dueDate).toLocaleDateString("en-IN")}</span>
                      )}
                      {t.assignedBy && (
                        <span>• By: {t.assignedBy.name || t.assignedBy.email}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleOpenUpdateTask(t)}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold text-xs transition-colors"
                    >
                      Update Status ({t.status})
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-8 text-center space-y-2">
                <CheckSquare className="size-8 text-slate-300 mx-auto" />
                <p className="text-slate-500 text-xs font-semibold">No tasks found matching filter.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: 4. EFFECTIVE PERMISSIONS */}
      {activeTab === "permissions" && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <KeyRound className="size-4 text-emerald-600" />
                  <span>Authoritative Effective Permissions ({staffMember.permissions?.length || 0})</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Calculated dynamically: (Job Role Base Permissions + Direct Grants) - Explicit Restrictions
                </p>
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="size-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Filter permissions..."
                  value={permissionSearch}
                  onChange={(e) => setPermissionSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Custom Grants and Restrictions Breakdown */}
            {(staffMember.customGrants?.length > 0 || staffMember.customRestrictions?.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-4">
                {staffMember.customGrants?.length > 0 && (
                  <div className="p-4 rounded-xl bg-emerald-50/50 border border-emerald-100 space-y-2">
                    <span className="font-bold text-emerald-800 text-xs uppercase tracking-wider block">
                      Explicit Direct Grants ({staffMember.customGrants.length})
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {staffMember.customGrants.map((g) => (
                        <span key={g.id} className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono text-[10px]">
                          +{g.permission}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {staffMember.customRestrictions?.length > 0 && (
                  <div className="p-4 rounded-xl bg-rose-50/50 border border-rose-100 space-y-2">
                    <span className="font-bold text-rose-800 text-xs uppercase tracking-wider block">
                      Explicit Restrictions ({staffMember.customRestrictions.length})
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {staffMember.customRestrictions.map((r) => (
                        <span key={r.id} className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-mono text-[10px]">
                          -{r.permission}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {filteredPermissions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-2">
                {filteredPermissions.map((perm) => (
                  <span
                    key={perm}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-mono transition-colors"
                  >
                    {perm}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic py-4">
                {permissionSearch
                  ? "No permissions matching search query."
                  : "No effective permissions active. Account is deactivated or possesses zero permissions."}
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: 5. SESSIONS & SECURITY TOKENS */}
      {activeTab === "sessions" && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Laptop className="size-4 text-emerald-600" />
                  <span>Active Refresh Tokens &amp; Live Sessions ({sessions.length})</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Real-time database-backed sessions. Audience context: <strong>administrator</strong>
                </p>
              </div>

              {isSuperadmin && !isDeactivated && (
                <button
                  onClick={() => setShowRevokeConfirm(true)}
                  disabled={revoking || sessions.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors shadow-2xs disabled:opacity-50"
                >
                  <LogOut className="size-3.5" />
                  <span>{revoking ? "Revoking..." : "Revoke All Sessions"}</span>
                </button>
              )}
            </div>

            {sessions.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {sessions.map((sess, idx) => (
                  <div
                    key={sess._id || sess.id || idx}
                    className="py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 font-semibold text-slate-900">
                        <Laptop className="size-3.5 text-slate-400" />
                        <span>{sess.device || sess.userAgent || "Unknown Device"}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono">
                        IP: {sess.ipAddress || "127.0.0.1"} • Token Auth Version: {sess.authVersion ? `v${sess.authVersion}` : staffMember.authVersion ? `v${staffMember.authVersion}` : "Not Available"}
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-500 text-right">
                      <div>Issued: {new Date(sess.createdAt).toLocaleString("en-IN")}</div>
                      <div className="text-slate-400">Expires: {new Date(sess.expiresAt).toLocaleString("en-IN")}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-6 rounded-xl bg-slate-50 border border-slate-100 text-center space-y-2">
                <Laptop className="size-8 text-slate-300 mx-auto" />
                <div className="text-xs font-bold text-slate-700">No Active Sessions</div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  {isDeactivated
                    ? "This account is deactivated. All sessions and refresh tokens have been revoked."
                    : isSuspended
                    ? "This account is suspended. In-flight tokens are blocked by the authentication middleware."
                    : "No active sessions found. The staff member is currently signed out across all devices."}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: 6. ACTIVITY & GOVERNANCE AUDIT LOGS */}
      {activeTab === "activity" && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <History className="size-4 text-emerald-600" />
                <span>Governance &amp; Administrative Audit History</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Immutable chronological log of changes to this staff account
              </p>
            </div>

            {activityLogs.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {activityLogs.map((log) => (
                  <div key={log._id || log.id} className="py-3 flex items-start justify-between gap-4 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 text-[11px]">
                          {log.action}
                        </span>
                        <span className="text-slate-500">by {log.actor?.name || "System"}</span>
                      </div>
                      {log.afterState?.reason && (
                        <p className="text-slate-600 text-xs mt-1">Reason: {log.afterState.reason}</p>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString("en-IN")}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic py-4">No audit logs recorded for this staff member yet.</p>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Edit Profile */}
      {showEditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white rounded-2xl p-6 shadow-2xl space-y-4 border border-slate-200">
            <h2 className="text-base font-bold text-slate-900">Edit Staff Information</h2>
            <form onSubmit={handleUpdateProfile} className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">First Name</label>
                  <input
                    type="text"
                    required
                    value={editForm.firstName}
                    onChange={(e) => setEditForm({ ...editForm, firstName: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Last Name</label>
                  <input
                    type="text"
                    required
                    value={editForm.lastName}
                    onChange={(e) => setEditForm({ ...editForm, lastName: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Phone Number</label>
                <input
                  type="text"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  placeholder="+91 9876543210"
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Job Title</label>
                  <input
                    type="text"
                    value={editForm.jobTitle}
                    onChange={(e) => setEditForm({ ...editForm, jobTitle: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department</label>
                  <input
                    type="text"
                    value={editForm.department}
                    onChange={(e) => setEditForm({ ...editForm, department: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {isSuperadmin && jobRoles.length > 0 && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Organizational Job Role</label>
                  <select
                    value={editForm.jobRoleId}
                    onChange={(e) => setEditForm({ ...editForm, jobRoleId: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-white"
                  >
                    <option value="">Select Job Role...</option>
                    {jobRoles.map((jr) => (
                      <option key={jr._id || jr.id} value={jr._id || jr.id}>
                        Tier {jr.tier} - {jr.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editLoading}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-50 transition-colors"
                >
                  {editLoading ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Assign Task */}
      {showTaskModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white rounded-2xl p-6 shadow-2xl space-y-4 border border-slate-200">
            <h2 className="text-base font-bold text-slate-900">Assign Task to Staff</h2>
            <form onSubmit={handleAssignTask} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Task Title</label>
                <input
                  type="text"
                  required
                  value={taskForm.title}
                  onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
                  placeholder="e.g. Audit catalog apparel specifications"
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description / Instructions</label>
                <textarea
                  rows={3}
                  value={taskForm.description}
                  onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
                  placeholder="Detailed guidelines and deliverables..."
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Priority</label>
                  <select
                    value={taskForm.priority}
                    onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-white"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                    <option value="URGENT">Urgent</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Due Date</label>
                  <input
                    type="date"
                    value={taskForm.dueDate}
                    onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })}
                    className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowTaskModal(false)}
                  className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={taskLoading}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-50 transition-colors"
                >
                  {taskLoading ? "Assigning..." : "Assign Task"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Update Task Status */}
      {showUpdateTaskModal && selectedTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white rounded-2xl p-6 shadow-2xl space-y-4 border border-slate-200">
            <h2 className="text-base font-bold text-slate-900">Update Task Status</h2>
            <p className="text-xs text-slate-500 font-semibold">{selectedTask.title}</p>
            <form onSubmit={handleUpdateTaskStatus} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Status</label>
                <select
                  value={taskUpdateForm.status}
                  onChange={(e) => setTaskUpdateForm({ ...taskUpdateForm, status: e.target.value })}
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-white"
                >
                  <option value="TODO">To Do</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="BLOCKED">Blocked</option>
                  <option value="REVIEW">Review</option>
                  <option value="COMPLETED">Completed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Progress Notes</label>
                <textarea
                  rows={3}
                  value={taskUpdateForm.note}
                  onChange={(e) => setTaskUpdateForm({ ...taskUpdateForm, note: e.target.value })}
                  placeholder="Add notes regarding this status change..."
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowUpdateTaskModal(false)}
                  className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={taskUpdateLoading}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-50 transition-colors"
                >
                  {taskUpdateLoading ? "Saving..." : "Update Task"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Deactivate Confirmation (Destructive) */}
      {showDeactivateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white rounded-2xl p-6 shadow-2xl space-y-4 border border-rose-200">
            <div className="flex items-center gap-3 text-rose-600">
              <ShieldAlert className="size-6 shrink-0" />
              <h2 className="text-base font-bold text-slate-900">Deactivate Staff Account</h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Deactivating <strong>{staffMember.firstName} {staffMember.lastName}</strong> will
              immediately terminate all platform access:
            </p>
            <ul className="text-xs text-slate-600 list-disc list-inside space-y-1 bg-rose-50/50 p-3 rounded-xl border border-rose-100">
              <li>All active refresh tokens will be marked revoked.</li>
              <li>Existing JWT access tokens will fail on their next request (401).</li>
              <li>Effective permissions will immediately drop to zero.</li>
              <li>The employee status will be set to <code>deactivated</code>.</li>
            </ul>

            <form onSubmit={handleConfirmDeactivate} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Reason for Deactivation (Optional)
                </label>
                <input
                  type="text"
                  value={deactivateReason}
                  onChange={(e) => setDeactivateReason(e.target.value)}
                  placeholder="e.g. End of contract / security policy offboarding"
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-rose-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowDeactivateModal(false)}
                  className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={deactivating}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-50 transition-colors"
                >
                  {deactivating ? "Deactivating..." : "Confirm Deactivation"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Reset Password */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white rounded-2xl p-6 shadow-2xl space-y-4 border border-slate-200">
            <h2 className="text-base font-bold text-slate-900">Reset Staff Password</h2>
            <p className="text-xs text-slate-500">
              Set a new secure password for <strong>{staffMember.firstName} {staffMember.lastName}</strong>.
            </p>

            <form onSubmit={handleResetPassword} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min. 8 characters"
                  className="w-full p-2.5 border border-slate-200 rounded-xl focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowPasswordModal(false)}
                  className="px-3 py-1.5 text-slate-600 hover:bg-slate-100 rounded-xl font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={passwordLoading}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold shadow-xs disabled:opacity-50 transition-colors"
                >
                  {passwordLoading ? "Resetting..." : "Save Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Status Toggle Dialog */}
      <ConfirmDialog
        isOpen={showStatusConfirm}
        onClose={() => setShowStatusConfirm(false)}
        onConfirm={handleConfirmToggleStatus}
        title={isActive ? "Suspend Staff Member" : "Reactivate Staff Member"}
        description={`Are you sure you want to ${
          isActive ? "suspend" : "reactivate"
        } ${staffMember?.firstName || ""} ${staffMember?.lastName || ""}? All active sessions will be invalidated immediately.`}
        confirmLabel={isActive ? "Suspend" : "Reactivate"}
        variant={isActive ? "destructive" : "default"}
        isLoading={statusLoading}
      />

      {/* Confirm Revoke Sessions Dialog */}
      <ConfirmDialog
        isOpen={showRevokeConfirm}
        onClose={() => setShowRevokeConfirm(false)}
        onConfirm={handleConfirmRevokeSessions}
        title="Revoke All Active Sessions"
        description="Are you sure you want to revoke all active sessions for this staff member? Their access tokens and refresh tokens will be immediately invalidated and they will be forced to log in again."
        confirmLabel="Revoke Sessions"
        variant="destructive"
        isLoading={revoking}
      />
    </div>
  );
}
