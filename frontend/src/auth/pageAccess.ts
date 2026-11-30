/**
 * Which roles may open the pages that are not for everyone. One table, used both by the menu (it lists only the
 * pages a role can use) and by the page guard (a typed address is refused), so the two cannot disagree.
 *
 * This is the screens' half. The real protection is in the database and the server, which refuse the same requests
 * whatever the screens do (see 017_staff_visibility.sql and services/overview.ts).
 */
export const PAGE_ROLES = {
  /** The clients the person is assigned to, with how each stands. Dashboard-only accounts pick a client on the Dashboard instead. */
  tenants: ["org_admin", "lead_auditor", "auditor", "read_only"],
  /** Dashboard-only accounts never read a control's detail, so the page would only ever be empty for them. */
  controls: ["org_admin", "lead_auditor", "auditor", "read_only"],
  /** The audit log is readable by these two roles only; everyone else would get an empty list. */
  auditLog: ["org_admin", "lead_auditor"],
  /** The firm's staff directory: the organisation admin only. */
  users: ["org_admin"],
  /** A client's own team, for the client's lead. The menu shows the link only while the firm lets client leads invite people. */
  team: ["tenant_lead"],
} as const satisfies Record<string, readonly string[]>;
