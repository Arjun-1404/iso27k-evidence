import { Routes, Route, Navigate } from "react-router-dom";
import { RequireAuth } from "./components/RequireAuth";
import { RequireRole } from "./components/RequireRole";
import { TeamPage } from "./pages/TeamPage";
import { PAGE_ROLES } from "./auth/pageAccess";
import { LoginPage } from "./pages/LoginPage";
import { AcceptInvitePage } from "./pages/AcceptInvitePage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ControlsPage } from "./pages/ControlsPage";
import { MyControlsPage } from "./pages/MyControlsPage";
import { TenantsPage } from "./pages/TenantsPage";
import { UsersPage } from "./pages/UsersPage";
import { AuditLogPage } from "./pages/AuditLogPage";
import { RolesPage } from "./pages/RolesPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { SecurityPage } from "./pages/SecurityPage";
import { ServerSettingsPage } from "./pages/ServerSettingsPage";
import { useAuth } from "./auth/AuthProvider";

const AUDITOR_ROLES = new Set(["org_admin", "lead_auditor", "auditor", "read_only", "dashboard_only"]);

function HomeRedirect() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={AUDITOR_ROLES.has(user.role) ? "/dashboard" : "/my-controls"} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/accept-invite" element={<AcceptInvitePage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/dashboard" element={<RequireAuth><DashboardPage /></RequireAuth>} />
      <Route path="/controls" element={<RequireAuth><RequireRole roles={PAGE_ROLES.controls}><ControlsPage /></RequireRole></RequireAuth>} />
      <Route path="/my-controls" element={<RequireAuth><MyControlsPage /></RequireAuth>} />
      <Route path="/tenants" element={<RequireAuth><RequireRole roles={PAGE_ROLES.tenants}><TenantsPage /></RequireRole></RequireAuth>} />
      <Route path="/team" element={<RequireAuth><RequireRole roles={PAGE_ROLES.team}><TeamPage /></RequireRole></RequireAuth>} />
      <Route path="/users" element={<RequireAuth><RequireRole roles={PAGE_ROLES.users}><UsersPage /></RequireRole></RequireAuth>} />
      <Route path="/roles" element={<RequireAuth><RolesPage /></RequireAuth>} />
      <Route path="/settings/security" element={<RequireAuth><SecurityPage /></RequireAuth>} />
      <Route path="/settings/integrations" element={<RequireAuth><IntegrationsPage /></RequireAuth>} />
      <Route path="/settings/server" element={<RequireAuth><ServerSettingsPage /></RequireAuth>} />
      <Route path="/audit-log" element={<RequireAuth><RequireRole roles={PAGE_ROLES.auditLog}><AuditLogPage /></RequireRole></RequireAuth>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
