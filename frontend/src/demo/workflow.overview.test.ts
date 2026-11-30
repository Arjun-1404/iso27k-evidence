// @vitest-environment node
// Who sees which staff and which clients, and the Tenants overview, as a visitor to the demo meets them. The same rules
// the real server's database enforces (migration 017 for the staff list; services/overview.ts for the overview).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_PASSWORD } from "./accounts";
import { auditOf, makeKit, PEOPLE, refusal, tenantNamed, type Kit } from "./testkit";

let kit: Kit;
beforeEach(() => { kit = makeKit(); });
afterEach(() => kit.stop());

const emails = (list: { email: string }[]) => list.map((u) => u.email).sort();
const NIAMH = "niamh.kelly@harbourview.example"; // invited auditor with no client yet

describe("the firm's staff list", () => {
  it("the organisation admin sees every member of staff", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    expect(emails(await aoife.listOrgUsers())).toEqual(emails([PEOPLE.aoife, PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan, NIAMH].map((email) => ({ email }))));
  });

  it("everyone else sees themselves, the organisation admin and the colleagues who share a client with them, and no one else", async () => {
    // Brightwave: Declan, Maeve, Ronan. Corran: Declan only. Niamh: no client yet.
    expect(emails(await (await kit.as(PEOPLE.maeve)).listOrgUsers())).toEqual(emails([PEOPLE.aoife, PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan].map((email) => ({ email }))));
    expect(emails(await (await kit.as(PEOPLE.declan)).listOrgUsers())).toEqual(emails([PEOPLE.aoife, PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan].map((email) => ({ email }))));
  });

  it("a colleague with no client in common stays out of sight until a client is shared", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const corran = await tenantNamed(aoife, "Corran");
    const maeve = await kit.as(PEOPLE.maeve);
    // Maeve works on Brightwave only; give Niamh Corran, which Maeve does not have: still not shared
    const niamhId = (await aoife.listOrgUsers()).find((u) => u.email === NIAMH)!.id;
    await aoife.assignAuditor(corran.id, niamhId);
    expect(emails(await maeve.listOrgUsers())).not.toContain(NIAMH);
    // Give Niamh Brightwave too: now they share a client
    const brightwave = await tenantNamed(aoife, "Brightwave");
    await aoife.assignAuditor(brightwave.id, niamhId);
    expect(emails(await maeve.listOrgUsers())).toContain(NIAMH);
  });

  it("assigning an auditor to a client is refused with the same 403 to everyone but the organisation admin, whoever they name", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    const staff = await aoife.listOrgUsers();
    const niamh = staff.find((u) => u.email === NIAMH)!.id;
    for (const who of [PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan]) {
      const api = await kit.as(who);
      for (const target of [niamh, staff.find((u) => u.email === PEOPLE.aoife)!.id, "00000000-0000-4000-8000-00000000ffff"]) {
        expect(await refusal(api.assignAuditor(bw.id, target)), `${who} naming ${target}`).toMatchObject({ status: 403 });
      }
    }
    // the organisation admin still gets the plain-language reasons
    expect(await refusal(aoife.assignAuditor(bw.id, staff.find((u) => u.email === PEOPLE.aoife)!.id))).toMatchObject({ status: 400 });
    expect(await refusal(aoife.assignAuditor(bw.id, "00000000-0000-4000-8000-00000000ffff"))).toMatchObject({ status: 404 });
  });

  it("the client's own people see no staff at all", async () => {
    expect(await (await kit.as(PEOPLE.priya)).listOrgUsers()).toEqual([]);
    expect(await (await kit.as(PEOPLE.tom)).listOrgUsers()).toEqual([]);
  });

  it("a client's people are still listed for the staff who can see that client, and only them", async () => {
    const maeve = await kit.as(PEOPLE.maeve);
    const bw = await tenantNamed(maeve, "Brightwave");
    expect(emails(await maeve.listTenantUsers(bw.id))).toContain(PEOPLE.priya);
    const ronan = await kit.as(PEOPLE.ronan);
    expect(await ronan.listTenants().then((l) => l.map((t) => t.name))).toEqual(["Brightwave Software Ltd"]); // Ronan: Brightwave only
  });
});

describe("the Tenants overview", () => {
  it("shows each client the person can see, with the same numbers as that client's dashboard", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const rows = await aoife.tenantOverview();
    expect(rows.map((r) => r.name)).toEqual(["Brightwave Software Ltd", "Corran Logistics", "Old Mill Foods"]);
    for (const name of ["Brightwave", "Corran"]) {
      const row = rows.find((r) => r.name.startsWith(name))!;
      const audit = await auditOf(aoife, name, "open");
      const dash = await aoife.getDashboard(audit.id);
      expect(row.cycle).toMatchObject({ id: audit.id, status: "in_progress" });
      expect(row).toMatchObject({ applicable: dash.applicable, accepted: dash.accepted, overdue: dash.overdue, notDone: dash.applicable - dash.accepted });
      expect(row.completionPct).toBeCloseTo(dash.completionPct, 5);
      expect(row.notDone + row.accepted).toBe(row.applicable); // nothing counted twice or lost
    }
  });

  it("opens a client with two cycles on the one still in progress, and says there is another", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Brightwave"))!;
    expect(bw.cyclesTotal).toBe(2);
    expect(bw.cycle!.status).toBe("in_progress");
  });

  it("an archived client with no cycle has no numbers, and its people are not counted as active", async () => {
    const old = (await (await kit.as(PEOPLE.aoife)).tenantOverview()).find((r) => r.name.startsWith("Old Mill"))!;
    expect(old).toMatchObject({ status: "archived", cycle: null, cyclesTotal: 0, applicable: 0, accepted: 0, notDone: 0, overdue: 0, waitingForReview: 0, completionPct: 0, peopleActive: 0, peopleInvited: 0 });
  });

  it("counts a client's active and invited people separately", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    await aoife.inviteTenantUser(bw.id, "new.person@brightwave.example", "viewer");
    const row = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Brightwave"))!;
    expect(row).toMatchObject({ peopleActive: 4, peopleInvited: 1 });
  });

  it("each person sees only the clients they are assigned to", async () => {
    expect((await (await kit.as(PEOPLE.declan)).tenantOverview()).map((r) => r.name)).toEqual(["Brightwave Software Ltd", "Corran Logistics"]);
    expect((await (await kit.as(PEOPLE.maeve)).tenantOverview()).map((r) => r.name)).toEqual(["Brightwave Software Ltd"]);
    expect((await (await kit.as(PEOPLE.ronan)).tenantOverview()).map((r) => r.name)).toEqual(["Brightwave Software Ltd"]);
  });

  it("is refused to the client's people, as the real server refuses it", async () => {
    for (const who of [PEOPLE.priya, PEOPLE.tom, PEOPLE.sam]) {
      const api = await kit.as(who);
      expect(await refusal(api.tenantOverview())).toMatchObject({ status: 403 });
      expect(await refusal(api.peopleProgress())).toMatchObject({ status: 403 });
    }
  });

  it("is refused to a dashboard-only member of staff, and offered to every other firm role", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    await aoife.inviteAuditorUser("dash.only@harbourview.example", "dashboard_only");
    // An invited person can't sign in until they accept; make this one an active member of staff directly, as accepting would.
    const dashOnly = kit.backend.state.users.find((u) => u.email === "dash.only@harbourview.example")!;
    expect(dashOnly.role).toBe("dashboard_only");
    dashOnly.status = "active"; dashOnly.password = DEMO_PASSWORD;
    const dash = await kit.as(dashOnly.email);
    expect(await refusal(dash.tenantOverview())).toMatchObject({ status: 403 });
    expect(await refusal(dash.peopleProgress())).toMatchObject({ status: 403 });
    for (const who of [PEOPLE.aoife, PEOPLE.declan, PEOPLE.maeve, PEOPLE.ronan]) {
      const api = await kit.as(who);
      await expect(api.tenantOverview()).resolves.toBeDefined();
      await expect(api.peopleProgress()).resolves.toBeDefined();
    }
  });

  it("a client that gets a new, closed cycle only is shown at that cycle, marked closed", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const corran = await tenantNamed(aoife, "Corran");
    const open = await auditOf(aoife, "Corran", "open");
    await aoife.closeAudit(open.id);
    const row = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Corran"))!;
    expect(row.cycle).toMatchObject({ id: open.id, status: "closed" });
    expect(row.tenantId).toBe(corran.id);
  });
});

describe("which cycle a client is shown at", () => {
  const TEMPLATE = async (api: Awaited<ReturnType<Kit["as"]>>) => (await api.listTemplates())[0].id;

  it("the newest cycle still in progress, not an older one, and a person's progress follows it", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    kit.clock.now += 60_000; // a later moment, so the new cycle is the newest
    const newer = await aoife.createAudit(bw.id, await TEMPLATE(aoife), "Newer cycle");
    const row = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Brightwave"))!;
    expect(row.cycle).toMatchObject({ id: newer.id, name: "Newer cycle", status: "in_progress" });
    expect(row.cyclesTotal).toBe(3);
    // nothing has been given to anyone in the new cycle yet, so no one has anything assigned in it
    const progress = (await aoife.peopleProgress()).filter((p) => p.tenantId === bw.id);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((p) => p.assigned === 0 && p.accepted === 0)).toBe(true);
  });

  it("an older cycle still in progress, rather than a newer one that was closed", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const bw = await tenantNamed(aoife, "Brightwave");
    const open = await auditOf(aoife, "Brightwave", "open");
    kit.clock.now += 60_000;
    const newer = await aoife.createAudit(bw.id, await TEMPLATE(aoife), "Newer, then closed");
    await aoife.closeAudit(newer.id);
    const row = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Brightwave"))!;
    expect(row.cycle).toMatchObject({ id: open.id, status: "in_progress" });
  });

  it("when every cycle is closed, the newest closed one", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const open = await auditOf(aoife, "Brightwave", "open");
    await aoife.closeAudit(open.id);
    const row = (await aoife.tenantOverview()).find((r) => r.name.startsWith("Brightwave"))!;
    expect(row.cycle).toMatchObject({ id: open.id, status: "closed" }); // 2026 closed now; the 2025 one is older
  });
});

describe("how far each client person has got", () => {
  it("counts the controls given to a person in the client's current cycle, and how many of those are accepted", async () => {
    const tom = await kit.as(PEOPLE.tom);
    const audit = await auditOf(tom, "Brightwave", "open");
    const mine = (await tom.listControls(audit.id)).filter((c) => c.applicable);
    const aoife = await kit.as(PEOPLE.aoife);
    const row = (await aoife.peopleProgress()).find((p) => p.email === PEOPLE.tom)!;
    expect(mine.length).toBeGreaterThan(0);
    expect(row).toMatchObject({ assigned: mine.length, accepted: mine.filter((c) => c.status === "accepted").length, role: "contributor", status: "active" });
  });

  it("lists people only for the clients the asker can see", async () => {
    const maeve = await kit.as(PEOPLE.maeve);
    const people = await maeve.peopleProgress();
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((p) => !p.email.endsWith("@corran.example"))).toBe(true);
    const declan = await kit.as(PEOPLE.declan);
    expect((await declan.peopleProgress()).some((p) => p.email === PEOPLE.colm)).toBe(true);
  });

  it("a person with nothing assigned shows zero of zero", async () => {
    const aoife = await kit.as(PEOPLE.aoife);
    const sam = (await aoife.peopleProgress()).find((p) => p.email === PEOPLE.sam)!;
    expect(sam).toMatchObject({ assigned: 0, accepted: 0 });
  });
});
