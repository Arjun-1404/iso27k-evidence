import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { AppShell } from "./AppShell";

/**
 * Shows the page only to the roles listed. Anyone else who types the address (or follows an old link) gets a plain message
 * inside the usual menu instead of an empty or half-working page. Put it inside RequireAuth, which handles signed-out people.
 */
export function RequireRole({ roles, children }: { roles: readonly string[]; children: ReactNode }) {
  const { user } = useAuth();
  if (user && !roles.includes(user.role)) {
    return (
      <AppShell>
        <div className="p-8 max-w-xl">
          <h1 className="text-xl font-semibold mb-2">Not available to your role</h1>
          <p className="text-sm text-gray-600 mb-4">This page isn't part of what your role can use. If you think it should be, ask your organisation admin.</p>
          <Link to="/" className="text-sm font-semibold text-teal-700">Go to your start page</Link>
        </div>
      </AppShell>
    );
  }
  return <>{children}</>;
}
