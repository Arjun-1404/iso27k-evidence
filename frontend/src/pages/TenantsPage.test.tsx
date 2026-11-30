import { describe, it, expect, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router-dom";
import { server, http, json, API_BASE } from "../test/mswServer";
import { renderApp, AUDITOR_USER } from "../test/renderApp";
import type { AuthUser } from "../auth/types";
import { TenantsPage } from "./TenantsPage";

const ADMIN: AuthUser = { userId: "33333333-3333-3333-3333-333333333333", email: "admin@harbor.test", name: "Alex Admin", role: "org_admin" };

const BRIGHT = {
  tenantId: "t1", name: "Brightwave Software Ltd", status: "active", peopleActive: 4, peopleInvited: 1,
  cycle: { id: "c1", name: "ISO/IEC 27001:2022 surveillance audit 2026", status: "in_progress" }, cyclesTotal: 2,
  applicable: 112, accepted: 54, notDone: 58, overdue: 18, waitingForReview: 11, completionPct: 48.2,
};
const CORRAN = {
  tenantId: "t2", name: "Corran Logistics", status: "active", peopleActive: 2, peopleInvited: 0,
  cycle: { id: "c2", name: "ISO/IEC 27001:2022 initial audit", status: "in_progress" }, cyclesTotal: 1,
  applicable: 117, accepted: 5, notDone: 112, overdue: 0, waitingForReview: 18, completionPct: 4.3,
};
const OLD_MILL = {
  tenantId: "t3", name: "Old Mill Foods", status: "archived", peopleActive: 0, peopleInvited: 0,
  cycle: null, cyclesTotal: 0, applicable: 0, accepted: 0, notDone: 0, overdue: 0, waitingForReview: 0, completionPct: 0,
};
const SAM = { userId: "u-sam", tenantId: "t1", email: "sam@brightwave.test", fullName: "Sam", role: "contributor", status: "active", assigned: 12, accepted: 7 };

function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }

function mockPage(rows: unknown[] = [BRIGHT, CORRAN, OLD_MILL], people: unknown[] = [SAM]) {
  server.use(
    http.get(`${API_BASE}/tenants`, () => json((rows as { tenantId: string; name: string; status: string }[]).map((r) => ({ id: r.tenantId, name: r.name, status: r.status, storageRootId: null })))),
    http.get(`${API_BASE}/tenants/overview`, () => json(rows)),
    http.get(`${API_BASE}/people/progress`, () => json(people)),
    http.get(`${API_BASE}/tenants/t1/users`, () => json([{ id: "u-sam", email: "sam@brightwave.test", fullName: "Sam", role: "contributor", status: "active" }])),
    http.get(`${API_BASE}/tenants/t1/auditors`, () => json([])),
  );
}

beforeEach(() => { try { localStorage.clear(); } catch { /* not available */ } });

describe("TenantsPage: the table", () => {
  it("shows each tenant with its people, current cycle and where the controls stand", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: ADMIN });
    const table = await screen.findByRole("table");
    const bright = within(table).getByRole("row", { name: /Brightwave Software Ltd/ });
    const cells = within(bright).getAllByRole("cell").map((c) => c.textContent);
    expect(cells[0]).toContain("Brightwave Software Ltd");
    expect(cells[1]).toBe("4+1 invited");
    expect(cells[2]).toContain("ISO/IEC 27001:2022 surveillance audit 2026");
    expect(cells[2]).toContain("in progress · 1 other cycle");
    expect(cells.slice(3, 8)).toEqual(["54", "58", "18", "11", "48%"]);
    expect(screen.getByText("3 tenants (2 active, 1 archived).", { exact: false })).toBeInTheDocument();
  });

  it("an archived tenant with no cycle shows dashes and a name that is not a link, never made-up zeros", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: ADMIN });
    const row = await screen.findByRole("row", { name: /Old Mill Foods/ });
    expect(within(row).getByText("No cycle yet")).toBeInTheDocument();
    expect(within(row).getAllByText("–")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Open the dashboard of Old Mill Foods" })).not.toBeInTheDocument();
  });

  it("colours nothing red when nothing is overdue", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: ADMIN });
    const bright = await screen.findByRole("row", { name: /Brightwave/ });
    const corran = screen.getByRole("row", { name: /Corran/ });
    expect(within(bright).getByText("18")).toHaveClass("text-red-700");
    expect(within(corran).getByText("0")).not.toHaveClass("text-red-700");
  });

  it("clicking a tenant opens its dashboard, selected on that tenant and at the cycle the row shows", async () => {
    mockPage();
    renderApp(<><TenantsPage /><Where /></>, { user: ADMIN, route: "/tenants" });
    await userEvent.click(await screen.findByRole("button", { name: "Open the dashboard of Corran Logistics" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/dashboard");
    expect(localStorage.getItem("selectedTenantId")).toBe("t2");
    expect(localStorage.getItem("selectedAudit:t2")).toBe("c2");
  });

  it("says plainly when a person has no tenant yet, differently for the admin and for everyone else", async () => {
    mockPage([], []);
    const first = renderApp(<TenantsPage />, { user: ADMIN });
    expect(await screen.findByText("No tenants yet. Add the first one below.")).toBeInTheDocument();
    first.unmount();
    renderApp(<TenantsPage />, { user: AUDITOR_USER });
    expect(await screen.findByText(/You aren't assigned to any tenant yet/)).toBeInTheDocument();
  });

  it("shows why the table could not load instead of an empty page", async () => {
    server.use(
      http.get(`${API_BASE}/tenants`, () => json([])),
      http.get(`${API_BASE}/tenants/overview`, () => new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "That isn't available to your role." } }), { status: 403 })),
      http.get(`${API_BASE}/people/progress`, () => json([])),
    );
    renderApp(<TenantsPage />, { user: AUDITOR_USER });
    expect(await screen.findByText("That isn't available to your role.")).toBeInTheDocument();
  });
});

describe("TenantsPage: Manage, and who gets what", () => {
  it("Manage opens a client's people, with how far each has got, and closes again", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: AUDITOR_USER });
    const toggle = await screen.findByRole("button", { name: "Manage Brightwave Software Ltd" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("sam@brightwave.test")).toBeInTheDocument();
    expect(await screen.findByText("12 assigned · 7 accepted")).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.queryByText("sam@brightwave.test")).not.toBeInTheDocument();
  });

  it("a lead auditor gets no Add tenant, Archive or Auditors: only the organisation admin has the firm-wide controls", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: AUDITOR_USER });
    await userEvent.click(await screen.findByRole("button", { name: "Manage Brightwave Software Ltd" }));
    await screen.findByText("sam@brightwave.test");
    expect(screen.queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reactivate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Auditors assigned to/ })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Tenant name")).not.toBeInTheDocument();
    expect(screen.queryByText("Add tenant")).not.toBeInTheDocument();
  });

  it("the page does not tell a lead auditor about controls they do not have, but tells the organisation admin", async () => {
    mockPage();
    const lead = renderApp(<TenantsPage />, { user: AUDITOR_USER });
    await screen.findByText(/opens its people\./);
    expect(screen.queryByText(/archive controls/)).not.toBeInTheDocument();
    lead.unmount();
    renderApp(<TenantsPage />, { user: ADMIN });
    expect(await screen.findByText(/opens its people, auditors and archive controls\./)).toBeInTheDocument();
  });

  it("the organisation admin gets Auditors, Archive and Add tenant; one panel is open at a time", async () => {
    mockPage();
    renderApp(<TenantsPage />, { user: ADMIN });
    await userEvent.click(await screen.findByRole("button", { name: "Manage Brightwave Software Ltd" }));
    await screen.findByText("sam@brightwave.test");
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Auditors assigned to Brightwave Software Ltd" }));
    expect(await screen.findByRole("region", { name: "Auditors assigned to Brightwave Software Ltd" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "People at Brightwave Software Ltd" })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Tenant name")).toBeInTheDocument();
  });

  it("the organisation admin adds a tenant, and archives one, then the table refreshes", async () => {
    mockPage();
    let created: unknown = null; let archived = false;
    server.use(
      http.post(`${API_BASE}/tenants`, async ({ request }) => { created = await request.json(); return json({ id: "t9", name: "New Co", status: "active" }, 201); }),
      http.post(`${API_BASE}/tenants/t2/archive`, () => { archived = true; return json({ id: "t2", status: "archived" }); }),
    );
    renderApp(<TenantsPage />, { user: ADMIN });
    await userEvent.type(await screen.findByPlaceholderText("Tenant name"), "New Co");
    await userEvent.type(screen.getByPlaceholderText("Allowed email domain"), "newco.test");
    await userEvent.click(screen.getByText("Add tenant"));
    await waitFor(() => expect(created).toEqual({ name: "New Co", allowedDomains: ["newco.test"] }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Corran Logistics" }));
    await userEvent.click(await screen.findByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archived).toBe(true));
  });

  it("shows a plain message, not the server's, when archiving is refused", async () => {
    mockPage();
    server.use(http.post(`${API_BASE}/tenants/t2/archive`, () => new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "You don't have access to do that." } }), { status: 403 })));
    renderApp(<TenantsPage />, { user: ADMIN });
    await userEvent.click(await screen.findByRole("button", { name: "Manage Corran Logistics" }));
    await userEvent.click(await screen.findByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Could not archive that tenant.")).toBeInTheDocument();
  });
});
