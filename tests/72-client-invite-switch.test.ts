import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { adminPool, appPool, as, denied, makeWorld, controlId, assignContributor, type World } from "./helpers.ts";
import { createApp } from "../src/http/app.ts";
import { InMemoryStorageProvider } from "../src/storage/inMemoryProvider.ts";
import { FakeScanner } from "../src/scan/types.ts";
import { FakeEmailSender } from "../src/email/types.ts";
import { FakeTokenVerifier } from "../src/auth/types.ts";
import * as users from "../src/services/users.ts";
import * as orgs from "../src/services/orgs.ts";
import { AppError } from "../src/errors.ts";

// Migration 018: one switch for the whole organisation, "client leads may invite their own team". OFF unless the
// organisation admin turns it on. The test worlds (helpers.makeWorld) start with it ON, because most tests are about what a
// client lead does once the firm has allowed it; the first test below builds an organisation the way a real one starts.

let w: World;
let seq = 0;
const RLS = /row-level security/;

beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await adminPool.end(); await appPool.end(); });

const setSwitch = (org: string, on: boolean) => adminPool.query("UPDATE orgs SET client_leads_invite=$2 WHERE id=$1", [org, on]);
const flag = async (org: string) => (await adminPool.query("SELECT client_leads_invite AS f FROM orgs WHERE id=$1", [org])).rows[0].f as boolean;
const logRows = async (org: string) =>
  (await adminPool.query("SELECT actor_id, entity_id, change FROM audit_log WHERE org_id=$1 AND action='org.client_invite_policy_changed' ORDER BY seq", [org])).rows;
const mkPerson = async (role: string, status = "active", tenant = w.tA1, org = w.orgA) =>
  (await adminPool.query("INSERT INTO users (org_id, tenant_id, email, full_name, role, status) VALUES ($1,$2,$3,'X',$4,$5) RETURNING id",
    [org, tenant, `${role}-${++seq}@${tenant === w.tB1 ? "b1" : tenant === w.tA2 ? "a2" : "a1"}-${w.tag}.test`, role, status])).rows[0].id as string;
const inviteSql = (email: string, role = "contributor", tenant = w.tA1, org = w.orgA) =>
  (c: import("pg").PoolClient) => c.query("INSERT INTO users (org_id, tenant_id, email, role) VALUES ($1,$2,$3,$4)", [org, tenant, email, role]);
const freshEmail = () => `new-${++seq}@a1-${w.tag}.test`;
/** How many active client leads organisation A has right now (other tests add some, so nothing here assumes a fixed number). */
const activeLeads = async () => (await adminPool.query("SELECT count(*)::int n FROM users WHERE org_id=$1 AND role='tenant_lead' AND status='active'", [w.orgA])).rows[0].n as number;

beforeEach(async () => { await setSwitch(w.orgA, false); await setSwitch(w.orgB, true); });

describe("the setting", () => {
  it("is OFF for an organisation created the ordinary way", async () => {
    const id = (await adminPool.query("INSERT INTO orgs (name, allowed_domains) VALUES ($1,$2) RETURNING id, client_leads_invite", [`Fresh ${w.tag}`, [`fresh-${w.tag}.test`]]));
    expect(id.rows[0].client_leads_invite).toBe(false);
  });

  it("cannot be written to directly, by anyone, only through the function", async () => {
    await denied(as(w.admin, (c) => c.query("UPDATE orgs SET client_leads_invite=true WHERE id=$1", [w.orgA])), /permission denied/);
    await denied(as(w.tLead, (c) => c.query("UPDATE orgs SET client_leads_invite=true WHERE id=$1", [w.orgA])), /permission denied/);
    expect(await flag(w.orgA)).toBe(false);
  });

  it("is read through a function that answers the organisation admin and nobody else", async () => {
    const asAdmin = (await as(w.admin, (c) => c.query("SELECT * FROM client_people_policy_get()"))).rows;
    expect(asAdmin).toEqual([{ out_client_leads_invite: false, out_client_leads: await activeLeads() }]);
    for (const who of [w.lead, w.auditor, w.readOnly, w.dash, w.tLead, w.contrib, w.viewer, w.tDash]) {
      expect((await as(who, (c) => c.query("SELECT * FROM client_people_policy_get()"))).rowCount).toBe(0);
    }
  });

  it("counts only active client leads, in this organisation only", async () => {
    const before = (await as(w.admin, (c) => c.query("SELECT out_client_leads FROM client_people_policy_get()"))).rows[0].out_client_leads as number;
    await mkPerson("tenant_lead", "disabled");
    await mkPerson("tenant_lead", "invited");
    await mkPerson("contributor");
    await mkPerson("tenant_lead", "active", w.tB1, w.orgB); // the other organisation's
    expect((await as(w.admin, (c) => c.query("SELECT out_client_leads FROM client_people_policy_get()"))).rows[0].out_client_leads).toBe(before);
    await mkPerson("tenant_lead");
    expect((await as(w.admin, (c) => c.query("SELECT out_client_leads FROM client_people_policy_get()"))).rows[0].out_client_leads).toBe(before + 1);
  });
});

describe("changing it", () => {
  it("the organisation admin turns it on and off; each real change is logged once with who did it and from/to", async () => {
    const before = (await logRows(w.orgA)).length;
    expect((await as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(true) AS changed"))).rows[0].changed).toBe(true);
    expect(await flag(w.orgA)).toBe(true);
    expect((await as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(true) AS changed"))).rows[0].changed).toBe(false); // already on
    expect((await as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(false) AS changed"))).rows[0].changed).toBe(true);
    expect(await flag(w.orgA)).toBe(false);
    const rows = (await logRows(w.orgA)).slice(before);
    expect(rows).toEqual([
      { actor_id: w.admin, entity_id: w.orgA, change: { from: false, to: true } },
      { actor_id: w.admin, entity_id: w.orgA, change: { from: true, to: false } },
    ]);
  });

  it("nobody but an organisation admin can: not a lead auditor, not staff, not a client lead", async () => {
    const logged = (await logRows(w.orgA)).length;
    for (const who of [w.lead, w.auditor, w.readOnly, w.dash, w.tLead, w.contrib, w.tDash]) {
      await denied(as(who, (c) => c.query("SELECT org_set_client_leads_invite(true)")), /FORBIDDEN_ROLE: Only an organisation admin can change whether client leads/);
    }
    expect(await flag(w.orgA)).toBe(false);
    expect((await logRows(w.orgA)).length).toBe(logged); // nothing was written
  });

  it("an organisation admin changes their own organisation and never another's", async () => {
    await as(w.adminB, (c) => c.query("SELECT org_set_client_leads_invite(false)"));
    expect(await flag(w.orgB)).toBe(false);
    expect(await flag(w.orgA)).toBe(false);
    await as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(true)"));
    expect(await flag(w.orgA)).toBe(true);
    expect(await flag(w.orgB)).toBe(false); // org B was switched off just above, and org A's admin did not touch it
    expect((await logRows(w.orgB)).map((r) => r.actor_id)).toEqual([w.adminB]);
  });

  it("wants a real answer, not nothing", async () => {
    await denied(as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(NULL)")), /VALIDATION: Choose on or off\./);
  });

  it("a disabled organisation admin can't", async () => {
    const gone = (await adminPool.query("INSERT INTO users (org_id, email, role, status) VALUES ($1,$2,'org_admin','disabled') RETURNING id", [w.orgA, `gone-${w.tag}@audit-a-${w.tag}.test`])).rows[0].id as string;
    await denied(as(gone, (c) => c.query("SELECT org_set_client_leads_invite(true)")), /FORBIDDEN_ROLE/);
  });
});

describe("while it is off, the database refuses a client lead", () => {
  it("cannot invite anybody, of any client role", async () => {
    for (const role of ["contributor", "viewer", "tenant_dashboard"]) await denied(as(w.tLead, inviteSql(freshEmail(), role)), RLS);
  });

  it("cannot switch a person off or on, change their role, or reissue their invite", async () => {
    const victim = await mkPerson("contributor");
    const pending = await mkPerson("viewer", "invited");
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [victim]))).rowCount).toBe(0);
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET role='viewer' WHERE id=$1", [victim]))).rowCount).toBe(0);
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET invite_token_hash='x', invite_token_expires_at=now() + interval '1 day' WHERE id=$1", [pending]))).rowCount).toBe(0);
    const row = (await adminPool.query("SELECT status, role FROM users WHERE id=$1", [victim])).rows[0];
    expect(row).toEqual({ status: "active", role: "contributor" });
  });

  it("is told so through app_access, once", async () => {
    expect((await as(w.tLead, (c) => c.query("SELECT * FROM app_access()"))).rows).toEqual([{ out_role: "tenant_lead", out_custom_role_id: null, out_custom_role_name: null, out_denied: ["manage_people"] }]);
    expect((await as(w.tLead2, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual(["manage_people"]);
  });

  it("is told so once even when its own role takes the ability away as well", async () => {
    const role = (await adminPool.query("INSERT INTO custom_roles (org_id, name, base_role, denied) VALUES ($1,$2,'tenant_lead','{manage_people,comment}') RETURNING id", [w.orgA, `lead-${w.tag}-${++seq}`])).rows[0].id as string;
    const lead = await mkPerson("tenant_lead");
    await adminPool.query("UPDATE users SET custom_role_id=$2 WHERE id=$1", [lead, role]);
    expect((await as(lead, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual(["manage_people", "comment"]);
  });

  it("covers a lead added later, with no custom role and nothing set up for them", async () => {
    const later = await mkPerson("tenant_lead");
    await denied(as(later, inviteSql(freshEmail())), RLS);
    expect((await as(later, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual(["manage_people"]);
  });

  it("does not take away anything else a client lead does: assigning controls, seeing the team, and everything else stays", async () => {
    const ctl = await controlId(w.auditA1, "A.5.20");
    await assignContributor(w, ctl); // control_assignments insert as the lead: assign_controls is untouched
    expect((await adminPool.query("SELECT 1 FROM control_assignments WHERE audit_control_id=$1 AND user_id=$2", [ctl, w.contrib])).rowCount).toBe(1);
    const team = (await as(w.tLead, (c) => c.query("SELECT id FROM users WHERE tenant_id=$1", [w.tA1]))).rows.map((r) => r.id);
    expect(team).toEqual(expect.arrayContaining([w.tLead, w.contrib, w.viewer, w.tDash]));
  });

  it("does not stop the firm: the organisation admin and a lead auditor assigned to the client still invite and manage its people", async () => {
    await as(w.admin, inviteSql(freshEmail()));
    await as(w.lead, inviteSql(freshEmail(), "viewer"));
    const victim = await mkPerson("contributor");
    expect((await as(w.lead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [victim]))).rowCount).toBe(1);
    expect((await as(w.admin, (c) => c.query("UPDATE users SET status='active' WHERE id=$1", [victim]))).rowCount).toBe(1);
  });

  it("does not stop anyone who is not a client lead: the custom-role rule is unchanged for staff", async () => {
    const role = (await adminPool.query("INSERT INTO custom_roles (org_id, name, base_role, denied) VALUES ($1,$2,'lead_auditor','{manage_people}') RETURNING id", [w.orgA, `lead-${w.tag}-${++seq}`])).rows[0].id as string;
    const restricted = (await adminPool.query("INSERT INTO users (org_id, email, role, status, custom_role_id) VALUES ($1,$2,'lead_auditor','active',$3) RETURNING id", [w.orgA, `r-${seq}@audit-a-${w.tag}.test`, role])).rows[0].id as string;
    await adminPool.query("INSERT INTO auditor_assignments (org_id, user_id, tenant_id) VALUES ($1,$2,$3)", [w.orgA, restricted, w.tA1]);
    await denied(as(restricted, inviteSql(freshEmail())), RLS);
    expect((await as(w.lead, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual([]);
    expect((await as(w.contrib, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual([]);
  });

  it("does not remove anybody who was already invited: they keep their access, and still see their team", async () => {
    expect((await as(w.contrib, (c) => c.query("SELECT 1 FROM users WHERE id=$1 AND status='active'", [w.contrib]))).rowCount).toBe(1);
    const mine = (await as(w.tLead, (c) => c.query("SELECT id FROM users WHERE tenant_id=$1 AND status='active'", [w.tA1]))).rows.map((r) => r.id);
    expect(mine).toContain(w.contrib);
  });
});

describe("while it is on, a client lead can, but only for their own client", () => {
  beforeEach(async () => { await setSwitch(w.orgA, true); });

  it("invites, changes and switches off the contributors, viewers and dashboard-only accounts of their own client", async () => {
    for (const role of ["contributor", "viewer", "tenant_dashboard"]) await as(w.tLead, inviteSql(freshEmail(), role));
    const victim = await mkPerson("contributor");
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [victim]))).rowCount).toBe(1);
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET role='viewer' WHERE id=$1", [victim]))).rowCount).toBe(1);
    expect((await as(w.tLead, (c) => c.query("SELECT out_denied FROM app_access()"))).rows[0].out_denied).toEqual([]);
  });

  it("still not another lead, not another client, not the firm's staff", async () => {
    await denied(as(w.tLead, inviteSql(freshEmail(), "tenant_lead")), RLS);
    await denied(as(w.tLead, inviteSql(`x-${++seq}@a2-${w.tag}.test`, "contributor", w.tA2)), RLS);
    const otherLead = await mkPerson("tenant_lead");
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [otherLead]))).rowCount).toBe(0);
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [w.auditor]))).rowCount).toBe(0);
    const own = await mkPerson("contributor");
    expect((await as(w.tLead, (c) => c.query("UPDATE users SET status='disabled' WHERE id=$1", [own]))).rowCount).toBe(1); // their own contributor is fine
  });

  it("turning it off again takes effect on the next statement", async () => {
    await as(w.tLead, inviteSql(freshEmail()));
    await as(w.admin, (c) => c.query("SELECT org_set_client_leads_invite(false)"));
    await denied(as(w.tLead, inviteSql(freshEmail())), RLS);
  });

  it("it is per organisation: org A on does not switch org B's leads on, and org B off does not stop org A's", async () => {
    await setSwitch(w.orgB, false);
    await as(w.tLead, inviteSql(freshEmail()));
    await denied(as(w.tLeadB, inviteSql(`b-${++seq}@b1-${w.tag}.test`, "contributor", w.tB1, w.orgB)), RLS);
    await setSwitch(w.orgB, true);
    await setSwitch(w.orgA, false);
    await as(w.tLeadB, inviteSql(`b-${++seq}@b1-${w.tag}.test`, "contributor", w.tB1, w.orgB));
    await denied(as(w.tLead, inviteSql(freshEmail())), RLS);
  });

  it("the firm's custom role can still take the ability away from one lead while the switch is on", async () => {
    const role = (await adminPool.query("INSERT INTO custom_roles (org_id, name, base_role, denied) VALUES ($1,$2,'tenant_lead','{manage_people}') RETURNING id", [w.orgA, `lead-${w.tag}-${++seq}`])).rows[0].id as string;
    const lead = await mkPerson("tenant_lead");
    await adminPool.query("UPDATE users SET custom_role_id=$2 WHERE id=$1", [lead, role]);
    await denied(as(lead, inviteSql(freshEmail())), RLS);
    await as(w.tLead, inviteSql(freshEmail()));
  });

  it("a client lead still can't hand out a firm restriction", async () => {
    const role = (await adminPool.query("INSERT INTO custom_roles (org_id, name, base_role, denied) VALUES ($1,$2,'contributor','{upload}') RETURNING id", [w.orgA, `c-${w.tag}-${++seq}`])).rows[0].id as string;
    await denied(as(w.tLead, (c) => c.query("INSERT INTO users (org_id, tenant_id, email, role, custom_role_id) VALUES ($1,$2,$3,'contributor',$4)", [w.orgA, w.tA1, freshEmail(), role])), /FORBIDDEN_ROLE: only the audit firm/);
  });
});

function http() {
  const auth = new FakeTokenVerifier();
  const email = new FakeEmailSender();
  const app = createApp({ pool: appPool, storage: new InMemoryStorageProvider(), scanner: new FakeScanner(), email, tokenVerifier: auth, jwtSecret: "test-jwt-secret", appBaseUrl: "https://test.example" });
  const hdr = (u: string) => ({ Authorization: `Bearer ${auth.issue(u)}` });
  return { app, hdr };
}

describe("over HTTP", () => {
  const { app, hdr } = http();
  const invite = (who: string, body: object = { email: freshEmail(), role: "contributor" }) => request(app).post(`/tenants/${w.tA1}/users`).set(hdr(who)).send(body);

  it("GET and PUT /org/client-people-policy: organisation admin only, off to start with, and a change comes back as the new state", async () => {
    let res = await request(app).get("/org/client-people-policy").set(hdr(w.admin));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ clientLeadsInvite: false, clientLeads: await activeLeads() });
    res = await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ clientLeadsInvite: true, clientLeads: await activeLeads() });
    expect(await flag(w.orgA)).toBe(true);
    res = await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: false });
    expect(res.body.clientLeadsInvite).toBe(false);
  });

  it("everyone else gets a plain refusal, to read or to change", async () => {
    for (const who of [w.lead, w.auditor, w.readOnly, w.dash, w.tLead, w.contrib]) {
      let res = await request(app).get("/org/client-people-policy").set(hdr(who));
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: "FORBIDDEN_ROLE", message: "Only an organisation admin can see or change this setting." });
      res = await request(app).put("/org/client-people-policy").set(hdr(who)).send({ clientLeadsInvite: true });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    }
    expect(await flag(w.orgA)).toBe(false);
    expect((await request(app).get("/org/client-people-policy")).status).toBe(401);
  });

  it("wants a true or false, and nothing else, in that field", async () => {
    for (const body of [{}, { clientLeadsInvite: "yes" }, { clientLeadsInvite: 1 }, { clientLeadsInvite: null }, { policy: true }]) {
      const res = await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send(body);
      expect(res.status).toBe(400);
    }
    expect(await flag(w.orgA)).toBe(false);
  });

  it("PATCH /org cannot be used to change it", async () => {
    const res = await request(app).patch("/org").set(hdr(w.admin)).send({ clientLeadsInvite: true });
    expect(res.status).toBe(400);
    expect(await flag(w.orgA)).toBe(false);
    const named = await request(app).patch("/org").set(hdr(w.admin)).send({ name: `Org A renamed ${w.tag}`, clientLeadsInvite: true });
    expect(named.status).toBe(200);
    expect(await flag(w.orgA)).toBe(false);
  });

  it("a client lead who invites while it is off is told in plain words, and nothing is created", async () => {
    const before = (await adminPool.query("SELECT count(*)::int n FROM users WHERE tenant_id=$1", [w.tA1])).rows[0].n;
    const res = await invite(w.tLead);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "FIRM_MANAGES_PEOPLE", message: "Your audit firm manages who has access to this client. Ask them to add or change people." });
    expect((await adminPool.query("SELECT count(*)::int n FROM users WHERE tenant_id=$1", [w.tA1])).rows[0].n).toBe(before);
  });

  it("the same plain refusal for changing someone's access, switching them off or on, and resending an invite", async () => {
    const victim = await mkPerson("contributor");
    const pending = await mkPerson("viewer", "invited");
    const say = { code: "FIRM_MANAGES_PEOPLE", message: "Your audit firm manages who has access to this client. Ask them to add or change people." };
    for (const res of [
      await request(app).patch(`/users/${victim}/access`).set(hdr(w.tLead)).send({ role: "viewer" }),
      await request(app).post(`/users/${victim}/disable`).set(hdr(w.tLead)),
      await request(app).post(`/users/${victim}/reactivate`).set(hdr(w.tLead)),
      await request(app).post(`/users/${pending}/resend-invite`).set(hdr(w.tLead)),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject(say);
    }
    expect((await adminPool.query("SELECT status, role FROM users WHERE id=$1", [victim])).rows[0]).toEqual({ status: "active", role: "contributor" });
  });

  it("/me/access says so, so the screens can hide it; the firm and other roles are told nothing is denied", async () => {
    expect((await request(app).get("/me/access").set(hdr(w.tLead))).body).toEqual({ role: "tenant_lead", customRole: null, denied: ["manage_people"] });
    for (const who of [w.admin, w.lead, w.contrib]) expect((await request(app).get("/me/access").set(hdr(who))).body.denied).toEqual([]);
  });

  it("somebody else who has lost the ability (a lead auditor whose role takes it away) is refused in the ordinary way, not with the client lead's message", async () => {
    const role = (await adminPool.query("INSERT INTO custom_roles (org_id, name, base_role, denied) VALUES ($1,$2,'lead_auditor','{manage_people}') RETURNING id", [w.orgA, `la-${w.tag}-${++seq}`])).rows[0].id as string;
    const restricted = (await adminPool.query("INSERT INTO users (org_id, email, role, status, custom_role_id) VALUES ($1,$2,'lead_auditor','active',$3) RETURNING id", [w.orgA, `la-${seq}@audit-a-${w.tag}.test`, role])).rows[0].id as string;
    await adminPool.query("INSERT INTO auditor_assignments (org_id, user_id, tenant_id) VALUES ($1,$2,$3)", [w.orgA, restricted, w.tA1]);
    const res = await invite(restricted);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "FORBIDDEN", message: "You don't have access to do that." });
  });

  it("the firm still can: the organisation admin and an assigned lead auditor invite, and a lead auditor can resend", async () => {
    expect((await invite(w.admin)).status).toBe(201);
    const res = await invite(w.lead, { email: freshEmail(), role: "viewer" });
    expect(res.status).toBe(201);
    expect((await request(app).post(`/users/${res.body.id}/resend-invite`).set(hdr(w.lead))).status).toBe(200);
  });

  it("once the organisation admin turns it on, a client lead can do all of it for their own client, over the same endpoints", async () => {
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: true });
    const made = await invite(w.tLead, { email: freshEmail(), role: "contributor" });
    expect(made.status).toBe(201);
    expect((await request(app).post(`/users/${made.body.id}/resend-invite`).set(hdr(w.tLead))).status).toBe(200);
    expect((await request(app).patch(`/users/${made.body.id}/access`).set(hdr(w.tLead)).send({ role: "viewer" })).body).toMatchObject({ role: "viewer" });
    expect((await request(app).post(`/users/${made.body.id}/disable`).set(hdr(w.tLead))).body).toMatchObject({ status: "disabled" });
    expect((await request(app).post(`/users/${made.body.id}/reactivate`).set(hdr(w.tLead))).body).toMatchObject({ status: "active" });
    expect((await request(app).get("/me/access").set(hdr(w.tLead))).body.denied).toEqual([]);
    // never a second lead, never another client
    expect((await invite(w.tLead, { email: freshEmail(), role: "tenant_lead" })).status).toBe(403);
    expect((await request(app).post(`/tenants/${w.tA2}/users`).set(hdr(w.tLead)).send({ email: `x@a2-${w.tag}.test`, role: "viewer" })).status).toBe(404);
  });

  it("turning it back off stops the lead on the very next request", async () => {
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: true });
    expect((await invite(w.tLead)).status).toBe(201);
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: false });
    expect((await invite(w.tLead)).status).toBe(403);
  });

  it("each change is in the audit log, with the organisation admin as the actor", async () => {
    const logged = (await logRows(w.orgA)).length;
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: true });
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: true }); // no change: no entry
    await request(app).put("/org/client-people-policy").set(hdr(w.admin)).send({ clientLeadsInvite: false });
    expect((await logRows(w.orgA)).slice(logged)).toEqual([
      { actor_id: w.admin, entity_id: w.orgA, change: { from: false, to: true } },
      { actor_id: w.admin, entity_id: w.orgA, change: { from: true, to: false } },
    ]);
    const shown = (await request(app).get("/audit-log").set(hdr(w.admin))).body as { action: string }[];
    expect(shown.filter((e) => e.action === "org.client_invite_policy_changed").length).toBe((await logRows(w.orgA)).length);
  });
});

describe("the services", () => {
  it("a client lead's plain refusal comes from the service, with its own code", async () => {
    await expect(users.inviteTenantUser(appPool, w.tLead, w.tA1, { email: freshEmail(), role: "contributor" })).rejects.toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    await expect(users.inviteTenantUser(appPool, w.tLead, w.tA1, { email: freshEmail(), role: "contributor" })).rejects.toBeInstanceOf(AppError);
  });

  it("reading the setting as anyone but an organisation admin is refused", async () => {
    await expect(orgs.getClientPeoplePolicy(appPool, w.lead)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN_ROLE" });
    expect(await orgs.getClientPeoplePolicy(appPool, w.admin)).toEqual({ clientLeadsInvite: false, clientLeads: await activeLeads() });
  });
});

describe("the migration file", () => {
  it("says what it does, that it is off by default, and that the column is not in the table grant", () => {
    const sql = fs.readFileSync(path.resolve("db/migrations/018_client_invite_switch.sql"), "utf8");
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n"); // the statements, without the explanation
    expect(code).toMatch(/ADD COLUMN client_leads_invite boolean NOT NULL DEFAULT false/);
    expect(sql).toMatch(/OFF by default/);
    expect(code).not.toMatch(/GRANT UPDATE[^;]*client_leads_invite/i); // only the function may change it
    expect(code).not.toMatch(/UPDATE\s+\([^)]*client_leads_invite/i);
  });
});
