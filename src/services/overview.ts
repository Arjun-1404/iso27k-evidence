import type { Pool, PoolClient } from "pg";
import { withUser } from "../db/pool.ts";
import { AppError } from "../errors.ts";

/**
 * Two read-only summaries for the audit firm's side: how each client stands, and how far each client person has got.
 *
 * Everything is read with the asker's own rights, so each person sees exactly the clients they are assigned to (the
 * organisation admin sees all of them) and nobody can be shown a client they could not open. The roles allowed to ask
 * are the ones whose menu shows the page; a dashboard-only account and the client's own people are refused here as
 * well, not only in the menu.
 */
const OVERVIEW_ROLES: readonly string[] = ["org_admin", "lead_auditor", "auditor", "read_only"];

async function requireOverviewRole(c: PoolClient): Promise<void> {
  const role = (await c.query("SELECT app_role() AS role")).rows[0]?.role as string | null | undefined;
  if (!role || !OVERVIEW_ROLES.includes(role)) throw new AppError("That isn't available to your role.", 403, "FORBIDDEN");
}

/** The cycle a client is shown at: the newest one still in progress, else the newest closed one. */
const CURRENT_CYCLE = `LEFT JOIN LATERAL (
  SELECT a.id, a.name, a.status FROM audits a WHERE a.tenant_id = t.id
  ORDER BY (a.status = 'in_progress') DESC, a.created_at DESC, a.id LIMIT 1
) cur ON true`;

export interface TenantOverviewRow {
  tenantId: string;
  name: string;
  status: "active" | "archived";
  /** Client people who can sign in now, and those invited who have not yet. People switched off are not counted. */
  peopleActive: number;
  peopleInvited: number;
  /** The cycle the numbers below are about; null while the client has none. */
  cycle: { id: string; name: string; status: "in_progress" | "closed" } | null;
  cyclesTotal: number;
  /** All counts leave out controls marked not applicable. */
  applicable: number;
  accepted: number;
  notDone: number;
  overdue: number;
  /** Submitted by the client or under review: waiting for the firm. */
  waitingForReview: number;
  completionPct: number;
}

export async function listTenantOverview(pool: Pool, userId: string): Promise<TenantOverviewRow[]> {
  return withUser(pool, userId, async (c) => {
    await requireOverviewRole(c);
    const rows = (await c.query(
      `SELECT t.id, t.name, t.status,
              (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.status = 'active')  AS people_active,
              (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.status = 'invited') AS people_invited,
              (SELECT count(*)::int FROM audits a WHERE a.tenant_id = t.id) AS cycles_total,
              cur.id AS audit_id, cur.name AS audit_name, cur.status AS audit_status,
              CASE WHEN cur.id IS NULL THEN NULL ELSE dashboard_summary(cur.id) END AS summary
       FROM tenants t ${CURRENT_CYCLE}
       ORDER BY t.name`)).rows;
    return rows.map((r) => {
      const s = (r.summary ?? null) as { applicable: number; accepted: number; overdue: number; completion_pct: number; by_status: Record<string, number> } | null;
      const applicable = s?.applicable ?? 0;
      const accepted = s?.accepted ?? 0;
      return {
        tenantId: r.id as string, name: r.name as string, status: r.status as "active" | "archived",
        peopleActive: r.people_active as number, peopleInvited: r.people_invited as number,
        cycle: r.audit_id ? { id: r.audit_id as string, name: r.audit_name as string, status: r.audit_status as "in_progress" | "closed" } : null,
        cyclesTotal: r.cycles_total as number,
        applicable, accepted, notDone: applicable - accepted, overdue: s?.overdue ?? 0,
        waitingForReview: (s?.by_status?.submitted ?? 0) + (s?.by_status?.under_review ?? 0),
        completionPct: Number(s?.completion_pct ?? 0),
      };
    });
  });
}

export interface PersonProgressRow {
  userId: string;
  tenantId: string;
  email: string;
  fullName: string | null;
  role: string;
  status: "invited" | "active" | "disabled";
  /** Controls of the client's current cycle that are given to this person (not applicable ones left out), and how many of those are accepted. */
  assigned: number;
  accepted: number;
}

export async function listPeopleProgress(pool: Pool, userId: string): Promise<PersonProgressRow[]> {
  return withUser(pool, userId, async (c) => {
    await requireOverviewRole(c);
    const rows = (await c.query(
      `SELECT u.id AS user_id, u.tenant_id, u.email, u.full_name, u.role, u.status,
              count(ac.id)::int AS assigned,
              (count(ac.id) FILTER (WHERE ac.status = 'accepted'))::int AS accepted
       FROM users u
       JOIN tenants t ON t.id = u.tenant_id
       ${CURRENT_CYCLE}
       LEFT JOIN control_assignments ca ON ca.user_id = u.id AND cur.id IS NOT NULL
       LEFT JOIN audit_controls ac ON ac.id = ca.audit_control_id AND ac.audit_id = cur.id AND ac.applicable
       WHERE u.tenant_id IS NOT NULL
       GROUP BY u.id, u.tenant_id
       ORDER BY u.tenant_id, u.email`)).rows;
    return rows.map((r) => ({
      userId: r.user_id as string, tenantId: r.tenant_id as string, email: r.email as string, fullName: (r.full_name as string | null) ?? null,
      role: r.role as string, status: r.status as "invited" | "active" | "disabled", assigned: r.assigned as number, accepted: r.accepted as number,
    }));
  });
}
