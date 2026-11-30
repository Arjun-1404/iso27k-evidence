import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { adminPool, appPool, as, makeWorld, controlId, type World } from "./helpers.ts";
import { createApp } from "../src/http/app.ts";
import { InMemoryStorageProvider } from "../src/storage/inMemoryProvider.ts";
import { FakeScanner } from "../src/scan/types.ts";
import { FakeEmailSender } from "../src/email/types.ts";
import { FakeTokenVerifier } from "../src/auth/types.ts";
import * as users from "../src/services/users.ts";
import * as overview from "../src/services/overview.ts";

let w: World;
/** Two more staff accounts in org A: one assigned only to tenant A2, one assigned to nothing at all. */
let a2Only: string;
let unassigned: string;

beforeAll(async () => {
  w = await makeWorld();
  const mk = async (email: string, role: string, name: string) =>
    (await adminPool.query("INSERT INTO users (org_id, tenant_id, email, full_name, role, status) VALUES ($1,NULL,$2,$3,$4,'active') RETURNING id",
      [w.orgA, email, name, role])).rows[0].id as string;
  a2Only = await mk(`a2only@audit-a-${w.tag}.test`, "auditor", "A2 only");
  unassigned = await mk(`nobody@audit-a-${w.tag}.test`, "read_only", "Unassigned");
  await adminPool.query("INSERT INTO auditor_assignments (org_id, user_id, tenant_id) VALUES ($1,$2,$3)", [w.orgA, a2Only, w.tA2]);
});
afterAll(async () => { await adminPool.end(); await appPool.end(); });

const staffIds = async (viewer: string) =>
  (await as(viewer, (c) => c.query("SELECT id FROM users WHERE tenant_id IS NULL"))).rows.map((r) => r.id as string).sort();

describe("which members of staff a member of staff can see (017_staff_visibility)", () => {
  it("the organisation admin sees every member of staff", async () => {
    expect(await staffIds(w.admin)).toEqual([w.admin, w.lead, w.auditor, w.readOnly, w.dash, a2Only, unassigned].sort());
  });

  it("an auditor assigned to tenant A1 sees themselves, the admin and colleagues on A1, but not a colleague who works only on A2", async () => {
    const seen = await staffIds(w.auditor);
    expect(seen).toEqual([w.admin, w.lead, w.auditor, w.readOnly, w.dash].sort());
    expect(seen).not.toContain(a2Only);
    expect(seen).not.toContain(unassigned);
  });

  it("a lead auditor assigned to both tenants sees the colleagues of both, and still not someone with no client", async () => {
    const seen = await staffIds(w.lead);
    expect(seen).toContain(a2Only);
    expect(seen).toContain(w.auditor);
    expect(seen).not.toContain(unassigned);
  });

  it("a dashboard-only or read-only account is limited in the same way", async () => {
    expect(await staffIds(w.dash)).toEqual([w.admin, w.lead, w.auditor, w.readOnly, w.dash].sort());
    // Assigned to nothing: sees only themselves and the organisation admin.
    expect(await staffIds(unassigned)).toEqual([w.admin, unassigned].sort());
  });

  it("the other firm's staff are never visible, whatever the assignments", async () => {
    const seen = await staffIds(w.admin);
    expect(seen).not.toContain(w.adminB);
    expect(seen).not.toContain(w.leadB);
    expect(await staffIds(w.adminB)).toEqual([w.adminB, w.leadB].sort());
  });

  it("a client's people are unchanged: visible to staff on that client, never to staff who are not", async () => {
    const lead = await as(w.lead, (c) => c.query("SELECT id FROM users WHERE tenant_id IS NOT NULL"));
    expect(lead.rows.map((r) => r.id as string).sort()).toEqual([w.tLead, w.contrib, w.viewer, w.tDash, w.tLead2].sort());
    const onlyA2 = await as(a2Only, (c) => c.query("SELECT id FROM users WHERE tenant_id IS NOT NULL"));
    expect(onlyA2.rows.map((r) => r.id as string)).toEqual([w.tLead2]);
  });

  it("a client's own people see no member of staff at all, not even the organisation admin", async () => {
    for (const person of [w.tLead, w.contrib, w.viewer, w.tDash, w.tLead2]) {
      expect(await staffIds(person), person).toEqual([]);
    }
  });

  it("the staff list the screen asks for (GET /users) is exactly this narrowed list", async () => {
    const list = await users.listOrgUsers(appPool, w.auditor);
    expect(list.map((u: { id: string }) => u.id).sort()).toEqual([w.admin, w.lead, w.auditor, w.readOnly, w.dash].sort());
  });
});

describe("the per-client overview (services/overview.ts)", () => {
  it("the organisation admin gets a row per client with the people and the current cycle", async () => {
    const rows = await overview.listTenantOverview(appPool, w.admin);
    expect(rows.map((r) => r.name)).toEqual(["Tenant A1", "Tenant A2"]);
    const a1 = rows.find((r) => r.tenantId === w.tA1)!;
    expect(a1.peopleActive).toBe(4);
    expect(a1.peopleInvited).toBe(0);
    expect(a1.cycle).toMatchObject({ id: w.auditA1, name: "A1 audit", status: "in_progress" });
    expect(a1.cyclesTotal).toBe(1);
    expect(a1.accepted).toBe(0);
    expect(a1.notDone).toBe(a1.applicable);
    expect(a1.applicable).toBeGreaterThan(0);
    expect(a1.completionPct).toBe(0);
  });

  it("counts accepted, overdue and waiting-for-review controls, and leaves out those marked not applicable", async () => {
    const ids = (await adminPool.query("SELECT id FROM audit_controls WHERE audit_id = $1 ORDER BY sort_order LIMIT 6", [w.auditA2])).rows.map((r) => r.id as string);
    await adminPool.query("UPDATE audit_controls SET status = 'accepted' WHERE id = ANY($1)", [ids.slice(0, 2)]);
    await adminPool.query("UPDATE audit_controls SET status = 'submitted' WHERE id = $1", [ids[2]]);
    await adminPool.query("UPDATE audit_controls SET status = 'under_review' WHERE id = $1", [ids[3]]);
    await adminPool.query("UPDATE audit_controls SET due_date = current_date - 3 WHERE id = $1", [ids[4]]);
    const before = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === w.tA2)!;
    expect(before.accepted).toBe(2);
    expect(before.waitingForReview).toBe(2);
    expect(before.overdue).toBe(1);
    expect(before.notDone).toBe(before.applicable - 2);
    expect(before.completionPct).toBeCloseTo((100 * 2) / before.applicable, 0);

    // An annex control marked not applicable drops out of every number.
    const annex = (await adminPool.query("SELECT id FROM audit_controls WHERE audit_id = $1 AND kind = 'annex' AND status = 'not_started' LIMIT 1", [w.auditA2])).rows[0].id as string;
    await as(w.lead, (c) => c.query("UPDATE audit_controls SET applicable = false, na_justification = 'not in scope' WHERE id = $1", [annex]));
    const after = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === w.tA2)!;
    expect(after.applicable).toBe(before.applicable - 1);
    expect(after.notDone).toBe(before.notDone - 1);
  });

  it("everyone sees only the clients they are assigned to", async () => {
    expect((await overview.listTenantOverview(appPool, w.auditor)).map((r) => r.tenantId)).toEqual([w.tA1]);
    expect((await overview.listTenantOverview(appPool, a2Only)).map((r) => r.tenantId)).toEqual([w.tA2]);
    expect((await overview.listTenantOverview(appPool, w.lead)).map((r) => r.tenantId).sort()).toEqual([w.tA1, w.tA2].sort());
    expect(await overview.listTenantOverview(appPool, unassigned)).toEqual([]);
  });

  it("shows the newest cycle still in progress, else the newest closed one, else none", async () => {
    const t = (await adminPool.query("INSERT INTO tenants (org_id, name, allowed_domains) VALUES ($1,'Empty Co',ARRAY['empty-co.test']) RETURNING id", [w.orgA])).rows[0].id as string;
    const none = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === t)!;
    expect(none.cycle).toBeNull();
    expect([none.cyclesTotal, none.applicable, none.accepted, none.notDone, none.completionPct]).toEqual([0, 0, 0, 0, 0]);
    const older = (await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Older') AS id", [t, w.templateId]))).rows[0].id as string;
    await adminPool.query("UPDATE audits SET created_at = now() - interval '30 days' WHERE id = $1", [older]);
    await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Newer') AS id", [t, w.templateId]));
    const two = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === t)!;
    expect(two.cycle?.name).toBe("Newer");
    expect(two.cyclesTotal).toBe(2);
  });

  it("an older cycle still in progress is shown rather than a newer one that has been closed", async () => {
    const t = (await adminPool.query("INSERT INTO tenants (org_id, name, allowed_domains) VALUES ($1,'Mixed Co',ARRAY['mixed-co.test']) RETURNING id", [w.orgA])).rows[0].id as string;
    const open = (await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Still open') AS id", [t, w.templateId]))).rows[0].id as string;
    await adminPool.query("UPDATE audits SET created_at = now() - interval '30 days' WHERE id = $1", [open]);
    const newer = (await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Newer, closed') AS id", [t, w.templateId]))).rows[0].id as string;
    await as(w.admin, (c) => c.query("SELECT audit_close($1)", [newer]));
    const row = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === t)!;
    expect(row.cycle).toMatchObject({ id: open, status: "in_progress" });
    // and with nothing in progress any more, the newest closed one
    await as(w.admin, (c) => c.query("SELECT audit_close($1)", [open]));
    const closedOnly = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === t)!;
    expect(closedOnly.cycle).toMatchObject({ id: newer, status: "closed" });
  });

  it("counts a client's people who can sign in and those still invited; people switched off are in neither", async () => {
    const t = (await adminPool.query("INSERT INTO tenants (org_id, name, allowed_domains) VALUES ($1,'People Co',ARRAY['people-co.test']) RETURNING id", [w.orgA])).rows[0].id as string;
    for (const [email, status] of [["a@people-co.test", "active"], ["b@people-co.test", "active"], ["c@people-co.test", "invited"], ["d@people-co.test", "disabled"]]) {
      await adminPool.query("INSERT INTO users (org_id, tenant_id, email, role, status) VALUES ($1,$2,$3,'contributor',$4)", [w.orgA, t, email, status]);
    }
    const row = (await overview.listTenantOverview(appPool, w.admin)).find((r) => r.tenantId === t)!;
    expect([row.peopleActive, row.peopleInvited]).toEqual([2, 1]);
    // the people list still shows the switched-off person, marked as such
    const listed = (await overview.listPeopleProgress(appPool, w.admin)).filter((r) => r.tenantId === t);
    expect(listed.map((r) => r.status).sort()).toEqual(["active", "active", "disabled", "invited"]);
  });

  it("a person's progress follows the client's current cycle only, not the controls they were given in an earlier one", async () => {
    const t = (await adminPool.query("INSERT INTO tenants (org_id, name, allowed_domains) VALUES ($1,'Cycles Co',ARRAY['cycles-co.test']) RETURNING id", [w.orgA])).rows[0].id as string;
    const person = (await adminPool.query("INSERT INTO users (org_id, tenant_id, email, role, status) VALUES ($1,$2,'p@cycles-co.test','contributor','active') RETURNING id", [w.orgA, t])).rows[0].id as string;
    const earlier = (await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Earlier') AS id", [t, w.templateId]))).rows[0].id as string;
    await adminPool.query("UPDATE audits SET created_at = now() - interval '30 days' WHERE id = $1", [earlier]);
    const current = (await as(w.admin, (c) => c.query("SELECT create_audit($1,$2,'Current') AS id", [t, w.templateId]))).rows[0].id as string;
    const old1 = await controlId(earlier, "A.5.1");
    const old2 = await controlId(earlier, "A.5.2");
    const now1 = await controlId(current, "A.5.1");
    for (const [ctl, status] of [[old1, "accepted"], [old2, "accepted"], [now1, "submitted"]] as const) {
      await adminPool.query("INSERT INTO control_assignments (org_id, tenant_id, audit_control_id, user_id) VALUES ($1,$2,$3,$4)", [w.orgA, t, ctl, person]);
      await adminPool.query("UPDATE audit_controls SET status = $2 WHERE id = $1", [ctl, status]);
    }
    const mine = (await overview.listPeopleProgress(appPool, w.admin)).find((r) => r.userId === person)!;
    expect(mine).toMatchObject({ assigned: 1, accepted: 0 }); // only the one in "Current"
  });

  it("dashboard-only accounts and the client's own people are refused, not just hidden", async () => {
    await expect(overview.listTenantOverview(appPool, w.dash)).rejects.toMatchObject({ status: 403 });
    await expect(overview.listTenantOverview(appPool, w.tLead)).rejects.toMatchObject({ status: 403 });
    await expect(overview.listPeopleProgress(appPool, w.dash)).rejects.toMatchObject({ status: 403 });
    await expect(overview.listPeopleProgress(appPool, w.contrib)).rejects.toMatchObject({ status: 403 });
  });
});

describe("how far each client person has got", () => {
  it("counts the controls given to a person in the client's current cycle, and which of those are accepted", async () => {
    const c1 = await controlId(w.auditA1, "A.5.1");
    const c2 = await controlId(w.auditA1, "A.5.2");
    const c3 = await controlId(w.auditA1, "A.5.3");
    for (const id of [c1, c2, c3]) {
      await adminPool.query("INSERT INTO control_assignments (org_id, tenant_id, audit_control_id, user_id) VALUES ($1,$2,$3,$4)", [w.orgA, w.tA1, id, w.contrib]);
    }
    await adminPool.query("UPDATE audit_controls SET status = 'accepted' WHERE id = $1", [c1]);
    // A control marked not applicable is not counted for the person either.
    await as(w.lead, (c) => c.query("UPDATE audit_controls SET applicable = false, na_justification = 'not in scope' WHERE id = $1", [c3]));
    const rows = await overview.listPeopleProgress(appPool, w.lead);
    const mine = rows.find((r) => r.userId === w.contrib)!;
    expect(mine).toMatchObject({ tenantId: w.tA1, assigned: 2, accepted: 1 });
    expect(rows.find((r) => r.userId === w.viewer)).toMatchObject({ assigned: 0, accepted: 0 });
  });

  it("lists only the client people of the clients the asker can see", async () => {
    const asA2 = await overview.listPeopleProgress(appPool, a2Only);
    expect(asA2.map((r) => r.userId)).toEqual([w.tLead2]);
  });
});

describe("the routes", () => {
  const auth = new FakeTokenVerifier();
  const app = createApp({ pool: appPool, storage: new InMemoryStorageProvider(), scanner: new FakeScanner(), email: new FakeEmailSender(), tokenVerifier: auth, jwtSecret: "test-jwt-secret", appBaseUrl: "https://test.example" });
  const bearer = (id: string) => `Bearer ${auth.issue(id)}`;

  it("GET /tenants/overview answers in camelCase for staff and 403 for a dashboard-only account", async () => {
    const ok = await request(app).get("/tenants/overview").set("Authorization", bearer(w.lead));
    expect(ok.status).toBe(200);
    expect(ok.body[0]).toHaveProperty("peopleActive");
    expect(ok.body[0]).toHaveProperty("waitingForReview");
    expect(ok.body[0].cycle).toHaveProperty("name");
    const no = await request(app).get("/tenants/overview").set("Authorization", bearer(w.dash));
    expect(no.status).toBe(403);
    expect(no.body.error.code).toBe("FORBIDDEN");
  });

  it("GET /people/progress works for staff and is refused for a client person", async () => {
    const ok = await request(app).get("/people/progress").set("Authorization", bearer(w.admin));
    expect(ok.status).toBe(200);
    expect(ok.body[0]).toHaveProperty("assigned");
    const no = await request(app).get("/people/progress").set("Authorization", bearer(w.tLead));
    expect(no.status).toBe(403);
  });

  it("GET /users gives a non-admin only the staff they may see", async () => {
    const res = await request(app).get("/users").set("Authorization", bearer(w.auditor));
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((u) => u.id)).not.toContain(a2Only);
  });

  it("assigning an auditor to a client is refused with the same 403 to everyone but the organisation admin, whoever they name", async () => {
    const put = (as_: string, who: string) => request(app).put(`/tenants/${w.tA1}/auditors/${who}`).set("Authorization", bearer(as_));
    // a colleague they cannot see, a colleague they can, a client's person, the organisation admin, and an id that does not exist
    for (const who of [unassigned, w.auditor, w.tLead, w.admin, "00000000-0000-0000-0000-000000000000"]) {
      for (const asWho of [w.lead, w.auditor, w.readOnly]) {
        const res = await put(asWho, who);
        expect(res.status, `${asWho} naming ${who}`).toBe(403);
        expect(res.body.error.code).toBe("FORBIDDEN");
      }
    }
    // the organisation admin still gets the plain-language reasons
    expect((await put(w.admin, w.admin)).status).toBe(400);
    expect((await put(w.admin, "00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });

  it("without a token neither route answers", async () => {
    expect((await request(app).get("/tenants/overview")).status).toBe(401);
    expect((await request(app).get("/people/progress")).status).toBe(401);
  });
});
