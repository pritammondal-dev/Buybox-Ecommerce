const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const JobRole = require("../src/models/JobRole");
const Permission = require("../src/models/Permission");
const EmployeePermissionGrant = require("../src/models/EmployeePermissionGrant");
const EmployeePermissionRestriction = require("../src/models/EmployeePermissionRestriction");
const Task = require("../src/models/Task");
const RefreshToken = require("../src/models/RefreshToken");
const AuditLog = require("../src/models/AuditLog");
const { bootstrapSuperadmin } = require("../src/services/bootstrap.service");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_staff_e2e_verify?")
  : "mongodb://127.0.0.1:27017/buybox_staff_e2e_verify?replicaSet=rs0";

async function runE2EVerification() {
  console.log("=== STARTING E2E STAFF PROFILE & ACCESS MANAGEMENT VERIFICATION ===");
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
  }

  // 1. Setup isolated database fixtures
  await Promise.all([
    User.deleteMany({ email: /@test-e2e\.local$/ }),
    Employee.deleteMany({ employeeNumber: /^EMP-E2E-/ }),
    Task.deleteMany({ title: /^E2E / }),
    JobRole.deleteMany({ slug: /^e2e-/ }),
  ]);

  await bootstrapSuperadmin();
  const superadmin = await User.findOne({ role: "super_admin" });
  const loginRes = await request(app)
    .post("/api/v1/administrator/auth/login")
    .send({
      email: superadmin.email,
      password: process.env.BOOTSTRAP_SUPERADMIN_PASSWORD || "admin123",
    });

  if (loginRes.status !== 200) {
    throw new Error(`Superadmin login failed with status ${loginRes.status}: ${JSON.stringify(loginRes.body)}`);
  }

  const superadminToken = loginRes.body.data.accessToken;

  // Create test Job Roles
  const specRole = await JobRole.findOneAndUpdate(
    { slug: "e2e-spec-role" },
    {
      $set: {
        name: "E2E Catalog Specialist",
        slug: "e2e-spec-role",
        tier: 4,
        permissions: ["products:read", "catalog:write"],
        managementScope: [],
        isActive: true,
        isSystemRole: false,
      },
    },
    { upsert: true, new: true }
  );

  const execRole = await JobRole.findOneAndUpdate(
    { slug: "e2e-exec-role" },
    {
      $set: {
        name: "E2E Executive Manager",
        slug: "e2e-exec-role",
        tier: 2,
        permissions: [
          "users:read",
          "staff:manage",
          "staff:view",
          "staff:suspend",
          "staff:deactivate",
          "tasks:manage",
        ],
        managementScope: [specRole._id],
        isActive: true,
        isSystemRole: false,
      },
    },
    { upsert: true, new: true }
  );

  // Create Manager via Staff API
  const mgrRes = await request(app)
    .post("/api/v1/admin/staff")
    .set("Authorization", `Bearer ${superadminToken}`)
    .send({
      firstName: "E2E",
      lastName: "Manager",
      email: "e2e.manager@test-e2e.local",
      password: "Password123!",
      role: "admin",
      department: "Fulfillment",
      jobTitle: "Operations Manager",
      jobRoleId: execRole._id.toString(),
    });

  if (mgrRes.status !== 201) {
    throw new Error(`Manager creation failed: ${JSON.stringify(mgrRes.body)}`);
  }
  const managerUser = mgrRes.body.data.staff;
  const managerEmp = mgrRes.body.data.staff.employee;

  // Create Specialist via Staff API
  const specRes = await request(app)
    .post("/api/v1/admin/staff")
    .set("Authorization", `Bearer ${superadminToken}`)
    .send({
      firstName: "E2E",
      lastName: "Specialist",
      email: "e2e.specialist@test-e2e.local",
      password: "Password123!",
      role: "admin",
      department: "Merchandising",
      jobTitle: "Catalog Specialist",
      jobRoleId: specRole._id.toString(),
      managerId: managerUser.id,
    });

  if (specRes.status !== 201) {
    throw new Error(`Specialist creation failed: ${JSON.stringify(specRes.body)}`);
  }
  const specialistUser = specRes.body.data.staff;
  const specialistEmp = specRes.body.data.staff.employee;

  // Create test permission, grant
  const customPerm = await Permission.findOneAndUpdate(
    { slug: "inventory:special_e2e" },
    {
      $setOnInsert: {
        name: "Special E2E Inventory",
        slug: "inventory:special_e2e",
        module: "inventory",
        description: "Custom grant test permission",
        isSystem: false,
        isActive: true,
      },
    },
    { upsert: true, new: true }
  );

  await EmployeePermissionGrant.create({
    employeeId: specialistEmp.id || specialistEmp._id,
    permissionId: customPerm._id,
    grantedBy: superadmin._id,
    reason: "E2E special audit project",
  });

  // Create test tasks (one by user.id, one by employee.id to verify dual identity matching)
  const task1 = await Task.create({
    title: "E2E Review apparel catalog",
    description: "Verify attributes and images",
    priority: "HIGH",
    status: "IN_PROGRESS",
    assignedTo: specialistUser.id,
    assignedBy: managerUser.id,
  });

  const task2 = await Task.create({
    title: "E2E Audit SKU pricing",
    description: "Check margin compliance",
    priority: "MEDIUM",
    status: "TODO",
    assignedTo: specialistEmp.id, // Assigned to Employee ID!
    assignedBy: managerUser.id,
  });

  // Create test session refresh token
  await RefreshToken.create({
    userId: specialistUser.id,
    tokenHash: "e2e_refresh_token_test_hash_" + Date.now(),
    expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    createdByIp: "192.168.1.100",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0",
  });

  // Create test audit log
  await AuditLog.create({
    actorId: managerUser.id,
    targetId: specialistUser.id,
    action: "staff.task_assigned",
    entityType: "staff",
    afterState: { taskId: task1._id, title: task1.title },
    ipAddress: "127.0.0.1",
  });

  const results = [];

  // TEST 1: Retrieve profile using User ID
  const res1 = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  const s1 = res1.body.data.staff;
  results.push({
    test: "1. Profile Retrieval via User ID",
    endpoint: `GET /api/v1/admin/staff/${specialistUser.id}`,
    status: res1.status,
    success: res1.body.success,
    dataCheck: {
      idMatch: s1.id.toString() === specialistUser.id.toString(),
      accountStatus: s1.accountStatus === "active",
      jobRole: s1.employee.jobRole.name === "E2E Catalog Specialist",
      department: s1.employee.department === "Merchandising",
      managerName: s1.employee.manager.name === "E2E Manager",
      effectivePermissionsCount: s1.permissions.length,
      customGrantsCount: s1.customGrants.length,
      customGrantPermName: s1.customGrants[0]?.permissionName === "Special E2E Inventory",
      customGrantPermSlug: s1.customGrants[0]?.permission === "inventory:special_e2e",
      tasksResolvedDualIdentity: s1.tasks.length === 2,
      sessionsCount: s1.sessions.length === 1,
      activityLogsCount: s1.activityLogs.length === 1,
    },
  });

  // TEST 2: Retrieve profile using Employee ID (Dual Identity Lookup)
  const res2 = await request(app)
    .get(`/api/v1/admin/staff/${specialistEmp.id}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  const s2 = res2.body.data.staff;
  results.push({
    test: "2. Dual Identity Profile Retrieval via Employee ID",
    endpoint: `GET /api/v1/admin/staff/${specialistEmp.id}`,
    status: res2.status,
    success: res2.body.success,
    dataCheck: {
      resolvesSameUser: s2.id.toString() === specialistUser.id.toString(),
      accountStatus: s2.accountStatus === "active",
      tasksCount: s2.tasks.length === 2,
    },
  });

  // TEST 3: Retrieve staff tasks endpoint
  const res3 = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}/tasks`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "3. Staff Tasks Endpoint (Dual Identity)",
    endpoint: `GET /api/v1/admin/staff/${specialistUser.id}/tasks`,
    status: res3.status,
    returnedTasks: res3.body.data.tasks.length,
    total: res3.body.data.total,
  });

  // TEST 4: Retrieve staff sessions endpoint
  const res4 = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}/sessions`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "4. Staff Sessions Endpoint",
    endpoint: `GET /api/v1/admin/staff/${specialistUser.id}/sessions`,
    status: res4.status,
    sessionsCount: res4.body.data.sessions.length,
    userAgent: res4.body.data.sessions[0]?.userAgent,
  });

  // TEST 5: Retrieve staff audit logs endpoint
  const res5 = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}/audit-logs`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "5. Staff Audit Logs Endpoint",
    endpoint: `GET /api/v1/admin/staff/${specialistUser.id}/audit-logs`,
    status: res5.status,
    logsCount: res5.body.data.logs.length,
    action: res5.body.data.logs[0]?.action,
  });

  // TEST 6: Suspension Lifecycle & Authoritative Status
  const res6 = await request(app)
    .post(`/api/v1/admin/staff/${specialistUser.id}/suspend`)
    .set("Authorization", `Bearer ${superadminToken}`);

  const res6_verify = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "6. Staff Suspension Status Precedence",
    suspendStatus: res6.status,
    accountStatus: res6_verify.body.data.staff.accountStatus,
    isSuspended: res6_verify.body.data.staff.isSuspended,
    isActive: res6_verify.body.data.staff.isActive,
    isDeactivated: res6_verify.body.data.staff.isDeactivated,
  });

  // TEST 7: Reactivation Lifecycle & Status
  const res7 = await request(app)
    .post(`/api/v1/admin/staff/${specialistUser.id}/reactivate`)
    .set("Authorization", `Bearer ${superadminToken}`);

  const res7_verify = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "7. Staff Reactivation Status Precedence",
    reactivateStatus: res7.status,
    accountStatus: res7_verify.body.data.staff.accountStatus,
    isActive: res7_verify.body.data.staff.isActive,
    isSuspended: res7_verify.body.data.staff.isSuspended,
  });

  // TEST 8: Deactivation Lifecycle & Status (Terminal)
  const res8 = await request(app)
    .post(`/api/v1/admin/staff/${specialistUser.id}/deactivate`)
    .set("Authorization", `Bearer ${superadminToken}`)
    .send({ reason: "Formal end-of-contract offboarding" });

  const res8_verify = await request(app)
    .get(`/api/v1/admin/staff/${specialistUser.id}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "8. Staff Deactivation Status Precedence (Terminal)",
    deactivateStatus: res8.status,
    accountStatus: res8_verify.body.data.staff.accountStatus,
    isDeactivated: res8_verify.body.data.staff.isDeactivated,
    isSuspended: res8_verify.body.data.staff.isSuspended,
    isActive: res8_verify.body.data.staff.isActive,
    deletedAtSet: Boolean(res8_verify.body.data.staff.deletedAt),
  });

  // TEST 9: Empty States vs API Error States
  // 9a. Non-existent ID returns 404
  const nonExistentId = new mongoose.Types.ObjectId();
  const res9a = await request(app)
    .get(`/api/v1/admin/staff/${nonExistentId}`)
    .set("Authorization", `Bearer ${superadminToken}`);

  // 9b. Invalid ObjectID returns 400
  const res9b = await request(app)
    .get(`/api/v1/admin/staff/invalid-id-format`)
    .set("Authorization", `Bearer ${superadminToken}`);

  // 9c. Manager has 0 tasks - returns 200 with empty array (genuine empty state)
  const res9c = await request(app)
    .get(`/api/v1/admin/staff/${managerUser.id}/tasks`)
    .set("Authorization", `Bearer ${superadminToken}`);

  results.push({
    test: "9. Error States vs Genuine Empty States",
    nonExistentStatus: res9a.status,
    nonExistentCode: res9a.body.code,
    invalidIdStatus: res9b.status,
    invalidIdCode: res9b.body.code,
    genuineEmptyTasksStatus: res9c.status,
    genuineEmptyTasksLength: res9c.body.data.tasks.length,
  });

  // TEST 10: Hierarchy & Self-Deactivation Protection
  // Login as manager
  const mgrLogin = await request(app)
    .post("/api/v1/administrator/auth/login")
    .send({ email: managerUser.email, password: "Password123!" });
  const managerToken = mgrLogin.body.data.accessToken;

  // Manager tries to deactivate Superadmin -> 400 CANNOT_DEACTIVATE_SUPERADMIN
  const res10a = await request(app)
    .post(`/api/v1/admin/staff/${superadmin._id}/deactivate`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ reason: "Unauthorized attempt" });

  // Manager tries to deactivate Self -> 400 CANNOT_DEACTIVATE_SELF
  const res10b = await request(app)
    .post(`/api/v1/admin/staff/${managerUser.id}/deactivate`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ reason: "Unauthorized self attempt" });

  results.push({
    test: "10. Hierarchy and Self-Deactivation Protection",
    deactivateSuperadminStatus: res10a.status,
    deactivateSuperadminCode: res10a.body.code,
    deactivateSelfStatus: res10b.status,
    deactivateSelfCode: res10b.body.code,
  });

  console.log(JSON.stringify(results, null, 2));

  // Cleanup test fixtures
  await Promise.all([
    User.deleteMany({ email: /@test-e2e\.local$/ }),
    Employee.deleteMany({ employeeNumber: /^EMP-E2E-/ }),
    Task.deleteMany({ title: /^E2E / }),
    JobRole.deleteMany({ slug: /^e2e-/ }),
    Permission.deleteMany({ slug: /^inventory:special_e2e/ }),
  ]);

  await mongoose.disconnect();
  console.log("=== COMPLETED E2E STAFF PROFILE & ACCESS MANAGEMENT VERIFICATION ===");
}

runE2EVerification().catch((err) => {
  console.error("E2E Verification Error:", err);
  process.exit(1);
});
