import React, { useEffect, lazy, Suspense } from 'react';
import { HashRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { AppLayout } from '@/components/layout/AppLayout';
import { ProtectedRoute } from '@/components/layout/ProtectedRoute';
import { RoleGuard } from '@/components/layout/RoleGuard';

const LandingPage = lazy(() => import('@/pages/LandingPage').then(m => ({ default: m.LandingPage })));
const GetStartedPage = lazy(() => import('@/pages/GetStartedPage').then(m => ({ default: m.GetStartedPage })));
const LoginPage = lazy(() => import('@/pages/LoginPage').then(m => ({ default: m.LoginPage })));
const SignUpPage = lazy(() => import('@/pages/SignUpPage').then(m => ({ default: m.SignUpPage })));
const OAuthCallbackPage = lazy(() => import('@/pages/OAuthCallbackPage').then(m => ({ default: m.OAuthCallbackPage })));
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then(m => ({ default: m.DashboardPage })));
const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then(m => ({ default: m.ProjectsPage })));
const MilestonesPage = lazy(() => import('@/pages/MilestonesPage').then(m => ({ default: m.MilestonesPage })));
const EvidencePage = lazy(() => import('@/pages/EvidencePage').then(m => ({ default: m.EvidencePage })));
const VerificationPage = lazy(() => import('@/pages/VerificationPage').then(m => ({ default: m.VerificationPage })));
const MilestoneVerificationPage = lazy(() => import('@/pages/MilestoneVerificationPage').then(m => ({ default: m.MilestoneVerificationPage })));
const PaymentsPage = lazy(() => import('@/pages/PaymentsPage').then(m => ({ default: m.PaymentsPage })));
const PaymentActivityPage = lazy(() => import('@/pages/PaymentActivityPage').then(m => ({ default: m.PaymentActivityPage })));
const PayPalSandboxCheckoutPage = lazy(() => import('@/pages/PayPalSandboxCheckoutPage').then(m => ({ default: m.PayPalSandboxCheckoutPage })));
const AnalyticsPage = lazy(() => import('@/pages/AnalyticsPage').then(m => ({ default: m.AnalyticsPage })));
const IntegrationsPage = lazy(() => import('@/pages/IntegrationsPage').then(m => ({ default: m.IntegrationsPage })));
const AiChatPage = lazy(() => import('@/pages/AiChatPage').then(m => ({ default: m.AiChatPage })));
const NotificationsPage = lazy(() => import('@/pages/NotificationsPage').then(m => ({ default: m.NotificationsPage })));
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then(m => ({ default: m.SettingsPage })));
const CareerProfilePage = lazy(() => import('@/pages/CareerProfilePage').then(m => ({ default: m.CareerProfilePage })));
const FindDevelopersPage = lazy(() => import('@/pages/FindDevelopersPage').then(m => ({ default: m.FindDevelopersPage })));
const TalentPipelinePage = lazy(() => import('@/pages/TalentPipelinePage').then(m => ({ default: m.TalentPipelinePage })));
const FindOpportunitiesPage = lazy(() => import('@/pages/FindOpportunitiesPage').then(m => ({ default: m.FindOpportunitiesPage })));
const MyApplicationsPage = lazy(() => import('@/pages/MyApplicationsPage').then(m => ({ default: m.MyApplicationsPage })));

/**
 * Legacy /guest/* route adapter: enters Demo Mode for the requested persona
 * using the unified shared dashboard shell instead of a separate guest page.
 */
const GuestEntryRedirect: React.FC<{ persona: 'CLIENT' | 'DEVELOPER' }> = ({ persona }) => {
  const { continueAsGuest, hasSession, isGuest, effectiveRole } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    const enterUnifiedGuestDashboard = async () => {
      if (!hasSession || (isGuest && effectiveRole !== persona)) {
        await continueAsGuest(persona);
      }
      if (active) {
        navigate('/dashboard', { replace: true });
      }
    };
    enterUnifiedGuestDashboard();
    return () => {
      active = false;
    };
  }, [persona, continueAsGuest, hasSession, isGuest, effectiveRole, navigate]);

  return null;
};

export const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <HashRouter>
          <Suspense fallback={<div role="status" className="p-8">Loading workspace...</div>}>
          <Routes>
            {/* Public Landing & Authentication Pages */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/get-started" element={<GetStartedPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/login/client" element={<LoginPage initialRole="CLIENT" />} />
            <Route path="/login/developer" element={<LoginPage initialRole="DEVELOPER" />} />
            <Route path="/signup" element={<SignUpPage />} />
            <Route path="/signup/client" element={<SignUpPage initialRole="CLIENT" />} />
            <Route path="/signup/developer" element={<SignUpPage initialRole="DEVELOPER" />} />
            <Route path="/register" element={<SignUpPage />} />
            <Route path="/oauth/callback" element={<OAuthCallbackPage />} />

            {/* Legacy Guest Entry Aliases -> Unified Shared Dashboard in Demo Mode */}
            <Route path="/guest/client" element={<GuestEntryRedirect persona="CLIENT" />} />
            <Route path="/guest/developer" element={<GuestEntryRedirect persona="DEVELOPER" />} />
            <Route path="/guest/client/dashboard" element={<GuestEntryRedirect persona="CLIENT" />} />
            <Route path="/guest/developer/dashboard" element={<GuestEntryRedirect persona="DEVELOPER" />} />
            <Route path="/client-guest" element={<GuestEntryRedirect persona="CLIENT" />} />
            <Route path="/developer-guest" element={<GuestEntryRedirect persona="DEVELOPER" />} />

            {/* Guarded Unified Dashboard Workspace Routes */}
            <Route element={<ProtectedRoute />}>
              <Route element={<AppLayout />}>
                <Route path="/delivery/:projectId?/:milestoneId?/:view?" element={<Navigate to="/dashboard" replace />} />
                <Route path="/repository-projects" element={<ProjectsPage />} />
                <Route path="/overview" element={<DashboardPage />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/milestones" element={<MilestonesPage />} />

                {/* Evidence Routes: Adaptive & Role-Guarded */}
                <Route path="/evidence" element={<EvidencePage />} />
                <Route
                  path="/evidence/review"
                  element={
                    <RoleGuard allowedRole="CLIENT">
                      <EvidencePage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/evidence/submit"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <EvidencePage />
                    </RoleGuard>
                  }
                />

                {/* AI Verification & Milestone Acceptance (Both Client & Developer) */}
                <Route path="/agents" element={<VerificationPage />} />
                <Route path="/verification" element={<MilestoneVerificationPage />} />
                <Route path="/milestone-verification" element={<MilestoneVerificationPage />} />

                {/* Finance Routes: Adaptive & Role-Guarded */}
                <Route path="/invoices" element={<PaymentsPage />} />
                <Route
                  path="/invoices/review"
                  element={
                    <RoleGuard allowedRole="CLIENT">
                      <PaymentsPage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/invoices/earnings"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <PaymentsPage />
                    </RoleGuard>
                  }
                />
                <Route path="/payments" element={<PaymentActivityPage />} />
                <Route
                  path="/payments/payouts"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <PaymentActivityPage />
                    </RoleGuard>
                  }
                />

                {/* Analytics Routes: Adaptive & Role-Guarded */}
                <Route path="/analytics" element={<AnalyticsPage />} />
                <Route
                  path="/analytics/financial"
                  element={
                    <RoleGuard allowedRole="CLIENT">
                      <AnalyticsPage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/analytics/development"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <AnalyticsPage />
                    </RoleGuard>
                  }
                />

                <Route path="/integrations" element={<IntegrationsPage />} />
                <Route path="/ai-chat" element={<AiChatPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/settings" element={<SettingsPage />} />

                {/* Client-Only Marketplace Routes */}
                <Route
                  path="/find-developers"
                  element={
                    <RoleGuard allowedRole="CLIENT">
                      <FindDevelopersPage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/talent-pipeline"
                  element={
                    <RoleGuard allowedRole="CLIENT">
                      <TalentPipelinePage />
                    </RoleGuard>
                  }
                />

                {/* Developer-Only Resume Studio & Marketplace Routes */}
                <Route
                  path="/career-profile"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <CareerProfilePage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/opportunities"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <FindOpportunitiesPage />
                    </RoleGuard>
                  }
                />
                <Route
                  path="/my-applications"
                  element={
                    <RoleGuard allowedRole="DEVELOPER">
                      <MyApplicationsPage />
                    </RoleGuard>
                  }
                />
              </Route>
              <Route path="/paypal-sandbox/invoice/:invoiceId" element={<PayPalSandboxCheckoutPage />} />
            </Route>

            {/* Fallback Catch-all Route */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </HashRouter>
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;
