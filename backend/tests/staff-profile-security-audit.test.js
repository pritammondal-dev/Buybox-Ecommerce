const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const Role = require("../src/models/Role");
const JobRole = require("../src/models/JobRole");
const Permission = require("../src/models/Permission");
const RolePermission = require("../src/models/RolePermission");
const EmployeeRole = require("../src/models/EmployeeRole");
const EmployeePermissionGrant = require("../src/models/EmployeePermissionGrant");
const EmployeePermissionRestriction = require("../src/models/EmployeePermissionRestriction");
const Task = require("../src/models/Task");
const RefreshToken = require("../src/models/RefreshToken");
const AuditLog = require("../src/models/AuditLog");
const { bootstrapSuperadmin } = require("../src/services/bootstrap.service");
const { getEffectivePermissions } = require("../src/services/authorization.service");
const { PERMISSIONS } = require("../src/constants/permissions.constants");
const { ROLES } = require("../src/constants/auth.constants");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_staff_audit_test?")
  : "mongodb://127.0.0.1:27017/buybox_staff_audit_test?replicaSet=rs0";

describe("STAFF-PROFILE-ACCESS-MANAGEMENT-02 Security Audit Suite", () => {
  jest.setTimeout(60000);

  let superadminUser;
  let superadminToken;

  let tier3RoleA;
  let tier3RoleB;
  let tier4Role;

  let peerUser1;
  let peerToken1;
  let peerUser2;
  let peerToken2;

  let subordinateUser;
  let subordinateEmployee;
  let subordinateToken;
  let subordinateRefreshToken;

  let testTask;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
    }

    await Promise.all([
      User.init(),
      Employee.init(),
      Role.init(),
      JobRole.init(),
      Permission.init(),
      RolePermission.init(),
      EmployeeRole.init(),
      EmployeePermissionGrant.init(),
      EmployeePermissionRestriction.init(),
      Task.init(),
      RefreshToken.init(),
      AuditLog.init(),
    ]);

    await bootstrapSuperadmin();

    const superadminLogin = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({
        email: "admin123@example.com",
        password: "admin123",
      });

    superadminUser = superadminLogin.body.data.user;
    superadminToken = superadminLogin.body.data.accessToken;

    const unique = Date.now().toString().slice(-6);

    // Create Tier 4 role
    tier4Role = await JobRole.create({
      name: `Security Audit Tier 4 ${unique}`,
      slug: `sec-audit-t4-${unique}`,
      tier: 4,
      department: "Operations",
      description: "Tier 4 operational role",
      permissions: [PERMISSIONS.TASKS_VIEW, PERMISSIONS.TASKS_EDIT],
      managementScope: [],
      isActive: true,
    });

    // Create two Tier 3 roles (peers)
    tier3RoleA = await JobRole.create({
      name: `Security Audit Tier 3-A ${unique}`,
      slug: `sec-audit-t3a-${unique}`,
      tier: 3,
      department: "Operations",
      description: "Tier 3 operational lead A",
      permissions: [PERMISSIONS.STAFF_VIEW, PERMISSIONS.STAFF_DEACTIVATE, PERMISSIONS.TASKS_VIEW, PERMISSIONS.TASKS_EDIT, PERMISSIONS.TASKS_CREATE],
      managementScope: [tier4Role._id],
      isActive: true,
    });

    tier3RoleB = await JobRole.create({
      name: `Security Audit Tier 3-B ${unique}`,
      slug: `sec-audit-t3b-${unique}`,
      tier: 3,
      department: "Operations",
      description: "Tier 3 operational lead B",
      permissions: [PERMISSIONS.STAFF_VIEW, PERMISSIONS.STAFF_DEACTIVATE, PERMISSIONS.TASKS_VIEW, PERMISSIONS.TASKS_EDIT, PERMISSIONS.TASKS_CREATE],
      managementScope: [tier4Role._id],
      isActive: true,
    });

    // Create Peer 1 (Tier 3)
    const peer1Email = `peer1.${unique}@buybox.test`;
    await request(app)
      .post("/api/v1/admin/staff")
      .set("Authorization", `Bearer ${superadminToken}`)
      .send({
        email: peer1Email,
        password: "Password123!",
        firstName: "Peer",
        lastName: "One",
        role: "admin",
        department: "Operations",
        jobTitle: "Operations Lead A",
        jobRoleId: tier3RoleA._id.toString(),
        phone: `+9181${unique}01`,
      });

    const peer1Login = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({ email: peer1Email, password: "Password123!" });
    peerUser1 = peer1Login.body.data.user;
    peerToken1 = peer1Login.body.data.accessToken;

    // Create Peer 2 (Tier 3)
    const peer2Email = `peer2.${unique}@buybox.test`;
    await request(app)
      .post("/api/v1/admin/staff")
      .set("Authorization", `Bearer ${superadminToken}`)
      .send({
        email: peer2Email,
        password: "Password123!",
        firstName: "Peer",
        lastName: "Two",
        role: "admin",
        department: "Operations",
        jobTitle: "Operations Lead B",
        jobRoleId: tier3RoleB._id.toString(),
        phone: `+9181${unique}02`,
      });

    const peer2Login = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({ email: peer2Email, password: "Password123!" });
    peerUser2 = peer2Login.body.data.user;
    peerToken2 = peer2Login.body.data.accessToken;

    // Create Subordinate (Tier 4)
    const subEmail = `subordinate.${unique}@buybox.test`;
    await request(app)
      .post("/api/v1/admin/staff")
      .set("Authorization", `Bearer ${superadminToken}`)
      .send({
        email: subEmail,
        password: "Password123!",
        firstName: "Subordinate",
        lastName: "Worker",
        role: "admin",
        department: "Operations",
        jobTitle: "Operations Worker",
        jobRoleId: tier4Role._id.toString(),
        phone: `+9181${unique}03`,
      });

    const subLogin = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({ email: subEmail, password: "Password123!" });
    subordinateUser = subLogin.body.data.user;
    subordinateToken = subLogin.body.data.accessToken;
    const sessionCookie = subLogin.headers["set-cookie"]?.find((c) =>
      c.startsWith("bb_administrator_session=")
    );
    subordinateRefreshToken = sessionCookie?.split(";")[0]?.replace("bb_administrator_session=", "");

    subordinateEmployee = await Employee.findOne({ userId: subordinateUser.id });

    // Add an explicit custom permission grant to subordinate to test grant revocation
    const permDoc = await Permission.findOneAndUpdate(
      { slug: PERMISSIONS.PRODUCTS_VIEW },
      { name: "View Products", slug: PERMISSIONS.PRODUCTS_VIEW, module: "products" },
      { upsert: true, new: true }
    );

    await EmployeePermissionGrant.create({
      employeeId: subordinateEmployee._id,
      permissionId: permDoc._id,
      reason: "Security audit explicit grant",
      grantedBy: superadminUser.id,
      isActive: true,
    });

    // Create a task assigned to subordinate
    testTask = await Task.create({
      title: "Audit Test Task",
      description: "Verify task update blocking on deactivation",
      assignedTo: subordinateUser.id,
      assignedBy: peerUser1.id,
      status: "IN_PROGRESS",
      priority: "HIGH",
      history: [
        {
          action: "CREATED",
          changedBy: peerUser1.id,
          changedAt: new Date(),
          previousStatus: null,
          newStatus: "IN_PROGRESS",
          notes: "Task created for security audit",
        },
      ],
    });
  });

  afterAll(async () => {
    // Clean up test data if needed
  });

  describe("1. Organizational Hierarchy Boundaries", () => {
    test("Equal-tier staff CANNOT deactivate equal-tier staff (Tier 3 vs Tier 3 -> 403)", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${peerUser2.id}/deactivate`)
        .set("Authorization", `Bearer ${peerToken1}`)
        .send({ reason: "Attempting to deactivate a peer" });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("FORBIDDEN");
    });

    test("Self-deactivation is strictly blocked (Peer 1 -> Peer 1 -> 400)", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${peerUser1.id}/deactivate`)
        .set("Authorization", `Bearer ${peerToken1}`)
        .send({ reason: "Self-deactivation attempt" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CANNOT_DEACTIVATE_SELF");
    });

    test("Subordinate (Tier 4) CANNOT deactivate Lead (Tier 3) -> 403", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${peerUser1.id}/deactivate`)
        .set("Authorization", `Bearer ${subordinateToken}`)
        .send({ reason: "Insubordination attempt" });

      expect(res.status).toBe(403);
    });

    test("Superadmin cannot be deactivated by anyone (Superadmin -> Superadmin -> 400)", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${superadminUser.id}/deactivate`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating superadmin" });

      // Self-deactivation or superadmin protection triggers
      expect([400, 403]).toContain(res.status);
      expect(["CANNOT_DEACTIVATE_SELF", "CANNOT_DEACTIVATE_SUPERADMIN"]).toContain(res.body.code);
    });

    test("Authorized Higher-Tier Lead (Tier 3) CAN deactivate Subordinate (Tier 4) in scope", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${subordinateUser.id}/deactivate`)
        .set("Authorization", `Bearer ${peerToken1}`)
        .send({ reason: "Operational deactivation for security audit" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.message).toMatch(/deactivated successfully/i);
    });
  });

  describe("2. Immediate Access Revocation (Tokens, Sessions, Sockets, Endpoints)", () => {
    test("Previously issued JWT is IMMEDIATELY rejected with 401 USER_INACTIVE on protected staff endpoint", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${subordinateUser.id}`)
        .set("Authorization", `Bearer ${subordinateToken}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("USER_INACTIVE");
    });

    test("Deactivated staff CANNOT update tasks via staff task endpoint", async () => {
      const res = await request(app)
        .patch(`/api/v1/admin/staff/${subordinateUser.id}/tasks/${testTask._id}`)
        .set("Authorization", `Bearer ${subordinateToken}`)
        .send({ status: "COMPLETED", note: "Unauthorized completion attempt" });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("USER_INACTIVE");
    });

    test("Deactivated staff CANNOT update tasks via general task endpoint", async () => {
      const res = await request(app)
        .patch(`/api/v1/tasks/${testTask._id}`)
        .set("Authorization", `Bearer ${subordinateToken}`)
        .send({ status: "COMPLETED", note: "Unauthorized completion on task router" });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("USER_INACTIVE");
    });

    test("Deactivated staff CANNOT refresh tokens (revocation enforced)", async () => {
      const res = await request(app)
        .post("/api/v1/administrator/auth/refresh")
        .set("Cookie", [`bb_administrator_session=${subordinateRefreshToken}`]);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("REFRESH_TOKEN_REVOKED");
    });

    test("Deactivated staff CANNOT log in freshly with valid password", async () => {
      const res = await request(app)
        .post("/api/v1/administrator/auth/login")
        .send({
          email: subordinateUser.email,
          password: "Password123!",
        });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_INACTIVE");
    });
  });

  describe("3. Permission Resolver Zero-State Verification", () => {
    test("getEffectivePermissions returns empty array [] despite JobRole and explicit Permission Grants", async () => {
      const effectivePerms = await getEffectivePermissions(subordinateUser.id);
      expect(Array.isArray(effectivePerms)).toBe(true);
      expect(effectivePerms.length).toBe(0);
      expect(effectivePerms).toEqual([]);
    });

    test("Historical grants and task history remain intact and queryable for audit", async () => {
      const activeGrants = await EmployeePermissionGrant.find({ employeeId: subordinateEmployee._id }).populate("permissionId");
      expect(activeGrants.length).toBeGreaterThan(0);
      expect(activeGrants[0].permissionId.slug).toBe(PERMISSIONS.PRODUCTS_VIEW);

      const dbTask = await Task.findById(testTask._id);
      expect(dbTask.status).toBe("IN_PROGRESS");
      expect(dbTask.assignedTo.toString()).toBe(subordinateUser.id.toString());
      expect(dbTask.history.length).toBeGreaterThan(0);
    });
  });

  describe("4. Deactivation vs Permanent Deletion Isolation", () => {
    test("Deactivated staff CANNOT be permanently deleted via customer permanent deletion endpoint", async () => {
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${subordinateUser.id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Security audit deletion test" });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("NOT_A_CUSTOMER");
    });

    test("Customer listing endpoints DO NOT include deactivated staff members", async () => {
      const activeCustRes = await request(app)
        .get("/api/v1/admin/customers")
        .set("Authorization", `Bearer ${superadminToken}`);

      const deactCustRes = await request(app)
        .get("/api/v1/admin/customers/deactivated")
        .set("Authorization", `Bearer ${superadminToken}`);

      const activeIds = (activeCustRes.body.data?.customers || []).map((c) => c._id || c.id);
      const deactIds = (deactCustRes.body.data?.customers || []).map((c) => c._id || c.id);

      expect(activeIds).not.toContain(subordinateUser.id.toString());
      expect(deactIds).not.toContain(subordinateUser.id.toString());
    });

    test("Staff Directory listing DOES include deactivated staff members when filtering status=deactivated", async () => {
      const res = await request(app)
        .get("/api/v1/admin/staff?status=deactivated")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      const staffIds = (res.body.data?.staff || []).map((s) => s.id || s._id);
      expect(staffIds).toContain(subordinateUser.id.toString());
    });

    test("Omnibar quick search reflects accurate isActive: false state while deactivated", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/search?q=${subordinateUser.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      const staffResults = res.body.data?.staff || [];
      const found = staffResults.find((s) => (s.id || s._id).toString() === subordinateUser.id.toString());
      expect(found).toBeDefined();
      expect(found.isActive).toBe(false);
    });
  });

  describe("5. Reactivation Invariants & Token Non-Restoration", () => {
    test("Authorized Lead reactivates Subordinate", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${subordinateUser.id}/reactivate`)
        .set("Authorization", `Bearer ${peerToken1}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test("SECURITY PROPERTY: Old pre-deactivation JWT token CANNOT be reused after reactivation", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${subordinateUser.id}`)
        .set("Authorization", `Bearer ${subordinateToken}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("AUTH_VERSION_MISMATCH");
    });

    test("SECURITY PROPERTY: Old pre-deactivation refresh token CANNOT be used after reactivation", async () => {
      const res = await request(app)
        .post("/api/v1/administrator/auth/refresh")
        .set("Cookie", [`bb_administrator_session=${subordinateRefreshToken}`]);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("REFRESH_TOKEN_REVOKED");
    });

    test("Staff can log in freshly and receives restored permissions", async () => {
      const freshLogin = await request(app)
        .post("/api/v1/administrator/auth/login")
        .send({
          email: subordinateUser.email,
          password: "Password123!",
        });

      expect(freshLogin.status).toBe(200);
      expect(freshLogin.body.success).toBe(true);

      const freshToken = freshLogin.body.data.accessToken;
      const effectivePerms = await getEffectivePermissions(subordinateUser.id);

      // Permissions restored without manual intervention
      expect(effectivePerms).toContain(PERMISSIONS.TASKS_VIEW);
      expect(effectivePerms).toContain(PERMISSIONS.TASKS_EDIT);
      expect(effectivePerms).toContain(PERMISSIONS.PRODUCTS_VIEW);

      // Subordinate can access endpoints permitted by their JobRole (e.g. TASKS_VIEW)
      const tasksRes = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${freshToken}`);

      expect(tasksRes.status).toBe(200);

      // Lead with STAFF_VIEW permission views subordinate profile: status is active
      const profileRes = await request(app)
        .get(`/api/v1/admin/staff/${subordinateUser.id}`)
        .set("Authorization", `Bearer ${peerToken1}`);

      expect(profileRes.status).toBe(200);
      expect(profileRes.body.data.staff.employee.status).toBe("active");
    });
  });

  describe("6. Audit Log Integrity", () => {
    test("Audit trail captures deactivation and reactivation events with actor, target, timestamp, and before/after states", async () => {
      const logs = await AuditLog.find({
        targetId: subordinateUser.id,
        action: { $in: ["staff.deactivated", "staff.reactivated"] },
      }).sort({ createdAt: 1 });

      expect(logs.length).toBe(2);

      const deactLog = logs[0];
      expect(deactLog.action).toBe("staff.deactivated");
      expect(deactLog.actorId.toString()).toBe(peerUser1.id.toString());
      expect(deactLog.targetId.toString()).toBe(subordinateUser.id.toString());
      expect(deactLog.afterState.status).toBe("deactivated");
      expect(deactLog.afterState.reason).toMatch(/security audit/i);

      const reactLog = logs[1];
      expect(reactLog.action).toBe("staff.reactivated");
      expect(reactLog.actorId.toString()).toBe(peerUser1.id.toString());
      expect(reactLog.afterState.status).toBe("active");
    });
  });
});
