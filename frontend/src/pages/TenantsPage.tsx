import { Fragment, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../api/ApiProvider";
import { useAuth } from "../auth/AuthProvider";
import { ApiError } from "../api/client";
import { useApiQuery } from "../api/useApiQuery";
import { useSelectedTenant } from "../api/TenantProvider";
import { rememberAudit } from "../api/useCurrentAudit";
import type { PersonProgress, Tenant, TenantOverviewRow } from "../api/types";
import { AppShell } from "../components/AppShell";
import { TenantPeoplePanel } from "../components/TenantPeoplePanel";
import { TenantAuditorsPanel } from "../components/TenantAuditorsPanel";

const asTenant = (row: TenantOverviewRow): Tenant => ({ id: row.tenantId, name: row.name, status: row.status, storageRootId: null });

/** A count in a table cell; a client with no cycle yet has nothing to count, which is shown as a dash rather than a misleading 0. */
const cell = (row: TenantOverviewRow, n: number) => (row.cycle ? n : "–");

export function TenantsPage() {
  const api = useApi();
  const { user: me } = useAuth();
  const isAdmin = me?.role === "org_admin";
  const navigate = useNavigate();
  const { selectTenant } = useSelectedTenant();
  const overview = useApiQuery((signal) => api.tenantOverview(signal), []);
  const progress = useApiQuery((signal) => api.peopleProgress(signal), []);
  const progressByUser = useMemo(() => new Map<string, PersonProgress>((progress.data ?? []).map((p) => [p.userId, p])), [progress.data]);

  /** The client whose Manage panel is open, and which part of it (one at a time keeps the page short). */
  const [manage, setManage] = useState<{ tenantId: string; kind: "people" | "auditors" } | null>(null);
  const [newTenantName, setNewTenantName] = useState("");
  const [newTenantDomain, setNewTenantDomain] = useState("");
  const [error, setError] = useState<string | null>(null);

  const rows = overview.data ?? [];
  const activeCount = rows.filter((r) => r.status === "active").length;

  /** Opens that client's dashboard, at the cycle the row shows. */
  function openDashboard(row: TenantOverviewRow) {
    if (row.cycle) rememberAudit(row.tenantId, row.cycle.id);
    selectTenant(row.tenantId);
    navigate("/dashboard");
  }

  async function runAction(action: () => Promise<unknown>, failureMessage: string) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof ApiError && e.code !== "INTERNAL" && e.status !== 403 ? e.message : failureMessage);
    }
  }

  async function createTenant() {
    setError(null);
    try {
      await api.createTenant(newTenantName.trim(), [newTenantDomain.trim()]);
      setNewTenantName(""); setNewTenantDomain("");
      overview.refetch();
    } catch {
      setError("Could not create the tenant. Check the details and try again.");
    }
  }

  const refreshAll = () => { overview.refetch(); progress.refetch(); };

  return (
    <AppShell>
      <div className="p-8 space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Tenants</h1>
          {overview.data && (
            <p className="text-sm text-gray-500 mt-1">
              {rows.length === 1 ? "1 tenant" : `${rows.length} tenants`}{rows.length > activeCount ? ` (${activeCount} active, ${rows.length - activeCount} archived)` : ""}.
              {" "}Click a tenant to open its dashboard. <strong className="font-semibold text-teal-700">Manage</strong> opens its people{isAdmin ? ", auditors and archive controls" : ""}.
            </p>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {overview.error && <p role="alert" className="text-sm text-red-600">{overview.error}</p>}
        {overview.loading && !overview.data && <p className="text-sm text-gray-500">Loading…</p>}

        {overview.data && rows.length === 0 && (
          <p className="text-sm text-gray-500">
            {isAdmin ? "No tenants yet. Add the first one below." : "You aren't assigned to any tenant yet. Your organisation admin assigns them."}
          </p>
        )}

        {rows.length > 0 && (
          <div className="rounded-xl border border-gray-200 bg-white overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm">
              <caption className="sr-only">Tenants, with their people, current cycle and how many controls are done</caption>
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-gray-500">
                  <th scope="col" className="text-left font-semibold px-3 py-2.5">Tenant</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">People</th>
                  <th scope="col" className="text-left font-semibold px-3 py-2.5">Current cycle</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">Done</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">Not done</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">Overdue</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">Waiting for review</th>
                  <th scope="col" className="text-right font-semibold px-3 py-2.5">Complete</th>
                  <th scope="col" className="px-3 py-2.5"><span className="sr-only">Manage</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const archived = row.status === "archived";
                  const open = manage?.tenantId === row.tenantId;
                  const canOpen = row.cycle !== null || !archived;
                  const others = row.cyclesTotal - 1;
                  return (
                    <Fragment key={row.tenantId}>
                      <tr className="border-t border-gray-200 align-top">
                        <td className="px-3 py-3.5">
                          {canOpen ? (
                            <button type="button" onClick={() => openDashboard(row)} aria-label={`Open the dashboard of ${row.name}`} className="font-semibold text-teal-700 hover:underline text-left">{row.name}</button>
                          ) : (
                            <span className="font-semibold text-gray-500">{row.name}</span>
                          )}
                          <div className={`text-[11px] font-semibold ${archived ? "text-gray-400" : "text-green-700"}`}>{row.status}</div>
                        </td>
                        <td className="px-3 py-3.5 text-right tabular-nums">
                          {row.peopleActive}
                          {row.peopleInvited > 0 && <div className="text-[11px] text-gray-500">+{row.peopleInvited} invited</div>}
                        </td>
                        <td className="px-3 py-3.5 max-w-[14rem]">
                          {row.cycle ? (
                            <>
                              <div>{row.cycle.name}</div>
                              <div className="text-[11px] text-gray-500">
                                {row.cycle.status === "in_progress" ? "in progress" : "closed"}{others > 0 ? ` · ${others} other cycle${others === 1 ? "" : "s"}` : ""}
                              </div>
                            </>
                          ) : <span className="text-gray-400">No cycle yet</span>}
                        </td>
                        <td className={`px-3 py-3.5 text-right tabular-nums font-semibold ${row.cycle ? "text-green-700" : "text-gray-400"}`}>{cell(row, row.accepted)}</td>
                        <td className="px-3 py-3.5 text-right tabular-nums">{cell(row, row.notDone)}</td>
                        <td className={`px-3 py-3.5 text-right tabular-nums ${row.cycle && row.overdue > 0 ? "text-red-700 font-semibold" : ""}`}>{cell(row, row.overdue)}</td>
                        <td className="px-3 py-3.5 text-right tabular-nums">{cell(row, row.waitingForReview)}</td>
                        <td className="px-3 py-3.5 text-right tabular-nums font-semibold">{row.cycle ? `${Math.round(row.completionPct)}%` : "–"}</td>
                        <td className="px-3 py-3.5">
                          <button type="button" aria-expanded={open} aria-label={`Manage ${row.name}`}
                            onClick={() => setManage(open ? null : { tenantId: row.tenantId, kind: "people" })}
                            className="text-xs font-semibold text-teal-700">Manage</button>
                        </td>
                      </tr>
                      {open && (
                        <tr className="bg-gray-50/60">
                          <td colSpan={9} className="px-4 pb-4 pt-1">
                            <div className="flex flex-wrap items-center gap-3 text-xs">
                              <button type="button" aria-pressed={manage.kind === "people"} aria-label={`People at ${row.name}`}
                                onClick={() => setManage({ tenantId: row.tenantId, kind: "people" })}
                                className={manage.kind === "people" ? "font-semibold text-teal-700" : "text-gray-500"}>People</button>
                              {isAdmin && (
                                <button type="button" aria-pressed={manage.kind === "auditors"} aria-label={`Auditors assigned to ${row.name}`}
                                  onClick={() => setManage({ tenantId: row.tenantId, kind: "auditors" })}
                                  className={manage.kind === "auditors" ? "font-semibold text-teal-700" : "text-gray-500"}>Auditors</button>
                              )}
                              {isAdmin && (archived
                                ? <button type="button" onClick={() => runAction(() => api.reactivateTenant(row.tenantId).then(refreshAll), "Could not reactivate that tenant.")} className="text-gray-500">Reactivate</button>
                                : <button type="button" onClick={() => runAction(() => api.archiveTenant(row.tenantId).then(refreshAll), "Could not archive that tenant.")} className="text-gray-500">Archive</button>)}
                            </div>
                            {manage.kind === "people" && <TenantPeoplePanel tenant={asTenant(row)} progress={progressByUser} />}
                            {manage.kind === "auditors" && isAdmin && <TenantAuditorsPanel tenant={asTenant(row)} />}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {rows.length > 0 && (
          <p className="text-xs text-gray-500">
            Done means accepted by an auditor. Not done is every applicable control not yet accepted. Controls marked not applicable are left out of every number.
          </p>
        )}

        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            <input value={newTenantName} onChange={(e) => setNewTenantName(e.target.value)} placeholder="Tenant name" className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm flex-1 min-w-[10rem]" />
            <input value={newTenantDomain} onChange={(e) => setNewTenantDomain(e.target.value)} placeholder="Allowed email domain" className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm flex-1 min-w-[10rem]" />
            <button onClick={createTenant} disabled={!newTenantName || !newTenantDomain} className="rounded-lg bg-teal-600 text-white px-4 py-1.5 text-sm font-semibold disabled:opacity-50">
              Add tenant
            </button>
          </div>
        )}
      </div>
    </AppShell>
  );
}
