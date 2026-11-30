-- Evidence Portal: a firm-wide switch for "client leads may invite their own team" (stage 18)
--
-- Until now a client's lead (tenant_lead) could always invite and manage the other people at their own client:
-- contributors, viewers and dashboard-only accounts. The audit firm could take that away one person at a time, with a
-- custom role, but a lead added later came with the ability by default.
--
-- This migration adds one setting for the whole organisation, and it is OFF by default:
--
--     orgs.client_leads_invite   false (default)   only the audit firm adds and manages a client's people
--                                true              a client's lead may also do it, for their own client only
--
-- While it is off, NO client lead at any client can invite, change or disable people, including leads added later and
-- leads who have no custom role at all. People who were already invited keep their access, and a client lead keeps
-- everything else (assigning controls, uploading, submitting). Only the audit firm adds people: the organisation admin
-- for any client, a lead auditor for the clients assigned to them. Only the organisation admin can change the setting.
--
-- Like the two-step sign-in policy (011), the column is NOT part of the column-limited UPDATE grant on orgs, so
-- nothing can change it by writing to the table; it changes only through org_set_client_leads_invite(), which checks
-- who is asking and writes the change to the audit log.
--
-- The rule lives in app_allows() (016), the one place that already says "may this person do this?" for the abilities
-- a firm can switch off. app_allows() is only ever used as an extra condition next to the role checks in the
-- policies, so this can narrow what a client lead may do and can never widen anything. The policies themselves
-- (users_insert, users_update) are not touched.
--
-- Additive to 001-017; none of those files is edited. The two functions it replaces (app_allows, app_access) are
-- recreated here with CREATE OR REPLACE, exactly as 011 did for mfa_disable.

ALTER TABLE orgs ADD COLUMN client_leads_invite boolean NOT NULL DEFAULT false;

-- (No change to the grants on orgs: the column is deliberately outside GRANT UPDATE (name, storage_provider,
--  allowed_domains, exception_emails), so it can be changed only through org_set_client_leads_invite below.)

-- The setting, for an organisation admin (everyone else gets no rows), about their own organisation only, with how many
-- client leads it covers right now so the screen can say what it would change.
CREATE FUNCTION client_people_policy_get() RETURNS TABLE (out_client_leads_invite boolean, out_client_leads int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_org uuid;
BEGIN
  SELECT org_id INTO v_org FROM users WHERE id = ctx_user_id() AND status = 'active' AND role = 'org_admin';
  IF v_org IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT o.client_leads_invite,
         (SELECT count(*)::int FROM users u WHERE u.org_id = v_org AND u.role = 'tenant_lead' AND u.status = 'active')
  FROM orgs o WHERE o.id = v_org;
END
$$;

-- Sets it. True if it changed, false if it already was that. Only an organisation admin, and only for their own
-- organisation.
CREATE FUNCTION org_set_client_leads_invite(p_on boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_actor uuid := ctx_user_id(); v_org uuid; v_role text; v_old boolean;
BEGIN
  SELECT org_id, role INTO v_org, v_role FROM users WHERE id = v_actor AND status = 'active';
  IF v_role IS DISTINCT FROM 'org_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN_ROLE: Only an organisation admin can change whether client leads may invite their own team.' USING ERRCODE = 'P0001';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'VALIDATION: Choose on or off.' USING ERRCODE = 'P0001';
  END IF;

  SELECT client_leads_invite INTO v_old FROM orgs WHERE id = v_org;
  IF v_old = p_on THEN RETURN false; END IF;
  UPDATE orgs SET client_leads_invite = p_on WHERE id = v_org;
  INSERT INTO audit_log (org_id, actor_id, action, entity, entity_id, change)
  VALUES (v_org, v_actor, 'org.client_invite_policy_changed', 'org', v_org::text, jsonb_build_object('from', v_old, 'to', p_on));
  RETURN true;
END
$$;

-- 016's app_allows, with one more way to say no: "manage_people" is not allowed to a client lead while the
-- organisation has the switch off. Everything else is exactly as before (a custom role can still take an ability away).
CREATE OR REPLACE FUNCTION app_allows(perm text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT NOT EXISTS (
           SELECT 1 FROM users u JOIN custom_roles cr ON cr.id = u.custom_role_id AND cr.org_id = u.org_id
           WHERE u.id = ctx_user_id() AND u.status = 'active' AND perm = ANY (cr.denied))
     AND NOT (perm = 'manage_people' AND EXISTS (
           SELECT 1 FROM users u JOIN orgs o ON o.id = u.org_id
           WHERE u.id = ctx_user_id() AND u.status = 'active' AND u.role = 'tenant_lead' AND NOT o.client_leads_invite))
$$;

-- 016's app_access, so the screens hide the same thing: for a client lead while the switch is off, "manage_people" is
-- on the list of what they can't do (once, even when their custom role takes it away as well).
CREATE OR REPLACE FUNCTION app_access() RETURNS TABLE (out_role text, out_custom_role_id uuid, out_custom_role_name text, out_denied text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT u.role, cr.id, cr.name,
         CASE WHEN u.role = 'tenant_lead' AND NOT o.client_leads_invite AND NOT ('manage_people' = ANY (COALESCE(cr.denied, ARRAY[]::text[])))
              THEN array_append(COALESCE(cr.denied, ARRAY[]::text[]), 'manage_people')
              ELSE COALESCE(cr.denied, ARRAY[]::text[]) END
  FROM users u
  JOIN orgs o ON o.id = u.org_id
  LEFT JOIN custom_roles cr ON cr.id = u.custom_role_id AND cr.org_id = u.org_id
  WHERE u.id = ctx_user_id() AND u.status = 'active'
$$;

GRANT EXECUTE ON FUNCTION client_people_policy_get() TO portal_app;
GRANT EXECUTE ON FUNCTION org_set_client_leads_invite(boolean) TO portal_app;
