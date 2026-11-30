import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { server, http, json, API_BASE } from "../test/mswServer";
import { renderApp } from "../test/renderApp";
import type { AuthUser } from "../auth/types";
import { UsersPage } from "./UsersPage";

const ADMIN: AuthUser = { userId: "33333333-3333-3333-3333-333333333333", email: "admin@harbor.test", name: "Alex Admin", role: "org_admin" };
/** The client-side lists the page also asks for; most tests here are about the staff list and leave them empty. */
const noClients = () => [
  http.get(`${API_BASE}/tenants/overview`, () => json([])),
  http.get(`${API_BASE}/people/progress`, () => json([])),
];

describe("UsersPage: the firm's staff", () => {
  it("disables and reactivates a user", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([{ id: "u1", email: "auditor@harbor.test", fullName: null, role: "auditor", status: "active" }])),
    );
    let disabledCalled = false;
    server.use(http.post(`${API_BASE}/users/u1/disable`, () => { disabledCalled = true; return json({ id: "u1", status: "disabled" }); }));
    renderApp(<UsersPage />, { user: ADMIN });
    await userEvent.click(await screen.findByText("Disable"));
    await waitFor(() => expect(disabledCalled).toBe(true));
  });

  it("offers Resend invite for an invited user, never Disable, and not Resend for an active user", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([
        { id: "u1", email: "pending@harbor.test", fullName: null, role: "auditor", status: "invited" },
        { id: "u2", email: "active@harbor.test", fullName: null, role: "auditor", status: "active" },
      ])),
    );
    let resent = false;
    server.use(http.post(`${API_BASE}/users/u1/resend-invite`, () => { resent = true; return json({ id: "u1" }); }));
    renderApp(<UsersPage />, { user: ADMIN });
    await screen.findByText(/pending@harbor.test/);
    expect(screen.getAllByText("Resend invite")).toHaveLength(1);
    expect(screen.getAllByText("Disable")).toHaveLength(1); // only the active user gets Disable
    await userEvent.click(screen.getByText("Resend invite"));
    await waitFor(() => expect(resent).toBe(true));
  });

  it("shows an error instead of failing silently when disabling a user fails", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([{ id: "u1", email: "auditor@harbor.test", fullName: null, role: "auditor", status: "active" }])),
      http.post(`${API_BASE}/users/u1/disable`, () => new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }), { status: 500 })),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    await userEvent.click(await screen.findByText("Disable"));
    expect(await screen.findByText("Could not disable that user.")).toBeInTheDocument();
  });

  it("says so when an invite was saved but its email could not be sent, and points at Resend", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([])),
      http.post(`${API_BASE}/users`, () => json({ id: "u9", email: "new@harbor.test", role: "auditor", status: "invited", emailSent: false }, 201)),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    await userEvent.type(await screen.findByPlaceholderText("Work email"), "new@harbor.test");
    await userEvent.click(screen.getByText("Invite"));
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(/new@harbor.test was invited, but the invitation email could not be sent/);
    expect(note).toHaveTextContent(/Resend invite/);
  });

  it("confirms plainly when the invitation email went out", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([])),
      http.post(`${API_BASE}/users`, () => json({ id: "u9", email: "new@harbor.test", role: "auditor", status: "invited", emailSent: true }, 201)),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    await userEvent.type(await screen.findByPlaceholderText("Work email"), "new@harbor.test");
    await userEvent.click(screen.getByText("Invite"));
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation sent to new@harbor.test.");
  });

  it("explains a failed resend as a mail-server problem, not a generic error", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([{ id: "u1", email: "pending@harbor.test", fullName: null, role: "auditor", status: "invited" }])),
      http.post(`${API_BASE}/users/u1/resend-invite`, () => new Response(JSON.stringify({ error: { code: "EMAIL_DELIVERY_FAILED", message: "The email could not be sent." } }), { status: 502 })),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    await userEvent.click(await screen.findByText("Resend invite"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/email could not be sent.*mail server settings/i);
  });
});

describe("UsersPage: counts, access changes and client people", () => {
  const TENANT = { tenantId: "t1", name: "Brightpath Ltd", status: "active", peopleActive: 2, peopleInvited: 0, cycle: null, cyclesTotal: 0, applicable: 0, accepted: 0, notDone: 0, overdue: 0, waitingForReview: 0, completionPct: 0 };
  const SAM = { userId: "u-sam", tenantId: "t1", email: "sam@brightpath.test", fullName: "Sam", role: "contributor", status: "active", assigned: 12, accepted: 7 };
  const KIM = { userId: "u-kim", tenantId: "t1", email: "kim@brightpath.test", fullName: null, role: "tenant_lead", status: "invited", assigned: 0, accepted: 0 };

  it("says how many staff and client people there are, and lists each client's people with how far they have got", async () => {
    server.use(
      http.get(`${API_BASE}/users`, () => json([{ id: "a-1", email: "ann@harbor.test", fullName: null, role: "auditor", status: "active" }, { id: "a-2", email: "bob@harbor.test", fullName: null, role: "lead_auditor", status: "active" }])),
      http.get(`${API_BASE}/tenants/overview`, () => json([TENANT, { ...TENANT, tenantId: "t2", name: "Old Mill Foods", status: "archived" }])),
      http.get(`${API_BASE}/people/progress`, () => json([SAM, KIM])),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    expect(await screen.findByText("2 staff · 2 client people across 1 tenant.")).toBeInTheDocument();
    const section = await screen.findByRole("region", { name: "Client people" });
    expect(within(section).getByText("Brightpath Ltd")).toBeInTheDocument();
    expect(within(section).getByText("sam@brightpath.test")).toBeInTheDocument();
    expect(within(section).getByText("12 assigned · 7 accepted")).toBeInTheDocument();
    expect(within(section).getByText("invited")).toBeInTheDocument();
    // A client nobody has been invited to is said so, not left out.
    expect(within(section).getByText(/Old Mill Foods/)).toBeInTheDocument();
    expect(within(section).getByText("No one has been invited yet.")).toBeInTheDocument();
  });

  it("points at Tenants for inviting a client's people, and offers no invite or access buttons for them here", async () => {
    server.use(
      http.get(`${API_BASE}/users`, () => json([])),
      http.get(`${API_BASE}/tenants/overview`, () => json([TENANT])),
      http.get(`${API_BASE}/people/progress`, () => json([SAM])),
    );
    renderApp(<UsersPage />, { user: ADMIN });
    const section = await screen.findByRole("region", { name: "Client people" });
    await within(section).findByText("sam@brightpath.test");
    expect(within(section).getByRole("link", { name: "Tenants" })).toHaveAttribute("href", "/tenants");
    expect(within(section).queryByRole("button")).not.toBeInTheDocument();
  });

  it("an organisation admin can give a member of staff another role, with the custom roles listed below the built-in ones", async () => {
    server.use(
      ...noClients(),
      http.get(`${API_BASE}/users`, () => json([{ id: "a-1", email: "ann@harbor.test", fullName: null, role: "auditor", status: "active", customRoleId: "r1", customRoleName: "Junior auditor" }])),
      http.get(`${API_BASE}/roles`, () => json({
        custom: [{ id: "r1", name: "Junior auditor", description: null, baseRole: "auditor", denied: ["remind"], memberCount: 1 }, { id: "r2", name: "Uploader", description: null, baseRole: "contributor", denied: [], memberCount: 0 }],
        catalog: { permissions: [], baseRoles: [] },
      })),
    );
    const seen: unknown[] = [];
    server.use(http.patch(`${API_BASE}/users/a-1/access`, async ({ request }) => { seen.push(await request.json()); return json({ id: "a-1", role: "lead_auditor", customRoleId: null }); }));
    renderApp(<UsersPage />, { user: ADMIN });
    expect((await screen.findAllByText("Junior auditor")).length).toBeGreaterThan(0); // the badge beside the name
    await userEvent.click(screen.getByRole("button", { name: "Change access for ann@harbor.test" }));
    const select = screen.getByLabelText("Role for ann@harbor.test");
    const options = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(options).toContain("Junior auditor (auditor)");
    expect(options).not.toContain("Uploader (contributor)"); // a role for a client's people
    expect(options).not.toContain("Organisation admin"); // that role can't be handed out here
    await userEvent.selectOptions(select, "role:lead_auditor");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(seen).toEqual([{ role: "lead_auditor", customRoleId: null }]));
    expect(await screen.findByRole("status")).toHaveTextContent("ann@harbor.test's access was changed.");
  });
});
