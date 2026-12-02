const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const Employee = require("../models/Employee");
const Role = require("../models/Role");
const JobRole = require("../models/JobRole");
const EmployeeRole = require("../models/EmployeeRole");
const Task = require("../models/Task");
const RefreshToken = require("../models/RefreshToken");
const AuditLog = require("../models/AuditLog");
const EmployeePermissionGrant = require("../models/EmployeePermissionGrant");
const EmployeePermissionRestriction = require("../models/EmployeePermissionRestriction");
const AppError = require("../errors/AppError");
const { hashPassword } = require("../utils/password");
const { ROLES } = require("../constants/auth.constants");
const {
  recordAuditLog,
  sanitizeAuditState,
} = require("./governance.service");
const {
  incrementAuthVersion,
  incrementPermissionVersion,
  getEffectivePermissions,
} = require("./authorization.service");
const {
  canAssignRole,
  canManageEmployee,
} = require("./job-role-authority.service");

/**
 * Safely determines if a value is a valid, populated deletion timestamp.
 */
const isValidDeletedAt = (val) => {
  if (!val) return false;
  if (val instanceof Date) return !isNaN(val.getTime());
  if (typeof val === "string" || typeof val === "number") {
    const d = new Date(val);
    return !isNaN(d.getTime());
  }
  return false;
};

/**
 * Authoritatively calculates the account status of a staff member
 * based on User and Employee lifecycle fields in strict precedence order:
 * Deactivated > Terminated > Suspended > Active
 *
 * @param {Object} user - User document or lean object
 * @param {Object} employee - Employee document or lean object
 * @returns {String} "deactivated" | "terminated" | "suspended" | "active"
 */
const resolveAccountStatus = (user, employee) => {
  if (!user) return "deactivated";

  const isSuperadmin =
    user.role === ROLES.SUPER_ADMIN ||
    user.role === "super_admin" ||
    (Array.isArray(user.roles) && user.roles.includes("super_admin"));

  const hasValidDeletedAt = isValidDeletedAt(user.deletedAt);
  const isEmployeeDeactivated = employee?.status === "deactivated";

  // Superadmin Protection Guardrail:
  // An active superadmin (isActive !== false and employee not deactivated) cannot be rendered
  // as deactivated merely because deletedAt or another unrelated field is present.
  if (isSuperadmin && user.isActive !== false && employee?.status !== "deactivated") {
    return "active";
  }

  // 1. Deactivated (Terminal Precedence)
  if (hasValidDeletedAt || isEmployeeDeactivated) {
    return "deactivated";
  }

  // 2. Terminated
  if (employee?.status === "terminated") {
    return "terminated";
  }

  // 3. Suspended
  if (user.isActive === false || employee?.status === "suspended") {
    return "suspended";
  }

  // 4. Active (Default)
  return "active";
};

/**
 * Resolves a User and Employee document from either a User ID or Employee ID.
 */
const resolveStaffUser = async (userIdOrEmployeeId) => {
  if (!userIdOrEmployeeId || !mongoose.isValidObjectId(userIdOrEmployeeId)) {
    throw new AppError("Invalid staff ID", 400, "INVALID_USER_ID");
  }

  let user = await User.findById(userIdOrEmployeeId);
  let employee = null;

  if (user) {
    employee = await Employee.findOne({ userId: user._id });
  } else {
    employee = await Employee.findById(userIdOrEmployeeId);
    if (employee) {
      user = await User.findById(employee.userId);
    }
  }

  if (
    !user ||
    ![
      ROLES.SUPER_ADMIN,
      ROLES.ADMIN,
      ROLES.EDITOR,
      "manager",
      "support",
      "staff",
    ].includes(user.role)
  ) {
    throw new AppError("Staff member not found", 404, "STAFF_NOT_FOUND");
  }

  return { user, employee };
};

/**
 * List staff members with role, employee profile, and metadata.
 */
const listStaff = async (query = {}) => {
  const { page = 1, limit = 20, role, status, search } = query;

  // Build match query for User
  const userFilter = {
    role: { $in: [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.EDITOR] },
  };

  if (role) {
    userFilter.role = role;
  }

  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "i");
    userFilter.$or = [
      { firstName: regex },
      { lastName: regex },
      { email: regex },
    ];
  }

  const users = await User.find(userFilter)
    .select("-password")
    .sort({ createdAt: -1 })
    .lean();

  const userIds = users.map((u) => u._id);

  // Find corresponding Employee profiles for all retrieved users
  const employees = await Employee.find({ userId: { $in: userIds } })
    .populate("jobRoleId", "name slug tier isActive isSystemRole")
    .populate("managerId", "firstName lastName email role")
    .lean();
  const employeeMap = new Map();
  for (const emp of employees) {
    employeeMap.set(emp.userId.toString(), emp);
  }

  // Filter users that match the authoritative account status (if status was specified)
  const matchedUsers = users.filter((u) => {
    if (!status) return true;
    const emp = employeeMap.get(u._id.toString()) || null;
    const computedStatus = resolveAccountStatus(u, emp);
    return computedStatus === status;
  });

  const total = matchedUsers.length;
  const skip = (Number(page) - 1) * Number(limit);
  const paginatedUsers = matchedUsers.slice(skip, skip + Number(limit));

  // Enrich with active task count and effective permissions count
  const staffList = await Promise.all(
    paginatedUsers.map(async (u) => {
      const emp = employeeMap.get(u._id.toString()) || null;
      const targetUserIds = [u._id, emp?._id].filter(Boolean);
      const [taskCount, permissions] = await Promise.all([
        Task.countDocuments({
          assignedTo: { $in: targetUserIds },
          status: { $nin: ["COMPLETED", "CANCELLED"] },
        }),
        getEffectivePermissions(u._id),
      ]);

      const accountStatus = resolveAccountStatus(u, emp);

      return {
        id: u._id,
        _id: u._id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        phone: u.phone || null,
        role: u.role,
        isActive: u.isActive,
        accountStatus,
        isDeactivated: accountStatus === "deactivated",
        isSuspended: accountStatus === "suspended",
        isTerminated: accountStatus === "terminated",
        lastLoginAt: u.lastLoginAt,
        adminLastActiveAt: u.adminLastActiveAt || null,
        createdAt: u.createdAt,
        employee: emp
          ? {
              id: emp._id,
              _id: emp._id,
              employeeNumber: emp.employeeNumber,
              jobTitle: emp.jobTitle,
              department: emp.department,
              status: emp.status,
              manager: emp.managerId
                ? {
                    id: emp.managerId._id,
                    name: `${emp.managerId.firstName || ""} ${emp.managerId.lastName || ""}`.trim(),
                    email: emp.managerId.email,
                  }
                : null,
              hiredAt: emp.hiredAt || emp.createdAt,
              jobRoleId: emp.jobRoleId?._id || emp.jobRoleId || null,
              jobRole:
                emp.jobRoleId && typeof emp.jobRoleId === "object"
                  ? {
                      id: emp.jobRoleId._id,
                      name: emp.jobRoleId.name,
                      slug: emp.jobRoleId.slug,
                      tier: emp.jobRoleId.tier,
                    }
                  : null,
            }
          : null,
        activeTasksCount: taskCount,
        permissionsCount: permissions.length,
        permissions,
      };
    })
  );

  return {
    staff: staffList,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages: Math.ceil(total / Number(limit)),
  };
};

/**
 * Get comprehensive staff profile workspace details by ID (User ID or Employee ID).
 */
const getStaffById = async (userId) => {
  const { user, employee: resolvedEmployee } = await resolveStaffUser(userId);
  const targetUserIds = [user._id, resolvedEmployee?._id].filter(Boolean);

  const [
    employee,
    effectivePermissions,
    rawTasks,
    taskStats,
    activeRefreshTokens,
    auditLogs,
  ] = await Promise.all([
    Employee.findOne({ userId: user._id })
      .populate(
        "jobRoleId",
        "name slug tier permissions managementScope isActive isSystemRole"
      )
      .populate("managerId", "firstName lastName email role")
      .populate("invitedBy", "firstName lastName email role")
      .lean(),
    getEffectivePermissions(user._id),
    Task.find({ assignedTo: { $in: targetUserIds } })
      .populate("assignedBy", "firstName lastName email")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    Task.aggregate([
      { $match: { assignedTo: { $in: targetUserIds } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    RefreshToken.find({
      userId: user._id,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    AuditLog.find({
      $or: [
        { targetId: { $in: targetUserIds } },
        { "afterState.userId": user._id },
        ...(resolvedEmployee ? [{ "afterState.employeeId": resolvedEmployee._id }] : []),
      ],
    })
      .populate("actorId", "firstName lastName email role")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  // Grants and restrictions
  let customGrants = [];
  let customRestrictions = [];
  const empDoc = employee || resolvedEmployee;
  if (empDoc) {
    [customGrants, customRestrictions] = await Promise.all([
      EmployeePermissionGrant.find({
        employeeId: empDoc._id,
        isActive: true,
      })
        .populate("grantedBy", "firstName lastName email")
        .populate("permissionId", "name slug module description")
        .lean(),
      EmployeePermissionRestriction.find({
        employeeId: empDoc._id,
        isActive: true,
      })
        .populate("restrictedBy", "firstName lastName email")
        .populate("permissionId", "name slug module description")
        .lean(),
    ]);
  }

  // Calculate task statistics and overdue flags
  const taskCounts = {
    total: rawTasks.length,
    todo: 0,
    inProgress: 0,
    blocked: 0,
    review: 0,
    completed: 0,
    cancelled: 0,
    overdue: 0,
  };

  for (const item of taskStats) {
    if (item._id === "TODO") taskCounts.todo = item.count;
    else if (item._id === "IN_PROGRESS") taskCounts.inProgress = item.count;
    else if (item._id === "BLOCKED") taskCounts.blocked = item.count;
    else if (item._id === "REVIEW") taskCounts.review = item.count;
    else if (item._id === "COMPLETED") taskCounts.completed = item.count;
    else if (item._id === "CANCELLED") taskCounts.cancelled = item.count;
  }

  const now = new Date();
  const tasks = rawTasks.map((t) => {
    const isOverdue = Boolean(
      t.dueDate &&
        new Date(t.dueDate) < now &&
        !["COMPLETED", "CANCELLED"].includes(t.status)
    );
    if (isOverdue) taskCounts.overdue += 1;
    return {
      id: t._id,
      _id: t._id,
      title: t.title,
      description: t.description,
      status: t.status,
      priority: t.priority,
      dueDate: t.dueDate,
      isOverdue,
      assignedBy: t.assignedBy
        ? {
            id: t.assignedBy._id,
            name: `${t.assignedBy.firstName || ""} ${t.assignedBy.lastName || ""}`.trim(),
            email: t.assignedBy.email,
          }
        : null,
      createdAt: t.createdAt,
    };
  });
  taskCounts.total = tasks.length;

  // Active sessions
  const sessions = activeRefreshTokens.map((t) => ({
    id: t._id,
    _id: t._id,
    userAgent: t.userAgent || "Desktop Browser",
    device: t.userAgent || "Desktop Browser",
    ipAddress: t.createdByIp || "127.0.0.1",
    createdAt: t.createdAt,
    expiresAt: t.expiresAt,
    lastActiveAt: t.updatedAt || t.createdAt,
    authVersion: user.authVersion || 1,
    isRevoked: false,
  }));

  // Clean timeline of audit logs
  const activityLogs = auditLogs.map((log) => ({
    id: log._id,
    _id: log._id,
    action: log.action,
    entityType: log.entityType,
    actor: log.actorId
      ? {
          id: log.actorId._id,
          name: `${log.actorId.firstName || ""} ${log.actorId.lastName || ""}`.trim(),
          role: log.actorId.role,
        }
      : { name: "System Automation", role: "system" },
    afterState: log.afterState || null,
    createdAt: log.createdAt,
    ipAddress: log.ipAddress || null,
  }));

  const accountStatus = resolveAccountStatus(user, employee || resolvedEmployee);

  return {
    id: user._id,
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    name: `${user.firstName} ${user.lastName}`.trim(),
    email: user.email,
    phone: user.phone || null,
    role: user.role,
    roles: user.roles || [user.role],
    isActive: user.isActive,
    deletedAt: user.deletedAt || null,
    accountStatus,
    isDeactivated: accountStatus === "deactivated",
    isSuspended: accountStatus === "suspended",
    isTerminated: accountStatus === "terminated",
    isEmailVerified: user.isEmailVerified,
    lastLoginAt: user.lastLoginAt,
    adminLastActiveAt: user.adminLastActiveAt || null,
    authVersion: user.authVersion || 1,
    permissionVersion: user.permissionVersion || 1,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    employee: employee
      ? {
          id: employee._id,
          _id: employee._id,
          employeeNumber: employee.employeeNumber,
          jobTitle: employee.jobTitle,
          department: employee.department,
          status: employee.status,
          hiredAt: employee.hiredAt || employee.createdAt,
          activatedAt: employee.activatedAt,
          manager: employee.managerId
            ? {
                id: employee.managerId._id,
                _id: employee.managerId._id,
                name: `${employee.managerId.firstName || ""} ${employee.managerId.lastName || ""}`.trim(),
                email: employee.managerId.email,
                role: employee.managerId.role,
              }
            : null,
          invitedBy: employee.invitedBy
            ? {
                id: employee.invitedBy._id,
                name: `${employee.invitedBy.firstName || ""} ${employee.invitedBy.lastName || ""}`.trim(),
                email: employee.invitedBy.email,
              }
            : null,
          jobRoleId: employee.jobRoleId?._id || employee.jobRoleId || null,
          jobRole:
            employee.jobRoleId && typeof employee.jobRoleId === "object"
              ? {
                  id: employee.jobRoleId._id,
                  _id: employee.jobRoleId._id,
                  name: employee.jobRoleId.name,
                  slug: employee.jobRoleId.slug,
                  tier: employee.jobRoleId.tier,
                  permissions: employee.jobRoleId.permissions,
                  managementScope: employee.jobRoleId.managementScope,
                  isSystemRole: employee.jobRoleId.isSystemRole,
                  isActive: employee.jobRoleId.isActive,
                }
              : null,
        }
      : null,
    permissions: effectivePermissions,
    effectivePermissions,
    jobRolePermissions: employee?.jobRoleId?.permissions || [],
    customGrants: customGrants.map((g) => ({
      id: g._id,
      _id: g._id,
      permission: g.permissionId?.slug || g.permission || "unknown",
      permissionName: g.permissionId?.name || g.permissionId?.slug || "Unknown",
      module: g.permissionId?.module || "general",
      reason: g.reason || null,
      grantedAt: g.createdAt,
      grantedBy: g.grantedBy
        ? `${g.grantedBy.firstName || ""} ${g.grantedBy.lastName || ""}`.trim()
        : "Superadmin",
    })),
    customRestrictions: customRestrictions.map((r) => ({
      id: r._id,
      _id: r._id,
      permission: r.permissionId?.slug || r.permission || "unknown",
      permissionName: r.permissionId?.name || r.permissionId?.slug || "Unknown",
      module: r.permissionId?.module || "general",
      reason: r.reason || null,
      restrictedAt: r.createdAt,
      restrictedBy: r.restrictedBy
        ? `${r.restrictedBy.firstName || ""} ${r.restrictedBy.lastName || ""}`.trim()
        : "Superadmin",
    })),
    taskCounts,
    tasks,
    activeTasks: tasks.filter((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED"),
    sessions,
    activityLogs,
  };
};

/**
 * Create a new staff account (Admin or Editor).
 * Strictly requires Superadmin authorization.
 */
const createStaff = async (payload, actor, req = null) => {
  const {
    email,
    password,
    firstName,
    lastName,
    phone,
    role,
    jobTitle,
    department,
    jobRoleId,
    managerId,
  } = payload;

  // Cannot create super_admin via staff provisioning API
  if (role === ROLES.SUPER_ADMIN || role === "super_admin") {
    throw new AppError(
      "Superadmin accounts cannot be created via standard staff provisioning",
      400,
      "CANNOT_CREATE_SUPERADMIN"
    );
  }

  // Resolve target JobRole
  let targetJobRole = null;
  if (jobRoleId) {
    targetJobRole = await JobRole.findById(jobRoleId);
  } else if (role) {
    targetJobRole = await JobRole.findOne({ slug: role.toLowerCase() });
  }

  // Two-Layer Authorization check: Superadmin or higher-tier manager with assign_role
  const isSuperadminActor =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");
  if (!isSuperadminActor) {
    if (!targetJobRole) {
      throw new AppError(
        "Only Superadmin can create privileged staff accounts",
        403,
        "FORBIDDEN"
      );
    }
    const authEval = await canAssignRole(actor, targetJobRole._id);
    if (!authEval.allowed) {
      throw new AppError(
        `Staff creation unauthorized: ${authEval.reason}`,
        403,
        "FORBIDDEN"
      );
    }
  }

  // Role injection check: Cannot create invalid roles
  if (
    role &&
    ![
      ROLES.ADMIN,
      ROLES.EDITOR,
      ROLES.MANAGER,
      ROLES.SUPPORT,
      "admin",
      "editor",
      "manager",
      "support",
      "staff",
    ].includes(role)
  ) {
    throw new AppError(
      "Staff account role must be either admin or editor",
      400,
      "INVALID_STAFF_ROLE"
    );
  }

  const normalizedEmail = email.toLowerCase().trim();
  const existingUser = await User.findOne({ email: normalizedEmail }).lean();
  if (existingUser) {
    throw new AppError("Email is already registered", 409, "EMAIL_EXISTS");
  }

  const hashedPassword = await hashPassword(password);

  const assignedRole =
    role ||
    (targetJobRole
      ? targetJobRole.slug.includes("editor")
        ? "editor"
        : "admin"
      : "staff");

  const newUser = await User.create({
    email: normalizedEmail,
    password: hashedPassword,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    phone: phone ? phone.trim() : undefined,
    role: assignedRole,
    roles: [assignedRole],
    isActive: true,
    isEmailVerified: true,
  });

  const empSuffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const employeeNumber = `EMP-${(role || "STAFF").toUpperCase()}-${empSuffix}`;

  const actorId = actor?._id || actor?.id;

  const employee = await Employee.create({
    userId: newUser._id,
    employeeNumber,
    jobTitle:
      jobTitle ||
      (role === ROLES.ADMIN ? "Marketplace Administrator" : "Catalog Editor"),
    department:
      department ||
      (role === ROLES.ADMIN ? "Operations" : "Catalog & Content"),
    status: "active",
    invitedBy: actorId,
    managerId: managerId && mongoose.isValidObjectId(managerId) ? managerId : null,
    activatedAt: new Date(),
    hiredAt: new Date(),
    jobRoleId: targetJobRole ? targetJobRole._id : null,
  });

  // Assign system role for backward compatibility
  const roleDoc = await Role.findOne({ slug: role });
  if (roleDoc) {
    await EmployeeRole.create({
      employeeId: employee._id,
      roleId: roleDoc._id,
      assignedBy: actorId,
      isActive: true,
    });
  }

  await recordAuditLog({
    actorId,
    targetId: newUser._id,
    action: "staff.created",
    entityType: "staff",
    afterState: sanitizeAuditState({
      userId: newUser._id,
      email: newUser.email,
      role: newUser.role,
      employeeNumber,
      jobTitle: employee.jobTitle,
    }),
    req,
  });

  return {
    id: newUser._id,
    _id: newUser._id,
    email: newUser.email,
    firstName: newUser.firstName,
    lastName: newUser.lastName,
    phone: newUser.phone || null,
    role: newUser.role,
    isActive: newUser.isActive,
    employee: {
      id: employee._id,
      _id: employee._id,
      employeeNumber: employee.employeeNumber,
      jobTitle: employee.jobTitle,
      department: employee.department,
      status: employee.status,
      jobRoleId: employee.jobRoleId || null,
      jobRole: targetJobRole
        ? {
            id: targetJobRole._id,
            name: targetJobRole.name,
            slug: targetJobRole.slug,
            tier: targetJobRole.tier,
          }
        : null,
    },
  };
};

/**
 * Update staff details with hierarchy and permission verification.
 */
const updateStaff = async (userId, payload, actor, req = null) => {
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user, employee } = await resolveStaffUser(userId);

  if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError(
        "Only Superadmin or authorized managers can update staff profiles",
        403,
        "FORBIDDEN"
      );
    }
  }

  const beforeState = sanitizeAuditState({
    user: user.toObject ? user.toObject() : user,
    employee: employee?.toObject ? employee.toObject() : employee,
  });

  if (
    user.role === ROLES.SUPER_ADMIN &&
    payload.role &&
    payload.role !== ROLES.SUPER_ADMIN
  ) {
    throw new AppError(
      "Superadmin accounts cannot be downgraded",
      400,
      "CANNOT_DOWNGRADE_SUPERADMIN"
    );
  }

  if (
    payload.role &&
    [ROLES.ADMIN, ROLES.EDITOR].includes(payload.role) &&
    user.role !== ROLES.SUPER_ADMIN
  ) {
    user.role = payload.role;
  }

  if (payload.firstName !== undefined)
    user.firstName = payload.firstName ? payload.firstName.trim() : user.firstName;
  if (payload.lastName !== undefined)
    user.lastName = payload.lastName ? payload.lastName.trim() : user.lastName;
  if (payload.phone !== undefined)
    user.phone =
      payload.phone && payload.phone.trim() ? payload.phone.trim() : undefined;
  await user.save();

  if (employee) {
    if (payload.jobTitle !== undefined) employee.jobTitle = payload.jobTitle;
    if (payload.department !== undefined) employee.department = payload.department;
    if (payload.managerId !== undefined) {
      employee.managerId =
        payload.managerId && mongoose.isValidObjectId(payload.managerId)
          ? payload.managerId
          : null;
    }
    if (payload.hiredAt !== undefined && payload.hiredAt) {
      employee.hiredAt = new Date(payload.hiredAt);
    }

    if (payload.jobRoleId !== undefined && payload.jobRoleId) {
      const targetJobRole = await JobRole.findById(payload.jobRoleId);
      if (targetJobRole) {
        if (!isSuperadmin) {
          const authEval = await canAssignRole(actor, targetJobRole._id, user._id);
          if (!authEval.allowed) {
            throw new AppError(
              `Job role assignment unauthorized: ${authEval.reason}`,
              403,
              "FORBIDDEN"
            );
          }
        }
        employee.jobRoleId = targetJobRole._id;
      }
    }

    if (payload.status !== undefined) {
      if (user.role === ROLES.SUPER_ADMIN && payload.status === "suspended") {
        throw new AppError(
          "Superadmin accounts cannot be suspended",
          400,
          "CANNOT_SUSPEND_SUPERADMIN"
        );
      }
      if (user.role === ROLES.SUPER_ADMIN && payload.status === "deactivated") {
        throw new AppError(
          "Superadmin accounts cannot be deactivated",
          400,
          "CANNOT_DEACTIVATE_SUPERADMIN"
        );
      }
      employee.status = payload.status;
      user.isActive = payload.status === "active";
      if (payload.status === "deactivated") {
        user.deletedAt = new Date();
      } else if (payload.status === "active") {
        user.deletedAt = null;
      }
      await user.save();

      if (payload.status === "suspended" || payload.status === "deactivated") {
        await RefreshToken.updateMany(
          { userId: user._id, revokedAt: null },
          { $set: { revokedAt: new Date(), revokedByIp: req?.ip || null } }
        );
        await incrementAuthVersion(user._id);
      }
    }
    await employee.save();
  }

  await incrementPermissionVersion(user._id);

  const actorId = actor?._id || actor?.id;

  await recordAuditLog({
    actorId,
    targetId: user._id,
    action: "staff.updated",
    entityType: "staff",
    beforeState,
    afterState: sanitizeAuditState({
      user: user.toObject ? user.toObject() : user,
      employee: employee?.toObject ? employee.toObject() : employee,
    }),
    req,
  });

  return {
    id: user._id,
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone || null,
    role: user.role,
    isActive: user.isActive,
    employee: employee
      ? {
          id: employee._id,
          _id: employee._id,
          employeeNumber: employee.employeeNumber,
          jobTitle: employee.jobTitle,
          department: employee.department,
          status: employee.status,
          managerId: employee.managerId || null,
          hiredAt: employee.hiredAt || null,
        }
      : null,
  };
};

/**
 * Suspend staff member with immediate access revocation.
 */
const suspendStaff = async (userId, actor, req = null) => {
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user, employee } = await resolveStaffUser(userId);
  const actorId = (actor?._id || actor?.id)?.toString();

  if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError("Insufficient authority to suspend this staff member", 403, "FORBIDDEN");
    }
  }

  if (user.role === ROLES.SUPER_ADMIN || user.role === "super_admin") {
    throw new AppError(
      "Superadmin accounts cannot be suspended",
      400,
      "CANNOT_SUSPEND_SUPERADMIN"
    );
  }

  // Self-suspension prohibited
  if (actorId && actorId === user._id.toString()) {
    throw new AppError("Cannot suspend your own staff account", 400, "CANNOT_SUSPEND_SELF");
  }

  user.isActive = false;
  await user.save();

  if (employee) {
    employee.status = "suspended";
    await employee.save();
  }

  // Revoke refresh tokens and increment token versions immediately
  await RefreshToken.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedByIp: req?.ip || null } }
  );

  await incrementAuthVersion(user._id);
  await incrementPermissionVersion(user._id);

  await recordAuditLog({
    actorId: actor?._id || actor?.id,
    targetId: user._id,
    action: "staff.suspended",
    entityType: "staff",
    afterState: { userId: user._id, status: "suspended" },
    req,
  });

  return {
    success: true,
    message: "Staff member suspended successfully",
    employee,
  };
};

/**
 * Deactivate staff member with permanent access revocation.
 * Strictly enforces hierarchy guards, self-deactivation protection, and last-superadmin protection.
 */
const deactivateStaff = async (userId, payload, actor, req = null) => {
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user, employee } = await resolveStaffUser(userId);
  const actorId = (actor?._id || actor?.id)?.toString();

  // Self-deactivation prohibited
  if (actorId && actorId === user._id.toString()) {
    throw new AppError("Cannot deactivate your own staff account", 400, "CANNOT_DEACTIVATE_SELF");
  }

  // Hierarchy check
  if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError("Insufficient authority to deactivate this staff member", 403, "FORBIDDEN");
    }
  }

  // Superadmin protection
  if (user.role === ROLES.SUPER_ADMIN || user.role === "super_admin") {
    throw new AppError(
      "Superadmin accounts cannot be deactivated",
      400,
      "CANNOT_DEACTIVATE_SUPERADMIN"
    );
  }

  const beforeState = sanitizeAuditState({
    user: user.toObject ? user.toObject() : user,
    employee: employee?.toObject ? employee.toObject() : employee,
  });

  // State transitions
  user.isActive = false;
  user.deletedAt = new Date();
  await user.save();

  if (employee) {
    employee.status = "deactivated";
    await employee.save();
  }

  // Immediate token & session invalidation:
  // 1. Mark all refresh tokens revoked
  await RefreshToken.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedByIp: req?.ip || null } }
  );

  // 2. Increment authVersion & permissionVersion
  await incrementAuthVersion(user._id);
  await incrementPermissionVersion(user._id);

  const reason = payload?.reason || "Staff account deactivated";

  await recordAuditLog({
    actorId: actor?._id || actor?.id,
    targetId: user._id,
    action: "staff.deactivated",
    entityType: "staff",
    beforeState,
    afterState: {
      userId: user._id,
      status: "deactivated",
      reason,
      deactivatedAt: new Date(),
    },
    req,
  });

  return {
    success: true,
    message: "Staff member deactivated successfully. All active sessions and tokens have been revoked.",
    employee,
  };
};

/**
 * Reactivate suspended or deactivated staff member.
 */
const reactivateStaff = async (userId, actor, req = null) => {
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user, employee } = await resolveStaffUser(userId);

  if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError("Only Superadmin or authorized managers can reactivate staff", 403, "FORBIDDEN");
    }
  }

  user.isActive = true;
  user.deletedAt = null;
  await user.save();

  if (employee) {
    employee.status = "active";
    await employee.save();
  }

  // Force fresh login: increment authVersion so tokens issued prior to suspension/deactivation are invalid
  await incrementAuthVersion(user._id);
  await incrementPermissionVersion(user._id);

  await recordAuditLog({
    actorId: actor?._id || actor?.id,
    targetId: user._id,
    action: "staff.reactivated",
    entityType: "staff",
    afterState: { userId: user._id, status: "active" },
    req,
  });

  return {
    success: true,
    message: "Staff member reactivated successfully",
    employee,
  };
};

/**
 * Reset staff password securely.
 */
const resetStaffPassword = async (userId, newPassword, actor, req = null) => {
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user } = await resolveStaffUser(userId);

  if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError("Only Superadmin or authorized managers can reset staff passwords", 403, "FORBIDDEN");
    }
  }

  const hashedPassword = await hashPassword(newPassword);
  user.password = hashedPassword;
  await user.save();

  // Invalidate any active sessions and tokens
  await RefreshToken.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedByIp: req?.ip || null } }
  );
  await incrementAuthVersion(user._id);

  await recordAuditLog({
    actorId: actor?._id || actor?.id,
    targetId: user._id,
    action: "staff.password_reset",
    entityType: "staff",
    afterState: { userId: user._id, resetAt: new Date() },
    req,
  });

  return { success: true, message: "Staff password reset successfully" };
};

/**
 * Revoke all active sessions and refresh tokens for a staff member.
 */
const revokeStaffSessions = async (userId, actor, req = null) => {
  const actorId = actor?._id || actor?.id;
  const isSuperadmin =
    actor &&
    (actor.role === ROLES.SUPER_ADMIN || actor.role === "super_admin");

  const { user } = await resolveStaffUser(userId);

  if (user.role === ROLES.SUPER_ADMIN || user.role === "super_admin") {
    if (!isSuperadmin) {
      throw new AppError("Cannot revoke Superadmin sessions", 403, "FORBIDDEN");
    }
  } else if (!isSuperadmin) {
    const canManage = await canManageEmployee(actor, user._id);
    if (!canManage) {
      throw new AppError("Insufficient authority to revoke sessions for this staff member", 403, "FORBIDDEN");
    }
  }

  // Invalidate all refresh tokens in database
  await RefreshToken.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedByIp: req?.ip || null } }
  );

  const { authVersion } = await incrementAuthVersion(user._id);

  await recordAuditLog({
    actorId,
    targetId: user._id,
    action: "staff.sessions_revoked",
    entityType: "staff",
    afterState: { userId: user._id, authVersion, revokedAt: new Date() },
    req,
  });

  return {
    success: true,
    message: "All active sessions for this staff member have been revoked",
    authVersion,
  };
};

/**
 * Get staff active session records from RefreshToken collection.
 */
const getStaffSessions = async (userId) => {
  const { user, employee } = await resolveStaffUser(userId);

  const activeTokens = await RefreshToken.find({
    userId: user._id,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  })
    .sort({ createdAt: -1 })
    .lean();

  const sessions = activeTokens.map((t) => ({
    id: t._id,
    _id: t._id,
    userAgent: t.userAgent || "Desktop Browser",
    device: t.userAgent || "Desktop Browser",
    ipAddress: t.createdByIp || "127.0.0.1",
    createdAt: t.createdAt,
    expiresAt: t.expiresAt,
    lastActiveAt: t.updatedAt || t.createdAt,
    authVersion: user.authVersion || 1,
    isCurrent: false,
  }));

  return {
    userId: user._id,
    authVersion: user.authVersion || 1,
    permissionVersion: user.permissionVersion || 1,
    isActive: user.isActive,
    status: employee?.status || (user.isActive ? "active" : "deactivated"),
    lastLoginAt: user.lastLoginAt || null,
    sessions,
  };
};

/**
 * Get paginated tasks for a specific staff member.
 */
const getStaffTasks = async (userId, query = {}) => {
  const { user, employee } = await resolveStaffUser(userId);
  const targetUserIds = [user._id, employee?._id].filter(Boolean);
  const { page = 1, limit = 20, status, priority } = query;
  const filter = { assignedTo: { $in: targetUserIds } };
  if (status) filter.status = status;
  if (priority) filter.priority = priority;

  const skip = (Number(page) - 1) * Number(limit);
  const [rawTasks, total] = await Promise.all([
    Task.find(filter)
      .populate("assignedBy", "firstName lastName email role")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    Task.countDocuments(filter),
  ]);

  const now = new Date();
  const tasks = rawTasks.map((t) => ({
    ...t,
    id: t._id,
    isOverdue: Boolean(
      t.dueDate &&
        new Date(t.dueDate) < now &&
        !["COMPLETED", "CANCELLED"].includes(t.status)
    ),
  }));

  return {
    tasks,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages: Math.ceil(total / Number(limit)),
  };
};

/**
 * Assign a task to a staff member.
 */
const assignStaffTask = async (userId, taskData, actor, req = null) => {
  const { user } = await resolveStaffUser(userId);
  const actorId = actor?._id || actor?.id;

  if (user.isActive === false || (user.deletedAt && user.deletedAt !== null)) {
    throw new AppError(
      "Cannot assign tasks to an inactive or deactivated staff member",
      400,
      "STAFF_INACTIVE"
    );
  }

  const task = await Task.create({
    title: taskData.title.trim(),
    description: taskData.description ? taskData.description.trim() : "",
    priority: taskData.priority || "MEDIUM",
    status: taskData.status || "TODO",
    dueDate: taskData.dueDate ? new Date(taskData.dueDate) : null,
    assignedTo: user._id,
    assignedBy: actorId,
    history: [
      {
        action: "TASK_CREATED",
        changedBy: actorId,
        changedAt: new Date(),
        newStatus: taskData.status || "TODO",
        notes: "Assigned via Staff Management Workspace",
      },
    ],
  });

  await recordAuditLog({
    actorId,
    targetId: task._id,
    action: "task.created",
    entityType: "task",
    afterState: {
      taskId: task._id,
      title: task.title,
      assignedTo: user._id,
      priority: task.priority,
      status: task.status,
    },
    req,
  });

  return task;
};

/**
 * Update task status or notes for a staff member.
 */
const updateStaffTask = async (userId, taskId, payload, actor, req = null) => {
  const { user, employee } = await resolveStaffUser(userId);
  const targetUserIds = [user._id, employee?._id].filter(Boolean);
  const task = await Task.findOne({
    _id: taskId,
    assignedTo: { $in: targetUserIds },
  });
  if (!task) {
    throw new AppError("Task not found for this staff member", 404, "TASK_NOT_FOUND");
  }

  const actorId = actor?._id || actor?.id;
  const previousStatus = task.status;

  if (payload.status && payload.status !== previousStatus) {
    task.status = payload.status;
    task.history.push({
      action: "STATUS_CHANGE",
      changedBy: actorId,
      changedAt: new Date(),
      previousStatus,
      newStatus: payload.status,
      notes: payload.note || "Status updated from staff profile",
    });
  }

  if (payload.priority) {
    task.priority = payload.priority;
  }

  if (payload.note && (!payload.status || payload.status === previousStatus)) {
    task.internalNotes.push({
      note: payload.note,
      author: actorId,
      createdAt: new Date(),
    });
  }

  await task.save();

  await recordAuditLog({
    actorId,
    targetId: task._id,
    action: "task.updated",
    entityType: "task",
    afterState: {
      taskId: task._id,
      status: task.status,
      priority: task.priority,
    },
    req,
  });

  return task;
};

/**
 * Get audit logs associated with a staff member.
 */
const getStaffAuditLogs = async (userId, query = {}) => {
  const { user, employee } = await resolveStaffUser(userId);
  const { page = 1, limit = 20 } = query;
  const targetUserIds = [user._id, employee?._id].filter(Boolean);
  const filter = {
    $or: [
      { targetId: { $in: targetUserIds } },
      { "afterState.userId": user._id },
      ...(employee ? [{ "afterState.employeeId": employee._id }] : []),
    ],
  };

  const skip = (Number(page) - 1) * Number(limit);
  const [logs, total] = await Promise.all([
    AuditLog.find(filter)
      .populate("actorId", "firstName lastName email role")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    logs,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages: Math.ceil(total / Number(limit)),
  };
};

module.exports = {
  resolveAccountStatus,
  isValidDeletedAt,
  listStaff,
  getStaffById,
  createStaff,
  updateStaff,
  suspendStaff,
  deactivateStaff,
  reactivateStaff,
  resetStaffPassword,
  revokeStaffSessions,
  getStaffSessions,
  getStaffTasks,
  assignStaffTask,
  updateStaffTask,
  getStaffAuditLogs,
};
