import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { 
  ArrowRight, ArrowLeft, Eye, EyeOff, Globe, Key, Lock, Mail, 
  ShieldAlert, ShieldCheck, Smartphone, User, UserCheck, TestTube2, Pill
} from 'lucide-react';
import { db, isFirebaseConfigured, auth } from '../lib/firebase';
import { collection, getDocs, query, orderBy } from 'firebase/firestore';
import { sendPasswordResetEmail } from 'firebase/auth';
import logoMarkLight from '../../brand/assets/logo-mark-light-on-dark.svg';
import logoMarkDark from '../../brand/assets/logo-mark-dark-on-light.svg';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { doctorManagementService } from '../services/clinical/doctorManagementService';
import { familyService } from '../services/clinical/familyService';
import { masterAdminService } from '../services/admin/masterAdminService';
import { hospitalIdp } from '../services/auth/hospitalIdp';
import { checkRateLimit, enforceServerAuthRateLimit, toSafeUserError } from '../services/security/securityControls';
import { auditLogger } from '../services/auth/auditLogger';
import { OTP_VALIDITY_SECONDS, issueLoginOtp, verifyLoginOtp, clearOtpChallenge } from '../services/auth/otpService';

import { HOSPITAL_ROLES, HospitalPermission } from '../services/auth/rbac';
import { staffAccessService, StaffAccountRecord } from '../services/auth/staffAccessService';

const PARTNER_STAFF_STORAGE_KEY = 'olmera_partner_staff_v1';

interface PartnerStaffRecord {
  id: string;
  fullName: string;
  email: string;
  role: 'lab_technician' | 'pharmacist';
  hospitalId: string;
  hospitalName: string;
  facilityName: string;
  licenseNumber: string;
  status: 'pending_approval' | 'active' | 'revoked';
  permissions: HospitalPermission[];
  requestedAt: string;
}

function upsertLocalPartnerRequest(record: PartnerStaffRecord) {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(PARTNER_STAFF_STORAGE_KEY);
    const list: PartnerStaffRecord[] = raw ? JSON.parse(raw) : [];
    const idx = list.findIndex(
      (item) => item.email.toLowerCase() === record.email.toLowerCase()
    );
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...record };
    } else {
      list.unshift(record);
    }
    localStorage.setItem(PARTNER_STAFF_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

function getLocalPartnerStatus(email: string): PartnerStaffRecord | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PARTNER_STAFF_STORAGE_KEY);
    if (!raw) return null;
    const list: PartnerStaffRecord[] = JSON.parse(raw);
    return list.find((item) => item.email.toLowerCase() === email.trim().toLowerCase()) || null;
  } catch {
    return null;
  }
}

interface Hospital {
  id: string;
  name: string;
  city: string;
}

type AuthStep = 'initial' | 'otp' | 'forgot-password' | 'force-password-change' | 'staff-activate';

interface AuthProps {
  onBack?: () => void;
  initialRole?: 'patient' | 'doctor' | 'admin' | 'lab_technician' | 'pharmacist';
  onSwitchToHospitalAdmin?: () => void;
}

export function Auth({ onBack, initialRole = 'patient', onSwitchToHospitalAdmin }: AuthProps) {
  const [isLogin, setIsLogin] = useState(true);
  const [authStep, setAuthStep] = useState<AuthStep>('initial');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState(['', '', '', '', '', '']);
  const [generatedOtp, setGeneratedOtp] = useState('');
  const [otpExpiresAt, setOtpExpiresAt] = useState(0);
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(OTP_VALIDITY_SECONDS);
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<'patient' | 'doctor' | 'admin' | string>(initialRole);

  useEffect(() => {
    setRole(initialRole);
  }, [initialRole]);
  const [doctorHierarchyRole, setDoctorHierarchyRole] = useState<'senior_consultant' | 'junior_resident'>('junior_resident');
  const [doctorSpecialization, setDoctorSpecialization] = useState('General Medicine');
  const [doctorLicenseNumber, setDoctorLicenseNumber] = useState('');
  const [doctorCredentialDoc, setDoctorCredentialDoc] = useState('');
  const [partnerFacilityName, setPartnerFacilityName] = useState('');
  const [partnerLicenseNumber, setPartnerLicenseNumber] = useState('');
  const [partnerPhone, setPartnerPhone] = useState('');
  const [partnerDept, setPartnerDept] = useState('');
  const [partnerIdNotes, setPartnerIdNotes] = useState('');
  const [staffActivateToken, setStaffActivateToken] = useState<string | null>(null);
  const [staffActivateAccount, setStaffActivateAccount] = useState<StaffAccountRecord | null>(null);
  const [pendingApprovalNotice, setPendingApprovalNotice] = useState<string | null>(null);
  const [hospitalId, setHospitalId] = useState('');
  const [customHospitalName, setCustomHospitalName] = useState('');
  const [customHospitalError, setCustomHospitalError] = useState('');
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [error, setError] = useState<any>('');
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [newUniquePassword, setNewUniquePassword] = useState('');
  const [confirmUniquePassword, setConfirmUniquePassword] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('invite');
    if (token) {
      const check = familyService.validateInvitationToken(token);
      if (check.valid && check.invitation) {
        setInviteToken(token);
        setIsLogin(false);
        setRole('patient');
        setFullName(check.invitation.fullName);
        setEmail(check.invitation.email);
        setPendingApprovalNotice(
          `Invited as ${check.invitation.relationship}. Create your own independent Olmera Patient Portal credentials below.`
        );
      } else {
        setError(check.error || 'Invalid or expired family invitation link.');
      }
    }
    const staffToken = params.get('staff_activate');
    if (staffToken) {
      const check = staffAccessService.validateActivationToken(staffToken);
      if (check.valid && check.account) {
        setStaffActivateToken(staffToken);
        setStaffActivateAccount(check.account);
        setEmail(check.account.email);
        setRole(check.account.role);
        setAuthStep('staff-activate');
      } else {
        setError(check.error || 'Invalid or expired staff activation link.');
      }
    }
  }, []);
  const { signIn, signUp, signOut, establishAuthenticatedSession, signInHospitalAdmin } = useAuth();

  const loadHospitals = useCallback(async () => {
    const masterHospitals = masterAdminService
      .getHospitals()
      .filter(h => h.status === 'operational')
      .map(h => ({ id: h.id, name: h.name, city: h.city }));

    if (masterHospitals.length > 0) {
      setHospitals(masterHospitals);
      if (!hospitalId) {
        setHospitalId(masterHospitals[0].id);
      }
      return;
    }

    try {
      const q = query(collection(db, 'hospitals'), orderBy('name'));
      const querySnapshot = await getDocs(q);
      const data = querySnapshot.docs.map(doc => ({ id: doc.id, name: doc.data().name, city: doc.data().city }));
      const resolved = data.length > 0
        ? data
        : hospitalIdp.getHospitals().map(h => ({ id: h.id, name: h.name, city: h.city }));
      setHospitals(resolved);
      if (resolved.length > 0 && !hospitalId) {
        setHospitalId(resolved[0].id);
      }
    } catch (err) {
      console.error('Error loading hospitals:', err);
      const fallback = hospitalIdp.getHospitals().map(h => ({ id: h.id, name: h.name, city: h.city }));
      setHospitals(fallback);
      if (fallback.length > 0 && !hospitalId) {
        setHospitalId(fallback[0].id);
      }
    }
  }, [hospitalId]);

  useEffect(() => {
    if (role !== 'patient') {
      loadHospitals();
      return masterAdminService.subscribe(() => {
        loadHospitals();
      });
    }
  }, [isLogin, role, loadHospitals]);

  const generateRandomOtp = useCallback((clearInputs = false) => {
    const idKey = email.trim().toLowerCase() || 'pending-user';
    const issued = issueLoginOtp(idKey, OTP_VALIDITY_SECONDS);
    setGeneratedOtp(issued.code);
    setOtpExpiresAt(issued.expiresAt);
    setOtpSecondsLeft(OTP_VALIDITY_SECONDS);
    if (clearInputs) {
      setOtp(['', '', '', '', '', '']);
    }
    return issued.code;
  }, [email]);

  useEffect(() => {
    if (authStep !== 'otp' || !otpExpiresAt) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((otpExpiresAt - Date.now()) / 1000));
      setOtpSecondsLeft(remaining);
      if (remaining <= 0) {
        generateRandomOtp(true);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [authStep, otpExpiresAt, generateRandomOtp]);

  const handleInitialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setCustomHospitalError('');

    if (!isLogin && role === 'doctor' && hospitalId === 'other') {
      const check = masterAdminService.validateHospitalNameUnique(customHospitalName);
      if (!check.valid) {
        setCustomHospitalError(check.error || 'Please enter a valid unique hospital name.');
        setError(check.error || 'Please enter a valid unique hospital name.');
        return;
      }
    }

    const rate = checkRateLimit(`auth_init:${email.trim().toLowerCase()}`, 8, 5 * 60 * 1000);
    if (!rate.allowed) {
      auditLogger.logEvent({
        eventType: 'ACCOUNT_LOCKED',
        status: 'blocked',
        email: email.trim().toLowerCase(),
        role,
        details: 'Rate limit exceeded on initial sign-in.'
      });
      setError(`Too many attempts. Please wait ${rate.retryAfterSeconds}s and try again.`);
      return;
    }
    const serverRate = await enforceServerAuthRateLimit('login', email.trim().toLowerCase());
    if (!serverRate.allowed) {
      setError(serverRate.error || 'Too many login attempts. Please wait before retrying.');
      return;
    }
    generateRandomOtp();
    setAuthStep('otp');
  };

  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    const serverOtpRate = await enforceServerAuthRateLimit('otp', email.trim().toLowerCase());
    if (!serverOtpRate.allowed) {
      setError(serverOtpRate.error || 'Too many OTP verification attempts. Please wait before retrying.');
      setLoading(false);
      return;
    }

    const otpRate = checkRateLimit(`auth_otp:${email.trim().toLowerCase()}`, 5, 5 * 60 * 1000);
    if (!otpRate.allowed) {
      setError(`Too many verification attempts. Retry in ${otpRate.retryAfterSeconds}s.`);
      setLoading(false);
      return;
    }

    const enteredOtp = otp.join('');
    // For admin login via Auth.tsx, hospitalIdp.authenticate() consumes & verifies the OTP challenge
    // inside verifyLoginOtp; for patient/doctor flows, verifyLoginOtp validates and consumes it here.
    if (!(isLogin && role === 'admin')) {
      const otpCheck = verifyLoginOtp(email.trim().toLowerCase() || 'pending-user', enteredOtp);
      if (!otpCheck.valid) {
        auditLogger.logEvent({
          eventType: 'AUTH_FAILURE',
          status: 'failure',
          email: email.trim().toLowerCase(),
          role,
          details: otpCheck.expired
            ? 'Expired 6-digit MFA verification code entered.'
            : 'Invalid 6-digit MFA verification code entered.'
        });
        setError(otpCheck.reason || 'Invalid verification code. Please check the 6-digit code and try again.');
        setLoading(false);
        return;
      }
    }

    try {
      // Authenticate Master Admin / Hospital Admin via Hospital IdP
      if (isLogin && role === 'admin') {
        if (!hospitalId) {
          setError('Please select your accredited hospital facility.');
          setAuthStep('initial');
          setLoading(false);
          return;
        }
        const idpRes = await hospitalIdp.authenticate({
          hospitalId,
          staffIdOrEmail: email.trim(),
          password,
          securityToken: enteredOtp
        });
        if (!idpRes.success || !idpRes.user || !idpRes.sessionToken) {
          setError(idpRes.error || 'Access Denied: Master Admin or verified hospital staff credentials required.');
          setAuthStep('initial');
          setLoading(false);
          return;
        }
        signInHospitalAdmin(idpRes.user, idpRes.sessionToken);
        return;
      }

      // Doctor Registration Gate: Always require Master Admin approval before Doctor Portal access
      if (!isLogin && role === 'doctor') {
        const isOtherHospital = hospitalId === 'other';
        const selectedHospName = isOtherHospital
          ? customHospitalName.trim()
          : hospitals.find(h => h.id === hospitalId)?.name || 'Olmera Institute of Medical Sciences';
        const reqRes = await masterAdminService.submitDoctorRegistrationRequest({
          fullName: fullName || email.split('@')[0],
          email,
          department: doctorSpecialization,
          specialization: doctorSpecialization,
          hospitalName: selectedHospName,
          isCustomHospital: isOtherHospital,
          customHospitalName: isOtherHospital ? customHospitalName.trim() : undefined,
          hierarchyRole: doctorHierarchyRole,
          licenseNumber: doctorLicenseNumber || undefined,
          uploadedDocuments: doctorCredentialDoc
            ? [{ name: doctorCredentialDoc, type: 'Medical License', uploadedAt: new Date().toISOString() }]
            : undefined,
        });
        if (!reqRes.success) {
          setError(reqRes.error || 'Could not submit doctor registration request.');
          if (isOtherHospital && reqRes.error) {
            setCustomHospitalError(reqRes.error);
          }
          setAuthStep('initial');
          setLoading(false);
          return;
        }
        if (isFirebaseConfigured) {
          const { error: signupErr } = await signUp(
            email,
            password,
            fullName,
            role,
            isOtherHospital ? undefined : hospitalId || undefined
          );
          if (signupErr) throw signupErr;
          await signOut();
        }
        setPendingApprovalNotice(
          isOtherHospital
            ? `Your doctor registration and custom hospital request ("${selectedHospName}") have been submitted to the Master Admin approval queue. Once approved, the hospital will be added to the official list and you can log in.`
            : 'Your doctor registration request has been submitted for Master Admin approval. You will be able to log in to the Doctor Portal once approved.'
        );
        setCustomHospitalName('');
        setCustomHospitalError('');
        setIsLogin(true);
        setAuthStep('initial');
        setOtp(['', '', '', '', '', '']);
        setLoading(false);
        return;
      }

      // Lab Technician & Pharmacist Access Request Gate: NO public self-registration or automatic activation
      if (!isLogin && (role === 'lab_technician' || role === 'pharmacist')) {
        const selectedHospName =
          hospitals.find(h => h.id === hospitalId)?.name || 'Olmera Partner Network';
        const partnerRole = role as 'lab_technician' | 'pharmacist';
        const reqResult = staffAccessService.submitAccessRequest({
          fullName: fullName.trim() || email.split('@')[0],
          email: email.trim().toLowerCase(),
          phone: partnerPhone.trim() || '+91 00000 00000',
          role: partnerRole,
          hospitalId: hospitalId || 'hosp-1',
          hospitalName: selectedHospName,
          facilityName: partnerFacilityName.trim(),
          licenseNumber: partnerLicenseNumber.trim(),
          departmentOrQualification: partnerDept.trim() || (partnerRole === 'lab_technician' ? 'Clinical Diagnostics' : 'Clinical Pharmacy'),
          identityVerificationNotes: partnerIdNotes.trim() || undefined,
        });
        if (!reqResult.success) {
          setError(reqResult.error || 'Unable to submit staff access request.');
          setAuthStep('initial');
          setLoading(false);
          return;
        }
        setPendingApprovalNotice(
          `Your ${partnerRole === 'lab_technician' ? 'Laboratory Staff' : 'Pharmacy Staff'} access request has been submitted for Administrator review. Accounts are created and activated only after explicit Admin approval.`
        );
        setIsLogin(true);
        setAuthStep('initial');
        setOtp(['', '', '', '', '', '']);
        setLoading(false);
        return;
      }

      // Strict Staff Login Gate: blocks pending, rejected, suspended, deactivated, or cross-portal logins
      if (isLogin && (role === 'lab_technician' || role === 'pharmacist')) {
        const staffCheck = await staffAccessService.verifyStaffCredentials(
          email,
          password,
          role as 'lab_technician' | 'pharmacist'
        );
        if (!staffCheck.allowed) {
          setError(staffCheck.reason || 'Staff portal access denied.');
          setAuthStep('initial');
          setLoading(false);
          return;
        }
      }

      // Doctor Login Gate (local-only pre-check when Firebase is not configured).
      // When Firebase IS configured, `doctors` requires an authenticated session per
      // Firestore rules, so the authoritative gate runs immediately after signIn below.
      if (isLogin && role === 'doctor' && !isFirebaseConfigured) {
        const access = masterAdminService.checkDoctorLoginAccess(email);
        if (!access.allowed) {
          await auditLogger.logEvent({
            eventType: 'ACCESS_DENIED',
            status: 'blocked',
            email: email.trim().toLowerCase(),
            role: 'doctor',
            details: `Doctor login blocked: ${access.reason}`,
          });
          setError(access.reason || 'Doctor account is awaiting Master Admin approval.');
          setAuthStep('initial');
          setLoading(false);
          return;
        }
      }

      // Check if user is logging in with a Master-Admin-issued temporary password
      if (isLogin && role !== 'admin') {
        const tempCheck = await masterAdminService.verifyManagedPasswordLogin(email, password);
        if (tempCheck.matched && tempCheck.mustChangePassword) {
          setAuthStep('force-password-change');
          setLoading(false);
          return;
        }
      }

      // Local-only Junior/Senior Doctor fallback when Firebase is not configured
      if (isLogin && role === 'doctor' && !isFirebaseConfigured) {
        const registeredDoc = doctorManagementService.getDoctorByEmail(email);
        if (registeredDoc) {
          const authRes = doctorManagementService.authenticateDoctorLogin(email, password);
          if (!authRes.success || !authRes.doctor) {
            setError(authRes.error || 'Doctor authentication failed.');
            setAuthStep('initial');
            setLoading(false);
            return;
          }
          establishAuthenticatedSession('doctor', authRes.doctor.email, authRes.doctor.fullName, authRes.doctor.hospitalId);
          return;
        }
      }

      if (!isFirebaseConfigured) {
        if (!isLogin && inviteToken) {
          familyService.consumeInvitationToken(inviteToken);
        }
        if (isLogin) {
          if (role === 'lab_technician' || role === 'pharmacist') {
            const staffCheck = await staffAccessService.verifyStaffCredentials(
              email,
              password,
              role as 'lab_technician' | 'pharmacist'
            );
            if (!staffCheck.allowed || !staffCheck.account) {
              setError(staffCheck.reason || 'Invalid staff credentials.');
              setAuthStep('initial');
              setLoading(false);
              return;
            }
            establishAuthenticatedSession(
              staffCheck.account.role,
              staffCheck.account.email,
              staffCheck.account.fullName,
              staffCheck.account.hospitalId
            );
            return;
          }
          const { error: signInErr } = await signIn(email, password);
          if (signInErr) throw signInErr;
          return;
        } else {
          const { error: signUpErr } = await signUp(email, password, fullName, role, hospitalId || undefined);
          if (signUpErr) throw signUpErr;
          return;
        }
      }
      if (isLogin) {
        const { error } = await signIn(email, password);
        if (error) throw error;

        if (role === 'doctor') {
          const access = await masterAdminService.verifyDoctorLoginAccessRemote(
            email,
            auth.currentUser?.uid
          );
          if (!access.allowed) {
            await auditLogger.logEvent({
              eventType: 'ACCESS_DENIED',
              status: 'blocked',
              email: email.trim().toLowerCase(),
              role: 'doctor',
              details: `Doctor login blocked: ${access.reason}`,
            });
            await signOut();
            setError(access.reason || 'Doctor account is awaiting Master Admin approval.');
            setAuthStep('initial');
            setLoading(false);
            return;
          }
        }
      } else {
        const { error } = await signUp(email, password, fullName, role, hospitalId || undefined);
        if (error) throw error;
        if (inviteToken) {
          familyService.consumeInvitationToken(inviteToken);
        }
      }
    } catch (err: any) {
      let friendlyError = toSafeUserError(err, 'Authentication failed. Please check your credentials.');
      if (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found') {
        friendlyError = 'Invalid credentials. Please verify your email and password.';
      }
      setError(friendlyError);
      setAuthStep('initial');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await sendPasswordResetEmail(auth, email);
      alert('A password reset link has been dispatched to your email.');
      setAuthStep('initial');
    } catch (err: any) {
      setError(err?.message || 'Failed to dispatch reset link');
    } finally {
      setLoading(false);
    }
  };

  const handleForcePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newUniquePassword !== confirmUniquePassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await masterAdminService.completeFirstLoginPasswordChange(email, newUniquePassword);
      if (!res.success) {
        setError(res.error || 'Password does not meet security requirements.');
        setLoading(false);
        return;
      }
      establishAuthenticatedSession(
        role === 'doctor' ? 'doctor' : 'patient',
        email,
        fullName || email.split('@')[0]
      );
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (index: number, value: string) => {
    if (!/^\d*$/.test(value)) return;
    if (value.length > 1) return;
    
    const newOtp = [...otp];
    newOtp[index] = value;
    setOtp(newOtp);
    
    if (value && index < 5) {
      const nextInput = document.getElementById(`otp-${index + 1}`);
      nextInput?.focus();
    }
  };

  const renderAuthStep = () => {
    switch (authStep) {
      case 'staff-activate':
        return (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!staffActivateToken) return;
              if (newUniquePassword.length < 8) {
                setError('Password must be at least 8 characters long.');
                return;
              }
              if (newUniquePassword !== confirmUniquePassword) {
                setError('Passwords do not match.');
                return;
              }
              setLoading(true);
              setError('');
              const res = await staffAccessService.activateStaffAccount(staffActivateToken, newUniquePassword);
              setLoading(false);
              if (!res.success || !res.account) {
                setError(res.error || 'Unable to activate staff account.');
                return;
              }
              setPendingApprovalNotice(
                `Account activated for ${res.account.fullName} (${res.account.role === 'lab_technician' ? 'Laboratory Portal' : 'Pharmacy Portal'}). You may now sign in.`
              );
              setAuthStep('initial');
              setIsLogin(true);
              setNewUniquePassword('');
              setConfirmUniquePassword('');
            }}
            className="space-y-4 animate-fadeIn"
          >
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs space-y-1">
              <p className="font-semibold text-[var(--color-primary)]">
                Admin-Approved Staff Account Activation
              </p>
              <p className="text-[var(--color-ink)]">
                {staffActivateAccount?.fullName} • {staffActivateAccount?.email}
              </p>
              <p className="text-[var(--color-muted)]">
                Assigned Role: {staffActivateAccount?.role === 'lab_technician' ? 'Laboratory Technician' : 'Pharmacist'} ({staffActivateAccount?.facilityName})
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)]">Create Password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={newUniquePassword}
                onChange={(e) => setNewUniquePassword(e.target.value)}
                className="input-field"
                placeholder="Enter strong password"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)]">Confirm Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmUniquePassword}
                onChange={(e) => setConfirmUniquePassword(e.target.value)}
                className="input-field"
                placeholder="Re-enter password"
              />
            </div>
            <button type="submit" disabled={loading} className="btn-primary w-full min-h-[44px]">
              {loading ? 'Activating Account...' : 'Activate Staff Account'}
            </button>
          </form>
        );
      case 'otp':
        return (
          <form onSubmit={handleOtpSubmit} className="space-y-6 animate-fadeIn">
            <div className="text-center space-y-2">
              <div className="w-16 h-16 bg-[var(--color-mist)] text-[var(--color-primary)] rounded-2xl flex items-center justify-center mx-auto mb-3">
                <Smartphone size={32} />
              </div>
              <h3 className="font-display text-xl text-[var(--color-ink)]">Enter Security Code</h3>
              <p className="text-xs text-[var(--color-muted)] font-ui">
                A verification code was dispatched to <strong className="text-[var(--color-ink)]">{email}</strong>
              </p>
              <button
                type="button"
                onClick={() => setOtp(generatedOtp.split(''))}
                className="text-[11px] font-semibold text-[var(--color-primary)] bg-[var(--color-mist)]/50 px-3 py-1 rounded-full inline-block mt-1 hover:bg-[var(--color-mist)] transition-colors font-ui"
              >
                Verification Passcode: {generatedOtp}
              </button>
              <div className="max-w-xs mx-auto pt-2 space-y-1">
                <div className="flex items-center justify-between text-[11px] font-ui">
                  <span className="text-[var(--color-muted)]">Auto-refreshes every {OTP_VALIDITY_SECONDS}s</span>
                  <span className={otpSecondsLeft <= 5 ? 'text-amber-600 font-semibold font-mono' : 'text-[var(--color-primary)] font-semibold font-mono'}>
                    {otpSecondsLeft}s left
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[var(--color-surface)] rounded-full overflow-hidden border border-[var(--color-line)]">
                  <div
                    className={`h-full transition-all duration-200 ${otpSecondsLeft <= 5 ? 'bg-amber-500' : 'bg-[var(--color-primary)]'}`}
                    style={{ width: `${Math.max(0, Math.min(100, (otpSecondsLeft / OTP_VALIDITY_SECONDS) * 100))}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-between gap-2 my-4">
              {otp.map((digit, i) => (
                <input
                  key={i}
                  id={`otp-${i}`}
                  type="text"
                  maxLength={1}
                  value={digit}
                  onChange={(e) => handleOtpChange(i, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Backspace' && !otp[i] && i > 0) {
                      document.getElementById(`otp-${i - 1}`)?.focus();
                    }
                  }}
                  className="w-12 h-14 text-center text-xl font-bold bg-[var(--color-surface)] border border-[var(--color-line)] rounded-xl focus:border-[var(--color-primary)] outline-none transition-all text-[var(--color-ink)] font-ui"
                  required
                />
              ))}
            </div>

            {pendingApprovalNotice && (
              <div className="p-3.5 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs rounded-xl flex items-start gap-2 border border-amber-200 dark:border-amber-800">
                <ShieldCheck size={16} className="shrink-0 mt-0.5" />
                <span>{pendingApprovalNotice}</span>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs rounded-xl flex items-center gap-2 border border-red-200 dark:border-red-900/50">
                <ShieldAlert size={16} /> {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || otp.some(d => !d)}
              className="w-full btn-accent py-3.5 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading ? (
                <MedicareWaveLoader variant="button" text="Authorizing..." />
              ) : (
                <>Authorize Session <ArrowRight size={16} /></>
              )}
            </button>

            <div className="text-center pt-2">
              <button 
                type="button"
                onClick={() => {
                  clearOtpChallenge(email.trim().toLowerCase() || 'pending-user');
                  setOtp(['', '', '', '', '', '']);
                  setAuthStep('initial');
                }}
                className="text-xs text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors font-ui"
              >
                ← Back to credentials
              </button>
            </div>
          </form>
        );

      case 'force-password-change':
        return (
          <form onSubmit={handleForcePasswordChangeSubmit} className="space-y-4 animate-fadeIn">
            <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
              You signed in with a temporary password. Create a new unique password to activate your account.
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)]">New Unique Password</label>
              <input
                type="password"
                value={newUniquePassword}
                onChange={(e) => setNewUniquePassword(e.target.value)}
                className="input-field"
                placeholder="Min 10 chars, upper, lower, number, symbol"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)]">Confirm New Password</label>
              <input
                type="password"
                value={confirmUniquePassword}
                onChange={(e) => setConfirmUniquePassword(e.target.value)}
                className="input-field"
                placeholder="Confirm new password"
                required
              />
            </div>
            {error && <p className="text-xs text-rose-600 font-semibold">{error}</p>}
            <button type="submit" disabled={loading} className="w-full btn-accent py-3.5 text-sm font-semibold rounded-xl min-h-[44px]">
              {loading ? 'Updating Password...' : 'Save New Password & Enter Portal'}
            </button>
          </form>
        );

      case 'forgot-password':
        return (
          <form onSubmit={handleForgotPassword} className="space-y-6 animate-fadeIn">
            <div className="text-center space-y-2">
              <div className="w-16 h-16 bg-[var(--color-mist)] text-[var(--color-primary)] rounded-2xl flex items-center justify-center mx-auto mb-3">
                <Key size={30} />
              </div>
              <h3 className="font-display text-xl text-[var(--color-ink)]">Reset Credentials</h3>
              <p className="text-xs text-[var(--color-muted)] font-ui">
                Enter your registered clinical email to receive a recovery link.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)] font-ui">Account Email</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="input-field pl-10"
                  placeholder="patient@olmera.health"
                  required
                />
              </div>
            </div>

            {pendingApprovalNotice && (
              <div className="p-3.5 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs rounded-xl flex items-start gap-2 border border-amber-200 dark:border-amber-800">
                <ShieldCheck size={16} className="shrink-0 mt-0.5" />
                <span>{pendingApprovalNotice}</span>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs rounded-xl flex items-center gap-2 border border-red-200">
                <ShieldAlert size={16} /> {error}
              </div>
            )}

            <button type="submit" disabled={loading} className="w-full btn-primary py-3 text-sm">
              {loading ? 'Transmitting...' : 'Send Recovery Link'}
            </button>
            
            <button 
              type="button"
              onClick={() => setAuthStep('initial')}
              className="w-full text-center text-xs text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors font-ui"
            >
              ← Back to Sign In
            </button>
          </form>
        );

      default:
        return (
          <form onSubmit={handleInitialSubmit} className="space-y-5 animate-fadeIn">
            {!isLogin && (
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-semibold text-[var(--color-muted)] font-ui block mb-2">
                    Account Profile
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { id: 'patient', label: 'Patient', icon: User },
                      { id: 'doctor', label: 'Specialist', icon: UserCheck },
                      { id: 'lab_technician', label: 'Lab Partner', icon: TestTube2 },
                      { id: 'pharmacist', label: 'Pharmacy', icon: Pill },
                      { id: 'admin', label: 'Hospital Admin', icon: ShieldCheck }
                    ].map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          if (r.id === 'admin' && onSwitchToHospitalAdmin) {
                            onSwitchToHospitalAdmin();
                          } else {
                            setRole(r.id);
                          }
                        }}
                        className={`flex flex-col items-center justify-center p-3 rounded-xl border text-xs font-ui transition-all ${
                          role === r.id 
                            ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)] shadow-sm' 
                            : 'bg-[var(--color-surface)] border-[var(--color-line)] text-[var(--color-muted)] hover:border-[var(--color-muted)]'
                        }`}
                      >
                        <r.icon size={18} className="mb-1" />
                        <span className="font-semibold">{r.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="fullName" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Full Name</label>
                  <div className="relative">
                    <User className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                    <input
                      id="fullName"
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="input-field pl-10"
                      placeholder="Enter your full name"
                      required
                    />
                  </div>
                </div>

                {role === 'doctor' && (
                  <div className="space-y-3 p-3.5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
                    <div className="space-y-1.5">
                      <label htmlFor="doc-hierarchy" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Clinical Role</label>
                      <select
                        id="doc-hierarchy"
                        value={doctorHierarchyRole}
                        onChange={(e) => setDoctorHierarchyRole(e.target.value as 'senior_consultant' | 'junior_resident')}
                        className="input-field"
                      >
                        <option value="junior_resident">Junior Resident / Junior Doctor</option>
                        <option value="senior_consultant">Senior Consultant</option>
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="doc-spec" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Department / Specialization</label>
                      <input
                        id="doc-spec"
                        type="text"
                        value={doctorSpecialization}
                        onChange={(e) => setDoctorSpecialization(e.target.value)}
                        className="input-field"
                        placeholder="e.g. Cardiology, Internal Medicine"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label htmlFor="doc-license" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Medical License No.</label>
                        <input
                          id="doc-license"
                          type="text"
                          value={doctorLicenseNumber}
                          onChange={(e) => setDoctorLicenseNumber(e.target.value)}
                          className="input-field"
                          placeholder="e.g. NMC-2026-4410"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="doc-doc" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Credential Document</label>
                        <input
                          id="doc-doc"
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png"
                          onChange={(e) => setDoctorCredentialDoc(e.target.files?.[0]?.name || '')}
                          className="input-field text-[11px] py-2"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-[var(--color-muted)] leading-relaxed">
                      All doctor and junior doctor registrations require Master Admin approval before Doctor Portal access.
                    </p>
                  </div>
                )}

                {(role === 'lab_technician' || role === 'pharmacist') && (
                  <div className="space-y-3 p-3.5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
                    <div className="space-y-1.5">
                      <label htmlFor="partner-facility" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                        {role === 'lab_technician' ? 'Diagnostic Lab / Center Name' : 'Pharmacy Outlet Name'}
                      </label>
                      <input
                        id="partner-facility"
                        type="text"
                        value={partnerFacilityName}
                        onChange={(e) => setPartnerFacilityName(e.target.value)}
                        className="input-field"
                        placeholder={role === 'lab_technician' ? 'e.g. Olmera Central Diagnostics' : 'e.g. Olmera Wellness Pharmacy'}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="partner-license" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                        {role === 'lab_technician' ? 'NABL / Lab Accreditation ID' : 'Drug License / Pharmacist Reg. No.'}
                      </label>
                      <input
                        id="partner-license"
                        type="text"
                        required
                        value={partnerLicenseNumber}
                        onChange={(e) => setPartnerLicenseNumber(e.target.value)}
                        className="input-field"
                        placeholder={role === 'lab_technician' ? 'e.g. NABL-LAB-2026-881' : 'e.g. DL-PHARM-2026-402'}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label htmlFor="partnerPhone" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                          Verified Contact Phone *
                        </label>
                        <input
                          id="partnerPhone"
                          type="tel"
                          required
                          value={partnerPhone}
                          onChange={(e) => setPartnerPhone(e.target.value)}
                          className="input-field"
                          placeholder="+91 98480 00000"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="partnerDept" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                          Qualification / Department *
                        </label>
                        <input
                          id="partnerDept"
                          type="text"
                          required
                          value={partnerDept}
                          onChange={(e) => setPartnerDept(e.target.value)}
                          className="input-field"
                          placeholder={role === 'lab_technician' ? 'DMLT / Pathology' : 'B.Pharm / Dispensing'}
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="partnerIdNotes" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                        Identity & Credential Verification Reference
                      </label>
                      <input
                        id="partnerIdNotes"
                        type="text"
                        value={partnerIdNotes}
                        onChange={(e) => setPartnerIdNotes(e.target.value)}
                        className="input-field"
                        placeholder="Government ID / Hospital Employee Badge ID"
                      />
                    </div>
                    <p className="text-[11px] text-[var(--color-muted)] leading-relaxed">
                      Public self-registration is disabled for Laboratory and Pharmacy staff. Your access request will be reviewed by an Administrator before an activation link is issued.
                    </p>
                  </div>
                )}

                {role !== 'patient' && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label htmlFor="hospital" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Network Hospital</label>
                      <div className="relative">
                        <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                        <select
                          id="hospital"
                          value={hospitalId}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setHospitalId(nextVal);
                            if (nextVal !== 'other') {
                              setCustomHospitalName('');
                              setCustomHospitalError('');
                            }
                          }}
                          className="input-field pl-10"
                          required
                        >
                          <option value="">Select Clinical Facility</option>
                          {hospitals.map((h) => (
                            <option key={h.id} value={h.id}>{h.name} — {h.city}</option>
                          ))}
                          <option value="other">Other</option>
                        </select>
                      </div>
                    </div>

                    {hospitalId === 'other' && (
                      <div className="space-y-1.5 animate-fadeIn">
                        <label htmlFor="customHospitalName" className="text-xs font-semibold text-[var(--color-muted)] font-ui">
                          Full Hospital Name <span className="text-rose-500">*</span>
                        </label>
                        <input
                          id="customHospitalName"
                          type="text"
                          value={customHospitalName}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomHospitalName(val);
                            if (!val.trim()) {
                              setCustomHospitalError('Full hospital name is required.');
                            } else {
                              const check = masterAdminService.validateHospitalNameUnique(val);
                              setCustomHospitalError(check.valid ? '' : (check.error || ''));
                            }
                          }}
                          placeholder="Enter full official hospital name"
                          className="input-field"
                          required
                        />
                        {customHospitalError ? (
                          <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">{customHospitalError}</p>
                        ) : (
                          <p className="text-[11px] text-[var(--color-muted)]">
                            New hospital entries are reviewed by the Master Admin before being added to the official hospital list.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {isLogin && role === 'admin' && (
              <div className="space-y-1.5">
                <label htmlFor="loginHospital" className="text-xs font-semibold text-[var(--color-muted)] font-ui">Network Hospital</label>
                <div className="relative">
                  <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                  <select
                    id="loginHospital"
                    value={hospitalId}
                    onChange={(e) => setHospitalId(e.target.value)}
                    className="input-field pl-10"
                    required
                  >
                    <option value="">Select Clinical Facility</option>
                    {hospitals.map((h) => (
                      <option key={h.id} value={h.id}>{h.name} — {h.city}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--color-muted)] font-ui">Email Address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="input-field pl-10"
                  placeholder="patient@olmera.health"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--color-muted)] font-ui">Password</label>
                {isLogin && (
                  <button 
                    type="button" 
                    onClick={() => setAuthStep('forgot-password')}
                    className="text-[11px] font-semibold text-[var(--color-primary)] hover:underline font-ui"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input-field pl-10 pr-10"
                  placeholder="••••••••"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)] hover:text-[var(--color-ink)]"
                  aria-label="Toggle password visibility"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {pendingApprovalNotice && (
              <div className="p-3.5 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs rounded-xl flex items-start gap-2 border border-amber-200 dark:border-amber-800">
                <ShieldCheck size={16} className="shrink-0 mt-0.5" />
                <span>{pendingApprovalNotice}</span>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs rounded-xl flex items-center gap-2 border border-red-200">
                <ShieldAlert size={16} /> {error}
              </div>
            )}

            {/* Main Action: Single Signal Coral Accent per screen */}
            <button
              type="submit"
              disabled={loading}
              className="w-full btn-accent py-3.5 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 mt-4"
            >
              {loading ? (
                <MedicareWaveLoader variant="button" text="Authorizing..." />
              ) : (
                <>{isLogin ? 'Sign In to Olmera' : 'Create Olmera Account'} <ArrowRight size={16} /></>
              )}
            </button>
          </form>
        );
    }
  };

  return (
    <div className="min-h-screen bg-[var(--color-bg)] flex flex-col lg:flex-row relative overflow-hidden font-ui">
      {/* LEFT SIDE - DEEP FERN BRAND HERO */}
      <div className="w-full lg:w-1/2 bg-[var(--color-primary)] text-white p-8 lg:p-16 flex flex-col justify-between relative order-2 lg:order-1 min-h-[460px] lg:min-h-screen">
        <div className="relative z-10 space-y-12 max-w-lg">
          {/* Logo Mark & Wordmark */}
          <div className="flex items-center gap-2">
            <img 
              src={logoMarkLight} 
              alt="Olmera Healthcare" 
              className="h-10 w-10" 
            />
            <span className="inline-flex flex-col justify-center leading-none">
              <span
                className="text-3xl font-semibold italic tracking-tight text-[#F4EFE6] leading-[0.95]"
                style={{ fontFamily: 'var(--font-wordmark)' }}
              >
                Olmera
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-[0.24em] text-[#CFE3DD] font-ui leading-none">
                Healthcare
              </span>
            </span>
          </div>

          <div className="space-y-4">
            <span className="inline-block px-3 py-1 bg-white/10 rounded-full text-xs font-semibold tracking-wider uppercase text-[#CFE3DD]">
              Care, quietly connected.
            </span>
            <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl font-medium leading-tight text-[#F6F2EA]">
              An open circle of modern clinical care.
            </h1>
            <p className="text-sm sm:text-base text-[#CFE3DD] font-ui font-normal leading-relaxed">
              Quietly connecting patients with verified specialists, biometrics, and accredited hospital networks.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-4">
            <div className="p-4 rounded-xl bg-white/5 border border-white/10">
              <span className="font-display text-2xl font-semibold text-white block">6 Facilities</span>
              <span className="text-xs text-[#CFE3DD] font-ui">Direct EHR Synchronized</span>
            </div>
            <div className="p-4 rounded-xl bg-white/5 border border-white/10">
              <span className="font-display text-2xl font-semibold text-white block">108 Rapid SOS</span>
              <span className="text-xs text-[#CFE3DD] font-ui">24/7 Regional Emergency</span>
            </div>
          </div>
        </div>

        <div className="relative z-10 pt-8 text-xs text-[#CFE3DD]/80 font-ui">
          © {new Date().getFullYear()} Olmera Health. Built with calm, human precision.
        </div>
      </div>

      {/* RIGHT SIDE - AUTH CARD */}
      <div className="flex-1 p-6 sm:p-10 lg:p-16 flex items-center justify-center relative order-1 lg:order-2">
        <div className="w-full max-w-md">
          {onBack && (
            <button
              onClick={onBack}
              className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors mb-6 font-ui"
            >
              <ArrowLeft size={14} /> Back to Olmera Homepage
            </button>
          )}

          <div className="card p-8 sm:p-10 bg-[var(--color-surface)] border border-[var(--color-line)] shadow-sm">
            <div className="mb-6 text-center space-y-1">
              <h2 className="font-display text-2xl sm:text-3xl text-[var(--color-ink)]">
                {authStep === 'otp' ? 'Identity Verification' : authStep === 'forgot-password' ? 'Reset Password' : isLogin ? 'Welcome Back' : 'Create Account'}
              </h2>
              <p className="text-xs text-[var(--color-muted)] font-ui">
                {isLogin ? 'Access your clinical portal and health vault.' : 'Connect to the Olmera clinical care network.'}
              </p>
            </div>

            {renderAuthStep()}

            {authStep === 'initial' && (
              <div className="mt-6 space-y-3 text-center">
                <button
                  onClick={() => {
                    setIsLogin(!isLogin);
                    setError('');
                    setRole('patient');
                  }}
                  className="text-xs text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors font-ui block w-full"
                >
                  {isLogin ? (
                    <>New to Olmera? <span className="font-semibold text-[var(--color-primary)] hover:underline">Create an account</span></>
                  ) : (
                    <>Already registered? <span className="font-semibold text-[var(--color-primary)] hover:underline">Sign in</span></>
                  )}
                </button>

                {onSwitchToHospitalAdmin && (
                  <div className="pt-3 border-t border-[var(--color-line)]">
                    <button
                      type="button"
                      onClick={onSwitchToHospitalAdmin}
                      className="w-full py-2.5 px-4 rounded-xl border border-[var(--color-line)] hover:border-[var(--color-primary)] bg-[var(--color-surface-subtle)] text-xs font-semibold text-[var(--color-ink)] hover:text-[var(--color-primary)] transition-all inline-flex items-center justify-center gap-2 min-h-[44px]"
                    >
                      <ShieldCheck size={15} className="text-[var(--color-primary)]" />
                      <span>Master Admin Portal</span>
                      <ArrowRight size={14} />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
