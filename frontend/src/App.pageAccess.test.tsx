import { describe, it, expect, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { server, http, json, API_BASE } from "./test/mswServer";
import { renderApp, AUDITOR_USER, TENANT_USER } from "./test/renderApp";
import type { AuthUser } from "./auth/types";
import { PAGE_ROLES } from "./auth/pageAccess";
import App from "./App";

const person = (role: string): AuthUser => ({ userId: `u-${role}`, email: `${role}@harbor.test`, name: role, role });
const ROLES = ["org_admin", "lead_auditor", "auditor", "read_only", "dashboard_only"] as const;

/** What each role should be offered, written out in full so a change to the table has to be a visible change here. */
const MENU: Record<(typeof ROLES)[number], string[]> = {
  org_admin: ["Dashboard", "Tenants", "Controls", "Audit log", "Users", "Roles", "Integrations", "Security"],
  lead_auditor: ["Dashboard", "Tenants", "Controls", "Audit log", "Security"],
  auditor: ["Dashboard", "Tenants", "Controls", "Security"],
  read_only: ["Dashboard", "Tenants", "Controls", "Security"],
  dashboard_only: ["Dashboard", "Security"],
};

beforeEach(() => {
  try { localStorage.clear(); } catch { /* not available */ }
  server.use(
    http.get(`${API_BASE}/tenants`, () => json([])),
    http.get(`${API_BASE}/tenants/overview`, () => json([])),
    http.get(`${API_BASE}/people/progress`, () => json([])),
    http.get(`${API_BASE}/org/users`, () => json([])),
    http.get(`${API_BASE}/audit-log`, () => json([])),
  );
});

describe("which pages each role is offered in the menu", () => {
  for (const role of ROLES) {
    it(`${role} sees exactly: ${MENU[role].join(", ")}`, async () => {
      // the Dashboard is open to every firm role and shows the menu
      renderApp(<App />, { user: person(role), route: "/dashboard" });
      await screen.findByRole("link", { name: "Security" });
      const menu = [...document.querySelectorAll("#app-sidebar a")].map((a) => a.textContent);
      expect(menu).toEqual(MENU[role]);
    });
  }

  it("a client's own people get the client menu, with none of the firm's pages", async () => {
    renderApp(<App />, { user: TENANT_USER, route: "/my-controls" });
    await screen.findByRole("link", { name: "My controls" });
    for (const name of ["Tenants", "Users", "Controls", "Audit log"]) expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  });
});

describe("a typed address is refused as firmly as the menu hides it", () => {
  const PAGES = [
    { path: "/tenants", key: "tenants", opens: /^Tenants$/ },
    { path: "/users", key: "users", opens: /^Users$/ },
    { path: "/controls", key: "controls", opens: /^Controls$/ },
    { path: "/audit-log", key: "auditLog", opens: /^Audit log$/ },
  ] as const;

  for (const page of PAGES) {
    for (const role of ROLES) {
      const allowed = (PAGE_ROLES[page.key] as readonly string[]).includes(role);
      it(`${role} ${allowed ? "can open" : "is refused"} ${page.path}`, async () => {
        renderApp(<App />, { user: person(role), route: page.path });
        if (allowed) {
          expect(await screen.findByRole("heading", { level: 1, name: page.opens })).toBeInTheDocument();
          expect(screen.queryByText("Not available to your role")).not.toBeInTheDocument();
        } else {
          expect(await screen.findByRole("heading", { name: "Not available to your role" })).toBeInTheDocument();
          expect(screen.getByRole("link", { name: "Go to your start page" })).toHaveAttribute("href", "/");
        }
      });
    }
  }

  it("a client person typing /users or /tenants is refused too", async () => {
    renderApp(<App />, { user: TENANT_USER, route: "/users" });
    expect(await screen.findByRole("heading", { name: "Not available to your role" })).toBeInTheDocument();
  });

  it("the refused page does not ask the server for anything it was not allowed to show", async () => {
    let asked = false;
    server.use(http.get(`${API_BASE}/org/users`, () => { asked = true; return json([]); }));
    renderApp(<App />, { user: AUDITOR_USER, route: "/users" });
    await screen.findByRole("heading", { name: "Not available to your role" });
    expect(asked).toBe(false);
  });
});
