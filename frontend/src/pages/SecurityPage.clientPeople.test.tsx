import { describe, it, expect, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { server, http, json, apiError, API_BASE } from "../test/mswServer";
import { renderApp, AUDITOR_USER } from "../test/renderApp";
import type { AuthUser } from "../auth/types";
import { SecurityPage } from "./SecurityPage";

const ADMIN: AuthUser = { userId: "33333333-3333-3333-3333-333333333333", email: "admin@harbor.test", name: "Alex Admin", role: "org_admin" };
const ON = { enabled: true, recoveryRemaining: 10, available: true, required: false };
const state = (over: object = {}) => ({ clientLeadsInvite: false, clientLeads: 3, ...over });

beforeEach(() => {
  server.use(
    http.get(`${API_BASE}/tenants`, () => json([])),
    http.get(`${API_BASE}/auth/mfa`, () => json(ON)),
    http.get(`${API_BASE}/org/mfa-policy`, () => json({ policy: "off", available: true, staff: { total: 1, enrolled: 1 }, everyone: { total: 1, enrolled: 1 } })),
  );
});
const serve = (body: object) => {
  let reads = 0;
  server.use(http.get(`${API_BASE}/org/client-people-policy`, () => { reads++; return json(body); }));
  return () => reads;
};
const card = async () => within(await screen.findByRole("region", { name: "Client people" }));
const toggle = async () => (await card()).findByRole("switch", { name: "Let client leads invite their own team" });

describe("SecurityPage: letting client leads invite their own team (organisation admins)", () => {
  it("is for organisation admins only — nobody else is even asked", async () => {
    const reads = serve(state());
    renderApp(<SecurityPage />, { user: AUDITOR_USER });
    await screen.findByRole("button", { name: "Turn off two-step sign-in" });
    expect(screen.queryByRole("region", { name: "Client people" })).not.toBeInTheDocument();
    expect(reads()).toBe(0);
  });

  it("starts OFF, says what off means, and how many leads turning it on would cover", async () => {
    serve(state());
    renderApp(<SecurityPage />, { user: ADMIN });
    const sw = await toggle();
    expect(sw).not.toBeChecked();
    const c = await card();
    expect(c.getByText(/^Off\. Only your firm adds and manages a client's people/)).toBeInTheDocument();
    expect(c.getByText(/including leads added later/)).toBeInTheDocument();
    expect(c.getByText(/Switching it on lets the 3 client leads you have now do this\./)).toBeInTheDocument();
    expect(c.getByText(/People who have already been invited keep their access either way\./)).toBeInTheDocument();
  });

  it("shows ON when it is on, and what that means", async () => {
    serve(state({ clientLeadsInvite: true }));
    renderApp(<SecurityPage />, { user: ADMIN });
    expect(await toggle()).toBeChecked();
    const c = await card();
    expect(c.getByText(/^On\. A client's lead can invite and manage contributors, viewers and dashboard-only accounts/)).toBeInTheDocument();
    expect(c.getByText(/3 client leads can do this right now\. Switching it off stops that straight away\./)).toBeInTheDocument();
  });

  it("turns it on with one click: sends only the choice, then shows the server's answer", async () => {
    serve(state());
    const sent: unknown[] = [];
    server.use(http.put(`${API_BASE}/org/client-people-policy`, async ({ request }) => { sent.push(await request.json()); return json(state({ clientLeadsInvite: true })); }));
    renderApp(<SecurityPage />, { user: ADMIN });
    await userEvent.click(await toggle());
    const c = await card();
    expect(await c.findByText("Saved. Client leads can now invite and manage the people at their own client.")).toBeInTheDocument();
    expect(sent).toEqual([{ clientLeadsInvite: true }]);
    expect(c.getByRole("switch")).toBeChecked();
  });

  it("turns it off again with one click", async () => {
    serve(state({ clientLeadsInvite: true }));
    const sent: unknown[] = [];
    server.use(http.put(`${API_BASE}/org/client-people-policy`, async ({ request }) => { sent.push(await request.json()); return json(state()); }));
    renderApp(<SecurityPage />, { user: ADMIN });
    await userEvent.click(await toggle());
    const c = await card();
    expect(await c.findByText("Saved. Only your firm can add or manage a client's people now.")).toBeInTheDocument();
    expect(sent).toEqual([{ clientLeadsInvite: false }]);
    expect(c.getByRole("switch")).not.toBeChecked();
  });

  it("if saving fails it says so in the server's words and leaves the switch where it was", async () => {
    serve(state());
    server.use(http.put(`${API_BASE}/org/client-people-policy`, () => apiError(403, "FORBIDDEN_ROLE", "Only an organisation admin can change this.")));
    renderApp(<SecurityPage />, { user: ADMIN });
    await userEvent.click(await toggle());
    const c = await card();
    expect(await c.findByRole("alert")).toHaveTextContent("Only an organisation admin can change this.");
    expect(c.getByRole("switch")).not.toBeChecked();
    expect(c.queryByText(/^Saved\./)).not.toBeInTheDocument();
  });

  it("can't be flipped twice while a save is under way", async () => {
    serve(state());
    let puts = 0; let release: () => void = () => {};
    server.use(http.put(`${API_BASE}/org/client-people-policy`, async () => { puts++; await new Promise<void>((r) => { release = r; }); return json(state({ clientLeadsInvite: true })); }));
    renderApp(<SecurityPage />, { user: ADMIN });
    const sw = await toggle();
    await userEvent.click(sw);
    expect(sw).toBeDisabled();
    await userEvent.click(sw);
    release();
    await (await card()).findByText(/^Saved\./);
    expect(puts).toBe(1);
  });

  it("with no client leads yet, says so instead of a count", async () => {
    serve(state({ clientLeads: 0 }));
    renderApp(<SecurityPage />, { user: ADMIN });
    expect(await (await card()).findByText(/You have no client leads yet\./)).toBeInTheDocument();
  });

  it("says 'lead' for one", async () => {
    serve(state({ clientLeads: 1 }));
    renderApp(<SecurityPage />, { user: ADMIN });
    expect(await (await card()).findByText(/lets the 1 client lead you have now/)).toBeInTheDocument();
  });

  it("shows why it could not be loaded", async () => {
    server.use(http.get(`${API_BASE}/org/client-people-policy`, () => apiError(403, "FORBIDDEN_ROLE", "Only an organisation admin can see or change this setting.")));
    renderApp(<SecurityPage />, { user: ADMIN });
    expect(await (await card()).findByRole("alert")).toHaveTextContent("Only an organisation admin can see or change this setting.");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});
