import React, { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck, Coins, Users, UserCheck, Building2, Plus, Edit2, Trash2,
  Search, CheckCircle2, XCircle, AlertTriangle, ArrowUpRight, ArrowDownRight,
  Clock, Lock, RefreshCw, History, X, TestTube2, Pill, KeyRound
} from 'lucide-react';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { collection, doc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { HOSPITAL_ROLES, HospitalPermission, hasHospitalPermission } from '../../services/auth/rbac';
import {
  masterAdminService,
  MasterAdminActor,
  CreditSummary,
  CreditTransaction,
  MasterPatientRecord,
  MasterDoctorRecord,
  MasterHospitalRecord
} from '../../services/admin/masterAdminService';
import { auditLogger, SecurityAuditEntry } from '../../services/auth/auditLogger';
import { sessionManager } from '../../services/auth/sessionManager';
import {
  staffAccessService,
  StaffAccessRequest,
  StaffAccountRecord,
  StaffAuditLogEntry,
  StaffRole,
} from '../../services/auth/staffAccessService';
import { useAuth } from '../../contexts/AuthContext';

type CommandTab = 'overview' | 'credits' | 'patients' | 'doctors' | 'hospitals' | 'partners' | 'passwords' | 'audit';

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

const DEFAULT_PARTNER_STAFF: PartnerStaffRecord[] = [
  {
    id: 'demo-lab_technician-uid',
    fullName: 'Diagnostic Lab Partner',
    email: 'lab@olmera.health',
    role: 'lab_technician',
    hospitalId: 'hosp-1',
    hospitalName: 'Olmera Institute of Medical Sciences',
    facilityName: 'Olmera Central Diagnostics',
    licenseNumber: 'NABL-LAB-2026-881',
    status: 'active',
    permissions: HOSPITAL_ROLES.lab_technician.permissions,
    requestedAt: new Date(Date.now() - 86400000).toISOString(),
  },
  {
    id: 'demo-pharmacist-uid',
    fullName: 'Olmera Pharmacy Partner',
    email: 'pharmacy@olmera.health',
    role: 'pharmacist',
    hospitalId: 'hosp-1',
    hospitalName: 'Olmera Institute of Medical Sciences',
    facilityName: 'Olmera Wellness Pharmacy',
    licenseNumber: 'DL-PHARM-2026-402',
    status: 'active',
    permissions: HOSPITAL_ROLES.pharmacist.permissions,
    requestedAt: new Date(Date.now() - 86400000).toISOString(),
  },
];

const LAB_PERMISSION_OPTIONS: { id: HospitalPermission; label: string }[] = [
  { id: 'lab:read', label: 'Read Lab Requisitions' },
  { id: 'lab:create_upload', label: 'Process & Upload Lab Reports' },
  { id: 'reports:clinical', label: 'View Clinical Reports' },
];

const PHARMACY_PERMISSION_OPTIONS: { id: HospitalPermission; label: string }[] = [
  { id: 'pharmacy:read', label: 'Read Prescriptions & Orders' },
  { id: 'pharmacy:fulfill', label: 'Update Fulfillment & OTP' },
  { id: 'pharmacy:upload', label: 'Upload Pharmacy Documents' },
];

export function PartnerRbacManager({ actorRole, actorEmail }: { actorRole: string; actorEmail: string }) {
  const [staffList, setStaffList] = useState<StaffAccountRecord[]>([]);
  const [requests, setRequests] = useState<StaffAccessRequest[]>([]);
  const [auditLogs, setAuditLogs] = useState<StaffAuditLogEntry[]>([]);
  const [sectionTab, setSectionTab] = useState<'requests' | 'accounts' | 'audit'>('requests');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved_awaiting_activation' | 'active' | 'suspended' | 'deactivated'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'lab_technician' | 'pharmacist'>('all');
  const [banner, setBanner] = useState<string | null>(null);
  const [lastActivationLink, setLastActivationLink] = useState<string | null>(null);
  const [rejectionNotes, setRejectionNotes] = useState<Record<string, string>>({});
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newStaff, setNewStaff] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'lab_technician' as StaffRole,
    facilityName: '',
    licenseNumber: '',
    activateImmediately: false,
    initialPassword: '',
  });
  const canManage = hasHospitalPermission(actorRole, 'admin:manage_permissions') || actorRole === 'super_admin' || actorRole === 'admin';

  const loadPartnerStaff = async () => {
    setStaffList(staffAccessService.getAccounts());
    setRequests(staffAccessService.getRequests());
    setAuditLogs(staffAccessService.getAuditLogs());
  };

  useEffect(() => {
    loadPartnerStaff();
  }, []);

  const handleApproveRequest = (req: StaffAccessRequest) => {
    if (!canManage) return;
    const res = staffAccessService.approveAccessRequest(req.id, actorEmail, actorRole);
    if (!res.success) {
      setBanner(res.error || 'Could not approve request.');
      return;
    }
    setLastActivationLink(res.activationLink || null);
    setBanner(`Approved ${req.fullName}. Single-use 24h activation link generated for ${req.email}.`);
    loadPartnerStaff();
  };

  const handleRejectRequest = (req: StaffAccessRequest) => {
    if (!canManage) return;
    const res = staffAccessService.rejectAccessRequest(req.id, actorEmail, actorRole, rejectionNotes[req.id]);
    if (!res.success) {
      setBanner(res.error || 'Could not reject request.');
      return;
    }
    setBanner(`Rejected staff access request for ${req.fullName}.`);
    loadPartnerStaff();
  };

  const handleCreateStaffAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    const res = await staffAccessService.createStaffAccountByAdmin(newStaff, actorEmail, actorRole);
    if (!res.success) {
      setBanner(res.error || 'Unable to create staff account.');
      return;
    }
    setShowCreateModal(false);
    setLastActivationLink(res.activationLink || null);
    setBanner(`Created ${newStaff.role} account for ${newStaff.fullName}.`);
    setNewStaff({
      fullName: '',
      email: '',
      phone: '',
      role: 'lab_technician',
      facilityName: '',
      licenseNumber: '',
      activateImmediately: false,
      initialPassword: '',
    });
    loadPartnerStaff();
  };

  const handleStatusChange = (record: StaffAccountRecord, nextStatus: 'active' | 'suspended' | 'deactivated') => {
    if (!canManage) return;
    const res = staffAccessService.updateAccountStatus(record.id, nextStatus, actorEmail, actorRole);
    if (res.success) {
      setBanner(`Account for ${record.fullName} updated to ${nextStatus}.`);
      loadPartnerStaff();
    }
  };

  const handleTogglePermission = (record: StaffAccountRecord, perm: HospitalPermission) => {
    if (!canManage) return;
    const hasPerm = record.permissions.includes(perm);
    const nextPerms = hasPerm
      ? record.permissions.filter((p) => p !== perm)
      : [...record.permissions, perm];
    const res = staffAccessService.updateAccountPermissions(record.id, nextPerms, actorEmail, actorRole);
    if (res.success) {
      setBanner(`Updated RBAC permission (${perm}) for ${record.fullName}.`);
      loadPartnerStaff();
    }
  };

  const filtered = staffList.filter((s) => {
    const matchStatus = statusFilter === 'all' || s.status === statusFilter;
    const matchRole = roleFilter === 'all' || s.role === roleFilter;
    return matchStatus && matchRole;
  });

  const pendingReqCount = requests.filter((r) => r.status === 'pending').length;

  return (
    <div className="space-y-5 animate-fadeIn">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-semibold text-[var(--color-ink)]">
            Staff Account Management & Access Requests
          </h3>
          <p className="text-xs text-[var(--color-muted)]">
            Admin-only governance for Laboratory & Pharmacy staff: review requests, issue activation links, manage lifecycle, RBAC & audit trails.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && (
            <button
              type="button"
              onClick={() => setShowCreateModal((v) => !v)}
              className="px-3.5 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
            >
              <Plus size={14} /> Create Staff Account
            </button>
          )}
          <button
            type="button"
            onClick={loadPartnerStaff}
            className="px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold text-[var(--color-ink)] inline-flex items-center gap-1.5 min-h-[40px]"
          >
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {banner && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-xs font-semibold space-y-1.5">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={15} /> {banner}
          </div>
          {lastActivationLink && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <code className="text-[11px] px-2 py-1 rounded bg-[var(--color-surface)] border border-[var(--color-line)] break-all">
                {lastActivationLink}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(lastActivationLink)}
                className="px-2.5 py-1 rounded bg-[var(--color-primary)] text-white text-[11px]"
              >
                Copy Activation Link
              </button>
            </div>
          )}
        </div>
      )}

      {showCreateModal && canManage && (
        <form onSubmit={handleCreateStaffAccount} className="p-5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-primary)]/40 space-y-3">
          <h4 className="text-sm font-semibold text-[var(--color-ink)]">Admin Provision Staff Account</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              placeholder="Full Name *"
              value={newStaff.fullName}
              onChange={(e) => setNewStaff({ ...newStaff, fullName: e.target.value })}
              className="input-field text-xs"
            />
            <input
              type="email"
              required
              placeholder="Verified Email *"
              value={newStaff.email}
              onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
              className="input-field text-xs"
            />
            <select
              value={newStaff.role}
              onChange={(e) => setNewStaff({ ...newStaff, role: e.target.value as StaffRole })}
              className="input-field text-xs"
            >
              <option value="lab_technician">Laboratory Staff / Technician</option>
              <option value="pharmacist">Pharmacy Staff / Pharmacist</option>
            </select>
            <input
              type="text"
              required
              placeholder="Facility / Lab / Pharmacy Name *"
              value={newStaff.facilityName}
              onChange={(e) => setNewStaff({ ...newStaff, facilityName: e.target.value })}
              className="input-field text-xs"
            />
            <input
              type="text"
              required
              placeholder="License / Registration No. *"
              value={newStaff.licenseNumber}
              onChange={(e) => setNewStaff({ ...newStaff, licenseNumber: e.target.value })}
              className="input-field text-xs"
            />
            <input
              type="tel"
              placeholder="Phone"
              value={newStaff.phone}
              onChange={(e) => setNewStaff({ ...newStaff, phone: e.target.value })}
              className="input-field text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--color-ink)]">
              <input
                type="checkbox"
                checked={newStaff.activateImmediately}
                onChange={(e) => setNewStaff({ ...newStaff, activateImmediately: e.target.checked })}
              />
              Activate immediately (otherwise sends 24h activation link)
            </label>
            {newStaff.activateImmediately && (
              <input
                type="password"
                required
                minLength={8}
                placeholder="Initial Password (min 8 chars)"
                value={newStaff.initialPassword}
                onChange={(e) => setNewStaff({ ...newStaff, initialPassword: e.target.value })}
                className="input-field text-xs w-60"
              />
            )}
            <div className="flex gap-2">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-3 py-1.5 rounded-lg border border-[var(--color-line)] text-xs">
                Cancel
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-[var(--color-primary)] text-white text-xs font-semibold">
                Create Account
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Sub-navigation: Access Requests / Accounts & RBAC / Audit Log */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSectionTab('requests')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold min-h-[38px] ${
            sectionTab === 'requests' ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)]'
          }`}
        >
          Staff Access Requests ({pendingReqCount} Pending)
        </button>
        <button
          type="button"
          onClick={() => setSectionTab('accounts')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold min-h-[38px] ${
            sectionTab === 'accounts' ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)]'
          }`}
        >
          Staff Accounts & RBAC ({staffList.length})
        </button>
        <button
          type="button"
          onClick={() => setSectionTab('audit')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold min-h-[38px] ${
            sectionTab === 'audit' ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)]'
          }`}
        >
          Immutable Staff Audit Log ({auditLogs.length})
        </button>
      </div>

      {sectionTab === 'requests' && (
        <div className="space-y-3">
          {requests.length === 0 ? (
            <div className="p-8 text-center rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs text-[var(--color-muted)]">
              No staff access requests submitted yet. Prospective Lab & Pharmacy staff can submit requests from the Sign In portal.
            </div>
          ) : (
            requests.map((req) => (
              <div key={req.id} className="p-5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] space-y-3">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="font-semibold text-sm text-[var(--color-ink)]">{req.fullName}</h4>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
                        {req.role === 'lab_technician' ? 'Lab Staff' : 'Pharmacy Staff'}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        req.status === 'approved' ? 'bg-emerald-500/15 text-emerald-700' : req.status === 'rejected' ? 'bg-rose-500/15 text-rose-700' : 'bg-amber-500/15 text-amber-700'
                      }`}>
                        {req.status}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--color-muted)] mt-1">
                      {req.email} • {req.phone} • {req.facilityName} • License: {req.licenseNumber} • {req.departmentOrQualification}
                    </p>
                    {req.identityVerificationNotes && (
                      <p className="text-[11px] text-[var(--color-muted)] mt-0.5">ID Ref: {req.identityVerificationNotes}</p>
                    )}
                    {req.rejectionReason && (
                      <p className="text-[11px] text-rose-600 mt-1">Rejection Note: {req.rejectionReason}</p>
                    )}
                  </div>
                  {canManage && req.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="Optional rejection note..."
                        value={rejectionNotes[req.id] || ''}
                        onChange={(e) => setRejectionNotes({ ...rejectionNotes, [req.id]: e.target.value })}
                        className="input-field text-xs w-44 py-1.5"
                      />
                      <button
                        type="button"
                        onClick={() => handleApproveRequest(req)}
                        className="px-3.5 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold min-h-[38px]"
                      >
                        Approve & Issue Link
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRejectRequest(req)}
                        className="px-3.5 py-2 rounded-xl border border-rose-300 text-rose-700 text-xs font-semibold min-h-[38px]"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {sectionTab === 'audit' && (
        <div className="rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[var(--color-surface-subtle)] border-b border-[var(--color-line)]">
              <tr>
                <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Timestamp</th>
                <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Action</th>
                <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Target Staff</th>
                <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Admin Actor</th>
                <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-line)]">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2 px-3 font-mono text-[11px] text-[var(--color-muted)]">{new Date(log.timestamp).toLocaleString()}</td>
                  <td className="py-2 px-3 font-semibold text-[var(--color-ink)]">{log.action}</td>
                  <td className="py-2 px-3">{log.targetEmail} ({log.targetRole})</td>
                  <td className="py-2 px-3">{log.actorEmail} ({log.actorRole})</td>
                  <td className="py-2 px-3 text-[var(--color-muted)]">{log.details}</td>
                </tr>
              ))}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[var(--color-muted)]">No staff audit events recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {sectionTab === 'accounts' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)]">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'pending', 'approved_awaiting_activation', 'active', 'suspended', 'deactivated'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize min-h-[34px] ${
                    statusFilter === st
                      ? 'bg-[var(--color-primary)] text-white'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)]'
                  }`}
                >
                  {st.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              {(['all', 'lab_technician', 'pharmacist'] as const).map((rl) => (
                <button
                  key={rl}
                  type="button"
                  onClick={() => setRoleFilter(rl)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold min-h-[34px] ${
                    roleFilter === rl
                      ? 'bg-[var(--color-primary)] text-white'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)]'
                  }`}
                >
                  {rl === 'all' ? 'All Roles' : rl === 'lab_technician' ? 'Lab Technicians' : 'Pharmacists'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            {filtered.map((staff) => {
              const permOptions =
                staff.role === 'lab_technician' ? LAB_PERMISSION_OPTIONS : PHARMACY_PERMISSION_OPTIONS;
              return (
                <div
                  key={staff.id}
                  className="p-5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] space-y-4"
                >
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {staff.role === 'lab_technician' ? (
                          <TestTube2 size={16} className="text-[var(--color-primary)]" />
                        ) : (
                          <Pill size={16} className="text-[var(--color-primary)]" />
                        )}
                        <h4 className="font-semibold text-sm text-[var(--color-ink)]">{staff.fullName}</h4>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[var(--color-ink)]">
                          {staff.role === 'lab_technician' ? 'Lab Technician' : 'Pharmacist'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            staff.status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : staff.status === 'approved_awaiting_activation' || staff.status === 'pending'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {staff.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-muted)]">
                        {staff.email} • {staff.facilityName} • License: {staff.licenseNumber}
                      </p>
                    </div>

                    {canManage && (
                      <div className="flex flex-wrap items-center gap-2">
                        {staff.status !== 'active' && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(staff, 'active')}
                            className="px-3.5 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold min-h-[38px]"
                          >
                            {staff.status === 'suspended' || staff.status === 'deactivated' ? 'Reactivate' : 'Activate'}
                          </button>
                        )}
                        {staff.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(staff, 'suspended')}
                            className="px-3.5 py-2 rounded-xl border border-amber-300 text-amber-700 dark:text-amber-300 text-xs font-semibold min-h-[38px]"
                          >
                            Suspend
                          </button>
                        )}
                        {staff.status !== 'deactivated' && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(staff, 'deactivated')}
                            className="px-3.5 py-2 rounded-xl border border-rose-300 text-rose-700 dark:text-rose-300 text-xs font-semibold min-h-[38px]"
                          >
                            Deactivate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            const nextPass = window.prompt(`Enter new password (min 8 chars) for ${staff.fullName}:`);
                            if (!nextPass) return;
                            const res = await staffAccessService.resetStaffPasswordByAdmin(staff.id, nextPass, actorEmail, actorRole);
                            setBanner(res.success ? `Password reset for ${staff.email}.` : (res.error || 'Password reset failed.'));
                          }}
                          className="px-3.5 py-2 rounded-xl border border-[var(--color-line)] text-[var(--color-ink)] text-xs font-semibold min-h-[38px]"
                        >
                          Reset Password
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-[var(--color-line)]">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] mb-2 flex items-center gap-1">
                      <KeyRound size={12} /> Assigned RBAC Permissions
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {permOptions.map((opt) => {
                        const enabled = staff.permissions.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={!canManage}
                            onClick={() => handleTogglePermission(staff, opt.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors min-h-[34px] ${
                              enabled
                                ? 'bg-[var(--color-primary)]/10 border-[var(--color-primary)] text-[var(--color-primary)] font-semibold'
                                : 'bg-[var(--color-surface-subtle)] border-[var(--color-line)] text-[var(--color-muted)]'
                            }`}
                          >
                            {enabled ? '✓ ' : '+ '}
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="p-8 text-center rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs text-[var(--color-muted)]">
                No staff accounts match the selected filters.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function MasterAdminCommandCenter() {
  const { user, hospitalAdminProfile } = useAuth();
  const [activeTab, setActiveTab] = useState<CommandTab>('overview');

  const actor: MasterAdminActor = useMemo(() => {
    const activeSess = sessionManager.getActiveSession()?.user || hospitalAdminProfile;
    return {
      staffId: activeSess?.staffId || user?.uid || 'OLM-MASTER-01',
      email: activeSess?.email || user?.email || '',
      fullName: activeSess?.fullName || user?.displayName || 'Master Admin',
      role: activeSess?.role || 'super_admin',
    };
  }, [user, hospitalAdminProfile]);

  const isAuthorized = masterAdminService.isMasterAdmin(actor);

  // Data States
  const [creditSummary, setCreditSummary] = useState<CreditSummary>(() => masterAdminService.getCreditSummary());
  const [creditHistory, setCreditHistory] = useState<CreditTransaction[]>(() => masterAdminService.getCreditHistory());
  const [patients, setPatients] = useState<MasterPatientRecord[]>(() => masterAdminService.getPatients());
  const [doctors, setDoctors] = useState<MasterDoctorRecord[]>(() => masterAdminService.getDoctors());
  const [hospitals, setHospitals] = useState<MasterHospitalRecord[]>(() => masterAdminService.getHospitals());
  const [auditEntries, setAuditEntries] = useState<SecurityAuditEntry[]>([]);

  // Feedback Banner
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Search & Filter States
  const [creditSearch, setCreditSearch] = useState('');
  const [creditTypeFilter, setCreditTypeFilter] = useState<'all' | 'allocation' | 'usage'>('all');

  const [patientSearch, setPatientSearch] = useState('');
  const [patientStatusFilter, setPatientStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [doctorSearch, setDoctorSearch] = useState('');
  const [doctorRoleFilter, setDoctorRoleFilter] = useState<'all' | 'senior_consultant' | 'junior_resident'>('all');
  const [doctorStatusFilter, setDoctorStatusFilter] = useState<'all' | MasterDoctorRecord['status'] | 'archived'>('all');
  const [doctorDeptFilter, setDoctorDeptFilter] = useState<string>('all');
  const [doctorSortBy, setDoctorSortBy] = useState<'newest' | 'oldest' | 'name_asc' | 'experience_desc'>('newest');
  const [rejectModal, setRejectModal] = useState<{ open: boolean; doctor: MasterDoctorRecord | null; reason: string }>({ open: false, doctor: null, reason: '' });
  const [historyModalDoctor, setHistoryModalDoctor] = useState<MasterDoctorRecord | null>(null);
  const [deleteVerifyText, setDeleteVerifyText] = useState('');

  const [hospitalSearch, setHospitalSearch] = useState('');
  const [hospitalStatusFilter, setHospitalStatusFilter] = useState<'all' | 'operational' | 'maintenance'>('all');

  // Password Management State
  const [passwordSearchQuery, setPasswordSearchQuery] = useState('');
  const [generatedTempPasswordInfo, setGeneratedTempPasswordInfo] = useState<{
    accountId: string;
    email: string;
    tempPassword: string;
  } | null>(null);

  // Credits Form States
  const [creditMode, setCreditMode] = useState<'allocation' | 'usage'>('allocation');
  const [creditAmount, setCreditAmount] = useState('5000');
  const [creditRecipient, setCreditRecipient] = useState('');
  const [creditPurpose, setCreditPurpose] = useState('');

  // CRUD Modal States
  const [patientModal, setPatientModal] = useState<{ open: boolean; editing: MasterPatientRecord | null }>({ open: false, editing: null });
  const [patientForm, setPatientForm] = useState({
    fullName: '', email: '', phone: '', age: 30, gender: 'Male' as MasterPatientRecord['gender'], bloodGroup: 'O+', city: 'Primary Campus', status: 'active' as MasterPatientRecord['status']
  });

  const [doctorModal, setDoctorModal] = useState<{ open: boolean; editing: MasterDoctorRecord | null }>({ open: false, editing: null });
  const [doctorForm, setDoctorForm] = useState({
    fullName: '', email: '', phone: '', department: 'Cardiology', specialization: 'Cardiology', qualification: 'MBBS, MD', experienceYears: 5, hospitalName: 'Olmera Institute of Medical Sciences', licenseNumber: '', hierarchyRole: 'senior_consultant' as MasterDoctorRecord['hierarchyRole'], assignedSeniorDoctorId: '', status: 'active' as MasterDoctorRecord['status']
  });

  const [hospitalModal, setHospitalModal] = useState<{ open: boolean; editing: MasterHospitalRecord | null }>({ open: false, editing: null });
  const [hospitalForm, setHospitalForm] = useState({
    name: '', city: 'Primary Campus', code: '', totalBeds: 120, icuBeds: 20, contactEmail: '', status: 'operational' as MasterHospitalRecord['status']
  });

  // Delete Confirmation Prompt
  const [deleteModalError, setDeleteModalError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    entityType: 'patient' | 'doctor' | 'hospital';
    id: string;
    label: string;
  } | null>(null);

  const refreshAll = async () => {
    setCreditSummary(masterAdminService.getCreditSummary());
    setCreditHistory(masterAdminService.getCreditHistory());
    setPatients(masterAdminService.getPatients());
    setDoctors(masterAdminService.getDoctors());
    setHospitals(masterAdminService.getHospitals());
    const logs = await auditLogger.getRecentLogs(40);
    setAuditEntries(logs);
  };

  useEffect(() => {
    refreshAll();
    const unsubscribe = masterAdminService.subscribe(() => {
      setCreditSummary(masterAdminService.getCreditSummary());
      setCreditHistory(masterAdminService.getCreditHistory());
      setPatients(masterAdminService.getPatients());
      setDoctors(masterAdminService.getDoctors());
      setHospitals(masterAdminService.getHospitals());
    });
    return unsubscribe;
  }, []);

  const notify = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 5000);
  };

  // Strict RBAC Screen Guard
  if (!isAuthorized) {
    return (
      <div className="card p-10 bg-[var(--color-surface)] border border-rose-300 dark:border-rose-900/60 rounded-3xl text-center space-y-4 max-w-xl mx-auto my-12">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 flex items-center justify-center mx-auto">
          <Lock size={28} />
        </div>
        <h2 className="text-2xl font-display font-semibold text-[var(--color-ink)]">
          Master Admin Access Restricted
        </h2>
        <p className="text-xs sm:text-sm text-[var(--color-muted)]">
          This command center is restricted exclusively to authenticated Master Admin accounts. Unauthorized access attempts are logged.
        </p>
      </div>
    );
  }

  // Filtered Lists
  const filteredCredits = creditHistory.filter(tx => {
    const matchesType = creditTypeFilter === 'all' || tx.type === creditTypeFilter;
    const q = creditSearch.trim().toLowerCase();
    const matchesQuery = !q || tx.recipientOrTarget.toLowerCase().includes(q) || tx.purpose.toLowerCase().includes(q) || tx.performedBy.toLowerCase().includes(q);
    return matchesType && matchesQuery;
  });

  const filteredPatients = patients.filter(p => {
    const matchesStatus = patientStatusFilter === 'all' || p.status === patientStatusFilter;
    const q = patientSearch.trim().toLowerCase();
    const matchesQuery = !q || p.fullName.toLowerCase().includes(q) || p.email.toLowerCase().includes(q) || p.city.toLowerCase().includes(q) || p.id.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  const archivedDoctors = masterAdminService.getArchivedDoctors();
  const pendingDoctors = doctors.filter(d => d.status === 'pending_approval');
  const doctorDepartments = Array.from(new Set(doctors.map(d => d.department || d.specialization).filter(Boolean)));
  const doctorNotifications = masterAdminService.getDoctorNotifications();
  const recentlyApprovedCount = doctors.filter(d => d.status === 'active' && d.reviewedAt).length;

  const baseDoctorSource = doctorStatusFilter === 'archived' ? archivedDoctors : doctors;
  const filteredDoctors = baseDoctorSource
    .filter(d => {
      const matchesRole = doctorRoleFilter === 'all' || d.hierarchyRole === doctorRoleFilter;
      const matchesStatus = doctorStatusFilter === 'all' || doctorStatusFilter === 'archived' || d.status === doctorStatusFilter;
      const matchesDept = doctorDeptFilter === 'all' || (d.department || d.specialization) === doctorDeptFilter;
      const q = doctorSearch.trim().toLowerCase();
      const matchesQuery = !q || d.fullName.toLowerCase().includes(q) || d.specialization.toLowerCase().includes(q) || (d.department || '').toLowerCase().includes(q) || d.hospitalName.toLowerCase().includes(q) || d.email.toLowerCase().includes(q);
      return matchesRole && matchesStatus && matchesDept && matchesQuery;
    })
    .sort((a, b) => {
      if (doctorSortBy === 'name_asc') return a.fullName.localeCompare(b.fullName);
      if (doctorSortBy === 'experience_desc') return b.experienceYears - a.experienceYears;
      const tA = new Date(a.requestedAt || a.createdAt).getTime();
      const tB = new Date(b.requestedAt || b.createdAt).getTime();
      return doctorSortBy === 'oldest' ? tA - tB : tB - tA;
    });

  const filteredHospitals = hospitals.filter(h => {
    const matchesStatus = hospitalStatusFilter === 'all' || h.status === hospitalStatusFilter;
    const q = hospitalSearch.trim().toLowerCase();
    const matchesQuery = !q || h.name.toLowerCase().includes(q) || h.city.toLowerCase().includes(q) || h.code.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  // Handlers
  const handleCreditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res =
      creditMode === 'allocation'
        ? await masterAdminService.allocateCredits(actor, {
            amount: Number(creditAmount),
            recipientOrTarget: creditRecipient,
            purpose: creditPurpose,
          })
        : await masterAdminService.recordCreditUsage(actor, {
            amount: Number(creditAmount),
            recipientOrTarget: creditRecipient,
            purpose: creditPurpose,
          });

    if (!res.success) {
      notify('error', res.error || 'Credit operation failed.');
      return;
    }

    setCreditRecipient('');
    setCreditPurpose('');
    await refreshAll();
    notify(
      'success',
      creditMode === 'allocation'
        ? `Allocated ${Number(creditAmount).toLocaleString()} credits successfully.`
        : `Recorded ${Number(creditAmount).toLocaleString()} credits usage.`
    );
  };

  const handleSavePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = patientModal.editing
      ? await masterAdminService.updatePatient(actor, patientModal.editing.id, patientForm)
      : await masterAdminService.addPatient(actor, patientForm);

    if (!res.success) {
      notify('error', res.error || 'Failed to save patient record.');
      return;
    }
    setPatientModal({ open: false, editing: null });
    await refreshAll();
    notify('success', patientModal.editing ? 'Patient record updated.' : 'New patient registered.');
  };

  const handleSaveDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = doctorModal.editing
      ? await masterAdminService.updateDoctor(actor, doctorModal.editing.id, doctorForm)
      : await masterAdminService.addDoctor(actor, doctorForm);

    if (!res.success) {
      notify('error', res.error || 'Failed to save doctor record.');
      return;
    }
    setDoctorModal({ open: false, editing: null });
    await refreshAll();
    notify('success', doctorModal.editing ? 'Doctor profile updated.' : 'New doctor registered.');
  };

  const handleApproveDoctor = async (doc: MasterDoctorRecord) => {
    const res = await masterAdminService.approveDoctor(actor, doc.id);
    if (!res.success) {
      notify('error', res.error || 'Failed to approve doctor.');
      return;
    }
    if (doctorStatusFilter === 'pending_approval') {
      setDoctorStatusFilter('all');
    }
    await refreshAll();
    if (res.hospitalAdded && res.hospitalRecord) {
      notify(
        'success',
        `Approved ${doc.fullName} and added "${res.hospitalRecord.name}" to the official hospital list.`
      );
    } else {
      notify('success', `Approved ${doc.fullName}. They now appear in the Centralized Doctor Directory and can log in to the Doctor Portal.`);
    }
  };

  const handleRejectDoctor = async (doc: MasterDoctorRecord, reason?: string) => {
    const res = await masterAdminService.rejectDoctor(actor, doc.id, reason);
    if (!res.success) {
      notify('error', res.error || 'Failed to reject doctor.');
      return;
    }
    setRejectModal({ open: false, doctor: null, reason: '' });
    await refreshAll();
    notify('success', `Rejected registration request for ${doc.fullName} and dispatched notification email.`);
  };

  const handleRestoreDoctor = async (doc: MasterDoctorRecord) => {
    const res = await masterAdminService.restoreDoctor(actor, doc.id);
    if (!res.success) {
      notify('error', res.error || 'Failed to restore archived doctor.');
      return;
    }
    await refreshAll();
    notify('success', `Restored ${doc.fullName} to Active status.`);
  };

  const handleToggleDoctorStatus = async (doc: MasterDoctorRecord) => {
    const nextStatus: MasterDoctorRecord['status'] = doc.status === 'active' ? 'deactivated' : 'active';
    const res = await masterAdminService.updateDoctor(actor, doc.id, { status: nextStatus });
    if (!res.success) {
      notify('error', res.error || 'Failed to update doctor status.');
      return;
    }
    await refreshAll();
    notify('success', `${doc.fullName} is now ${nextStatus === 'active' ? 'Active' : 'Deactivated'}.`);
  };

  const handleSaveHospital = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = hospitalModal.editing
      ? await masterAdminService.updateHospital(actor, hospitalModal.editing.id, hospitalForm)
      : await masterAdminService.addHospital(actor, hospitalForm);

    if (!res.success) {
      notify('error', res.error || 'Failed to save hospital record.');
      return;
    }
    setHospitalModal({ open: false, editing: null });
    await refreshAll();
    notify('success', hospitalModal.editing ? 'Hospital facility updated.' : 'New hospital registered.');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setDeleteModalError(null);
    if (deleteTarget.entityType === 'doctor' && deleteVerifyText.trim().toUpperCase() !== 'ARCHIVE') {
      setDeleteModalError('Please type ARCHIVE in the box above to verify soft-deletion.');
      return;
    }

    setIsDeleting(true);
    try {
      let res: { success: boolean; error?: string } = { success: false };

      if (deleteTarget.entityType === 'patient') {
        res = await masterAdminService.deletePatient(actor, deleteTarget.id);
      } else if (deleteTarget.entityType === 'doctor') {
        res = await masterAdminService.deleteDoctor(actor, deleteTarget.id);
      } else {
        res = await masterAdminService.deleteHospital(actor, deleteTarget.id);
      }

      if (!res.success) {
        setDeleteModalError(res.error || 'Delete operation failed.');
        notify('error', res.error || 'Delete operation failed.');
        return;
      }

      const label = deleteTarget.label;
      const entityType = deleteTarget.entityType;
      setDeleteTarget(null);
      setDeleteVerifyText('');
      setDeleteModalError(null);
      await refreshAll();
      notify(
        'success',
        entityType === 'doctor'
          ? `Soft-deleted "${label}". Moved to Archived view and blocked from active directory.`
          : `Deleted "${label}" and recorded audit entry.`
      );
    } catch (err: any) {
      const msg = err?.message || 'Unexpected error during deletion.';
      setDeleteModalError(msg);
      notify('error', msg);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn font-ui text-[var(--color-ink)] pb-12">
      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-4 rounded-2xl border text-xs sm:text-sm font-medium flex items-center justify-between animate-fadeIn ${
            banner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {banner.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
            <span>{banner.text}</span>
          </div>
          <button onClick={() => setBanner(null)} className="px-2 font-bold">✕</button>
        </div>
      )}

      {/* Header */}
      <div className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--color-mist)]/60 border border-[var(--color-line)] text-xs font-semibold text-[var(--color-primary)]">
              <ShieldCheck size={14} /> Master Admin Command Center • RBAC Verified
            </div>
            <h1 className="text-2xl sm:text-3xl font-display font-semibold text-[var(--color-ink)]">
              Centralized Network Governance & Credits
            </h1>
            <p className="text-xs sm:text-sm text-[var(--color-muted)]">
              Authenticated as <strong>{actor.fullName}</strong> ({actor.email}) • Full CRUD, Credits Management & Tamper-Evident Audit
            </p>
          </div>

          <button
            type="button"
            onClick={refreshAll}
            className="btn-outline px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 self-start lg:self-auto min-h-[44px]"
          >
            <RefreshCw size={14} /> Refresh Live Data
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 pt-3 border-t border-[var(--color-line)]">
          {[
            { id: 'overview', label: 'Monitoring Overview', icon: ShieldCheck },
            { id: 'credits', label: `Credits (${creditSummary.availableCredits.toLocaleString()})`, icon: Coins },
            { id: 'patients', label: `Patients (${patients.length})`, icon: Users },
            { id: 'doctors', label: `Doctors (${doctors.length}${pendingDoctors.length > 0 ? ` • ${pendingDoctors.length} pending` : ''})`, icon: UserCheck },
            { id: 'hospitals', label: `Hospitals (${hospitals.length})`, icon: Building2 },
            { id: 'partners', label: 'Lab & Pharmacy RBAC', icon: KeyRound },
            { id: 'passwords', label: 'Generate / Reset Password', icon: Lock },
            { id: 'audit', label: `Audit Log (${auditEntries.length})`, icon: History },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as CommandTab)}
              className={`px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all min-h-[44px] ${
                activeTab === tab.id
                  ? 'bg-[var(--color-primary)] text-white shadow-sm'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)] border border-[var(--color-line)]'
              }`}
            >
              <tab.icon size={15} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: MONITORING OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div onClick={() => setActiveTab('credits')} className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl cursor-pointer hover:border-[var(--color-primary)] transition-all">
              <div className="flex items-center justify-between text-[var(--color-primary)] mb-2">
                <Coins size={20} />
                <span className="text-[10px] font-bold uppercase tracking-wider">Available Balance</span>
              </div>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)]">{creditSummary.availableCredits.toLocaleString()}</p>
              <p className="text-xs text-[var(--color-muted)] mt-1">Network AI & Telemetry Credits</p>
            </div>

            <div onClick={() => setActiveTab('patients')} className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl cursor-pointer hover:border-[var(--color-primary)] transition-all">
              <div className="flex items-center justify-between text-[var(--color-primary)] mb-2">
                <Users size={20} />
                <span className="text-[10px] font-bold uppercase tracking-wider">Patients</span>
              </div>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)]">{patients.length}</p>
              <p className="text-xs text-[var(--color-muted)] mt-1">{patients.filter(p => p.status === 'active').length} active profiles</p>
            </div>

            <div onClick={() => setActiveTab('doctors')} className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl cursor-pointer hover:border-[var(--color-primary)] transition-all">
              <div className="flex items-center justify-between text-[var(--color-primary)] mb-2">
                <UserCheck size={20} />
                <span className="text-[10px] font-bold uppercase tracking-wider">Doctors</span>
              </div>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)]">{doctors.length}</p>
              <p className="text-xs text-[var(--color-muted)] mt-1">
                {doctors.filter(d => d.status === 'active').length} active{pendingDoctors.length > 0 ? ` • ${pendingDoctors.length} pending approval` : ' practitioners'}
              </p>
            </div>

            <div onClick={() => setActiveTab('hospitals')} className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl cursor-pointer hover:border-[var(--color-primary)] transition-all">
              <div className="flex items-center justify-between text-[var(--color-primary)] mb-2">
                <Building2 size={20} />
                <span className="text-[10px] font-bold uppercase tracking-wider">Hospitals</span>
              </div>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)]">{hospitals.length}</p>
              <p className="text-xs text-[var(--color-muted)] mt-1">
                {hospitals.reduce((acc, h) => acc + (Number(h.totalBeds) || 0), 0)} total network beds
              </p>
            </div>
          </div>

          {/* Real-time snapshot cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
                <h2 className="text-lg font-display font-semibold">Recent Credit Activity</h2>
                <button onClick={() => setActiveTab('credits')} className="text-xs font-semibold text-[var(--color-primary)] hover:underline">Manage Credits →</button>
              </div>
              <div className="space-y-2.5">
                {creditHistory.slice(0, 4).map(tx => (
                  <div key={tx.id} className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-semibold text-[var(--color-ink)]">{tx.recipientOrTarget}</p>
                      <p className="text-[11px] text-[var(--color-muted)]">{tx.purpose}</p>
                    </div>
                    <span className={`font-mono font-bold shrink-0 ${tx.type === 'allocation' ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {tx.type === 'allocation' ? '+' : '-'}{tx.amount.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
                <h2 className="text-lg font-display font-semibold">Latest Security Audit Events</h2>
                <button onClick={() => setActiveTab('audit')} className="text-xs font-semibold text-[var(--color-primary)] hover:underline">Full Audit Log →</button>
              </div>
              <div className="space-y-2.5">
                {auditEntries.slice(0, 4).map(log => (
                  <div key={log.id} className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--color-ink)] truncate">{log.details}</p>
                      <p className="text-[10px] font-mono text-[var(--color-muted)]">{log.eventType} • {log.email}</p>
                    </div>
                    <span className="text-[10px] font-mono text-[var(--color-muted)] shrink-0">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CREDITS MANAGEMENT */}
      {activeTab === 'credits' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">Available Credit Balance</p>
              <p className="text-3xl font-display font-semibold text-[var(--color-primary)] mt-1">{creditSummary.availableCredits.toLocaleString()}</p>
              <p className="text-[11px] text-[var(--color-muted)] mt-1">Updated {new Date(creditSummary.lastUpdatedAt).toLocaleString()}</p>
            </div>
            <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">Total Allocated</p>
              <p className="text-3xl font-display font-semibold text-emerald-700 dark:text-emerald-400 mt-1">+{creditSummary.totalAllocatedCredits.toLocaleString()}</p>
              <p className="text-[11px] text-[var(--color-muted)] mt-1">Cumulative master allocations</p>
            </div>
            <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">Total Consumed</p>
              <p className="text-3xl font-display font-semibold text-[var(--color-ink)] mt-1">{creditSummary.totalUsedCredits.toLocaleString()}</p>
              <p className="text-[11px] text-[var(--color-muted)] mt-1">Across OCR, AI triage & hospital hubs</p>
            </div>
          </div>

          {/* Credit Allocation / Usage Form */}
          <form onSubmit={handleCreditSubmit} className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3">
              <h2 className="text-lg font-display font-semibold">Allocate or Track Credits</h2>
              <div className="inline-flex p-1 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setCreditMode('allocation')}
                  className={`px-3 py-1.5 rounded-lg ${creditMode === 'allocation' ? 'bg-[var(--color-primary)] text-white' : 'text-[var(--color-muted)]'}`}
                >
                  Allocate Credits
                </button>
                <button
                  type="button"
                  onClick={() => setCreditMode('usage')}
                  className={`px-3 py-1.5 rounded-lg ${creditMode === 'usage' ? 'bg-[var(--color-primary)] text-white' : 'text-[var(--color-muted)]'}`}
                >
                  Record Usage
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">Credit Amount</label>
                <input
                  type="number"
                  min={1}
                  max={10000000}
                  value={creditAmount}
                  onChange={e => setCreditAmount(e.target.value)}
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] font-mono text-sm"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                  {creditMode === 'allocation' ? 'Recipient Hospital / Unit' : 'Consuming Module / Hub'}
                </label>
                <input
                  type="text"
                  value={creditRecipient}
                  onChange={e => setCreditRecipient(e.target.value)}
                  placeholder="e.g. Olmera Care Hospital"
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">Purpose / Reference</label>
                <input
                  type="text"
                  value={creditPurpose}
                  onChange={e => setCreditPurpose(e.target.value)}
                  placeholder="e.g. Monthly Diagnostic OCR Allocation"
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                  required
                />
              </div>
            </div>

            <button type="submit" className="btn-accent px-6 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[44px]">
              {creditMode === 'allocation' ? <ArrowUpRight size={15} /> : <ArrowDownRight size={15} />}
              <span>{creditMode === 'allocation' ? 'Allocate Credits to Balance' : 'Record Credit Consumption'}</span>
            </button>
          </form>

          {/* Credit Usage History */}
          <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-lg font-display font-semibold">Credit Usage & Allocation History</h2>
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                  <input
                    type="text"
                    value={creditSearch}
                    onChange={e => setCreditSearch(e.target.value)}
                    placeholder="Search history..."
                    className="pl-8 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                  />
                </div>
                <select
                  value={creditTypeFilter}
                  onChange={e => setCreditTypeFilter(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                >
                  <option value="all">All Types</option>
                  <option value="allocation">Allocations</option>
                  <option value="usage">Usage</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--color-line)] text-[var(--color-muted)] uppercase text-[10px]">
                  <tr>
                    <th className="py-3 px-3">Type</th>
                    <th className="py-3 px-3">Recipient / Target</th>
                    <th className="py-3 px-3">Purpose</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-3 text-right">Balance After</th>
                    <th className="py-3 px-3 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-line)]">
                  {filteredCredits.map(tx => (
                    <tr key={tx.id} className="hover:bg-[var(--color-surface-subtle)]/50">
                      <td className="py-3 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${tx.type === 'allocation' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'}`}>
                          {tx.type}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-semibold">{tx.recipientOrTarget}</td>
                      <td className="py-3 px-3 text-[var(--color-muted)]">{tx.purpose}</td>
                      <td className={`py-3 px-3 text-right font-mono font-bold ${tx.type === 'allocation' ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {tx.type === 'allocation' ? '+' : '-'}{tx.amount.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono">{tx.balanceAfter.toLocaleString()}</td>
                      <td className="py-3 px-3 text-right font-mono text-[11px] text-[var(--color-muted)] whitespace-nowrap">
                        {new Date(tx.timestamp).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PATIENTS CRUD */}
      {activeTab === 'patients' && (
        <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-lg font-display font-semibold">Centralized Patient Registry</h2>
            <div className="flex flex-wrap gap-2">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                <input
                  type="text"
                  value={patientSearch}
                  onChange={e => setPatientSearch(e.target.value)}
                  placeholder="Search patients..."
                  className="pl-8 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                />
              </div>
              <select
                value={patientStatusFilter}
                onChange={e => setPatientStatusFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
              >
                <option value="all">All Status</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  setPatientForm({ fullName: '', email: '', phone: '', age: 30, gender: 'Male', bloodGroup: 'O+', city: 'Primary Campus', status: 'active' });
                  setPatientModal({ open: true, editing: null });
                }}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
              >
                <Plus size={14} /> Add Patient
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--color-line)] text-[var(--color-muted)] uppercase text-[10px]">
                <tr>
                  <th className="py-3 px-3">Patient</th>
                  <th className="py-3 px-3">Contact</th>
                  <th className="py-3 px-3">Demographics</th>
                  <th className="py-3 px-3">City</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-line)]">
                {filteredPatients.map(pt => (
                  <tr key={pt.id} className="hover:bg-[var(--color-surface-subtle)]/50">
                    <td className="py-3 px-3">
                      <p className="font-semibold text-[var(--color-ink)]">{pt.fullName}</p>
                      <p className="text-[10px] font-mono text-[var(--color-muted)]">{pt.id}</p>
                    </td>
                    <td className="py-3 px-3">
                      <p>{pt.email}</p>
                      <p className="text-[11px] font-mono text-[var(--color-muted)]">{pt.phone}</p>
                    </td>
                    <td className="py-3 px-3">{pt.age} yrs • {pt.gender} • {pt.bloodGroup}</td>
                    <td className="py-3 px-3">{pt.city}</td>
                    <td className="py-3 px-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${pt.status === 'active' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600'}`}>
                        {pt.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPatientForm({
                              fullName: pt.fullName, email: pt.email, phone: pt.phone, age: pt.age,
                              gender: pt.gender, bloodGroup: pt.bloodGroup, city: pt.city, status: pt.status
                            });
                            setPatientModal({ open: true, editing: pt });
                          }}
                          className="p-2 rounded-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-primary)]"
                          title="Edit patient"
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ entityType: 'patient', id: pt.id, label: pt.fullName })}
                          className="p-2 rounded-lg border border-[var(--color-line)] hover:border-rose-400 text-rose-600"
                          title="Delete patient"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: DOCTORS CRUD & APPROVALS */}
      {activeTab === 'doctors' && (
        <div className="space-y-6">
          {/* Real-time Doctor Operations Metrics */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">Active Doctors</p>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)] mt-1">{doctors.filter(d => d.status === 'active').length}</p>
            </div>
            <div className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">Pending Requests</p>
              <p className="text-2xl font-display font-semibold text-amber-600 mt-1">{pendingDoctors.length}</p>
            </div>
            <div className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">Recently Approved</p>
              <p className="text-2xl font-display font-semibold text-emerald-600 mt-1">{recentlyApprovedCount}</p>
            </div>
            <div className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">Archived / Emails Sent</p>
              <p className="text-2xl font-display font-semibold text-[var(--color-ink)] mt-1">{archivedDoctors.length} / {doctorNotifications.length}</p>
            </div>
          </div>

          {pendingDoctors.length > 0 && (
            <div className="card p-6 bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-3xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-display font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                    <Clock size={18} /> Pending Doctor &amp; Junior Doctor Approvals ({pendingDoctors.length})
                  </h2>
                  <p className="text-xs text-amber-800/80 dark:text-amber-300/80">
                    New doctors and junior residents cannot log in to the Doctor Portal until approved here.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {pendingDoctors.map(doc => (
                  <div key={doc.id} className="p-4 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] flex flex-col justify-between gap-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-sm text-[var(--color-ink)] truncate">{doc.fullName}</p>
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 text-[10px] font-semibold uppercase">
                            {doc.hierarchyRole === 'senior_consultant' ? 'Senior' : 'Junior'}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--color-muted)] truncate">{doc.email} • {doc.phone}</p>
                        <p className="text-[11px] text-[var(--color-muted)]">
                          {doc.department || doc.specialization} • {doc.qualification} • {doc.hospitalName}
                        </p>
                        {doc.isCustomHospital && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-[10px] font-semibold text-blue-700 dark:text-blue-300">
                            Custom Hospital Request: {doc.customHospitalName || doc.hospitalName} (adds to official list on approval)
                          </span>
                        )}
                        <p className="text-[10px] text-[var(--color-muted)]">
                          Requested: {new Date(doc.requestedAt || doc.createdAt).toLocaleString()}
                          {doc.licenseNumber ? ` • License: ${doc.licenseNumber}` : ''}
                        </p>
                        {doc.uploadedDocuments && doc.uploadedDocuments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {doc.uploadedDocuments.map((dItem, i) => (
                              <span key={i} className="px-2 py-0.5 rounded bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[10px] font-mono text-[var(--color-primary)]">
                                {dItem.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleApproveDoctor(doc)}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1 min-h-[38px]"
                        >
                          <CheckCircle2 size={14} /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => setRejectModal({ open: true, doctor: doc, reason: '' })}
                          className="px-3 py-2 rounded-xl border border-rose-300 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-semibold flex items-center gap-1 min-h-[38px]"
                        >
                          <XCircle size={14} /> Reject
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <h2 className="text-lg font-display font-semibold">Centralized Doctor Directory</h2>
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                  <input
                    type="text"
                    value={doctorSearch}
                    onChange={e => setDoctorSearch(e.target.value)}
                    placeholder="Search doctors..."
                    className="pl-8 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                  />
                </div>
                <select
                  value={doctorDeptFilter}
                  onChange={e => setDoctorDeptFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                >
                  <option value="all">All Departments</option>
                  {doctorDepartments.map(dept => (
                    <option key={dept} value={dept}>{dept}</option>
                  ))}
                </select>
                <select
                  value={doctorRoleFilter}
                  onChange={e => setDoctorRoleFilter(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                >
                  <option value="all">All Roles</option>
                  <option value="senior_consultant">Senior Consultant</option>
                  <option value="junior_resident">Junior Resident</option>
                </select>
                <select
                  value={doctorStatusFilter}
                  onChange={e => setDoctorStatusFilter(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                >
                  <option value="all">All Active/Pending</option>
                  <option value="pending_approval">Pending Approval</option>
                  <option value="active">Active</option>
                  <option value="deactivated">Deactivated</option>
                  <option value="rejected">Rejected</option>
                  <option value="archived">Archived ({archivedDoctors.length})</option>
                </select>
                <select
                  value={doctorSortBy}
                  onChange={e => setDoctorSortBy(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                >
                  <option value="newest">Sort: Newest</option>
                  <option value="oldest">Sort: Oldest</option>
                  <option value="name_asc">Sort: Name (A-Z)</option>
                  <option value="experience_desc">Sort: Experience</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setDoctorForm({
                      fullName: '', email: '', phone: '', department: 'Cardiology', specialization: 'Cardiology', qualification: 'MBBS, MD',
                      experienceYears: 5, hospitalName: 'Olmera Institute of Medical Sciences', licenseNumber: '', hierarchyRole: 'senior_consultant', assignedSeniorDoctorId: '', status: 'active'
                    });
                    setDoctorModal({ open: true, editing: null });
                  }}
                  className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
                >
                  <Plus size={14} /> Add Doctor
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--color-line)] text-[var(--color-muted)] uppercase text-[10px]">
                  <tr>
                    <th className="py-3 px-3">Doctor</th>
                    <th className="py-3 px-3">Department &amp; Credentials</th>
                    <th className="py-3 px-3">Hospital</th>
                    <th className="py-3 px-3">Role</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-line)]">
                  {filteredDoctors.map(doc => (
                    <tr key={doc.id} className="hover:bg-[var(--color-surface-subtle)]/50">
                      <td className="py-3 px-3">
                        <p className="font-semibold text-[var(--color-ink)]">{doc.fullName}</p>
                        <p className="text-[11px] text-[var(--color-muted)]">{doc.email}</p>
                      </td>
                      <td className="py-3 px-3">
                        <p className="font-medium">{doc.department || doc.specialization}</p>
                        <p className="text-[10px] text-[var(--color-muted)]">{doc.qualification} • {doc.experienceYears} yrs</p>
                      </td>
                      <td className="py-3 px-3">{doc.hospitalName}</td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-0.5 rounded-full bg-[var(--color-mist)]/60 text-[var(--color-primary)] text-[10px] font-semibold uppercase">
                          {doc.hierarchyRole === 'senior_consultant' ? 'Senior' : 'Junior'}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          doc.isDeleted
                            ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            : doc.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : doc.status === 'pending_approval'
                                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                                : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                        }`}>
                          {doc.isDeleted ? 'archived' : (doc.status || 'active').replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setHistoryModalDoctor(doc)}
                            className="p-2 rounded-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-muted)] hover:text-[var(--color-primary)]"
                            title="View status history"
                          >
                            <History size={13} />
                          </button>
                          {doc.isDeleted ? (
                            <button
                              type="button"
                              onClick={() => handleRestoreDoctor(doc)}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                            >
                              Restore
                            </button>
                          ) : doc.status === 'pending_approval' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleApproveDoctor(doc)}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                                title="Approve doctor"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectModal({ open: true, doctor: doc, reason: '' })}
                                className="px-2.5 py-1.5 rounded-lg border border-rose-300 text-rose-600 hover:bg-rose-50 text-[11px] font-semibold"
                                title="Reject doctor"
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleDoctorStatus(doc)}
                              className="px-2.5 py-1.5 rounded-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[11px] font-semibold text-[var(--color-ink)]"
                              title={doc.status === 'active' ? 'Deactivate login access' : 'Activate login access'}
                            >
                              {doc.status === 'active' ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                          {!doc.isDeleted && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setDoctorForm({
                                    fullName: doc.fullName, email: doc.email, phone: doc.phone,
                                    department: doc.department || doc.specialization,
                                    specialization: doc.specialization,
                                    qualification: doc.qualification, experienceYears: doc.experienceYears,
                                    hospitalName: doc.hospitalName, licenseNumber: doc.licenseNumber || '',
                                    hierarchyRole: doc.hierarchyRole, assignedSeniorDoctorId: doc.assignedSeniorDoctorId || '', status: doc.status
                                  });
                                  setDoctorModal({ open: true, editing: doc });
                                }}
                                className="p-2 rounded-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-primary)]"
                                title="Edit doctor"
                              >
                                <Edit2 size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteVerifyText('');
                                  setDeleteTarget({ entityType: 'doctor', id: doc.id, label: doc.fullName });
                                }}
                                className="p-2 rounded-lg border border-[var(--color-line)] hover:border-rose-400 text-rose-600"
                                title="Archive (soft-delete) doctor"
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: HOSPITALS CRUD */}
      {activeTab === 'hospitals' && (
        <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-lg font-display font-semibold">Registered Hospitals Network</h2>
            <div className="flex flex-wrap gap-2">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                <input
                  type="text"
                  value={hospitalSearch}
                  onChange={e => setHospitalSearch(e.target.value)}
                  placeholder="Search hospitals..."
                  className="pl-8 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                />
              </div>
              <select
                value={hospitalStatusFilter}
                onChange={e => setHospitalStatusFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
              >
                <option value="all">All Status</option>
                <option value="operational">Operational</option>
                <option value="maintenance">Maintenance</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  setHospitalForm({ name: '', city: 'Primary Campus', code: '', totalBeds: 120, icuBeds: 20, contactEmail: '', status: 'operational' });
                  setHospitalModal({ open: true, editing: null });
                }}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
              >
                <Plus size={14} /> Add Hospital
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--color-line)] text-[var(--color-muted)] uppercase text-[10px]">
                <tr>
                  <th className="py-3 px-3">Hospital Name</th>
                  <th className="py-3 px-3">Code & City</th>
                  <th className="py-3 px-3">Beds (Total / ICU)</th>
                  <th className="py-3 px-3">Contact</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-line)]">
                {filteredHospitals.map(h => (
                  <tr key={h.id} className="hover:bg-[var(--color-surface-subtle)]/50">
                    <td className="py-3 px-3 font-semibold text-[var(--color-ink)]">{h.name}</td>
                    <td className="py-3 px-3">
                      <span className="font-mono font-bold text-[var(--color-primary)]">{h.code}</span> • {h.city}
                    </td>
                    <td className="py-3 px-3 font-mono">{Number(h.totalBeds) || 0} / {Number(h.icuBeds) || 0} ICU</td>
                    <td className="py-3 px-3">{h.contactEmail || '—'}</td>
                    <td className="py-3 px-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${(!h.status || h.status === 'operational') ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-amber-50 text-amber-800'}`}>
                        {h.status || 'operational'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setHospitalForm({
                              name: h.name, city: h.city, code: h.code, totalBeds: h.totalBeds,
                              icuBeds: h.icuBeds, contactEmail: h.contactEmail, status: h.status
                            });
                            setHospitalModal({ open: true, editing: h });
                          }}
                          className="p-2 rounded-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-primary)]"
                          title="Edit hospital"
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ entityType: 'hospital', id: h.id, label: h.name })}
                          className="p-2 rounded-lg border border-[var(--color-line)] hover:border-rose-400 text-rose-600"
                          title="Delete hospital"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5B: PARTNER RBAC & ACCESS REQUESTS */}
      {activeTab === 'partners' && (
        <PartnerRbacManager actorRole={actor.role} actorEmail={actor.email} />
      )}

      {/* TAB 6: GENERATE / RESET PASSWORD */}
      {activeTab === 'passwords' && (
        <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--color-line)] pb-4">
            <div>
              <h2 className="text-lg font-display font-semibold">Generate / Reset Account Password</h2>
              <p className="text-xs text-[var(--color-muted)]">
                Search patient or doctor accounts by email or unique ID to issue a salted-hash temporary password or dispatch reset instructions.
              </p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
              <input
                type="text"
                value={passwordSearchQuery}
                onChange={e => setPasswordSearchQuery(e.target.value)}
                placeholder="Search by email or ID (e.g. pt-101)..."
                aria-label="Search patient or doctor account"
                className="w-full pl-8 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs min-h-[40px]"
              />
            </div>
          </div>

          {generatedTempPasswordInfo && (
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2 text-xs">
              <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                Temporary password generated for {generatedTempPasswordInfo.email} ({generatedTempPasswordInfo.accountId}):
              </p>
              <div className="flex items-center gap-2">
                <code className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 font-mono text-sm font-bold">
                  {generatedTempPasswordInfo.tempPassword}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(generatedTempPasswordInfo.tempPassword)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                >
                  Copy
                </button>
              </div>
              <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                Stored exclusively as a salted PBKDF2 hash. The user will be required to set a new unique password on first login.
              </p>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--color-line)] text-[var(--color-muted)] uppercase text-[10px]">
                <tr>
                  <th className="py-3 px-3">Account ID &amp; Name</th>
                  <th className="py-3 px-3">Role</th>
                  <th className="py-3 px-3">Email</th>
                  <th className="py-3 px-3">Password Policy Status</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-line)]">
                {masterAdminService.searchAccountsForPasswordManagement(passwordSearchQuery).map(acc => (
                  <tr key={`${acc.accountType}-${acc.id}`} className="hover:bg-[var(--color-surface-subtle)]/50">
                    <td className="py-3 px-3">
                      <p className="font-semibold text-[var(--color-ink)]">{acc.fullName}</p>
                      <p className="text-[10px] font-mono text-[var(--color-muted)]">{acc.id}</p>
                    </td>
                    <td className="py-3 px-3 capitalize font-medium">{acc.accountType}</td>
                    <td className="py-3 px-3">{acc.email}</td>
                    <td className="py-3 px-3">
                      {acc.mustChangePassword ? (
                        <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-[10px] font-bold uppercase">
                          First-login reset pending
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold uppercase">
                          Standard
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await masterAdminService.generateTemporaryPasswordForAccount(actor, acc.id);
                            if (!res.success || !res.temporaryPassword) {
                              notify('error', res.error || 'Failed to generate temporary password.');
                              return;
                            }
                            setGeneratedTempPasswordInfo({
                              accountId: acc.id,
                              email: acc.email,
                              tempPassword: res.temporaryPassword,
                            });
                            await refreshAll();
                            notify('success', `Generated temporary password for ${acc.email} and logged audit entry.`);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--color-primary)] text-white text-[11px] font-semibold"
                        >
                          Generate Temp Password
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await masterAdminService.initiateUserPasswordReset(actor, acc.id);
                            if (!res.success) {
                              notify('error', res.error || 'Failed to initiate password reset.');
                              return;
                            }
                            await refreshAll();
                            notify('success', `Password reset instructions dispatched to ${acc.email}.`);
                          }}
                          className="px-3 py-1.5 rounded-xl border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[11px] font-semibold"
                        >
                          Send Reset
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 7: AUDIT LOG */}
      {activeTab === 'audit' && (
        <div className="card p-6 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl space-y-4">
          <h2 className="text-lg font-display font-semibold border-b border-[var(--color-line)] pb-3">
            Tamper-Evident Security & CRUD Audit Trail
          </h2>
          <div className="space-y-2.5">
            {auditEntries.map(log => (
              <div key={log.id} className="p-3.5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-[var(--color-surface)] border border-[var(--color-line)] font-mono text-[10px] font-bold text-[var(--color-primary)]">
                      {log.eventType}
                    </span>
                    <span className="font-semibold text-[var(--color-ink)]">{log.email}</span>
                    <span className="text-[10px] font-mono text-[var(--color-muted)]">SHA256:{log.checksum}</span>
                  </div>
                  <p className="text-[var(--color-muted)]">{log.details}</p>
                </div>
                <span className="text-[11px] font-mono text-[var(--color-muted)] shrink-0">
                  {new Date(log.timestamp).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT PATIENT */}
      {patientModal.open && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="text-lg font-display font-semibold">{patientModal.editing ? 'Edit Patient Record' : 'Register New Patient'}</h3>
              <button onClick={() => setPatientModal({ open: false, editing: null })} className="p-2"><X size={18} /></button>
            </div>
            <form onSubmit={handleSavePatient} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input type="text" placeholder="Full Name" value={patientForm.fullName} onChange={e => setPatientForm({ ...patientForm, fullName: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="email" placeholder="Email Address" value={patientForm.email} onChange={e => setPatientForm({ ...patientForm, email: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Phone Number" value={patientForm.phone} onChange={e => setPatientForm({ ...patientForm, phone: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="number" min={0} max={125} placeholder="Age" value={patientForm.age} onChange={e => setPatientForm({ ...patientForm, age: Number(e.target.value) })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <select value={patientForm.gender} onChange={e => setPatientForm({ ...patientForm, gender: e.target.value as any })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]">
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
                <input type="text" placeholder="Blood Group (e.g. O+)" value={patientForm.bloodGroup} onChange={e => setPatientForm({ ...patientForm, bloodGroup: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" />
                <input type="text" placeholder="City" value={patientForm.city} onChange={e => setPatientForm({ ...patientForm, city: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <select value={patientForm.status} onChange={e => setPatientForm({ ...patientForm, status: e.target.value as any })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]">
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setPatientModal({ open: false, editing: null })} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">Cancel</button>
                <button type="submit" className="btn-primary flex-1 py-2.5 rounded-xl font-semibold min-h-[44px]">Save Patient</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT DOCTOR */}
      {doctorModal.open && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="text-lg font-display font-semibold">{doctorModal.editing ? 'Edit Doctor Profile' : 'Register New Doctor'}</h3>
              <button onClick={() => setDoctorModal({ open: false, editing: null })} className="p-2"><X size={18} /></button>
            </div>
            <form onSubmit={handleSaveDoctor} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input type="text" placeholder="Full Name" value={doctorForm.fullName} onChange={e => setDoctorForm({ ...doctorForm, fullName: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="email" placeholder="Email Address" value={doctorForm.email} onChange={e => setDoctorForm({ ...doctorForm, email: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Phone Number" value={doctorForm.phone} onChange={e => setDoctorForm({ ...doctorForm, phone: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" />
                <input type="text" placeholder="Department" value={doctorForm.department} onChange={e => setDoctorForm({ ...doctorForm, department: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Specialization" value={doctorForm.specialization} onChange={e => setDoctorForm({ ...doctorForm, specialization: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Qualification" value={doctorForm.qualification} onChange={e => setDoctorForm({ ...doctorForm, qualification: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="License Number" value={doctorForm.licenseNumber} onChange={e => setDoctorForm({ ...doctorForm, licenseNumber: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" />
                <input type="number" min={0} max={65} placeholder="Experience (Years)" value={doctorForm.experienceYears} onChange={e => setDoctorForm({ ...doctorForm, experienceYears: Number(e.target.value) })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Hospital Affiliation" value={doctorForm.hospitalName} onChange={e => setDoctorForm({ ...doctorForm, hospitalName: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <select value={doctorForm.hierarchyRole} onChange={e => setDoctorForm({ ...doctorForm, hierarchyRole: e.target.value as any, assignedSeniorDoctorId: e.target.value === 'junior_resident' ? doctorForm.assignedSeniorDoctorId : '' })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]">
                  <option value="senior_consultant">Senior Doctor</option>
                  <option value="junior_resident">Junior Doctor</option>
                </select>
                {doctorForm.hierarchyRole === 'junior_resident' && (
                  <select
                    value={doctorForm.assignedSeniorDoctorId}
                    onChange={e => setDoctorForm({ ...doctorForm, assignedSeniorDoctorId: e.target.value })}
                    className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] sm:col-span-2"
                    aria-label="Assign supervising Senior Doctor"
                  >
                    <option value="">No supervising Senior Doctor assigned yet</option>
                    {doctors
                      .filter(d => !d.isDeleted && d.status === 'active' && d.hierarchyRole === 'senior_consultant' && d.id !== doctorModal.editing?.id)
                      .map(sr => (
                        <option key={sr.id} value={sr.user_id || sr.id}>
                          Senior Doctor: {sr.fullName} ({sr.specialization})
                        </option>
                      ))}
                  </select>
                )}
                <select value={doctorForm.status} onChange={e => setDoctorForm({ ...doctorForm, status: e.target.value as any })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] sm:col-span-2">
                  <option value="active">Active (Approved for Doctor Portal)</option>
                  <option value="pending_approval">Pending Admin Approval</option>
                  <option value="deactivated">Deactivated (Login Blocked)</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setDoctorModal({ open: false, editing: null })} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">Cancel</button>
                <button type="submit" className="btn-primary flex-1 py-2.5 rounded-xl font-semibold min-h-[44px]">Save Doctor</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT HOSPITAL */}
      {hospitalModal.open && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="text-lg font-display font-semibold">{hospitalModal.editing ? 'Edit Hospital Facility' : 'Register New Hospital'}</h3>
              <button onClick={() => setHospitalModal({ open: false, editing: null })} className="p-2"><X size={18} /></button>
            </div>
            <form onSubmit={handleSaveHospital} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input type="text" placeholder="Hospital Name" value={hospitalForm.name} onChange={e => setHospitalForm({ ...hospitalForm, name: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] sm:col-span-2" required />
                <input type="text" placeholder="City" value={hospitalForm.city} onChange={e => setHospitalForm({ ...hospitalForm, city: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="text" placeholder="Facility Code (e.g. OLM-VZG)" value={hospitalForm.code} onChange={e => setHospitalForm({ ...hospitalForm, code: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] font-mono" required />
                <input type="number" min={1} placeholder="Total Beds" value={hospitalForm.totalBeds} onChange={e => setHospitalForm({ ...hospitalForm, totalBeds: Number(e.target.value) })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="number" min={0} placeholder="ICU Beds" value={hospitalForm.icuBeds} onChange={e => setHospitalForm({ ...hospitalForm, icuBeds: Number(e.target.value) })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <input type="email" placeholder="Contact Email" value={hospitalForm.contactEmail} onChange={e => setHospitalForm({ ...hospitalForm, contactEmail: e.target.value })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]" required />
                <select value={hospitalForm.status} onChange={e => setHospitalForm({ ...hospitalForm, status: e.target.value as any })} className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)]">
                  <option value="operational">Operational</option>
                  <option value="maintenance">Maintenance</option>
                </select>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setHospitalModal({ open: false, editing: null })} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">Cancel</button>
                <button type="submit" className="btn-primary flex-1 py-2.5 rounded-xl font-semibold min-h-[44px]">Save Hospital</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRMATION PROMPT FOR ALL DELETE OPERATIONS */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-rose-300 dark:border-rose-900/60 rounded-3xl w-full max-w-md p-6 sm:p-8 shadow-2xl space-y-5 text-center">
            <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 flex items-center justify-center mx-auto">
              <AlertTriangle size={28} />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-lg font-display font-semibold text-[var(--color-ink)]">
                {deleteTarget.entityType === 'doctor' ? 'Confirm Soft-Delete & Archival' : 'Confirm Permanent Deletion'}
              </h3>
              <p className="text-xs text-[var(--color-muted)] leading-relaxed">
                Are you sure you want to {deleteTarget.entityType === 'doctor' ? 'archive' : 'delete'} the {deleteTarget.entityType} record for{' '}
                <strong className="text-[var(--color-ink)]">{deleteTarget.label}</strong>? This action will be recorded in the security audit log.
              </p>
              {deleteTarget.entityType === 'doctor' && (
                <input
                  type="text"
                  value={deleteVerifyText}
                  onChange={e => {
                    setDeleteVerifyText(e.target.value);
                    if (deleteModalError) setDeleteModalError(null);
                  }}
                  placeholder="Type ARCHIVE to verify"
                  aria-label="Type ARCHIVE to confirm soft-deletion"
                  className="w-full mt-2 p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs text-center font-mono"
                />
              )}
              {deleteModalError && (
                <p className="text-xs text-rose-600 dark:text-rose-400 font-semibold mt-2">
                  {deleteModalError}
                </p>
              )}
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteVerifyText('');
                  setDeleteModalError(null);
                }}
                className="btn-outline flex-1 py-2.5 rounded-xl text-xs font-semibold min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-semibold min-h-[44px]"
              >
                {isDeleting
                  ? 'Processing...'
                  : deleteTarget.entityType === 'doctor'
                    ? 'Archive Doctor'
                    : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: REJECT WITH REVIEW NOTES */}
      {rejectModal.open && rejectModal.doctor && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl w-full max-w-md p-6 sm:p-8 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="text-lg font-display font-semibold">Reject Doctor Registration</h3>
              <button onClick={() => setRejectModal({ open: false, doctor: null, reason: '' })} className="p-2"><X size={18} /></button>
            </div>
            <p className="text-xs text-[var(--color-muted)]">
              Declining registration for <strong className="text-[var(--color-ink)]">{rejectModal.doctor.fullName}</strong> ({rejectModal.doctor.email}). An automated notification email will be sent.
            </p>
            <textarea
              rows={3}
              value={rejectModal.reason}
              onChange={e => setRejectModal({ ...rejectModal, reason: e.target.value })}
              placeholder="Optional review notes (e.g., Missing medical license verification)..."
              className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
            />
            <div className="flex gap-3">
              <button type="button" onClick={() => setRejectModal({ open: false, doctor: null, reason: '' })} className="btn-outline flex-1 py-2.5 rounded-xl text-xs min-h-[44px]">Cancel</button>
              <button
                type="button"
                onClick={() => handleRejectDoctor(rejectModal.doctor!, rejectModal.reason || undefined)}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold min-h-[44px]"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: IMMUTABLE STATUS HISTORY */}
      {historyModalDoctor && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-4 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div>
                <h3 className="text-lg font-display font-semibold">Immutable Status History</h3>
                <p className="text-xs text-[var(--color-muted)]">{historyModalDoctor.fullName} ({historyModalDoctor.email})</p>
              </div>
              <button onClick={() => setHistoryModalDoctor(null)} className="p-2"><X size={18} /></button>
            </div>
            <div className="space-y-2.5">
              {(historyModalDoctor.statusHistory || []).length === 0 ? (
                <p className="text-xs text-[var(--color-muted)]">Initial active record created at {new Date(historyModalDoctor.createdAt).toLocaleString()}.</p>
              ) : (
                (historyModalDoctor.statusHistory || []).map(entry => (
                  <div key={entry.id} className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--color-ink)]">{entry.fromStatus} → {entry.toStatus}</span>
                      <span className="text-[10px] font-mono text-[var(--color-muted)]">{new Date(entry.timestamp).toLocaleString()}</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-muted)]">Actor: {entry.actorEmail} ({entry.actorRole})</p>
                    {entry.notes && <p className="text-[11px] text-[var(--color-ink)]">{entry.notes}</p>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
