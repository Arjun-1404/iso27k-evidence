import { useState } from "react";
import { useApi } from "../../api/ApiProvider";
import { ApiError } from "../../api/client";
import { useApiQuery } from "../../api/useApiQuery";
import type { ClientPeoplePolicy } from "../../api/types";

const count = (n: number) => `${n} client ${n === 1 ? "lead" : "leads"}`;

/**
 * Organisation admins decide whether a client's own lead may invite and manage the other people at their client. It is
 * OFF until someone turns it on: by default only your firm adds a client's people. The rule is enforced by the database,
 * so this switch is the whole story, not a menu courtesy. It saves the moment it is flipped.
 */
export function ClientPeopleCard() {
  const api = useApi();
  const { data: loaded, loading, error: loadError } = useApiQuery((signal) => api.getClientPeoplePolicy(signal), []);
  const [updated, setUpdated] = useState<ClientPeoplePolicy | null>(null); // the server's answer after a save, newer than what was loaded
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const data = updated ?? loaded;

  async function flip() {
    if (!data || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await api.setClientLeadsInvite(!data.clientLeadsInvite);
      setUpdated(next);
      setNotice(next.clientLeadsInvite
        ? "Saved. Client leads can now invite and manage the people at their own client."
        : "Saved. Only your firm can add or manage a client's people now.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const on = !!data?.clientLeadsInvite;
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-6" aria-labelledby="client-people-heading">
      <h2 id="client-people-heading" className="text-lg font-semibold mb-1">Client people</h2>
      <p className="text-sm text-gray-600 mb-4">Choose who adds the people at your clients: contributors, viewers and dashboard-only accounts.</p>

      {loading && !data && <p className="text-sm text-gray-500">Loading…</p>}
      {loadError && <p role="alert" className="text-sm text-red-600">{loadError}</p>}

      {data && (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <button
              type="button" role="switch" id="client-leads-invite" aria-checked={on} aria-describedby="client-leads-invite-help"
              disabled={busy} onClick={flip}
              className={`mt-0.5 relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? "bg-teal-600" : "bg-gray-300"}`}
            >
              <span aria-hidden="true" className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
            <div>
              <label htmlFor="client-leads-invite" className="block text-sm font-semibold">Let client leads invite their own team</label>
              <p id="client-leads-invite-help" className="text-sm text-gray-600">
                {on
                  ? "On. A client's lead can invite and manage contributors, viewers and dashboard-only accounts for their own client, from My team. They can't add another lead, and can't touch any other client. Your firm can always do all of it."
                  : "Off. Only your firm adds and manages a client's people: you, or a lead auditor assigned to that client. Client leads can't invite anyone, including leads added later."}
              </p>
            </div>
          </div>

          <p className="text-xs text-gray-500">
            {on
              ? `${count(data.clientLeads)} can do this right now. Switching it off stops that straight away.`
              : data.clientLeads > 0
                ? `Switching it on lets the ${count(data.clientLeads)} you have now do this.`
                : "You have no client leads yet."}
            {" "}People who have already been invited keep their access either way.
          </p>

          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
        </div>
      )}
    </section>
  );
}
