import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import {
  OlmeraPulseIcon, OlmeraCalendarIcon, OlmeraConsultIcon, OlmeraSearchIcon,
  OlmeraHospitalIcon, OlmeraShieldIcon, OlmeraArrowRightIcon, OlmeraChevronRightIcon,
  OlmeraLockIcon, OlmeraSunIcon, OlmeraMoonIcon, OlmeraMenuIcon, OlmeraCloseIcon,
  OlmeraCheckIcon, OlmeraVideoIcon, OlmeraRecordIcon, OlmeraBedIcon,
  OlmeraPhoneIcon, OlmeraSpecialistIcon, OlmeraNeuroIcon, OlmeraOrthoIcon,
  OlmeraCareRingIcon, OlmeraLabIcon, OlmeraPharmacyIcon
} from './icons/OlmeraIcons';
import { OlmeraWordmark } from './brand/OlmeraWordmark';
import { TrustFallback } from './3d/SceneFallbacks';
import { masterAdminService, SpecialityCount, MasterDoctorRecord } from '../services/admin/masterAdminService';

const ClinicalTrustScene = lazy(() => import('./3d/ClinicalTrustScene'));

interface LandingPageProps {
  onOpenAuth: (role?: 'patient' | 'doctor' | 'admin' | 'lab_technician' | 'pharmacist') => void;
  onNavigateToView?: (view: string, data?: any) => void;
}

export function LandingPage({ onOpenAuth, onNavigateToView }: LandingPageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [portalMenuOpen, setPortalMenuOpen] = useState(false);
  const portalMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!portalMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (portalMenuRef.current && !portalMenuRef.current.contains(event.target as Node)) {
        setPortalMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPortalMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [portalMenuOpen]);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    if (typeof document !== 'undefined') {
      return document.documentElement.classList.contains('dark');
    }
    return false;
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      setIsDarkMode(document.documentElement.classList.contains('dark'));
    }
  }, []);

  const toggleDarkMode = () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    if (nextDark) {
      document.documentElement.classList.add('dark');
      document.body.classList.add('dark');
      localStorage.setItem('olmera_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.remove('dark');
      localStorage.setItem('olmera_theme', 'light');
    }
    setIsDarkMode(nextDark);
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [sosActive, setSosActive] = useState(false);
  const [activeDoctors, setActiveDoctors] = useState<MasterDoctorRecord[]>(() =>
    masterAdminService.getActiveDoctors()
  );
  const [specialityCounts, setSpecialityCounts] = useState<SpecialityCount[]>(() =>
    masterAdminService.getSpecialityCounts()
  );

  useEffect(() => {
    const syncMaster = () => {
      setActiveDoctors(masterAdminService.getActiveDoctors());
      setSpecialityCounts(masterAdminService.getSpecialityCounts());
    };
    syncMaster();
    return masterAdminService.subscribe(syncMaster);
  }, []);

  const PERSISTENT_DEPARTMENTS = [
    {
      name: 'Cardiology',
      desc: 'Coronary wellness, preventive heart care, and diagnostic cardiovascular evaluation.',
      image: '/images/dept-cardiology.webp',
      srcSet: '/images/dept-cardiology-800.webp 800w, /images/dept-cardiology.webp 1600w',
      alt: 'Cardiovascular coronary anatomy and human heart structure',
    },
    {
      name: 'Neurology',
      desc: 'Stroke recovery, memory and brain health, advanced imaging, and rehabilitation.',
      image: '/images/dept-neurology.webp',
      srcSet: '/images/dept-neurology-800.webp 800w, /images/dept-neurology.webp 1600w',
      alt: 'Clinical cranial neuro-imaging and cerebral brain anatomy',
    },
    {
      name: 'Pediatrics',
      desc: 'Childhood developmental wellness, neonatal monitoring, and pediatric cardiopulmonary care.',
      image: '/images/dept-pediatrics.webp',
      srcSet: '/images/dept-pediatrics-800.webp 800w, /images/dept-pediatrics.webp 1600w',
      alt: 'Pediatric clinical examination and infant care',
    },
    {
      name: 'Orthopedics & Spine',
      desc: 'Spinal column health, joint mobility, trauma rehabilitation, and bone structure care.',
      image: '/images/dept-orthopedics.webp',
      srcSet: '/images/dept-orthopedics-800.webp 800w, /images/dept-orthopedics.webp 1600w',
      alt: 'Human vertebral spinal column, skeletal joints, and bone structure',
    },
    {
      name: 'Maternal & Women’s Health',
      desc: 'Comprehensive prenatal obstetrics, fetal ultrasound monitoring, and maternal care.',
      image: '/images/dept-maternal.webp',
      srcSet: '/images/dept-maternal-800.webp 800w, /images/dept-maternal.webp 1600w',
      alt: 'Obstetric prenatal ultrasound diagnostic screen showing fetal monitoring',
    },
    {
      name: 'Internal Medicine',
      desc: 'Evidence-based pulmonary diagnosis, vital organ assessment, and metabolic health.',
      image: '/images/dept-internal-medicine.webp',
      srcSet: '/images/dept-internal-medicine-800.webp 800w, /images/dept-internal-medicine.webp 1600w',
      alt: 'Thoracic chest radiograph displaying human lungs and internal vital organs',
    },
    {
      name: 'Oncology & Diagnostics',
      desc: 'Multi-disciplinary cellular screening, high-resolution oncology imaging, and therapies.',
      image: '/images/dept-oncology.webp',
      srcSet: '/images/dept-oncology-800.webp 800w, /images/dept-oncology.webp 1600w',
      alt: 'High-magnification microscopic cellular histopathology and oncology diagnostic scan',
    },
    {
      name: 'Telehealth (24/7)',
      desc: 'Private high-fidelity video consultations with certified specialists and live vital monitoring.',
      image: '/images/dept-telemedicine.webp',
      srcSet: '/images/dept-telemedicine-800.webp 800w, /images/dept-telemedicine.webp 1600w',
      alt: 'Clinical digital monitor with physician examining patient telemetry remotely',
    },
  ];

  const countForDept = (deptName: string): number => {
    const target = deptName.trim().toLowerCase();
    return activeDoctors.filter((d) => {
      const spec = (d.specialization || '').trim().toLowerCase();
      const dept = (d.department || '').trim().toLowerCase();
      return spec === target || dept === target;
    }).length;
  };

  const persistentNamesLower = new Set(PERSISTENT_DEPARTMENTS.map((d) => d.name.toLowerCase()));
  const extraSpecialtyImageMap: Record<string, { image: string; srcSet?: string; alt: string }> = {
    'cardiac surgery': {
      image: '/images/diagnostics-mri-800.webp',
      alt: 'Cardiac surgical suite and advanced cardiovascular imaging',
    },
    'general medicine': {
      image: '/images/consultation-room-800.webp',
      alt: 'Outpatient general medicine consultation room',
    },
  };
  const extraFallbackImages = [
    { image: '/images/clinical-lab-800.webp', alt: 'Clinical diagnostic laboratory' },
    { image: '/images/doctor-internal-medicine-800.webp', alt: 'Physician consultation and care planning' },
    { image: '/images/hospital-institute-800.webp', srcSet: '/images/hospital-institute-800.webp 800w, /images/hospital-institute.webp 1600w', alt: 'Olmera tertiary hospital institute' },
  ];
  const extraSpecialties = specialityCounts
    .filter((item) => !persistentNamesLower.has(item.name.trim().toLowerCase()))
    .map((item, index) => {
      const key = item.name.trim().toLowerCase();
      const mapped = extraSpecialtyImageMap[key] || extraFallbackImages[index % extraFallbackImages.length];
      return {
        name: item.name,
        desc: `Verified ${item.name} consultations and coordinated care managed through the Master Portal.`,
        image: mapped.image,
        srcSet: mapped.srcSet,
        alt: `${item.name} — ${mapped.alt}`,
        doctors: item.count,
      };
    });

  const specialties = [
    ...PERSISTENT_DEPARTMENTS.map((dept) => ({
      ...dept,
      doctors: countForDept(dept.name),
    })),
    ...extraSpecialties,
  ].map((dept) => ({
    id: dept.name,
    ...dept,
  }));

  return (
    <div className="min-h-screen bg-[var(--color-bg)] text-[var(--color-ink)] font-ui transition-colors duration-300">
      
      {/* 1. TOP EMERGENCY & HELPLINE STRIP - Deep Fern Brand Header */}
      <aside aria-label="Emergency Notices and Helpline" className="bg-[var(--color-primary)] text-white text-[11px] border-b border-[var(--color-primary-hover)] font-ui relative overflow-hidden h-9 flex items-center select-none">
        <div className="w-full max-w-[1536px] mx-auto flex items-center justify-between gap-3 px-3 sm:px-4">
          <div className="flex items-center gap-2 shrink-0 z-10 bg-[var(--color-primary)] pr-2.5 py-1">
            <span className="w-2 h-2 rounded-full bg-[#FF7A59]"></span>
            <span className="font-semibold uppercase tracking-wider text-[10px] text-[#CFE3DD] hidden sm:inline">
              Emergency Response
            </span>
            <span className="text-white/25">|</span>
          </div>

          <div className="overflow-hidden flex-1 relative py-1">
            <div className="absolute left-0 top-0 bottom-0 w-8 bg-gradient-to-r from-[var(--color-primary)] to-transparent z-10 pointer-events-none" />
            <div className="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-[var(--color-primary)] to-transparent z-10 pointer-events-none" />

            <div className="flex w-max animate-marquee items-center text-[#F2EFE8]">
              <div className="flex items-center gap-7 shrink-0 pr-7">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="text-[#CFE3DD]">Helpline:</span>
                  <a href="tel:108" className="font-bold text-white hover:text-[#CFE3DD] underline transition-colors">
                    Dial 108 (24/7 Toll-Free)
                  </a>
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraPulseIcon size={12} className="text-[#CFE3DD] shrink-0" />
                  Trauma & Ambulance Dispatch Active Across Network Hubs
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraBedIcon size={12} className="text-[#FF7A59] shrink-0" />
                  Live Hospital Status: ICU & Critical Care Units Online
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraShieldIcon size={12} className="text-[#CFE3DD] shrink-0" />
                  Casualty & Acute Care: Immediate 24/7 Walk-In Service
                </span>
              </div>

              <div className="flex items-center gap-7 shrink-0 pr-7" aria-hidden="true">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="text-[#CFE3DD]">Helpline:</span>
                  <a href="tel:108" tabIndex={-1} className="font-bold text-white hover:text-[#CFE3DD] underline transition-colors">
                    Dial 108 (24/7 Toll-Free)
                  </a>
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraPulseIcon size={12} className="text-[#CFE3DD] shrink-0" />
                  Trauma & Ambulance Dispatch Active Across Network Hubs
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraBedIcon size={12} className="text-[#FF7A59] shrink-0" />
                  Live Hospital Status: ICU & Critical Care Units Online
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#CFE3DD]">
                  <OlmeraShieldIcon size={12} className="text-[#CFE3DD] shrink-0" />
                  Casualty & Acute Care: Immediate 24/7 Walk-In Service
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center shrink-0 z-10 bg-[var(--color-primary)] pl-2.5 py-1">
            <button
              onClick={() => setSosActive(!sosActive)}
              aria-expanded={sosActive}
              aria-label={sosActive ? 'Close emergency assistance drawer' : 'Open emergency assistance drawer'}
              className="bg-[var(--color-primary-hover)] hover:opacity-90 text-white px-3 py-1 rounded-full font-semibold uppercase tracking-wider text-[10px] transition-colors min-h-[28px] inline-flex items-center border border-white/20"
            >
              {sosActive ? 'Close SOS' : 'Emergency Assistance'}
            </button>
          </div>
        </div>
      </aside>

      {/* SOS Drawer if expanded */}
      {sosActive && (
        <div className="bg-[var(--color-surface-subtle)] border-b border-[var(--color-line)] p-6 animate-fadeIn">
          <div className="w-full max-w-[1536px] mx-auto space-y-4">
            <div className="p-3.5 bg-red-50 dark:bg-red-950/40 rounded-xl border border-red-200 dark:border-red-900/50 flex items-center gap-3 text-red-900 dark:text-red-200 text-xs">
              <OlmeraPulseIcon size={18} className="shrink-0 text-red-600" />
              <span><strong>Medical Emergency Protocol:</strong> If you or someone near you is experiencing chest pain, acute shortness of breath, severe trauma, or stroke symptoms, please call <strong>108</strong> immediately.</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="card p-5 bg-[var(--color-surface)] border-[var(--color-line)] shadow-sm">
                <div className="flex items-center gap-3 mb-2 text-[var(--color-primary)]">
                  <OlmeraBedIcon size={20} />
                  <h4 className="font-display font-semibold text-base text-[var(--color-ink)]">Emergency Trauma Dispatch</h4>
                </div>
                <p className="text-xs text-[var(--color-muted)] mb-4">
                  Rapid ICU paramedic team coordinated through accredited regional trauma triage centers.
                </p>
                <a href="tel:108" className="btn-primary w-full text-center py-2.5 text-xs flex items-center justify-center gap-2 min-h-[44px]">
                  <OlmeraPhoneIcon size={14} /> Call 108 Emergency Ambulance
                </a>
              </div>

              <div className="card p-5 bg-[var(--color-surface)] border-[var(--color-line)] shadow-sm">
                <div className="flex items-center gap-3 mb-2 text-[var(--color-primary)]">
                  <OlmeraPulseIcon size={20} />
                  <h4 className="font-display font-semibold text-base text-[var(--color-ink)]">ICU & Critical Beds</h4>
                </div>
                <p className="text-xs text-[var(--color-muted)] mb-4">
                  Real-time monitor of ventilator, ICU, and oxygen bed capacity across our 4 network facilities.
                </p>
                <button 
                  onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')}
                  className="btn-outline w-full text-center py-2.5 text-xs flex items-center justify-center gap-2 min-h-[44px]"
                >
                  View Live Bed Status
                </button>
              </div>

              <div className="card p-5 bg-[var(--color-surface)] border-[var(--color-line)] shadow-sm">
                <div className="flex items-center gap-3 mb-2 text-[var(--color-primary)]">
                  <OlmeraVideoIcon size={20} />
                  <h4 className="font-display font-semibold text-base text-[var(--color-ink)]">Immediate Doctor Triage</h4>
                </div>
                <p className="text-xs text-[var(--color-muted)] mb-4">
                  Consult with an on-call clinical physician via secure encrypted video link.
                </p>
                <button 
                  onClick={() => onOpenAuth('patient')}
                  className="btn-primary w-full text-center py-2.5 text-xs flex items-center justify-center gap-2 min-h-[44px]"
                >
                  Start Tele-Triage
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. PUBLIC HEADER & NAVIGATION */}
      <header className="sticky top-0 z-40 bg-[var(--color-surface)]/95 backdrop-blur-md border-b border-[var(--color-line)] transition-colors">
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between gap-6">
          
          <div 
            className="flex items-center gap-3 cursor-pointer shrink-0" 
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            <OlmeraWordmark className="h-9 w-auto" />
          </div>

          <nav className="hidden lg:flex items-center gap-5 xl:gap-8 text-sm font-medium text-[var(--color-muted)] whitespace-nowrap" aria-label="Primary navigation">
            <a href="#specialties" className="hover:text-[var(--color-primary)] transition-colors">
              Specialties
            </a>
            <button 
              onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')}
              className="hover:text-[var(--color-primary)] transition-colors cursor-pointer"
            >
              Hospitals &amp; Wards
            </button>
            <button 
              onClick={() => onNavigateToView ? onNavigateToView('doctors') : onOpenAuth('patient')}
              className="hover:text-[var(--color-primary)] transition-colors cursor-pointer"
            >
              Specialists
            </button>
            <a href="#features" className="hover:text-[var(--color-primary)] transition-colors">
              How We Care
            </a>
            <button 
              onClick={() => onNavigateToView ? onNavigateToView('about-us') : onOpenAuth('patient')}
              className="hover:text-[var(--color-primary)] transition-colors cursor-pointer"
            >
              About
            </button>
            <button 
              onClick={() => onNavigateToView ? onNavigateToView('services-contact') : onOpenAuth('patient')}
              className="hover:text-[var(--color-primary)] transition-colors cursor-pointer"
            >
              Services & Contact
            </button>
          </nav>

          <div className="flex items-center gap-3">
            <button 
              onClick={toggleDarkMode}
              className="p-2.5 rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-all min-h-[44px] min-w-[44px] flex items-center justify-center"
              aria-label="Toggle color theme"
            >
              {isDarkMode ? <OlmeraSunIcon size={18} /> : <OlmeraMoonIcon size={18} />}
            </button>

            <div className="relative hidden sm:block" ref={portalMenuRef}>
              <button
                type="button"
                onClick={() => setPortalMenuOpen((prev) => !prev)}
                aria-expanded={portalMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-[var(--color-ink)] hover:text-[var(--color-primary)] border border-[var(--color-line)] rounded-xl transition-all hover:bg-[var(--color-surface-subtle)] min-h-[44px]"
              >
                <OlmeraLockIcon size={14} /> Portal Sign In
              </button>

              {portalMenuOpen && (
                <div
                  role="menu"
                  aria-label="Portal Access Options"
                  className="absolute right-0 mt-2 w-72 p-2 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] shadow-lg z-50 space-y-1 animate-fadeIn"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setPortalMenuOpen(false); onOpenAuth('patient'); }}
                    className="w-full p-2.5 rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all flex items-center justify-between gap-2.5 text-left group min-h-[44px]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                        <OlmeraConsultIcon size={15} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-[var(--color-ink)] font-ui truncate">Patient Log In</p>
                        <p className="text-[10px] text-[var(--color-muted)] font-ui truncate">Appointments &amp; health vault</p>
                      </div>
                    </div>
                    <OlmeraArrowRightIcon size={14} className="text-[var(--color-muted)] group-hover:text-[var(--color-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>

                  <div className="border-t border-[var(--color-line)] my-1" />
                  <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                    Staff &amp; Partner Portals
                  </p>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setPortalMenuOpen(false); onOpenAuth('doctor'); }}
                    className="w-full p-2.5 rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all flex items-center justify-between gap-2.5 text-left group min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                        <OlmeraSpecialistIcon size={15} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-[var(--color-ink)] font-ui truncate">Specialist Console</p>
                        <p className="text-[10px] text-[var(--color-muted)] font-ui truncate">Senior &amp; Junior MD</p>
                      </div>
                    </div>
                    <OlmeraArrowRightIcon size={14} className="text-[var(--color-muted)] group-hover:text-[var(--color-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="lab-staff-login-btn"
                    onClick={() => { setPortalMenuOpen(false); onOpenAuth('lab_technician'); }}
                    aria-label="Lab Staff Login — Diagnostics and lab report portal"
                    className="w-full p-2.5 rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all flex items-center justify-between gap-2.5 text-left group min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                        <OlmeraLabIcon size={15} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-[var(--color-ink)] font-ui truncate">Lab Staff Login</p>
                        <p className="text-[10px] text-[var(--color-muted)] font-ui truncate">Diagnostics &amp; lab report portal</p>
                      </div>
                    </div>
                    <OlmeraArrowRightIcon size={14} className="text-[var(--color-muted)] group-hover:text-[var(--color-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="pharmacy-login-btn"
                    onClick={() => { setPortalMenuOpen(false); onOpenAuth('pharmacist'); }}
                    aria-label="Pharmacy Login — Prescriptions and order pickup"
                    className="w-full p-2.5 rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all flex items-center justify-between gap-2.5 text-left group min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                        <OlmeraPharmacyIcon size={15} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-[var(--color-ink)] font-ui truncate">Pharmacy Login</p>
                        <p className="text-[10px] text-[var(--color-muted)] font-ui truncate">Prescriptions and order pickup</p>
                      </div>
                    </div>
                    <OlmeraArrowRightIcon size={14} className="text-[var(--color-muted)] group-hover:text-[var(--color-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setPortalMenuOpen(false); onOpenAuth('admin'); }}
                    className="w-full p-2.5 rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all flex items-center justify-between gap-2.5 text-left group min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                        <OlmeraHospitalIcon size={15} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-[var(--color-ink)] font-ui truncate">Master Admin Portal</p>
                        <p className="text-[10px] text-[var(--color-muted)] font-ui truncate">Credits &amp; Governance</p>
                      </div>
                    </div>
                    <OlmeraArrowRightIcon size={14} className="text-[var(--color-muted)] group-hover:text-[var(--color-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>
                </div>
              )}
            </div>

            {/* Unified Deep Fern Primary Action CTA */}
            <button
              onClick={() => onOpenAuth('patient')}
              className="btn-primary px-5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 shadow-sm min-h-[44px]"
            >
              <OlmeraCalendarIcon size={15} /> Book Consultation
            </button>

            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="lg:hidden p-2.5 rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] min-h-[44px] min-w-[44px] flex items-center justify-center"
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <OlmeraCloseIcon size={20} /> : <OlmeraMenuIcon size={20} />}
            </button>
          </div>
        </div>

        {/* Mobile Dropdown Menu */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-[var(--color-line)] bg-[var(--color-surface)] p-6 space-y-4 animate-fadeIn">
            <nav className="flex flex-col gap-3 text-sm font-medium text-[var(--color-ink)]" aria-label="Mobile navigation">
              <a href="#specialties" onClick={() => setMobileMenuOpen(false)} className="p-2.5 hover:bg-[var(--color-surface-subtle)] rounded-lg">
                Specialties & Clinical Care
              </a>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onNavigateToView) { onNavigateToView('hospitals'); } else { onOpenAuth('patient'); }
                }}
                className="p-2.5 text-left hover:bg-[var(--color-surface-subtle)] rounded-lg"
              >
                Hospitals & Bed Status
              </button>
              <button 
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onNavigateToView) { onNavigateToView('doctors'); } else { onOpenAuth('patient'); }
                }}
                className="p-2.5 text-left hover:bg-[var(--color-surface-subtle)] rounded-lg"
              >
                Specialist Directory
              </button>
              <a href="#features" onClick={() => setMobileMenuOpen(false)} className="p-2.5 hover:bg-[var(--color-surface-subtle)] rounded-lg">
                How We Care
              </a>
              <button 
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onNavigateToView) { onNavigateToView('about-us'); } else { onOpenAuth('patient'); }
                }}
                className="p-2.5 text-left hover:bg-[var(--color-surface-subtle)] rounded-lg"
              >
                About Olmera
              </button>
              <button 
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (onNavigateToView) { onNavigateToView('services-contact'); } else { onOpenAuth('patient'); }
                }}
                className="p-2.5 text-left hover:bg-[var(--color-surface-subtle)] rounded-lg"
              >
                Services & Contact
              </button>
            </nav>

            <div className="pt-4 border-t border-[var(--color-line)] flex flex-col gap-2.5">
              <button
                onClick={() => { setMobileMenuOpen(false); onOpenAuth(); }}
                className="w-full btn-outline py-3 text-xs text-center font-semibold min-h-[44px]"
              >
                Sign In to Portal
              </button>
              <button
                onClick={() => { setMobileMenuOpen(false); onOpenAuth('patient'); }}
                className="w-full btn-primary py-3 text-xs text-center font-semibold min-h-[44px]"
              >
                Book Consultation Now
              </button>
              <div className="grid grid-cols-2 gap-2 pt-2">
                <button
                  onClick={() => { setMobileMenuOpen(false); onOpenAuth('doctor'); }}
                  className="btn-outline py-2.5 text-[11px] font-semibold min-h-[40px]"
                >
                  Specialist Login
                </button>
                <button
                  onClick={() => { setMobileMenuOpen(false); onOpenAuth('lab_technician'); }}
                  className="btn-outline py-2.5 text-[11px] font-semibold min-h-[40px]"
                >
                  Lab Staff Login
                </button>
                <button
                  onClick={() => { setMobileMenuOpen(false); onOpenAuth('pharmacist'); }}
                  className="btn-outline py-2.5 text-[11px] font-semibold min-h-[40px]"
                >
                  Pharmacy Login
                </button>
                <button
                  onClick={() => { setMobileMenuOpen(false); onOpenAuth('admin'); }}
                  className="btn-outline py-2.5 text-[11px] font-semibold min-h-[40px]"
                >
                  Master Admin
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Content Landmark */}
      <main id="main-content">

      {/* 3. HERO SECTION - Parchment & Deep Fern Calm Clinical Aesthetic */}
      <section 
        className="relative overflow-hidden pt-12 pb-16 lg:pt-16 lg:pb-24 border-b border-[var(--color-line)] bg-[var(--color-bg)] transition-colors"
      >
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            
            {/* Left Column: Value Proposition */}
            <div className="lg:col-span-7 space-y-6 text-center lg:text-left">

              <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.25rem] text-[var(--color-ink)] leading-[1.12]">
                Hospital appointments and medical records across our accredited care network.
              </h1>

              <p className="text-base sm:text-lg text-[var(--color-muted)] max-w-2xl mx-auto lg:mx-0 leading-relaxed font-ui font-normal">
                Book verified specialist consultations across 4 accredited hospitals and keep lab reports in one encrypted vault.
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-3.5 pt-2">
                <button
                  onClick={() => onOpenAuth('patient')}
                  className="w-full sm:w-auto btn-primary px-7 py-3.5 text-sm font-semibold rounded-xl flex items-center justify-center gap-2.5 shadow-sm transition-all min-h-[44px]"
                >
                  <OlmeraCalendarIcon size={16} /> Book Consultation
                </button>
                <button
                  onClick={() => onNavigateToView ? onNavigateToView('doctors') : onOpenAuth('patient')}
                  className="w-full sm:w-auto border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-ink)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-subtle)] px-7 py-3.5 text-sm font-semibold rounded-xl flex items-center justify-center gap-2.5 transition-all min-h-[44px]"
                >
                  <OlmeraConsultIcon size={16} /> Explore Specialists
                </button>
              </div>

            </div>

            {/* Right Column: Search Gateway & Asymmetric Portal Switcher */}
            <div className="lg:col-span-5 space-y-4">
              
              {/* Search Gateway Card */}
              <div className="card p-6 sm:p-7 bg-[var(--color-surface)] text-[var(--color-ink)] border border-[var(--color-line)] shadow-sm rounded-3xl space-y-4">
                <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-[var(--color-ink)]">Find Care Nearby</h2>
                    <p className="text-xs text-[var(--color-muted)]">Verified clinical practitioners across our network</p>
                  </div>
                  <OlmeraSearchIcon size={18} className="text-[var(--color-primary)] shrink-0" />
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label htmlFor="hero-search-input" className="text-xs font-semibold text-[var(--color-muted)] uppercase tracking-wider block mb-1.5 font-ui">
                      Doctor or Department
                    </label>
                    <div className="relative">
                      <OlmeraSearchIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={16} />
                      <input
                        id="hero-search-input"
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="e.g. Cardiology, Neurology, Pediatrics..."
                        className="input-field pl-10"
                      />
                    </div>
                  </div>

                  <button
                    onClick={() => onNavigateToView ? onNavigateToView('doctors') : onOpenAuth('patient')}
                    className="w-full btn-primary py-3.5 text-xs font-semibold flex items-center justify-center gap-2 shadow-sm min-h-[44px]"
                  >
                    Search Specialists <OlmeraArrowRightIcon size={14} />
                  </button>
                </div>
              </div>

              {/* Primary Patient Portal Entry (staff logins live under Portal Sign In header dropdown) */}
              <button
                onClick={() => onOpenAuth('patient')}
                className="w-full p-4 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] transition-all flex items-center justify-between text-left group min-h-[56px]"
              >
                <div className="flex items-center gap-3">
                  <OlmeraConsultIcon size={18} className="text-[var(--color-primary)] shrink-0" />
                  <div>
                    <p className="font-semibold text-xs text-[var(--color-ink)] font-ui">Patient Health Vault</p>
                    <p className="text-[11px] text-[var(--color-muted)] font-ui">Appointments, prescriptions &amp; lab reports</p>
                  </div>
                </div>
                <OlmeraArrowRightIcon size={15} className="text-[var(--color-primary)] group-hover:translate-x-0.5 transition-transform" />
              </button>

            </div>

          </div>
        </div>
      </section>

      {/* 4. CLINICAL SPECIALTIES */}
      <section id="specialties" className="py-20 bg-[var(--color-surface)] border-y border-[var(--color-line)]">
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8">
          
          <div className="flex flex-col md:flex-row md:items-end justify-between mb-10 gap-4">
            <div>
              <h2 className="font-display text-3xl sm:text-4xl text-[var(--color-ink)]">
                Clinical Departments
              </h2>
              <p className="text-xs sm:text-sm text-[var(--color-muted)] mt-1.5 font-ui">
                {activeDoctors.length} active {activeDoctors.length === 1 ? 'specialist' : 'specialists'} across {specialties.length} {specialties.length === 1 ? 'specialty' : 'specialties'}
              </p>
            </div>

            <button
              onClick={() => onNavigateToView ? onNavigateToView('services-contact') : onOpenAuth('patient')}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-primary)] dark:text-[#CFE3DD] hover:underline font-ui min-h-[44px]"
            >
              View All Services & Specialties <OlmeraArrowRightIcon size={14} />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {specialties.map((spec) => {
              return (
                <div
                  key={spec.id}
                  onClick={() => onNavigateToView ? onNavigateToView('doctors', { department: spec.name }) : onOpenAuth('patient')}
                  className="card overflow-hidden bg-[var(--color-surface)] border border-[var(--color-line)] hover:shadow-lg hover:-translate-y-0.5 transition-all duration-300 cursor-pointer group flex flex-col justify-between"
                >
                  <div className="p-5">
                    <div className="relative h-36 rounded-xl overflow-hidden mb-4 bg-[var(--color-surface-subtle)]">
                      <img 
                        src={spec.image} 
                        srcSet={spec.srcSet}
                        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 25vw"
                        alt={spec.alt}
                        loading="lazy"
                        width={400}
                        height={240}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                    </div>

                    <h3 className="font-display text-base font-semibold text-[var(--color-ink)] mb-1.5 group-hover:text-[var(--color-primary)] transition-colors">
                      {spec.name}
                    </h3>
                    <p className="text-xs text-[var(--color-muted)] leading-relaxed font-ui">
                      {spec.desc}
                    </p>
                  </div>

                  <div className={`p-4 pt-3 border-t border-[var(--color-line)]/50 flex items-center justify-between text-xs font-ui ${spec.doctors > 0 ? 'font-semibold text-[var(--color-muted)] group-hover:text-[var(--color-primary)] transition-colors' : 'text-[var(--color-muted)]/75'}`}>
                    <span>{spec.doctors} {spec.doctors === 1 ? 'doctor' : 'doctors'}</span>
                    {spec.doctors > 0 ? (
                      <span className="flex items-center gap-1">View specialty <OlmeraChevronRightIcon size={13} /></span>
                    ) : (
                      <span className="font-medium text-[var(--color-muted)]/70" aria-disabled="true">Unavailable</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

        </div>
      </section>

      {/* 5. HOW WE CARE - Lead With Strongest Capability + Concrete Clinical Workflow */}
      <section id="features" className="py-20 bg-[var(--color-bg)] border-b border-[var(--color-line)]">
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
            
            {/* Left: Lead Capability + Concrete Supporting Metrics */}
            <div className="lg:col-span-6 space-y-6">
              <span className="text-xs font-semibold text-[var(--color-primary)] dark:text-[#CFE3DD] uppercase tracking-wider block font-ui">
                How We Care
              </span>
              <h2 className="font-display text-3xl sm:text-4xl text-[var(--color-ink)] leading-tight">
                One patient record across every regional hospital.
              </h2>
              <p className="text-sm text-[var(--color-muted)] leading-relaxed font-ui">
                Instead of repeating tests or carrying paper folders between clinics and hospitals, your verified consultations, Senior Doctor sign-offs, and diagnostic reports stay synchronized in one encrypted vault.
              </p>

              {/* Lead Capability Spotlight Card */}
              <div className="p-5 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--color-primary)] dark:text-[#CFE3DD] uppercase tracking-wider">
                    Primary Workflow • Clinical Continuity
                  </span>
                  <span className="text-xs font-mono font-semibold text-[var(--color-ink)]">HL7 FHIR R4</span>
                </div>
                <p className="text-sm font-display font-semibold text-[var(--color-ink)]">
                  Same-day synchronization between diagnostic labs and specialist clinics.
                </p>
                <p className="text-xs text-[var(--color-muted)] leading-relaxed">
                  Every prescription issued by a Junior Resident requires supervising Senior Consultant approval before reaching your Patient Health Vault.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)]/60 border border-[var(--color-line)]/50">
                  <h3 className="font-semibold text-xs text-[var(--color-ink)] font-ui">Real-Time OPD Slot Booking</h3>
                  <p className="text-xs text-[var(--color-muted)] mt-1 leading-relaxed font-ui">Instant confirmation and arrival geofencing check-in at all 4 network hospitals.</p>
                </div>
                <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)]/60 border border-[var(--color-line)]/50">
                  <h3 className="font-semibold text-xs text-[var(--color-ink)] font-ui">Digital Prescription Scanning</h3>
                  <p className="text-xs text-[var(--color-muted)] mt-1 leading-relaxed font-ui">Upload JPG, PNG, or PDF prescriptions with patient approval before saving.</p>
                </div>
              </div>
            </div>

            {/* Right: Trust & Security Card */}
            <div className="lg:col-span-6 space-y-6">
              <div className="card p-8 bg-[var(--color-surface)] text-[var(--color-ink)] rounded-3xl border border-[var(--color-line)] shadow-sm space-y-6 relative overflow-hidden">
                <div className="flex flex-col sm:flex-row items-center gap-6">
                  <div className="w-full sm:w-1/2 h-56 relative rounded-2xl overflow-hidden bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <Suspense fallback={<TrustFallback className="w-full h-full" />}>
                      <ClinicalTrustScene className="w-full h-full" />
                    </Suspense>
                  </div>

                  <div className="w-full sm:w-1/2 space-y-3">
                    <h3 className="font-display text-xl sm:text-2xl text-[var(--color-ink)] font-semibold">
                      Your medical records are strictly protected.
                    </h3>
                    <p className="text-xs text-[var(--color-muted)] leading-relaxed font-ui">
                      Adhering to HIPAA and NABH clinical governance standards. Phone numbers and location data remain hidden from public pages.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-4 border-t border-[var(--color-line)] text-xs text-[var(--color-ink)] font-ui">
                  <div className="flex items-center gap-2">
                    <OlmeraCheckIcon className="text-[var(--color-primary)] shrink-0" size={16} />
                    <span>256-Bit TLS Encryption</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <OlmeraCheckIcon className="text-[var(--color-primary)] shrink-0" size={16} />
                    <span>Clinical NABH Protocols</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <OlmeraCheckIcon className="text-[var(--color-primary)] shrink-0" size={16} />
                    <span>Verified Doctor Credentials</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <OlmeraCheckIcon className="text-[var(--color-primary)] shrink-0" size={16} />
                    <span>Tamper-Evident Audit Log</span>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    onClick={() => onOpenAuth('patient')}
                    className="w-full sm:w-auto btn-primary px-6 py-3 text-xs font-semibold rounded-xl min-h-[44px]"
                  >
                    Open Free Patient Account
                  </button>
                </div>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* 6. CALL TO ACTION STRIP */}
      <section className="py-14 bg-[var(--color-primary)] text-white">
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-6 text-center md:text-left">
          <div className="space-y-1.5 max-w-xl">
            <h2 className="font-display text-2xl sm:text-3xl text-white">
              Connect to calm, professional healthcare.
            </h2>
            <p className="text-xs text-[#CFE3DD] font-ui">
              Care, quietly connected.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-3">
            <button
              onClick={() => onOpenAuth('patient')}
              className="bg-white text-[var(--color-primary)] hover:bg-[#CFE3DD] px-6 py-3 rounded-xl text-xs font-semibold transition-colors shadow-sm min-h-[44px]"
            >
              Get Started as a Patient
            </button>
            <button
              onClick={() => onOpenAuth('doctor')}
              className="btn-outline px-6 py-3 text-xs font-semibold text-white border-white/30 hover:bg-white/10 min-h-[44px]"
            >
              Specialist Portal
            </button>
          </div>
        </div>
      </section>
      </main>

      {/* 8. PUBLIC COMPREHENSIVE FOOTER */}
      <footer className="bg-[var(--color-surface)] text-[var(--color-muted)] text-xs border-t border-[var(--color-line)] font-ui">
        <div className="w-full max-w-[1536px] mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-8">
            
            <div className="lg:col-span-2 space-y-3">
              <div className="flex items-center gap-3">
                <OlmeraWordmark className="h-7 w-auto" />
              </div>
              <p className="text-[11px] font-semibold text-[var(--color-primary)] dark:text-[#CFE3DD] uppercase tracking-wider">
                Care, quietly connected.
              </p>
              <p className="text-xs text-[var(--color-muted)] leading-relaxed max-w-sm">
                Olmera is an accredited healthcare and clinical coordination platform connecting facilities across our care network.
              </p>
              <div className="text-xs space-y-1.5 pt-1">
                <p>Care Concierge: <span className="font-semibold text-[var(--color-ink)]">Available via Authenticated Portal</span></p>
                <p>Emergency Ambulance: <a href="tel:108" className="font-semibold text-[var(--color-primary)] dark:text-[#CFE3DD] hover:underline">Dial 108 (24/7 Toll-Free)</a></p>
                <p>Clinical Inquiries: <a href="mailto:support@olmerahealthcare.com" className="hover:underline text-[var(--color-ink)]">support@olmerahealthcare.com</a></p>
              </div>
            </div>

            <div className="space-y-2.5">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink)]">For Patients</h4>
              <ul className="space-y-1.5 text-xs">
                <li><button onClick={() => onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Book Consultation</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('doctors') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Specialist Directory</button></li>
                <li><button onClick={() => onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Telehealth Visits</button></li>
                <li><button onClick={() => onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Medical Records</button></li>
                <li><button onClick={() => onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Prescriptions</button></li>
              </ul>
            </div>

            <div className="space-y-2.5">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink)]">Facilities</h4>
              <ul className="space-y-1.5 text-xs">
                <li><button onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Olmera Center for Health</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Olmera Institute of Medical Sciences</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Olmera Care Hospital</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('hospitals') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Olmera Specialty Institute</button></li>
              </ul>
            </div>

            <div className="space-y-2.5">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink)]">Portal Gateway</h4>
              <ul className="space-y-1.5 text-xs">
                <li><button onClick={() => onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Patient Log In</button></li>
                <li><button onClick={() => onOpenAuth('doctor')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded">Specialist Login</button></li>
                <li><button onClick={() => onOpenAuth('lab_technician')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded">Lab Staff Login</button></li>
                <li><button onClick={() => onOpenAuth('pharmacist')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded">Pharmacy Login</button></li>
                <li><button onClick={() => onOpenAuth('admin')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center font-semibold text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded">Master Admin Portal</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('about-us') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">About Olmera</button></li>
                <li><button onClick={() => onNavigateToView ? onNavigateToView('services-contact') : onOpenAuth('patient')} className="hover:text-[var(--color-primary)] transition-colors min-h-[28px] inline-flex items-center">Services & Contact</button></li>
              </ul>
            </div>

          </div>

          <div className="pt-8 mt-8 border-t border-[var(--color-line)] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[var(--color-muted)]">
            <p>© {new Date().getFullYear()} Olmera Health. All rights reserved. Care, quietly connected.</p>
            <p className="text-[11px] font-semibold text-[var(--color-ink)]">
              In an emergency, call your local emergency number (<a href="tel:108" className="underline">Dial 108</a>) immediately.
            </p>
          </div>
        </div>
      </footer>

    </div>
  );
}
