import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { LandingPage } from './components/LandingPage';
import { MedicareWaveLoader } from './components/common/MedicareWaveLoader';
import { sessionManager } from './services/auth/sessionManager';
import { masterAdminService } from './services/admin/masterAdminService';
import { doctorManagementService } from './services/clinical/doctorManagementService';
import { Activity } from 'lucide-react';

// Lazy-loaded routes and role portals to keep initial public bundle fast
const Auth = lazy(() => import('./components/Auth').then(m => ({ default: m.Auth })));
const Dashboard = lazy(() => import('./components/Dashboard').then(m => ({ default: m.Dashboard })));
const DepartmentList = lazy(() => import('./components/DepartmentList').then(m => ({ default: m.DepartmentList })));
const DoctorList = lazy(() => import('./components/DoctorList').then(m => ({ default: m.DoctorList })));
const BookingForm = lazy(() => import('./components/BookingForm').then(m => ({ default: m.BookingForm })));
const HospitalList = lazy(() => import('./components/HospitalList').then(m => ({ default: m.HospitalList })));
const DoctorPortal = lazy(() => import('./components/DoctorPortal').then(m => ({ default: m.DoctorPortal })));
const DoctorPatients = lazy(() => import('./components/DoctorPatients').then(m => ({ default: m.DoctorPatients })));
const CaseNotes = lazy(() => import('./components/CaseNotes').then(m => ({ default: m.CaseNotes })));
const AdminPortal = lazy(() => import('./components/AdminPortal').then(m => ({ default: m.AdminPortal })));
const DashboardLayout = lazy(() => import('./components/DashboardLayout').then(m => ({ default: m.DashboardLayout })));
const PaymentPage = lazy(() => import('./components/PaymentPage').then(m => ({ default: m.PaymentPage })));
const ProfilePage = lazy(() => import('./components/ProfilePage').then(m => ({ default: m.ProfilePage })));
const MedicalReportPage = lazy(() => import('./components/MedicalReportPage').then(m => ({ default: m.MedicalReportPage })));
const MyAppointments = lazy(() => import('./components/MyAppointments').then(m => ({ default: m.MyAppointments })));
const PrescriptionsPage = lazy(() => import('./components/PrescriptionsPage').then(m => ({ default: m.PrescriptionsPage })));
const SmartMedicationSchedule = lazy(() => import('./components/SmartMedicationSchedule').then(m => ({ default: m.SmartMedicationSchedule })));
const BillingPage = lazy(() => import('./components/BillingPage').then(m => ({ default: m.BillingPage })));
const FindDoctorPage = lazy(() => import('./components/FindDoctorPage').then(m => ({ default: m.FindDoctorPage })));
const SupportChatPage = lazy(() => import('./components/SupportChatPage').then(m => ({ default: m.SupportChatPage })));
const NotificationsPage = lazy(() => import('./components/NotificationsPage').then(m => ({ default: m.NotificationsPage })));
const SettingsPage = lazy(() => import('./components/SettingsPage').then(m => ({ default: m.SettingsPage })));
const TelemedicineUI = lazy(() => import('./components/TelemedicineUI').then(m => ({ default: m.TelemedicineUI })));
const AboutUs = lazy(() => import('./components/AboutUs').then(m => ({ default: m.AboutUs })));
const ServicesAndContactPage = lazy(() => import('./components/ServicesAndContactPage').then(m => ({ default: m.ServicesAndContactPage })));
const DoctorProfilePage = lazy(() => import('./components/doctor/DoctorProfilePage').then(m => ({ default: m.DoctorProfilePage })));
const DoctorSettingsPage = lazy(() => import('./components/doctor/DoctorSettingsPage').then(m => ({ default: m.DoctorSettingsPage })));
const HospitalAdminLogin = lazy(() => import('./components/auth/HospitalAdminLogin').then(m => ({ default: m.HospitalAdminLogin })));
const SessionTimeoutModal = lazy(() => import('./components/auth/SessionTimeoutModal').then(m => ({ default: m.SessionTimeoutModal })));
const PrivacyPolicyPage = lazy(() => import('./components/PrivacyPolicyPage').then(m => ({ default: m.PrivacyPolicyPage })));
const TermsOfServicePage = lazy(() => import('./components/TermsOfServicePage').then(m => ({ default: m.TermsOfServicePage })));
const DiagnosticLabPortal = lazy(() => import('./components/clinical/DiagnosticLabPortal').then(m => ({ default: m.DiagnosticLabPortal })));
const PharmacyPartnerPortal = lazy(() => import('./components/clinical/PharmacyPartnerPortal').then(m => ({ default: m.PharmacyPartnerPortal })));
const NearbyHealthcareDiscovery = lazy(() => import('./components/location/NearbyHealthcareDiscovery').then(m => ({ default: m.NearbyHealthcareDiscovery })));
const DoctorCommunityPage = lazy(() => import('./components/doctor/DoctorCommunityPage').then(m => ({ default: m.DoctorCommunityPage })));
const CareTeamChatPanel = lazy(() => import('./components/chat/CareTeamChatPanel').then(m => ({ default: m.CareTeamChatPanel })));
const DoctorAIAssistantPage = lazy(() => import('./components/doctor/DoctorAIAssistantPage').then(m => ({ default: m.DoctorAIAssistantPage })));

type View = 
  // Shared Views
  | 'about-us' | 'services-contact' | 'contact-us' | 'services'
  // Admin Views
  | 'admin-portal' | 'admin-patients' | 'admin-doctors' | 'admin-departments' 
  | 'admin-beds' | 'admin-lab' | 'admin-pharmacy' | 'admin-billing' 
  | 'admin-inventory' | 'admin-reports' | 'admin-users' 
  | 'admin-medical-reports' | 'admin-files' | 'admin-payments' | 'admin-notifications'
  // Doctor Views
  | 'doctor-portal' | 'doctor-appointments' | 'doctor-patients' | 'doctor-records' 
  | 'doctor-lab' | 'doctor-prescriptions' | 'doctor-notes' | 'doctor-community' | 'doctor-team-chat' | 'doctor-ai-assistant'
  | 'doctor-notifications' | 'doctor-profile'
  | 'doctor-medical-reports' | 'doctor-settings'
  // Lab & Pharmacy Partner Views
  | 'lab-portal' | 'lab-reports' | 'lab-notifications' | 'lab-profile'
  | 'pharmacy-portal' | 'pharmacy-notifications' | 'pharmacy-profile'
  // Patient Views
  | 'dashboard' | 'hospitals' | 'departments' | 'doctors' | 'booking' | 'payment'
  | 'patient-appointments' | 'patient-records' | 'patient-lab' | 'patient-prescriptions' 
  | 'patient-billing' | 'patient-find-doctor' | 'patient-find-hospital' | 'patient-support' | 'patient-team-chat' | 'patient-profile'
  | 'patient-medical-reports' | 'patient-notifications' | 'patient-location-map'
  | 'telemedicine' | 'bed-availability' | 'pharmacy' | 'ambulance'
  | 'settings';

interface ViewState {
  current: View;
  selectedHospital?: string;
  selectedDepartment?: string;
  selectedDoctor?: string;
  bookingType?: 'In-person' | 'Tele-consultation';
  bookingFee?: number;
  bookingAppointmentId?: string;
  bookingDoctorId?: string;
}

function PlaceholderView({ title }: { title: string }) {
  return (
    <div className="card p-12 text-center animate-fadeIn">
      <div className="bg-[var(--color-mist)]/50 w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-6">
        <Activity className="text-[var(--color-primary)] w-8 h-8" />
      </div>
      <h2 className="font-display text-2xl font-semibold text-[var(--color-ink)] mb-2">{title}</h2>
      <p className="text-[var(--color-muted)] max-w-md mx-auto text-sm">
        This module is currently under development. Our team is working hard to bring you the best experience for {title.toLowerCase()}.
      </p>
      <button className="btn-primary mt-8 min-h-[44px] px-6">Learn More</button>
    </div>
  );
}

type PublicView = 'landing' | 'auth' | 'doctors' | 'hospitals' | 'services-contact' | 'services' | 'about-us' | 'contact-us' | 'privacy' | 'terms' | 'not-found';

function resolvePublicViewFromPath(): PublicView {
  if (typeof window === 'undefined') return 'landing';
  const path = window.location.pathname.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  if (params.has('staff_activate') || params.has('invite')) return 'auth';
  if (path === '/' || path === '') return 'landing';
  if (path === '/services-contact' || path === '/services' || path.startsWith('/services/') || path === '/contact-us' || path === '/contact' || path.startsWith('/contact')) return 'services-contact';
  if (path === '/doctors' || path.startsWith('/doctors/')) return 'doctors';
  if (path === '/hospitals' || path.startsWith('/hospitals/')) return 'hospitals';
  if (path === '/about-us' || path === '/about' || path.startsWith('/about')) return 'about-us';
  if (path === '/privacy' || path === '/privacy-policy') return 'privacy';
  if (path === '/terms' || path === '/terms-of-service') return 'terms';
  if (path === '/auth' || path === '/login' || path === '/admin-login') return 'auth';
  if (
    path.startsWith('/dashboard') ||
    path.startsWith('/patient') ||
    path.startsWith('/doctor') ||
    path.startsWith('/lab') ||
    path.startsWith('/pharmacy') ||
    path.startsWith('/admin') ||
    path.startsWith('/settings') ||
    path.startsWith('/booking') ||
    path.startsWith('/payment')
  ) {
    return 'auth';
  }
  return 'not-found';
}

function resolveInitialAuthRoleFromPath(): 'patient' | 'doctor' | 'admin' | 'lab_technician' | 'pharmacist' {
  if (typeof window === 'undefined') return 'patient';
  const path = window.location.pathname.toLowerCase();
  if (path === '/admin-login' || path.startsWith('/admin')) return 'admin';
  if (path.startsWith('/lab')) return 'lab_technician';
  if (path.startsWith('/pharmacy')) return 'pharmacist';
  if (path.startsWith('/doctor')) return 'doctor';
  return 'patient';
}

function getPathForPublicView(view: PublicView): string {
  switch (view) {
    case 'services-contact': return '/services-contact';
    case 'services': return '/services';
    case 'doctors': return '/doctors';
    case 'hospitals': return '/hospitals';
    case 'about-us': return '/about-us';
    case 'contact-us': return '/contact-us';
    case 'privacy': return '/privacy';
    case 'terms': return '/terms';
    case 'auth': return '/auth';
    case 'landing':
    default: return '/';
  }
}

function getHomeViewForRole(role: string): View {
  switch (role) {
    case 'doctor': return 'doctor-portal';
    case 'admin': return 'admin-portal';
    case 'lab_technician': return 'lab-portal';
    case 'pharmacist': return 'pharmacy-portal';
    default: return 'dashboard';
  }
}

function getHomePathForRole(role: string): string {
  switch (role) {
    case 'doctor': return '/doctor';
    case 'admin': return '/admin';
    case 'lab_technician': return '/lab';
    case 'pharmacist': return '/pharmacy';
    default: return '/dashboard';
  }
}

function AppContent() {
  const { user, loading, role, partnerStatus, signOut, signInHospitalAdmin } = useAuth();
  const [publicView, setPublicView] = useState<PublicView>(resolvePublicViewFromPath);
  const [selectedPublicDepartment, setSelectedPublicDepartment] = useState<string | undefined>(undefined);
  const [authRole, setAuthRole] = useState<'patient' | 'doctor' | 'admin' | 'lab_technician' | 'pharmacist'>(resolveInitialAuthRoleFromPath);
  const [viewState, setViewState] = useState<ViewState>({ 
    current: 'dashboard' 
  });

  const navigateToPublicView = useCallback((view: PublicView, updateHistory = true, replace = false) => {
    setPublicView(view);
    if (updateHistory && typeof window !== 'undefined') {
      const targetPath = getPathForPublicView(view);
      if (window.location.pathname !== targetPath) {
        if (replace) {
          window.history.replaceState({ view }, '', targetPath);
        } else {
          window.history.pushState({ view }, '', targetPath);
        }
      }
    }
  }, []);

  // Sync with browser back/forward buttons
  useEffect(() => {
    const handlePopState = () => {
      const resolved = resolvePublicViewFromPath();
      setPublicView(resolved);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const currentViewRef = useRef(viewState.current);
  useEffect(() => {
    currentViewRef.current = viewState.current;
  }, [viewState]);

  // Handle Initial Role-Based Redirect
  useEffect(() => {
    if (!loading && user && role) {
      const homeView = getHomeViewForRole(role);
      setViewState({ current: homeView });
      const pathLower = window.location.pathname.toLowerCase();
      if (pathLower === '/auth' || pathLower === '/login' || pathLower === '/admin-login') {
        const targetPath = getHomePathForRole(role);
        setPublicView('landing');
        if (typeof window !== 'undefined' && window.location.pathname !== targetPath) {
          window.history.replaceState({ view: homeView }, '', targetPath);
        }
      }
    }
  }, [role, user, loading]);

  const setView = useCallback((view: View) => {
    setViewState({ current: view });
  }, []);

  const handleAdminLogout = useCallback(async () => {
    await signOut();
  }, [signOut]);

  // Expose setView globally for quick component access
  useEffect(() => {
    (window as any).setView = setView;
    (window as any).goToBooking = (doctorId: string) => {
      setViewState(prev => ({ ...prev, current: 'booking', selectedDoctor: doctorId }));
    };
    
    // Listen for custom navigation events
    const handleNav = (e: any) => setView(e.detail);
    window.addEventListener('navigate', handleNav);
    return () => window.removeEventListener('navigate', handleNav);
  }, [setView]);

  const navigateToDoctors = (departmentId: string) => {
    setViewState({ current: 'doctors', selectedDepartment: departmentId, selectedHospital: viewState.selectedHospital });
  };

  const doctorTeamChatRole = useMemo<'junior_resident' | 'senior_consultant'>(() => {
    if (role !== 'doctor' || !user) return 'senior_consultant';
    const resolved = doctorManagementService.resolveActiveDoctor(
      user.email,
      user.uid,
      { displayName: user.displayName }
    );
    return resolved?.hierarchyRole === 'junior_resident'
      ? 'junior_resident'
      : 'senior_consultant';
  }, [role, user]);

  const navigateToBooking = (doctorId: string) => {
    setViewState({ ...viewState, current: 'booking', selectedDoctor: doctorId });
  };

  const selectHospital = (hospitalId: string) => {
    setViewState({ current: 'departments', selectedHospital: hospitalId });
  };

  const isDevelopmentSkipLogin = false;

  const [doctorGate, setDoctorGate] = useState<{
    status: 'idle' | 'checking' | 'allowed' | 'denied';
    reason?: string;
    key?: string;
  }>({ status: 'idle' });

  useEffect(() => {
    if (isDevelopmentSkipLogin || role !== 'doctor' || !user) {
      setDoctorGate({ status: 'idle' });
      return;
    }
    const key = `${user.uid}:${user.email || ''}`;
    let cancelled = false;
    setDoctorGate({ status: 'checking', key });
    masterAdminService
      .verifyDoctorLoginAccessRemote(user.email || '', user.uid)
      .then((res) => {
        if (cancelled) return;
        setDoctorGate({
          status: res.allowed ? 'allowed' : 'denied',
          reason: res.reason,
          key,
        });
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = masterAdminService.checkDoctorLoginAccess(user.email || '');
        setDoctorGate({
          status: fallback.allowed ? 'allowed' : 'denied',
          reason: fallback.reason,
          key,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [role, user, isDevelopmentSkipLogin]);

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="fullscreen" 
        text="Starting Olmera Healthcare" 
        subtitle="Connecting clinical telemetry, verified records, and care network..." 
      />
    );
  }

  if (!user && !isDevelopmentSkipLogin) {
    if (publicView === 'auth') {
      if (authRole === 'admin') {
        return (
          <main id="main-content">
            <HospitalAdminLogin 
              onSuccess={(adminProfile, sessionToken) => {
                signInHospitalAdmin(adminProfile, sessionToken);
                setPublicView('landing');
                setViewState({ current: 'admin-portal' });
                if (typeof window !== 'undefined') {
                  window.history.replaceState({ view: 'admin-portal' }, '', '/admin');
                }
              }}
              onBackToPublic={() => navigateToPublicView('landing')}
            />
          </main>
        );
      }

      return (
        <main id="main-content">
          <Auth 
            onBack={() => navigateToPublicView('landing')} 
            initialRole={authRole} 
            onSwitchToHospitalAdmin={() => setAuthRole('admin')}
          />
        </main>
      );
    }

    if (publicView === 'doctors') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <main id="main-content">
            <FindDoctorPage 
              initialSpecialty={selectedPublicDepartment}
              onBack={() => {
                setSelectedPublicDepartment(undefined);
                navigateToPublicView('landing');
              }} 
              onSelectDoctor={(_doctorId) => {
                setAuthRole('patient');
                navigateToPublicView('auth');
              }}
            />
          </main>
        </div>
      );
    }

    if (publicView === 'hospitals') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <main id="main-content">
            <HospitalList 
              onBack={() => navigateToPublicView('landing')} 
              onSelectHospital={(_hospitalId) => {
                setAuthRole('patient');
                navigateToPublicView('auth');
              }}
            />
          </main>
        </div>
      );
    }

    if (publicView === 'privacy') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <div className="max-w-7xl mx-auto">
            <button
              onClick={() => navigateToPublicView('landing')}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors mb-6 px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] min-h-[44px]"
            >
              ← Back to Homepage
            </button>
            <main id="main-content">
              <PrivacyPolicyPage />
            </main>
          </div>
        </div>
      );
    }

    if (publicView === 'terms') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <div className="max-w-7xl mx-auto">
            <button
              onClick={() => navigateToPublicView('landing')}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors mb-6 px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] min-h-[44px]"
            >
              ← Back to Homepage
            </button>
            <main id="main-content">
              <TermsOfServicePage />
            </main>
          </div>
        </div>
      );
    }

    if (publicView === 'services-contact' || publicView === 'services' || publicView === 'contact-us') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <div className="max-w-7xl mx-auto">
            <button
              onClick={() => navigateToPublicView('landing')}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors mb-6 px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] min-h-[44px]"
            >
              ← Back to Homepage
            </button>
            <main id="main-content">
              <ServicesAndContactPage />
            </main>
          </div>
        </div>
      );
    }

    if (publicView === 'about-us') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] p-4 sm:p-8">
          <div className="max-w-7xl mx-auto">
            <button
              onClick={() => navigateToPublicView('landing')}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors mb-6 px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] min-h-[44px]"
            >
              ← Back to Homepage
            </button>
            <main id="main-content">
              <AboutUs />
            </main>
          </div>
        </div>
      );
    }

    if (publicView === 'not-found') {
      return (
        <div className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center p-6">
          <main id="main-content" className="card max-w-md w-full p-8 text-center space-y-4">
            <p className="text-xs font-semibold uppercase tracking-widest text-[var(--color-primary)]">404</p>
            <h1 className="font-display text-3xl text-[var(--color-ink)]">Page not found</h1>
            <p className="text-sm text-[var(--color-muted)]">
              The page you requested could not be found. Return to the Olmera homepage to browse doctors, hospitals, or services.
            </p>
            <button
              onClick={() => navigateToPublicView('landing')}
              className="btn-primary min-h-[44px] px-6"
            >
              Return to Olmera Home
            </button>
          </main>
        </div>
      );
    }

    return (
      <LandingPage 
        onOpenAuth={(selectedRole) => {
          if (selectedRole) setAuthRole(selectedRole);
          navigateToPublicView('auth');
        }}
        onNavigateToView={(view, data) => {
          if (['doctors', 'hospitals', 'services-contact', 'services', 'about-us', 'contact-us', 'privacy', 'terms'].includes(view)) {
            setSelectedPublicDepartment(view === 'doctors' ? data?.department : undefined);
            navigateToPublicView(view as any);
          } else {
            setAuthRole('patient');
            navigateToPublicView('auth');
          }
        }}
      />
    );
  }

  const currentUser = user || (isDevelopmentSkipLogin ? { email: 'dev.user@olmera.health', uid: 'dev-user-id' } : null);
  const currentRole = role || (isDevelopmentSkipLogin ? 'patient' : null);

  const renderContent = () => {
    // Shared Global Views
    if (viewState.current === 'about-us') return <AboutUs />;
    if (viewState.current === 'services-contact' || viewState.current === 'contact-us' || viewState.current === 'services') {
      return <ServicesAndContactPage />;
    }

    // Role-Based Routing
    if (currentRole === 'doctor') {
      if (!isDevelopmentSkipLogin) {
        const expectedKey = `${currentUser?.uid || ''}:${currentUser?.email || ''}`;
        if (doctorGate.key !== expectedKey || doctorGate.status === 'checking' || doctorGate.status === 'idle') {
          return (
            <div className="flex items-center justify-center min-h-[320px]">
              <MedicareWaveLoader variant="inline" text="Verifying doctor credentials..." />
            </div>
          );
        }
        if (doctorGate.status === 'denied') {
          return (
            <div className="card p-8 max-w-lg mx-auto my-12 text-center space-y-4">
              <h2 className="font-display text-2xl font-semibold text-[var(--color-ink)]">
                Doctor Portal Access Pending
              </h2>
              <p className="text-sm text-[var(--color-muted)]">
                {doctorGate.reason || 'Your doctor registration requires Master Admin approval before accessing the Doctor Portal.'}
              </p>
              <button
                onClick={() => signOut()}
                className="btn-primary px-6 py-2.5 text-xs font-semibold min-h-[44px]"
              >
                Sign Out
              </button>
            </div>
          );
        }
      }
      switch (viewState.current) {
        case 'doctor-portal': return <DoctorPortal />;
        case 'doctor-appointments': return <MyAppointments />;
        case 'doctor-patients': return <DoctorPatients />;
        case 'doctor-notes': return <CaseNotes />;
        case 'doctor-community': return <DoctorCommunityPage />;
        case 'doctor-team-chat':
          return <CareTeamChatPanel portalRole={doctorTeamChatRole} />;
        case 'doctor-ai-assistant': return <DoctorAIAssistantPage />;
        case 'doctor-prescriptions': return <PrescriptionsPage />;
        case 'doctor-notifications': return <NotificationsPage />;
        case 'doctor-medical-reports': return <MedicalReportPage />;
        case 'doctor-records': return <MedicalReportPage pageLabel="Patient Clinical Records" />;
        case 'doctor-lab': return <DiagnosticLabPortal />;
        case 'doctor-profile': return <DoctorProfilePage />;
        case 'doctor-settings':
        case 'settings':
          return <DoctorSettingsPage />;
        default: return <DoctorPortal />;
      }
    }

    if (currentRole === 'lab_technician') {
      if (partnerStatus && partnerStatus !== 'active') {
        return (
          <div className="card p-8 max-w-lg mx-auto my-12 text-center space-y-4">
            <h2 className="font-display text-2xl font-semibold text-[var(--color-ink)]">
              {partnerStatus === 'revoked' ? 'Lab Partner Access Revoked' : 'Lab Partner Access Pending'}
            </h2>
            <p className="text-sm text-[var(--color-muted)]">
              {partnerStatus === 'revoked'
                ? 'Your Diagnostic Lab Partner access has been revoked by the Master Admin.'
                : 'Your Diagnostic Lab Partner registration is awaiting Master Admin approval and RBAC permission assignment.'}
            </p>
            <button
              onClick={() => signOut()}
              className="btn-primary px-6 py-2.5 text-xs font-semibold min-h-[44px]"
            >
              Sign Out
            </button>
          </div>
        );
      }
      switch (viewState.current) {
        case 'lab-reports': return <MedicalReportPage pageLabel="Published Diagnostic Reports" />;
        case 'lab-notifications': return <NotificationsPage />;
        case 'lab-profile': return <ProfilePage />;
        case 'settings': return <SettingsPage />;
        case 'lab-portal':
        default:
          return <DiagnosticLabPortal />;
      }
    }

    if (currentRole === 'pharmacist') {
      if (partnerStatus && partnerStatus !== 'active') {
        return (
          <div className="card p-8 max-w-lg mx-auto my-12 text-center space-y-4">
            <h2 className="font-display text-2xl font-semibold text-[var(--color-ink)]">
              {partnerStatus === 'revoked' ? 'Pharmacy Partner Access Revoked' : 'Pharmacy Partner Access Pending'}
            </h2>
            <p className="text-sm text-[var(--color-muted)]">
              {partnerStatus === 'revoked'
                ? 'Your Pharmacy Partner access has been revoked by the Master Admin.'
                : 'Your Pharmacy Partner registration is awaiting Master Admin approval and RBAC permission assignment.'}
            </p>
            <button
              onClick={() => signOut()}
              className="btn-primary px-6 py-2.5 text-xs font-semibold min-h-[44px]"
            >
              Sign Out
            </button>
          </div>
        );
      }
      switch (viewState.current) {
        case 'pharmacy-notifications': return <NotificationsPage />;
        case 'pharmacy-profile': return <ProfilePage />;
        case 'settings': return <SettingsPage />;
        case 'pharmacy-portal':
        default:
          return <PharmacyPartnerPortal />;
      }
    }

    if (currentRole === 'admin') {
      if (viewState.current === 'admin-lab') return <DiagnosticLabPortal />;
      if (viewState.current === 'admin-pharmacy') return <PharmacyPartnerPortal />;
      return <AdminPortal />; // AdminPortal handles its own internal tabs
    }

    // Patient Views (Default)
    switch (viewState.current) {
      case 'dashboard': return <Dashboard onBookNew={() => setView('hospitals')} />;
      case 'hospitals': return <HospitalList onSelectHospital={selectHospital} />;
      case 'departments':
        return viewState.selectedHospital ? (
          <div className="animate-fadeIn">
            <h2 className="text-2xl font-bold text-slate-800 dark:text-white mb-6">Select Department</h2>
            <DepartmentList onSelectDepartment={navigateToDoctors} />
          </div>
        ) : <HospitalList onSelectHospital={selectHospital} />;
      case 'doctors':
        return viewState.selectedDepartment ? (
          <DoctorList
            departmentId={viewState.selectedDepartment}
            hospitalId={viewState.selectedHospital}
            onSelectDoctor={navigateToBooking}
            onBack={() => setView('departments')}
          />
        ) : (
          <FindDoctorPage />
        );
      case 'booking':
        return viewState.selectedDoctor ? (
          <BookingForm
            doctorId={viewState.selectedDoctor}
            onBack={() => setView('doctors')}
            onSuccess={(info) =>
              setViewState(prev => ({
                ...prev,
                current: 'payment',
                bookingType: info?.appointmentType || 'In-person',
                bookingFee:
                  info?.fee ??
                  (info?.appointmentType === 'Tele-consultation' ? 800 : 1200),
                bookingAppointmentId: info?.appointmentId,
                bookingDoctorId: info?.doctorId || viewState.selectedDoctor,
              }))
            }
          />
        ) : (
          <HospitalList onSelectHospital={selectHospital} />
        );
      case 'payment':
        return (
          <PaymentPage
            amount={viewState.bookingFee ?? (viewState.bookingType === 'Tele-consultation' ? 800 : 1200)}
            appointmentId={viewState.bookingAppointmentId}
            doctorId={viewState.bookingDoctorId}
            bookingType={viewState.bookingType || 'In-person'}
            onSuccess={() => setView('dashboard')}
            onCancel={() => setView('dashboard')}
          />
        );
      case 'patient-appointments': return <MyAppointments />;
      case 'patient-records': return <MedicalReportPage pageLabel="Centralized Digital Health Records" />;
      case 'patient-medical-reports': return <MedicalReportPage pageLabel="Lab & Diagnostic Reports" />;
      case 'patient-lab': return <MedicalReportPage pageLabel="Lab Reports" />;
      case 'patient-prescriptions': return <SmartMedicationSchedule />;
      case 'patient-billing': return <BillingPage />;
      case 'patient-find-doctor': return <FindDoctorPage />;
      case 'patient-find-hospital': return <HospitalList onSelectHospital={selectHospital} />;
      case 'patient-support': return <SupportChatPage />;
      case 'patient-team-chat': return <CareTeamChatPanel portalRole="patient" />;
      case 'patient-profile': return <ProfilePage />;
      case 'patient-notifications': return <NotificationsPage />;
      case 'patient-location-map': 
        return <NearbyHealthcareDiscovery onSelectHospitalForBooking={selectHospital} onNavigateToView={(view) => setView(view as any)} />;
      case 'telemedicine': return <TelemedicineUI onBack={() => setView('dashboard')} />;
      case 'pharmacy': return <SmartMedicationSchedule />;
      case 'bed-availability': return <PlaceholderView title="Bed & ICU Availability" />;
      case 'ambulance': return <PlaceholderView title="Emergency Ambulance Dispatch" />;
      case 'settings': return <SettingsPage />;
      default: return <Dashboard onBookNew={() => setView('hospitals')} />;
    }
  };

  console.log('App Rendering', { currentRole, viewState: viewState.current });

  // SessionTimeoutModal is rendered for all authenticated admin users regardless of current view
  return (
    <>
      {currentRole === 'admin' && (
        <SessionTimeoutModal onLogout={handleAdminLogout} />
      )}
      {currentRole === 'admin' && !['about-us', 'contact-us', 'services'].includes(viewState.current) ? (
        renderContent()
      ) : (
        <DashboardLayout 
          currentView={viewState.current} 
          setView={setView} 
          role={currentRole as any}
          user={currentUser}
        >
          {renderContent()}
        </DashboardLayout>
      )}
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <Suspense
        fallback={
          <MedicareWaveLoader
            variant="fullscreen"
            text="Loading Olmera"
            subtitle="Preparing clinical workspace..."
          />
        }
      >
        <AppContent />
      </Suspense>
    </AuthProvider>
  );
}

export default App;
