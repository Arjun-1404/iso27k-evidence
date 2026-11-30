import { useApi } from "../api/ApiProvider";
import { useApiQuery } from "../api/useApiQuery";
import { useAccess } from "../api/AccessProvider";
import { useAuth } from "../auth/AuthProvider";
import { AppShell } from "../components/AppShell";
import { TenantPeoplePanel } from "../components/TenantPeoplePanel";

/**
 * A client lead's own team: who at their organisation can sign in, and, while the audit firm has allowed it, the means to
 * invite more people and to change or switch off the ones they invited. The menu shows the link only while that is allowed;
 * anyone who opens the page when it isn't sees the list and a line saying the firm looks after it.
 *
 * The switch is the organisation admin's (Security page, off by default) and is enforced by the database, so what this page
 * shows is a courtesy and never the protection.
 */
export function TeamPage() {
  const api = useApi();
  const { user } = useAuth();
  const { can, loaded } = useAccess();
  // A client's person is shown their own organisation and nothing else, so this is one row.
  const tenants = useApiQuery((signal) => api.listTenants(signal), []);
  const tenant = tenants.data?.find((t) => t.id === user?.tenantId) ?? null;
  const allowed = can("manage_people");

  return (
    <AppShell>
      <div className="p-4 sm:p-8 max-w-3xl">
        <h1 className="text-2xl font-semibold mb-1">My team</h1>
        <p className="text-sm text-gray-600 mb-4">
          {loaded && !allowed
            ? "Your audit firm looks after who has access to your organisation. You can see everyone here; to add or change someone, ask them."
            : "Invite the people in your organisation who will upload evidence or look at your controls, and change or switch off the ones you invited."}
        </p>
        {tenants.loading && !tenant && <p className="text-sm text-gray-500">Loading…</p>}
        {tenants.error && <p role="alert" className="text-sm text-red-600">{tenants.error}</p>}
        {tenant && <TenantPeoplePanel tenant={tenant} />}
      </div>
    </AppShell>
  );
}
