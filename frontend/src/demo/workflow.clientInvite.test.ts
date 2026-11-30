// @vitest-environment node
// "Client leads may invite their own team": one switch for the whole organisation, off until the organisation admin turns it
// on. The same rules the real server's database enforces (migration 018), as a visitor meets them.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_PASSWORD } from "./accounts";
import { auditOf, makeKit, PEOPLE, refusal, tenantNamed, type Kit } from "./testkit";

let kit: Kit;
beforeEach(() => { kit = makeKit(); });
afterEach(() => kit.stop());

const PLAIN = "Your audit firm manages who has access to this client. Ask them to add or change people.";

describe("the switch itself", () => {
  it("is off in a fresh organisation, and says how many client leads it would cover", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    expect(await aoife.getClientPeoplePolicy()).toEqual({ clientLeadsInvite: false, clientLeads: 2 });
  });

  it("only the organisation admin can read or change it", async () => {
    for (const who of [PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan, PEOPLE.priya, PEOPLE.tom]) {
      const api = await kit.as(who);
      expect(await refusal(api.getClientPeoplePolicy())).toMatchObject({ status: 403, code: "FORBIDDEN_ROLE" });
      expect(await refusal(api.setClientLeadsInvite(true))).toMatchObject({ status: 403, code: "FORBIDDEN_ROLE" });
    }
    expect((await (await kit.as(PEOPLE.aoife)).getClientPeoplePolicy()).clientLeadsInvite).toBe(false);
  });

  it("is turned on and off by the organisation admin, and each real change (only) is written to the audit log", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    expect(await aoife.setClientLeadsInvite(true)).toEqual({ clientLeadsInvite: true, clientLeads: 2 });
    await aoife.setClientLeadsInvite(true); // already on: nothing changed, nothing logged
    expect(await aoife.setClientLeadsInvite(false)).toEqual({ clientLeadsInvite: false, clientLeads: 2 });
    const log = (await aoife.listAuditLog()).filter((e) => e.action === "org.client_invite_policy_changed");
    expect(log.map((e) => e.change)).toEqual([{ from: true, to: false }, { from: false, to: true }]); // newest first, as the log is shown
  });

  it("wants a plain on or off", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    expect(await refusal(aoife.setClientLeadsInvite("yes" as never))).toMatchObject({ status: 400 });
    expect(await refusal(aoife.setClientLeadsInvite(undefined as never))).toMatchObject({ status: 400 });
  });
});

describe("while it is off (the default)", () => {
  it("a client lead can't invite, change or switch off anybody, and is told so plainly", async () => {
    const priya = await kit.as(PEOPLE.priya);
    const bw = await tenantNamed(priya, "Brightwave");
    const tom = (await priya.listTenantUsers(bw.id)).find((u) => u.email === PEOPLE.tom)!;
    expect(await refusal(priya.inviteTenantUser(bw.id, "new.hire@brightwave.example", "contributor"))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE", message: PLAIN });
    expect(await refusal(priya.setUserAccess(tom.id, { role: "viewer" }))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    expect(await refusal(priya.disableUser(tom.id))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    expect(await refusal(priya.reactivateUser(tom.id))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    expect(await refusal(priya.resendInvite(tom.id))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    expect((await priya.listTenantUsers(bw.id)).find((u) => u.id === tom.id)).toMatchObject({ role: "contributor", status: "active" });
  });

  it("the screens are told, so they hide what the person can't do; the firm's people are not affected", async () => {
    expect((await (await kit.as(PEOPLE.priya)).getMyAccess()).denied).toEqual(["manage_people"]);
    expect((await (await kit.as(PEOPLE.colm)).getMyAccess()).denied).toEqual(["manage_people"]);
    for (const who of [PEOPLE.aoife, PEOPLE.declan, PEOPLE.tom]) expect((await (await kit.as(who)).getMyAccess()).denied).toEqual([]);
  });

  it("a lead who also has a role that takes 'manage people' away is told once, not twice", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const role = await aoife.createRole({ name: "Lead without people", baseRole: "tenant_lead", denied: ["manage_people"] });
    const priyaId = (await aoife.listTenantUsers((await tenantNamed(aoife, "Brightwave")).id)).find((u) => u.email === PEOPLE.priya)!.id;
    await aoife.setUserAccess(priyaId, { customRoleId: role.id });
    expect((await (await kit.as(PEOPLE.priya)).getMyAccess()).denied).toEqual(["manage_people"]);
  });

  it("the firm still adds and manages a client's people: the organisation admin, and a lead auditor assigned to that client", async () => {
    const declan = await kit.as(PEOPLE.declan);
    const bw = await tenantNamed(declan, "Brightwave");
    expect(await declan.inviteTenantUser(bw.id, "one@brightwave.example", "contributor")).toMatchObject({ status: "invited" });
    const aoife = await kit.as(PEOPLE.aoife);
    expect(await aoife.inviteTenantUser(bw.id, "two@brightwave.example", "viewer")).toMatchObject({ status: "invited" });
  });

  it("people who were already invited keep their access, and the lead keeps everything else they do", async () => {
    const tom = await kit.as(PEOPLE.tom);
    expect((await tom.getMyAccess()).denied).toEqual([]);
    const priya = await kit.as(PEOPLE.priya);
    const bw = await tenantNamed(priya, "Brightwave");
    expect((await priya.listTenantUsers(bw.id)).map((u) => u.email)).toContain(PEOPLE.tom); // they can still see their team
  });

  it("a client lead keeps everything else they do: giving a control to someone is untouched", async () => {
    const priya = await kit.as(PEOPLE.priya);
    const bw = await tenantNamed(priya, "Brightwave");
    const audit = await auditOf(priya, "Brightwave", "open");
    const ctl = (await priya.listControls(audit.id)).find((c) => c.kind === "annex" && c.applicable)!;
    const lena = (await priya.listTenantUsers(bw.id)).find((u) => u.email === PEOPLE.lena)!;
    expect(await priya.assignControl(ctl.id, lena.id)).toMatchObject({ controlId: ctl.id });
  });

  it("a restricted lead auditor is refused in the ordinary way, not with the client lead's message", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const role = await aoife.createRole({ name: "Lead without people", baseRole: "lead_auditor", denied: ["manage_people"] });
    const declanId = (await aoife.listOrgUsers()).find((u) => u.email === PEOPLE.declan)!.id;
    await aoife.setUserAccess(declanId, { customRoleId: role.id });
    const declan = await kit.as(PEOPLE.declan);
    const bw = await tenantNamed(declan, "Brightwave");
    const refused = await refusal(declan.inviteTenantUser(bw.id, "x@brightwave.example", "contributor"));
    expect(refused.status).toBe(403);
    expect(refused.code).not.toBe("FIRM_MANAGES_PEOPLE");
  });

  it("turning it off takes effect on the very next request, with no sign-out needed", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    await aoife.setClientLeadsInvite(true);
    const priya = await kit.as(PEOPLE.priya);
    const bw = await tenantNamed(priya, "Brightwave");
    await priya.inviteTenantUser(bw.id, "first@brightwave.example", "contributor");
    await aoife.setClientLeadsInvite(false);
    expect(await refusal(priya.inviteTenantUser(bw.id, "second@brightwave.example", "contributor"))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
    expect((await priya.getMyAccess()).denied).toEqual(["manage_people"]);
    expect((await priya.listTenantUsers(bw.id)).map((u) => u.email)).toContain("first@brightwave.example"); // the person already invited stays
  });
});

describe("while it is on", () => {
  beforeEach(async () => { await (await kit.as(PEOPLE.aoife)).setClientLeadsInvite(true); });

  it("a client lead can invite, change and switch off the people at their own client, and is no longer told they can't", async () => {
    const priya = await kit.as(PEOPLE.priya);
    expect((await priya.getMyAccess()).denied).toEqual([]);
    const bw = await tenantNamed(priya, "Brightwave");
    const invited = await priya.inviteTenantUser(bw.id, "new.hire@brightwave.example", "contributor");
    expect(await priya.resendInvite(invited.id)).toEqual({ id: invited.id });
    const tom = (await priya.listTenantUsers(bw.id)).find((u) => u.email === PEOPLE.tom)!;
    expect(await priya.setUserAccess(tom.id, { role: "viewer" })).toMatchObject({ role: "viewer" });
    expect(await priya.disableUser(tom.id)).toMatchObject({ status: "disabled" });
    expect(await priya.reactivateUser(tom.id)).toMatchObject({ status: "active" });
  });

  it("but only their own client's people, only the three client roles, and never a firm restriction", async () => {
    const priya = await kit.as(PEOPLE.priya);
    const bw = await tenantNamed(priya, "Brightwave");
    expect(await refusal(priya.inviteTenantUser(bw.id, "boss@brightwave.example", "tenant_lead"))).toMatchObject({ status: 403 });
    const colm = await kit.as(PEOPLE.colm);
    const corran = await tenantNamed(colm, "Corran");
    expect(await refusal(colm.inviteTenantUser(bw.id, "x@brightwave.example", "contributor"))).toMatchObject({ status: 404 }); // not their client
    expect(await colm.inviteTenantUser(corran.id, "y@corran.example", "viewer")).toMatchObject({ status: "invited" });
    const ines = (await colm.listTenantUsers(corran.id)).find((u) => u.email === PEOPLE.ines)!;
    // another client's lead can't reach Brightwave's people either
    const tom = (await priya.listTenantUsers(bw.id)).find((u) => u.email === PEOPLE.tom)!;
    expect(await refusal(colm.disableUser(tom.id))).toMatchObject({ status: 404 });
    expect(ines.status).toBe("active");
  });

  it("another client lead is out of reach (leads are made and changed by the firm)", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    const second = await aoife.inviteTenantUser(bw.id, "second.lead@brightwave.example", "tenant_lead");
    const priya = await kit.as(PEOPLE.priya);
    expect(await refusal(priya.disableUser(second.id))).toMatchObject({ status: 404 });
    expect(await refusal(priya.setUserAccess(second.id, { role: "viewer" }))).toMatchObject({ status: 403 });
  });

  it("a lead added later is covered too, with nothing set up for them, and the switch governs them as it does everyone", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    kit.backend.state.users.push({
      id: "later-lead", email: "later.lead@brightwave.example", fullName: "Later Lead", role: "tenant_lead", status: "active", tenantId: bw.id,
      password: DEMO_PASSWORD, failedLogins: 0, lockedUntil: null, sessionEpoch: 0, mfa: null,
    });
    expect((await aoife.getClientPeoplePolicy()).clientLeads).toBe(3);
    const later = await kit.as("later.lead@brightwave.example");
    expect(await later.inviteTenantUser(bw.id, "helper@brightwave.example", "contributor")).toMatchObject({ status: "invited" });
    await aoife.setClientLeadsInvite(false);
    expect(await refusal(later.inviteTenantUser(bw.id, "helper2@brightwave.example", "contributor"))).toMatchObject({ status: 403, code: "FIRM_MANAGES_PEOPLE" });
  });
});
