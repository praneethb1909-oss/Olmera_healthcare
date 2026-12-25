import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { 
  User, 
  onAuthStateChanged, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signOut as firebaseSignOut,
  updateProfile
} from 'firebase/auth';
import { doc, getDoc, setDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../lib/firebase';
import { sessionManager } from '../services/auth/sessionManager';
import { HospitalStaffProfile } from '../services/auth/hospitalIdp';
import { HOSPITAL_ROLES, HospitalPermission } from '../services/auth/rbac';
import { staffAccessService } from '../services/auth/staffAccessService';
import { hashPasswordPBKDF2, verifyPasswordPBKDF2 } from '../services/security/securityControls';
import { getOrAssignPersistentPatientId } from '../services/clinical/patientIdService';

export type AppUserRole = 'patient' | 'doctor' | 'admin' | 'lab_technician' | 'pharmacist';
export type PartnerAccessStatus = 'active' | 'pending_approval' | 'revoked';

const PARTNER_STAFF_STORAGE_KEY = 'olmera_partner_staff_v1';
const LOCAL_USERS_KEY = 'olmera_local_users_v1';
const AUTH_SESSION_KEY = 'olmera_auth_session_v1';
const SESSION_TTL_MS = 30 * 60 * 1000;

interface LocalUserCredential {
  uid: string;
  email: string;
  fullName: string;
  role: 'patient' | 'doctor';
  hospitalId?: string;
  passwordHash: string;
  passwordSalt: string;
  createdAt: string;
}

function readLocalUsers(): LocalUserCredential[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_USERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalUsers(users: LocalUserCredential[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
  } catch {
    // ignore storage errors
  }
}

function readLocalPartnerStaff(email?: string | null, uid?: string | null): { status: PartnerAccessStatus; permissions: HospitalPermission[] } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PARTNER_STAFF_STORAGE_KEY);
    if (!raw) return null;
    const list = JSON.parse(raw) as Array<{
      id: string;
      email: string;
      role: string;
      status: PartnerAccessStatus;
      permissions: HospitalPermission[];
    }>;
    const cleanEmail = (email || '').trim().toLowerCase();
    const match = list.find(
      (item) => (uid && item.id === uid) || (cleanEmail && item.email.toLowerCase() === cleanEmail)
    );
    if (!match) return null;
    return {
      status: match.status || 'active',
      permissions: Array.isArray(match.permissions) ? match.permissions : [],
    };
  } catch {
    return null;
  }
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  role: string | null;
  hospitalId: string | null;
  hospitalAdminProfile: HospitalStaffProfile | null;
  partnerStatus: PartnerAccessStatus | null;
  partnerPermissions: HospitalPermission[];
  signUp: (email: string, password: string, fullName: string, role: string, hospitalId?: string) => Promise<{ error: Error | null }>;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  fetchUserRole: (userId: string) => Promise<void>;
  establishAuthenticatedSession: (authRole: AppUserRole, email: string, fullName?: string, hospitalId?: string) => void;
  signInHospitalAdmin: (adminProfile: HospitalStaffProfile, sessionToken: string) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [hospitalId, setHospitalId] = useState<string | null>(null);
  const [hospitalAdminProfile, setHospitalAdminProfile] = useState<HospitalStaffProfile | null>(null);
  const [partnerStatus, setPartnerStatus] = useState<PartnerAccessStatus | null>(null);
  const [partnerPermissions, setPartnerPermissions] = useState<HospitalPermission[]>([]);
  const [loading, setLoading] = useState(true);

  const signInHospitalAdmin = (adminProfile: HospitalStaffProfile, sessionToken: string) => {
    // 1. Establish session in hospital session manager
    sessionManager.startSession(adminProfile, sessionToken);

    // 2. Set real authenticated user in AuthContext
    const authenticatedAdminUser = {
      uid: adminProfile.staffId || adminProfile.id,
      email: adminProfile.email,
      displayName: adminProfile.fullName,
      emailVerified: true,
      isAnonymous: false,
      metadata: {
        creationTime: adminProfile.lastLogin || new Date().toISOString(),
        lastSignInTime: new Date().toISOString()
      }
    } as any;

    setUser(authenticatedAdminUser);
    setRole('admin');
    setHospitalId(adminProfile.hospitalId);
    setHospitalAdminProfile(adminProfile);
    setLoading(false);

    // Clear conflicting session flags
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    sessionStorage.removeItem('olmera_demo_role');
    sessionStorage.removeItem('olmera_demo_email');
    sessionStorage.removeItem('olmera_demo_name');
  };

  const establishAuthenticatedSession = (authRole: AppUserRole, email: string, fullName?: string, customHospitalId?: string) => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('olmera_active_doctor_profile');
      }
    } catch {
      // ignore storage errors
    }
    const displayName = fullName || cleanEmail.split('@')[0];
    const uid = `auth-${authRole}-${cleanEmail.replace(/[^a-z0-9]/g, '_')}`;

    setUser({
      uid,
      email: cleanEmail,
      displayName,
    } as any);
    setRole(authRole);
    setHospitalId(customHospitalId || (authRole === 'doctor' ? 'hosp-2' : 'hosp-1'));
    if (authRole === 'lab_technician' || authRole === 'pharmacist') {
      const staffCheck = staffAccessService.checkStaffLoginAccess(cleanEmail, authRole);
      if (!staffCheck.allowed || !staffCheck.account) {
        setPartnerStatus('revoked');
        setPartnerPermissions([]);
      } else {
        setPartnerStatus('active');
        setPartnerPermissions(staffCheck.account.permissions);
      }
    } else {
      setPartnerStatus(null);
      setPartnerPermissions([]);
    }
    setLoading(false);
    sessionStorage.setItem(
      AUTH_SESSION_KEY,
      JSON.stringify({
        role: authRole,
        email: cleanEmail,
        fullName: displayName,
        hospitalId: customHospitalId,
        expiresAt: Date.now() + SESSION_TTL_MS,
      })
    );
  };

  useEffect(() => {
    // Safety timeout: ensure loading state resolves promptly so the homepage is never blocked
    const safetyTimer = setTimeout(() => {
      setLoading(false);
    }, 1200);

    // 1. Check if an active authenticated Hospital Admin session exists
    const activeAdminSession = sessionManager.getActiveSession();
    if (activeAdminSession && sessionManager.isSessionValid()) {
      clearTimeout(safetyTimer);
      signInHospitalAdmin(activeAdminSession.user, activeAdminSession.token);
      return;
    }

    // 2. Restore authenticated session only if not expired (no unauthenticated demo restore)
    try {
      const rawSession = sessionStorage.getItem(AUTH_SESSION_KEY);
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed?.email && parsed?.role && Number(parsed?.expiresAt) > Date.now()) {
          clearTimeout(safetyTimer);
          establishAuthenticatedSession(parsed.role, parsed.email, parsed.fullName, parsed.hospitalId);
          return;
        }
        sessionStorage.removeItem(AUTH_SESSION_KEY);
      }
    } catch {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
    }

    if (!isFirebaseConfigured) {
      clearTimeout(safetyTimer);
      setUser(null);
      setRole(null);
      setHospitalId(null);
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        // Let the role/hospitalId lookup run to completion so authorization context
        // always populates. The timeout is only a safety net that releases the loading
        // state if the Firestore lookup hangs, without aborting the background request.
        const roleSafetyTimer = setTimeout(() => {
          setLoading(false);
          clearTimeout(safetyTimer);
        }, 800);

        fetchUserRole(firebaseUser.uid)
          .catch(() => {
            // fetchUserRole handles its own errors and defaults the role to 'patient'
          })
          .finally(() => {
            clearTimeout(roleSafetyTimer);
            setLoading(false);
            clearTimeout(safetyTimer);
          });
      } else {
        setRole(null);
        setHospitalId(null);
        setLoading(false);
        clearTimeout(safetyTimer);
      }
    });

    return () => {
      clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  const fetchUserRole = async (userId: string) => {
    try {
      let resolvedRole = 'patient';
      const roleDoc = await getDoc(doc(db, 'user_roles', userId));
      
      if (roleDoc.exists()) {
        const data = roleDoc.data();
        resolvedRole = data.role || 'patient';
        setRole(resolvedRole);
        setHospitalId(data.hospital_id || null);
        if (resolvedRole === 'lab_technician' || resolvedRole === 'pharmacist') {
          const defaultPerms = HOSPITAL_ROLES[resolvedRole].permissions;
          setPartnerStatus((data.status as PartnerAccessStatus) || 'active');
          setPartnerPermissions(
            Array.isArray(data.permissions) && data.permissions.length > 0
              ? data.permissions
              : defaultPerms
          );
        } else {
          setPartnerStatus(null);
          setPartnerPermissions([]);
        }
      } else {
        setRole('patient');
        setPartnerStatus(null);
        setPartnerPermissions([]);
      }

      // If user profile does not yet have a displayName, dynamically resolve from database
      if (!auth.currentUser?.displayName) {
        let dynamicName: string | null = null;

        if (resolvedRole === 'doctor') {
          // Check doctors collection by user_id
          const docQuery = await getDocs(query(collection(db, 'doctors'), where('user_id', '==', userId), limit(1)));
          if (!docQuery.empty) {
            const dData = docQuery.docs[0].data();
            dynamicName = dData.name || dData.fullName || dData.full_name || null;
          } else {
            const byDocId = await getDoc(doc(db, 'doctors', userId));
            if (byDocId.exists()) {
              const dData = byDocId.data();
              dynamicName = dData.name || dData.fullName || dData.full_name || null;
            }
          }
        } else {
          // Check patients collection by id
          const patDoc = await getDoc(doc(db, 'patients', userId));
          if (patDoc.exists()) {
            dynamicName = patDoc.data().full_name || patDoc.data().name || null;
          }
        }

        // Also check generic users collection
        if (!dynamicName) {
          const userDoc = await getDoc(doc(db, 'users', userId));
          if (userDoc.exists()) {
            const uData = userDoc.data();
            dynamicName = uData.full_name || uData.name || uData.displayName || null;
          }
        }

        if (dynamicName) {
          setUser(prev => prev ? ({ ...prev, displayName: dynamicName } as any) : null);
        }
      }
    } catch (error) {
      console.error('Error fetching user role and profile:', error);
      setRole('patient');
    } finally {
      setLoading(false);
    }
  };

  const signUp = async (email: string, password: string, fullName: string, userRole: string, hospitalId?: string) => {
    if (userRole === 'lab_technician' || userRole === 'pharmacist' || userRole === 'admin') {
      return {
        error: new Error('Public self-registration is disabled for staff and admin roles. Request access through an Administrator.'),
      };
    }

    const normalizedRole: 'patient' | 'doctor' = userRole === 'doctor' ? 'doctor' : 'patient';

    if (!isFirebaseConfigured) {
      const cleanEmail = email.trim().toLowerCase();
      const existing = readLocalUsers();
      if (existing.some((u) => u.email === cleanEmail)) {
        return { error: new Error('An account with this email already exists.') };
      }
      const { hash, salt } = await hashPasswordPBKDF2(password);
      const newUser: LocalUserCredential = {
        uid: `pat-${Date.now().toString(36)}`,
        email: cleanEmail,
        fullName: fullName.trim() || cleanEmail.split('@')[0],
        role: normalizedRole,
        hospitalId,
        passwordHash: hash,
        passwordSalt: salt,
        createdAt: new Date().toISOString(),
      };
      saveLocalUsers([newUser, ...existing]);
      if (normalizedRole === 'patient') {
        establishAuthenticatedSession('patient', cleanEmail, newUser.fullName, hospitalId);
      }
      return { error: null };
    }

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const firebaseUser = userCredential.user;

      // Update Firebase Auth Profile with fullName
      await updateProfile(firebaseUser, { displayName: fullName });

      // Create user_roles entry in Firestore
      await setDoc(doc(db, 'user_roles', firebaseUser.uid), {
        user_id: firebaseUser.uid,
        role: normalizedRole,
        full_name: fullName,
        email: email.trim().toLowerCase(),
        hospital_id: hospitalId || null,
        status: 'active',
        permissions: [],
        created_at: new Date().toISOString()
      });

      // If patient, create patient profile in Firestore with persistent globally unique Patient ID
      if (normalizedRole === 'patient') {
        let persistentPatientId: string | undefined;
        try {
          const idRecord = await getOrAssignPersistentPatientId({
            uid: firebaseUser.uid,
            email: email.trim().toLowerCase(),
            fullName,
          });
          persistentPatientId = idRecord.patientId;
        } catch (idErr) {
          console.warn('Persistent Patient ID assignment warning:', idErr);
        }
        await setDoc(doc(db, 'patients', firebaseUser.uid), {
          id: firebaseUser.uid,
          full_name: fullName,
          email: email,
          ...(persistentPatientId ? { patient_code: persistentPatientId } : {}),
          status: 'active',
          created_at: new Date().toISOString()
        }, { merge: true });
      }

      return { error: null };
    } catch (error: any) {
      console.error('Signup error:', error);
      return { error: error as Error };
    }
  };

  const signIn = async (email: string, password: string) => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !String(password || '').trim()) {
      return { error: new Error('Email and password are required.') };
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('olmera_active_doctor_profile');
      }
    } catch {
      // ignore storage errors
    }

    if (!isFirebaseConfigured) {
      // 1. Verify staff accounts (Lab Technician / Pharmacist)
      const staffRes = await staffAccessService.verifyStaffCredentials(cleanEmail, password);
      if (staffRes.allowed && staffRes.account) {
        establishAuthenticatedSession(staffRes.account.role, staffRes.account.email, staffRes.account.fullName, staffRes.account.hospitalId);
        return { error: null };
      }

      // 2. Verify local registered patient/doctor credentials (PBKDF2-SHA256)
      const localUser = readLocalUsers().find((u) => u.email === cleanEmail);
      if (localUser) {
        const ok = await verifyPasswordPBKDF2(password, localUser.passwordHash, localUser.passwordSalt);
        if (ok) {
          establishAuthenticatedSession(localUser.role, localUser.email, localUser.fullName, localUser.hospitalId);
          return { error: null };
        }
      }

      return { error: new Error('Invalid email or password.') };
    }

    try {
      await signInWithEmailAndPassword(auth, email, password);
      return { error: null };
    } catch (error: any) {
      console.error('Signin error:', error);
      return { error: error as Error };
    }
  };

  const signOut = async () => {
    // Terminate HIPAA session manager
    sessionManager.terminateSession('user_logout');
    setHospitalAdminProfile(null);
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    sessionStorage.removeItem('olmera_demo_role');
    sessionStorage.removeItem('olmera_demo_email');
    sessionStorage.removeItem('olmera_demo_name');
    sessionStorage.removeItem('olmera_demo_hospital_id');
    sessionStorage.removeItem('olmera_hospital_admin_session');
    sessionStorage.removeItem('olmera_csrf_token');
    sessionStorage.removeItem('olmera_reset_tokens_v1');
    sessionStorage.removeItem('medicare_demo_role');
    sessionStorage.removeItem('medicare_demo_email');
    sessionStorage.removeItem('medicare_demo_name');

    // Clear session-scoped auth caches while preserving UI theme and persistent clinical/vault stores across logout/login
    try {
      const preservedPersistentKeys = new Set([
        'olmera_theme',
        'olmera-theme',
        'olmera_family_members',
        'olmera_family_invites_v1',
        'olmera_reports_cache',
        'olmera_record_shares_v1',
        'olmera_emergency_requests_v1',
        'olmera_emergency_notifications_v1',
        'olmera_doctor_community_posts_v1',
        'olmera_doctor_community_connections_v1',
        'olmera_doctor_llm_files_v1',
        'olmera_doctor_llm_threads_v1',
        'olmera_master_doctors_enc_v1',
        'olmera_user_passwords_v1',
        'olmera_doctor_accounts_v1',
      ]);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('olmera_') || k.startsWith('medicare_')) && !preservedPersistentKeys.has(k)) {
          localStorage.removeItem(k);
        }
      }
    } catch {
      // ignore storage cleanup errors
    }

    setUser(null);
    setRole(null);
    setHospitalId(null);
    setPartnerStatus(null);
    setPartnerPermissions([]);
    if (typeof window !== 'undefined') {
      try {
        window.history.replaceState(null, '', '/auth');
      } catch {
        // ignore history errors
      }
    }
    try {
      await firebaseSignOut(auth);
    } catch (error) {
      console.error('Signout error:', error);
    }
  };

  return (
    <AuthContext.Provider value={{ 
      user, 
      loading, 
      role, 
      hospitalId, 
      hospitalAdminProfile,
      partnerStatus,
      partnerPermissions,
      signUp, 
      signIn, 
      signOut, 
      fetchUserRole,
      establishAuthenticatedSession,
      signInHospitalAdmin
    }}>
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
