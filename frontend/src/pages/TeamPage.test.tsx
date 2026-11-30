import { describe, it, expect, beforeEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { server, http, json, apiError, API_BASE } from "../test/mswServer";
import { renderApp } from "../test/renderApp";
import { AccessProvider } from "../api/AccessProvider";
import type { AuthUser } from "../auth/types";
import type { OrgUser } from "../api/types";
import App from "../App";

// A client's lead, on the page that lets them invite their own team. Whether they may is the organisation admin's switch
// (off by default): the server says so through /me/access, and the page and the menu follow.

const LEAD: AuthUser = { userId: "u-lead", email: "lee@brightpath.test", name: "Lee Lead", role: "tenant_lead", tenantId: "t1" };
const CONTRIBUTOR: AuthUser = { userId: "u-sam", email: "sam@brightpath.test", name: "Sam", role: "contributor", tenantId: "t1" };
const TENANT = { id: "t1", name: "Brightpath", status: "active", storageRootId: null };
const person = (over: Partial<OrgUser> & { id: string; email: string }): OrgUser => ({ fullName: null, role: "contributor", status: "active", ...over });
const ME = person({ id: "u-lead", email: "lee@brightpath.test", role: "tenant_lead" });
const SAM = person({ id: "u-sam", email: "sam@brightpath.test" });
const PENDING = person({ id: "u-new", email: "new@brightpath.test", status: "invited" });
const OTHER_LEAD = person({ id: "u-other", email: "other.lead@brightpath.test", role: "tenant_lead" });
const RESTRICTED = person({ id: "u-res", email: "restricted@brightpath.test", customRoleId: "r1", customRoleName: null });
const ON = { role: "tenant_lead", customRole: null, denied: [] };
const OFF = { role: "tenant_lead", customRole: null, denied: ["manage_people"] };

let rolesAsked = 0;
function serve(access: object, people: OrgUser[] = [ME, SAM, PENDING, OTHER_LEAD, RESTRICTED]) {
  rolesAsked = 0;
  server.use(
    http.get(`${API_BASE}/tenants`, () => json([TENANT])),
    http.get(`${API_BASE}/me/access`, () => json(access)),
    http.get(`${API_BASE}/tenants/t1/users`, () => json(people)),
    // A client's people are never given the firm's roles, so the page must not ask for them.
    http.get(`${API_BASE}/roles`, () => { rolesAsked++; return apiError(403, "FORBIDDEN", "You don't have access to do that."); }),
  );
}
const open = (user: AuthUser = LEAD, route = "/team") =>
  renderApp(<AccessProvider><App /></AccessProvider>, { user, route });
const menu = () => [...document.querySelectorAll("#app-sidebar a")].map((a) => a.textContent);
// (Looked up inside the list, because the signed-in person's own address is also in the menu.)
const row = async (email: string) => (await within(await screen.findByRole("region", { name: "People at Brightpath" })).findByText(email)).closest("li")!;

beforeEach(() => { try { localStorage.clear(); } catch { /* not available */ } });

describe("My team: when the firm has allowed client leads to invite", () => {
  it("lists the people and offers the invitation form, with only the three client roles", async () => {
    serve(ON);
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "My team" })).toBeInTheDocument();
    await row("sam@brightpath.test");
    const select = await screen.findByLabelText("Role for the person invited to Brightpath");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Contributor", "Viewer", "Client dashboard"]);
    expect(rolesAsked).toBe(0);
  });

  it("invites a person, sending the role chosen to the lead's own client", async () => {
    serve(ON);
    const seen: unknown[] = [];
    server.use(http.post(`${API_BASE}/tenants/t1/users`, async ({ request }) => { seen.push(await request.json()); return json({ id: "u-n", email: "nora@brightpath.test", role: "viewer", status: "invited", emailSent: true }, 201); }));
    open();
    await userEvent.type(await screen.findByLabelText("Email of the person to invite to Brightpath"), "nora@brightpath.test");
    await userEvent.selectOptions(screen.getByLabelText("Role for the person invited to Brightpath"), "role:viewer");
    await userEvent.click(screen.getByRole("button", { name: "Invite to Brightpath" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation sent to nora@brightpath.test.");
    expect(seen).toEqual([{ email: "nora@brightpath.test", role: "viewer" }]);
  });

  it("gives the lead buttons for their contributors, and none for themselves, another lead, or someone the firm restricted", async () => {
    serve(ON);
    open();
    const sam = within(await row("sam@brightpath.test"));
    expect(sam.getByRole("button", { name: "Change access for sam@brightpath.test" })).toBeInTheDocument();
    expect(sam.getByRole("button", { name: "Disable" })).toBeInTheDocument();
    expect(within(await row("new@brightpath.test")).getByRole("button", { name: "Resend invite" })).toBeInTheDocument();

    expect(within(await row("lee@brightpath.test")).queryAllByRole("button")).toHaveLength(0); // yourself
    expect(within(await row("other.lead@brightpath.test")).queryAllByRole("button")).toHaveLength(0); // another lead is the firm's to manage
    const restricted = within(await row("restricted@brightpath.test"));
    expect(restricted.queryByRole("button", { name: /Change access for/ })).not.toBeInTheDocument(); // the firm's restriction is not theirs to lift
    expect(restricted.getByRole("button", { name: "Disable" })).toBeInTheDocument();
  });

  it("changes a person's access and offers no Client lead to change them to", async () => {
    serve(ON);
    const seen: unknown[] = [];
    server.use(http.patch(`${API_BASE}/users/u-sam/access`, async ({ request }) => { seen.push(await request.json()); return json({ id: "u-sam", role: "viewer", customRoleId: null }); }));
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Change access for sam@brightpath.test" }));
    const select = screen.getByLabelText("Role for sam@brightpath.test");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Contributor", "Viewer", "Client dashboard"]);
    await userEvent.selectOptions(select, "role:viewer");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("sam@brightpath.test's access was changed.");
    expect(seen).toEqual([{ role: "viewer", customRoleId: null }]);
  });

  it("switches a person off", async () => {
    serve(ON);
    let disabled = "";
    server.use(http.post(`${API_BASE}/users/u-sam/disable`, () => { disabled = "u-sam"; return json({ id: "u-sam", status: "disabled" }); }));
    open();
    await userEvent.click(within(await row("sam@brightpath.test")).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(disabled).toBe("u-sam"));
  });

  it("says plainly if the firm switched it off after the page was opened", async () => {
    serve(ON);
    server.use(http.post(`${API_BASE}/tenants/t1/users`, () => apiError(403, "FIRM_MANAGES_PEOPLE", "Your audit firm manages who has access to this client. Ask them to add or change people.")));
    open();
    await userEvent.type(await screen.findByLabelText("Email of the person to invite to Brightpath"), "nora@brightpath.test");
    await userEvent.click(screen.getByRole("button", { name: "Invite to Brightpath" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your audit firm manages who has access to this client. Ask them to add or change people.");
  });
});

describe("My team: while the firm has not allowed it (the default)", () => {
  it("shows the team, says the firm looks after it, and offers no way to invite or change anyone", async () => {
    serve(OFF);
    open();
    await row("sam@brightpath.test");
    expect(await screen.findByText(/Your audit firm looks after who has access to your organisation/)).toBeInTheDocument();
    expect(await screen.findByText("Your audit firm manages who has access. Ask them to add or change people.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Email of the person to invite to Brightpath")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Invite to/ })).not.toBeInTheDocument();
    for (const name of ["Disable", "Resend invite", /Change access for/]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(rolesAsked).toBe(0);
  });

  it("the sentence about the firm is not shown while it is still being found out (no flash of the wrong message)", async () => {
    serve(OFF);
    server.use(http.get(`${API_BASE}/me/access`, async () => { await new Promise((r) => setTimeout(r, 150)); return json(OFF); }));
    open();
    await screen.findByRole("heading", { level: 1, name: "My team" });
    expect(screen.queryByText(/Your audit firm looks after who has access/)).not.toBeInTheDocument();
    expect(await screen.findByText(/Your audit firm looks after who has access/)).toBeInTheDocument();
  });
});

describe("My team: the menu and the address", () => {
  it("a client lead is offered My team in the menu only while the firm allows it", async () => {
    serve(ON);
    const on = open(LEAD, "/my-controls");
    await screen.findByRole("link", { name: "My team" });
    expect(menu()).toEqual(["My controls", "Dashboard", "My team", "Security"]);
    on.unmount();

    serve(OFF);
    open(LEAD, "/my-controls");
    await screen.findByRole("link", { name: "Security" });
    await waitFor(() => expect(menu()).toEqual(["My controls", "Dashboard", "Security"]));
  });

  it("the link does not flash up and vanish while the answer is still on its way", async () => {
    serve(OFF);
    server.use(http.get(`${API_BASE}/me/access`, async () => { await new Promise((r) => setTimeout(r, 150)); return json(OFF); }));
    open(LEAD, "/my-controls");
    await screen.findByRole("link", { name: "Security" });
    expect(screen.queryByRole("link", { name: "My team" })).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("link", { name: "My team" })).not.toBeInTheDocument();
  });

  it("nobody else on a client's side is offered it, and a typed address is refused", async () => {
    serve({ role: "contributor", customRole: null, denied: [] });
    const c = open(CONTRIBUTOR, "/my-controls");
    await screen.findByRole("link", { name: "My controls" });
    expect(screen.queryByRole("link", { name: "My team" })).not.toBeInTheDocument();
    c.unmount();
    open(CONTRIBUTOR, "/team");
    expect(await screen.findByRole("heading", { name: "Not available to your role" })).toBeInTheDocument();
  });

  it("the firm's side has no My team page either", async () => {
    server.use(http.get(`${API_BASE}/tenants`, () => json([])));
    open({ userId: "u-a", email: "a@harbor.test", name: "A", role: "lead_auditor" }, "/team");
    expect(await screen.findByRole("heading", { name: "Not available to your role" })).toBeInTheDocument();
  });
});
