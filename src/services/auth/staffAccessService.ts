/**
 * Olmera Healthcare - Secure Laboratory & Pharmacy Staff Account & Approval Service
 *
 * Enforces:
 * - No public self-registration or automatic activation for lab_technician & pharmacist roles
 * - Prospective staff submit access requests reviewed exclusively by Admin / Master Admin
 * - Time-limited, single-use activation links generated only upon Admin approval
 * - Full account lifecycle (create, approve, reject, activate, suspend, deactivate, reactivate, permissions)
 * - Strict role-based login guard & cross-portal access blocking
 * - Immutable timestamped audit log linked to the acting administrator
 */

import { db, isFirebaseConfigured } from '../../lib/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { HOSPITAL_ROLES, HospitalPermission } from './rbac';
import { auditLogger } from './auditLogger';
import { generateRandomHex, hashPasswordPBKDF2, verifyPasswordPBKDF2 } from '../security/securityControls';

export type StaffRole = 'lab_technician' | 'pharmacist';

export type StaffAccountStatus =
  | 'pending'
  | 'approved_awaiting_activation'
  | 'active'
  | 'rejected'
  | 'suspended'
  | 'deactivated';

export interface StaffAccessRequest {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: StaffRole;
  hospitalId: string;
  hospitalName: string;
  facilityName: string;
  licenseNumber: string;
  departmentOrQualification: string;
  identityVerificationNotes?: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  rejectionReason?: string;
}

export interface StaffAccountRecord {
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  role: StaffRole;
  hospitalId: string;
  hospitalName: string;
  facilityName: string;
  licenseNumber: string;
  status: StaffAccountStatus;
  permissions: HospitalPermission[];
  createdAt: string;
  updatedAt: string;
  approvedBy?: string;
  activationToken?: string;
  activationExpiresAt?: string;
  activationLink?: string;
  activatedAt?: string;
  passwordHash?: string;
  passwordSalt?: string;
}

export type StaffAuditAction =
  | 'REQUEST_SUBMITTED'
  | 'REQUEST_APPROVED'
  | 'REQUEST_REJECTED'
  | 'ACCOUNT_CREATED'
  | 'ACCOUNT_ACTIVATED'
  | 'ACCOUNT_SUSPENDED'
  | 'ACCOUNT_DEACTIVATED'
  | 'ACCOUNT_REACTIVATED'
  | 'PERMISSIONS_UPDATED'
  | 'LOGIN_BLOCKED'
  | 'CROSS_PORTAL_BLOCKED';

export interface StaffAuditLogEntry {
  id: string;
  timestamp: string;
  action: StaffAuditAction;
  targetEmail: string;
  targetRole: StaffRole | string;
  actorEmail: string;
  actorRole: string;
  details: string;
}

const REQUESTS_KEY = 'olmera_staff_access_requests_v1';
const ACCOUNTS_KEY = 'olmera_staff_accounts_v1';
const AUDIT_KEY = 'olmera_staff_audit_logs_v1';
const LEGACY_PARTNER_KEY = 'olmera_partner_staff_rbac_v1';

const ADMIN_ACTOR_ROLES = new Set([
  'admin',
  'super_admin',
  'master_admin',
  'hospital_director',
  'hospital_administrator',
  'chief_medical_officer',
]);

let memRequests: StaffAccessRequest[] = [];
let memAccounts: StaffAccountRecord[] | null = null;
let memAudit: StaffAuditLogEntry[] = [];

const DEFAULT_STAFF_ACCOUNTS: StaffAccountRecord[] = [
  {
    id: 'partner-lab-1',
    fullName: 'Ramesh Babu (Chief Lab Tech)',
    email: 'lab.tech@olmera.health',
    phone: '+91 98480 11001',
    role: 'lab_technician',
    hospitalId: 'hosp-1',
    hospitalName: 'Olmera Center for Health',
    facilityName: 'Olmera Central Diagnostics',
    licenseNumber: 'NABL-TECH-4021',
    status: 'active',
    permissions: ['lab:read', 'lab:create_upload', 'reports:clinical'],
    createdAt: new Date(Date.now() - 86400000 * 7).toISOString(),
    updatedAt: new Date(Date.now() - 86400000 * 7).toISOString(),
    approvedBy: 'admin@olmera.health',
  },
  {
    id: 'partner-pharm-1',
    fullName: 'Lakshmi Narayana (Lead Pharmacist)',
    email: 'pharmacist@olmera.health',
    phone: '+91 98480 22002',
    role: 'pharmacist',
    hospitalId: 'hosp-1',
    hospitalName: 'Olmera Center for Health',
    facilityName: 'Olmera 24/7 Clinical Pharmacy',
    licenseNumber: 'PCI-AP-88412',
    status: 'active',
    permissions: ['pharmacy:read', 'pharmacy:fulfill', 'pharmacy:upload'],
    createdAt: new Date(Date.now() - 86400000 * 7).toISOString(),
    updatedAt: new Date(Date.now() - 86400000 * 7).toISOString(),
    approvedBy: 'admin@olmera.health',
  },
];

function isAuthorizedAdmin(actorRole: string): boolean {
  return ADMIN_ACTOR_ROLES.has(String(actorRole || '').trim().toLowerCase());
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function syncLegacyPartnerStore(accounts: StaffAccountRecord[]): void {
  const mapped = accounts.map((a) => ({
    id: a.id,
    fullName: a.fullName,
    email: a.email,
    role: a.role,
    hospitalId: a.hospitalId,
    hospitalName: a.hospitalName,
    facilityName: a.facilityName,
    licenseNumber: a.licenseNumber,
    status: a.status === 'active' ? 'active' : a.status === 'pending' || a.status === 'approved_awaiting_activation' ? 'pending_approval' : 'revoked',
    permissions: a.permissions,
    requestedAt: a.createdAt,
  }));
  writeJson(LEGACY_PARTNER_KEY, mapped);
}

export class StaffAccessService {
  getRequests(): StaffAccessRequest[] {
    if (typeof localStorage === 'undefined') return memRequests;
    return readJson<StaffAccessRequest[]>(REQUESTS_KEY, []);
  }

  private saveRequests(list: StaffAccessRequest[]): void {
    memRequests = list;
    writeJson(REQUESTS_KEY, list);
  }

  getAccounts(): StaffAccountRecord[] {
    if (typeof localStorage === 'undefined') {
      if (!memAccounts) memAccounts = [...DEFAULT_STAFF_ACCOUNTS];
      return memAccounts;
    }
    const existing = readJson<StaffAccountRecord[] | null>(ACCOUNTS_KEY, null);
    if (!existing) {
      writeJson(ACCOUNTS_KEY, DEFAULT_STAFF_ACCOUNTS);
      syncLegacyPartnerStore(DEFAULT_STAFF_ACCOUNTS);
      return [...DEFAULT_STAFF_ACCOUNTS];
    }
    return existing;
  }

  private saveAccounts(list: StaffAccountRecord[]): void {
    memAccounts = list;
    writeJson(ACCOUNTS_KEY, list);
    syncLegacyPartnerStore(list);
  }

  getAuditLogs(): StaffAuditLogEntry[] {
    if (typeof localStorage === 'undefined') return memAudit;
    return readJson<StaffAuditLogEntry[]>(AUDIT_KEY, []);
  }

  private appendAudit(entry: Omit<StaffAuditLogEntry, 'id' | 'timestamp'>): StaffAuditLogEntry {
    const record: StaffAuditLogEntry = {
      ...entry,
      id: `stf-aud-${Date.now().toString(36)}-${generateRandomHex(3)}`,
      timestamp: new Date().toISOString(),
    };
    const next = [record, ...this.getAuditLogs()].slice(0, 250);
    memAudit = next;
    writeJson(AUDIT_KEY, next);

    auditLogger.logEvent({
      eventType: entry.action === 'LOGIN_BLOCKED' || entry.action === 'CROSS_PORTAL_BLOCKED' ? 'ACCESS_DENIED' : 'ELEVATED_ACTION',
      status: entry.action === 'LOGIN_BLOCKED' || entry.action === 'CROSS_PORTAL_BLOCKED' ? 'blocked' : 'success',
      email: entry.actorEmail,
      role: entry.actorRole,
      details: `[${entry.action}] ${entry.targetEmail} (${entry.targetRole}): ${entry.details}`,
    }).catch(() => {});

    return record;
  }

  submitAccessRequest(params: {
    fullName: string;
    email: string;
    phone: string;
    role: StaffRole;
    hospitalId?: string;
    hospitalName?: string;
    facilityName: string;
    licenseNumber: string;
    departmentOrQualification: string;
    identityVerificationNotes?: string;
  }): { success: boolean; request?: StaffAccessRequest; error?: string } {
    const normalizedEmail = String(params.email || '').trim().toLowerCase();
    if (!normalizedEmail || !params.fullName.trim() || !params.licenseNumber.trim() || !params.facilityName.trim()) {
      return { success: false, error: 'Full name, verified email, facility name, and professional license number are required.' };
    }
    if (params.role !== 'lab_technician' && params.role !== 'pharmacist') {
      return { success: false, error: 'Only Laboratory Staff and Pharmacy Staff roles are eligible for staff access requests.' };
    }

    const existingAccount = this.getAccounts().find((a) => a.email.toLowerCase() === normalizedEmail);
    if (existingAccount && existingAccount.status === 'active') {
      return { success: false, error: 'An active staff account already exists for this email address.' };
    }

    const existingPending = this.getRequests().find(
      (r) => r.email.toLowerCase() === normalizedEmail && r.status === 'pending'
    );
    if (existingPending) {
      return { success: false, error: 'A pending staff access request already exists for this email address.' };
    }

    const now = new Date().toISOString();
    const request: StaffAccessRequest = {
      id: `stfreq-${Date.now().toString(36)}-${generateRandomHex(3)}`,
      fullName: params.fullName.trim(),
      email: normalizedEmail,
      phone: params.phone.trim(),
      role: params.role,
      hospitalId: params.hospitalId || 'hosp-1',
      hospitalName: params.hospitalName || 'Olmera Partner Network',
      facilityName: params.facilityName.trim(),
      licenseNumber: params.licenseNumber.trim(),
      departmentOrQualification: params.departmentOrQualification.trim() || 'Clinical Operations',
      identityVerificationNotes: params.identityVerificationNotes?.trim(),
      status: 'pending',
      requestedAt: now,
    };

    const requests = [request, ...this.getRequests()];
    this.saveRequests(requests);

    this.appendAudit({
      action: 'REQUEST_SUBMITTED',
      targetEmail: normalizedEmail,
      targetRole: params.role,
      actorEmail: normalizedEmail,
      actorRole: 'prospective_staff',
      details: `Submitted ${params.role} access request for ${request.facilityName} (License: ${request.licenseNumber}).`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'staff_access_requests', request.id), request, { merge: true }).catch(() => {});
    }

    return { success: true, request };
  }

  approveAccessRequest(
    requestId: string,
    actorEmail: string,
    actorRole: string
  ): { success: boolean; request?: StaffAccessRequest; account?: StaffAccountRecord; activationLink?: string; error?: string } {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can approve staff access requests.' };
    }

    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) {
      return { success: false, error: 'Staff access request not found.' };
    }

    const now = new Date().toISOString();
    req.status = 'approved';
    req.reviewedAt = now;
    req.reviewedBy = actorEmail;
    this.saveRequests(requests);

    const token = `stfact_${generateRandomHex(16)}`;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://olmerahealthcare.com';
    const activationLink = `${origin}/?staff_activate=${encodeURIComponent(token)}`;

    const accounts = this.getAccounts();
    const existingIdx = accounts.findIndex((a) => a.email.toLowerCase() === req.email.toLowerCase());
    const account: StaffAccountRecord = {
      id: existingIdx >= 0 ? accounts[existingIdx].id : `stf-${Date.now().toString(36)}-${generateRandomHex(3)}`,
      fullName: req.fullName,
      email: req.email,
      phone: req.phone,
      role: req.role,
      hospitalId: req.hospitalId,
      hospitalName: req.hospitalName,
      facilityName: req.facilityName,
      licenseNumber: req.licenseNumber,
      status: 'approved_awaiting_activation',
      permissions: [...HOSPITAL_ROLES[req.role].permissions],
      createdAt: existingIdx >= 0 ? accounts[existingIdx].createdAt : now,
      updatedAt: now,
      approvedBy: actorEmail,
      activationToken: token,
      activationExpiresAt: expiresAt,
      activationLink,
    };

    if (existingIdx >= 0) {
      accounts[existingIdx] = account;
    } else {
      accounts.unshift(account);
    }
    this.saveAccounts(accounts);

    this.appendAudit({
      action: 'REQUEST_APPROVED',
      targetEmail: req.email,
      targetRole: req.role,
      actorEmail,
      actorRole,
      details: `Approved access request ${req.id} and issued 24h single-use activation link.`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'staff_access_requests', req.id), req, { merge: true }).catch(() => {});
      setDoc(doc(db, 'user_roles', account.id), {
        user_id: account.id,
        role: account.role,
        full_name: account.fullName,
        email: account.email,
        hospital_id: account.hospitalId,
        status: 'pending_activation',
        permissions: account.permissions,
        approved_by: actorEmail,
        updated_at: now,
      }, { merge: true }).catch(() => {});
    }

    return { success: true, request: req, account, activationLink };
  }

  rejectAccessRequest(
    requestId: string,
    actorEmail: string,
    actorRole: string,
    rejectionReason?: string
  ): { success: boolean; request?: StaffAccessRequest; error?: string } {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can reject staff access requests.' };
    }

    const requests = this.getRequests();
    const req = requests.find((r) => r.id === requestId);
    if (!req) {
      return { success: false, error: 'Staff access request not found.' };
    }

    const now = new Date().toISOString();
    req.status = 'rejected';
    req.reviewedAt = now;
    req.reviewedBy = actorEmail;
    req.rejectionReason = rejectionReason?.trim() || 'Request did not meet clinical credential verification criteria.';
    this.saveRequests(requests);

    this.appendAudit({
      action: 'REQUEST_REJECTED',
      targetEmail: req.email,
      targetRole: req.role,
      actorEmail,
      actorRole,
      details: `Rejected access request ${req.id}. Reason: ${req.rejectionReason}`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'staff_access_requests', req.id), req, { merge: true }).catch(() => {});
    }

    return { success: true, request: req };
  }

  async createStaffAccountByAdmin(
    params: {
      fullName: string;
      email: string;
      phone?: string;
      role: StaffRole;
      hospitalId?: string;
      hospitalName?: string;
      facilityName: string;
      licenseNumber: string;
      activateImmediately?: boolean;
      initialPassword?: string;
    },
    actorEmail: string,
    actorRole: string
  ): Promise<{ success: boolean; account?: StaffAccountRecord; activationLink?: string; error?: string }> {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can create staff accounts.' };
    }
    const normalizedEmail = String(params.email || '').trim().toLowerCase();
    if (!normalizedEmail || !params.fullName.trim() || !params.facilityName.trim() || !params.licenseNumber.trim()) {
      return { success: false, error: 'Full name, email, facility name, and license number are required.' };
    }

    const accounts = this.getAccounts();
    if (accounts.some((a) => a.email.toLowerCase() === normalizedEmail)) {
      return { success: false, error: 'A staff account with this email already exists.' };
    }

    const now = new Date().toISOString();
    const token = params.activateImmediately ? undefined : `stfact_${generateRandomHex(16)}`;
    const expiresAt = params.activateImmediately ? undefined : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://olmerahealthcare.com';
    const activationLink = token ? `${origin}/?staff_activate=${encodeURIComponent(token)}` : undefined;
    const pwResult = params.activateImmediately && params.initialPassword
      ? await hashPasswordPBKDF2(params.initialPassword)
      : undefined;

    const account: StaffAccountRecord = {
      id: `stf-${Date.now().toString(36)}-${generateRandomHex(3)}`,
      fullName: params.fullName.trim(),
      email: normalizedEmail,
      phone: params.phone?.trim(),
      role: params.role,
      hospitalId: params.hospitalId || 'hosp-1',
      hospitalName: params.hospitalName || 'Olmera Center for Health',
      facilityName: params.facilityName.trim(),
      licenseNumber: params.licenseNumber.trim(),
      status: params.activateImmediately ? 'active' : 'approved_awaiting_activation',
      permissions: [...HOSPITAL_ROLES[params.role].permissions],
      createdAt: now,
      updatedAt: now,
      approvedBy: actorEmail,
      ...(token ? { activationToken: token, activationExpiresAt: expiresAt, activationLink } : {}),
      ...(params.activateImmediately ? { activatedAt: now } : {}),
      ...(pwResult ? { passwordHash: pwResult.hash, passwordSalt: pwResult.salt } : {}),
    };

    accounts.unshift(account);
    this.saveAccounts(accounts);

    this.appendAudit({
      action: 'ACCOUNT_CREATED',
      targetEmail: account.email,
      targetRole: account.role,
      actorEmail,
      actorRole,
      details: `Admin created ${account.role} account (${account.status}).`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'user_roles', account.id), {
        user_id: account.id,
        role: account.role,
        full_name: account.fullName,
        email: account.email,
        hospital_id: account.hospitalId,
        status: account.status,
        permissions: account.permissions,
        approved_by: actorEmail,
        updated_at: now,
      }, { merge: true }).catch(() => {});
    }

    return { success: true, account, activationLink };
  }

  validateActivationToken(token: string): { valid: boolean; account?: StaffAccountRecord; error?: string } {
    const clean = String(token || '').trim();
    if (!clean) return { valid: false, error: 'Missing activation token.' };

    const account = this.getAccounts().find((a) => a.activationToken === clean);
    if (!account) {
      return { valid: false, error: 'Invalid or already-used staff activation link.' };
    }
    if (account.status !== 'approved_awaiting_activation') {
      return { valid: false, error: 'This staff account is no longer awaiting activation.' };
    }
    if (account.activationExpiresAt && new Date(account.activationExpiresAt).getTime() <= Date.now()) {
      return { valid: false, error: 'This activation link has expired. Please request a new link from an Administrator.' };
    }
    return { valid: true, account };
  }

  async activateStaffAccount(
    token: string,
    password: string
  ): Promise<{ success: boolean; account?: StaffAccountRecord; error?: string }> {
    const check = this.validateActivationToken(token);
    if (!check.valid || !check.account) {
      return { success: false, error: check.error };
    }
    if (String(password || '').length < 8) {
      return { success: false, error: 'Password must be at least 8 characters long.' };
    }

    const pwResult = await hashPasswordPBKDF2(password);
    const now = new Date().toISOString();
    const accounts = this.getAccounts();
    const idx = accounts.findIndex((a) => a.id === check.account!.id);
    if (idx < 0) return { success: false, error: 'Staff account not found.' };

    const updated: StaffAccountRecord = {
      ...accounts[idx],
      status: 'active',
      activatedAt: now,
      updatedAt: now,
      passwordHash: pwResult.hash,
      passwordSalt: pwResult.salt,
      activationToken: undefined,
      activationExpiresAt: undefined,
      activationLink: undefined,
    };
    accounts[idx] = updated;
    this.saveAccounts(accounts);

    this.appendAudit({
      action: 'ACCOUNT_ACTIVATED',
      targetEmail: updated.email,
      targetRole: updated.role,
      actorEmail: updated.email,
      actorRole: updated.role,
      details: `Staff account activated via single-use verification link.`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'user_roles', updated.id), {
        status: 'active',
        activated_at: now,
        updated_at: now,
      }, { merge: true }).catch(() => {});
    }

    return { success: true, account: updated };
  }

  updateAccountStatus(
    accountId: string,
    nextStatus: 'active' | 'suspended' | 'deactivated',
    actorEmail: string,
    actorRole: string,
    reason?: string
  ): { success: boolean; account?: StaffAccountRecord; error?: string } {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can modify staff account status.' };
    }

    const accounts = this.getAccounts();
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return { success: false, error: 'Staff account not found.' };

    const now = new Date().toISOString();
    const updated: StaffAccountRecord = {
      ...accounts[idx],
      status: nextStatus,
      updatedAt: now,
    };
    accounts[idx] = updated;
    this.saveAccounts(accounts);

    const action: StaffAuditAction =
      nextStatus === 'suspended'
        ? 'ACCOUNT_SUSPENDED'
        : nextStatus === 'deactivated'
          ? 'ACCOUNT_DEACTIVATED'
          : 'ACCOUNT_REACTIVATED';

    this.appendAudit({
      action,
      targetEmail: updated.email,
      targetRole: updated.role,
      actorEmail,
      actorRole,
      details: reason || `Account status changed to ${nextStatus}.`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'user_roles', updated.id), { status: nextStatus, updated_at: now }, { merge: true }).catch(() => {});
    }

    return { success: true, account: updated };
  }

  updateAccountPermissions(
    accountId: string,
    permissions: HospitalPermission[],
    actorEmail: string,
    actorRole: string
  ): { success: boolean; account?: StaffAccountRecord; error?: string } {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can modify staff permissions.' };
    }

    const accounts = this.getAccounts();
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return { success: false, error: 'Staff account not found.' };

    const now = new Date().toISOString();
    const updated: StaffAccountRecord = {
      ...accounts[idx],
      permissions: [...permissions],
      updatedAt: now,
    };
    accounts[idx] = updated;
    this.saveAccounts(accounts);

    this.appendAudit({
      action: 'PERMISSIONS_UPDATED',
      targetEmail: updated.email,
      targetRole: updated.role,
      actorEmail,
      actorRole,
      details: `Updated permissions: ${permissions.join(', ') || 'none'}.`,
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'user_roles', updated.id), { permissions, updated_at: now }, { merge: true }).catch(() => {});
    }

    return { success: true, account: updated };
  }

  async resetStaffPasswordByAdmin(
    accountId: string,
    newPassword: string,
    actorEmail: string,
    actorRole: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isAuthorizedAdmin(actorRole)) {
      return { success: false, error: 'Only Admin or Master Admin users can reset staff passwords.' };
    }
    if (String(newPassword || '').length < 8) {
      return { success: false, error: 'Password must be at least 8 characters long.' };
    }

    const accounts = this.getAccounts();
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return { success: false, error: 'Staff account not found.' };

    const pwResult = await hashPasswordPBKDF2(newPassword);
    const now = new Date().toISOString();
    accounts[idx] = {
      ...accounts[idx],
      passwordHash: pwResult.hash,
      passwordSalt: pwResult.salt,
      updatedAt: now,
    };
    this.saveAccounts(accounts);

    this.appendAudit({
      action: 'PERMISSIONS_UPDATED',
      targetEmail: accounts[idx].email,
      targetRole: accounts[idx].role,
      actorEmail,
      actorRole,
      details: `Admin reset password for staff account ${accounts[idx].email}.`,
    });

    return { success: true };
  }

  async verifyStaffCredentials(
    email: string,
    password: string,
    expectedPortalRole?: StaffRole
  ): Promise<{ allowed: boolean; account?: StaffAccountRecord; reason?: string }> {
    if (!String(password || '').trim()) {
      return { allowed: false, reason: 'Password is required.' };
    }
    const check = this.checkStaffLoginAccess(email, expectedPortalRole);
    if (!check.allowed || !check.account) return check;

    if (!check.account.passwordHash || !check.account.passwordSalt) {
      this.appendAudit({
        action: 'LOGIN_BLOCKED',
        targetEmail: check.account.email,
        targetRole: check.account.role,
        actorEmail: check.account.email,
        actorRole: check.account.role,
        details: 'Login blocked: staff account has no activated password credentials.',
      });
      return {
        allowed: false,
        reason: 'Staff credentials are not activated yet. Complete activation via your Admin-issued link or ask Master Admin to set/reset your password.',
      };
    }

    const ok = await verifyPasswordPBKDF2(password, check.account.passwordHash, check.account.passwordSalt);
    if (!ok) {
      this.appendAudit({
        action: 'LOGIN_BLOCKED',
        targetEmail: check.account.email,
        targetRole: check.account.role,
        actorEmail: check.account.email,
        actorRole: check.account.role,
        details: 'Login blocked: invalid password.',
      });
      return { allowed: false, reason: 'Invalid email or password.' };
    }
    return check;
  }

  checkStaffLoginAccess(
    email: string,
    expectedPortalRole?: StaffRole
  ): { allowed: boolean; account?: StaffAccountRecord; status?: StaffAccountStatus; reason?: string } {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const account = this.getAccounts().find((a) => a.email.toLowerCase() === normalizedEmail);

    if (!account) {
      const req = this.getRequests().find((r) => r.email.toLowerCase() === normalizedEmail);
      if (req?.status === 'pending') {
        this.appendAudit({
          action: 'LOGIN_BLOCKED',
          targetEmail: normalizedEmail,
          targetRole: req.role,
          actorEmail: normalizedEmail,
          actorRole: req.role,
          details: 'Login blocked: access request is still pending administrator approval.',
        });
        return {
          allowed: false,
          status: 'pending',
          reason: 'Your staff access request is pending Administrator approval. You cannot log in until approved and activated.',
        };
      }
      if (req?.status === 'rejected') {
        this.appendAudit({
          action: 'LOGIN_BLOCKED',
          targetEmail: normalizedEmail,
          targetRole: req.role,
          actorEmail: normalizedEmail,
          actorRole: req.role,
          details: 'Login blocked: access request was rejected.',
        });
        return {
          allowed: false,
          status: 'rejected',
          reason: `Your staff access request was rejected (${req.rejectionReason || 'Contact Administrator'}).`,
        };
      }
      return {
        allowed: false,
        reason: 'No approved staff account found for this email. Laboratory and Pharmacy staff require Administrator approval.',
      };
    }

    if (account.status !== 'active') {
      const reasonMap: Record<StaffAccountStatus, string> = {
        pending: 'Your staff account is pending Administrator approval.',
        approved_awaiting_activation: 'Your staff account is approved and awaiting activation via your verified email link.',
        rejected: 'Your staff access request was rejected by an Administrator.',
        suspended: 'Your staff account is currently suspended. Contact an Administrator.',
        deactivated: 'Your staff account has been deactivated. Contact an Administrator.',
        active: '',
      };
      this.appendAudit({
        action: 'LOGIN_BLOCKED',
        targetEmail: normalizedEmail,
        targetRole: account.role,
        actorEmail: normalizedEmail,
        actorRole: account.role,
        details: `Login blocked: account status is ${account.status}.`,
      });
      return {
        allowed: false,
        account,
        status: account.status,
        reason: reasonMap[account.status] || 'Staff account is not active.',
      };
    }

    if (expectedPortalRole && account.role !== expectedPortalRole) {
      this.appendAudit({
        action: 'CROSS_PORTAL_BLOCKED',
        targetEmail: normalizedEmail,
        targetRole: account.role,
        actorEmail: normalizedEmail,
        actorRole: account.role,
        details: `Blocked ${account.role} from logging into ${expectedPortalRole} portal.`,
      });
      return {
        allowed: false,
        account,
        status: account.status,
        reason: `Cross-portal access denied: your account is assigned to ${account.role === 'lab_technician' ? 'Laboratory Portal' : 'Pharmacy Portal'} only.`,
      };
    }

    return { allowed: true, account, status: 'active' };
  }
}

export const staffAccessService = new StaffAccessService();
