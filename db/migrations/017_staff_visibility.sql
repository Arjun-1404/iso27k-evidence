-- Evidence Portal: who among the firm's staff can see whom (stage 17)
--
-- Until now every account on the audit firm's side could read every other staff account in the firm: name, email,
-- role and status. That includes a read-only reviewer or a dashboard-only account brought in for one client, who then
-- saw the whole firm's staff list, including colleagues who work only for other clients.
--
-- From this migration a member of staff sees:
--   * themselves,
--   * the organisation admins (the people who run the portal, so there is always someone to contact),
--   * colleagues who are assigned to at least one client they are also assigned to,
--   * the client's own people, for the clients they can see (unchanged).
-- The organisation admin still sees every member of staff.
--
-- The rule is in the database (a row-level security policy), so it holds whichever way a request arrives. Hiding a
-- menu link in the screens is a courtesy on top of this, never the protection itself.
--
-- Additive to 001-016; none of those files is edited. The one policy it replaces (users_select) is dropped and
-- recreated here, exactly as 016 did for users_insert and users_update.

-- Do the acting person and `other` share a client? It has to be a SECURITY DEFINER function: auditor_assignments is
-- itself protected (a member of staff can read only their own assignment rows), so a policy that joined it directly
-- would only ever see the viewer's own row and could never find a colleague.
CREATE FUNCTION shares_a_client_with(other uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1
    FROM auditor_assignments mine
    JOIN auditor_assignments theirs ON theirs.tenant_id = mine.tenant_id AND theirs.org_id = mine.org_id
    WHERE mine.user_id = ctx_user_id() AND theirs.user_id = other
  )
$$;
GRANT EXECUTE ON FUNCTION shares_a_client_with(uuid) TO portal_app;

DROP POLICY users_select ON users;
CREATE POLICY users_select ON users FOR SELECT TO portal_app
  USING (id = ctx_user_id()
         OR (org_id = (SELECT app_org())
             AND ((tenant_id IS NULL AND is_auditor_side()
                   AND ((SELECT app_role()) = 'org_admin' OR role = 'org_admin' OR shares_a_client_with(id)))
                  OR (tenant_id IS NOT NULL AND can_see_tenant(tenant_id)))));
