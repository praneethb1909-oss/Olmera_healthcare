import { db, isFirebaseConfigured } from '../../lib/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { auditLogger } from '../auth/auditLogger';
import { sanitizePlainText } from '../security/securityControls';

export interface SharedRecordSnapshot {
  id: string;
  title: string;
  report_type: string;
  file_url: string;
  uploaded_at: string;
  owner_patient_id: string;
  owner_patient_name: string;
}

export interface RecordShareRelationship {
  id: string;
  ownerPatientId: string;
  ownerPatientName: string;
  recipientLabel: string;
  recipientPatientId?: string;
  recipientName?: string;
  sendCode: string;
  receiveCode: string;
  consentConfirmed: boolean;
  sharedRecords: SharedRecordSnapshot[];
  status: 'pending' | 'active' | 'revoked';
  expiresAt: string;
  createdAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

const SHARES_STORAGE_KEY = 'olmera_record_shares_v1';
const memoryShares = new Map<string, RecordShareRelationship[]>();
const shareListeners = new Set<() => void>();

function generateSecureCode(prefix: string): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return `${prefix}-${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

function readShares(): RecordShareRelationship[] {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(SHARES_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  return memoryShares.get(SHARES_STORAGE_KEY) || [];
}

function writeShares(list: RecordShareRelationship[]): void {
  memoryShares.set(SHARES_STORAGE_KEY, list);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SHARES_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
  }
  shareListeners.forEach((cb) => {
    try { cb(); } catch { /* ignore */ }
  });
}

class RecordSharingService {
  subscribe(listener: () => void): () => void {
    shareListeners.add(listener);
    return () => shareListeners.delete(listener);
  }

  getOutgoingShares(ownerPatientId: string): RecordShareRelationship[] {
    return readShares().filter((s) => s.ownerPatientId === ownerPatientId);
  }

  getReceivedShares(recipientPatientId: string): RecordShareRelationship[] {
    return readShares().filter(
      (s) => s.recipientPatientId === recipientPatientId && s.status === 'active'
    );
  }

  getSharedRecordsForRecipient(recipientPatientId: string): SharedRecordSnapshot[] {
    const active = this.getReceivedShares(recipientPatientId);
    const out: SharedRecordSnapshot[] = [];
    for (const share of active) {
      for (const rec of share.sharedRecords) {
        if (!out.some((x) => x.id === rec.id && x.owner_patient_id === rec.owner_patient_id)) {
          out.push(rec);
        }
      }
    }
    return out;
  }

  async createShareRequest(params: {
    ownerPatientId: string;
    ownerPatientName: string;
    recipientLabel: string;
    consentConfirmed: boolean;
    records: SharedRecordSnapshot[];
  }): Promise<{ success: boolean; share?: RecordShareRelationship; error?: string }> {
    if (!params.consentConfirmed) {
      return {
        success: false,
        error: 'Explicit owner consent is required before generating sharing codes.',
      };
    }
    if (!params.records || params.records.length === 0) {
      return {
        success: false,
        error: 'Select at least one health record to share.',
      };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 3600 * 1000).toISOString();
    const share: RecordShareRelationship = {
      id: `shr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ownerPatientId: params.ownerPatientId,
      ownerPatientName: sanitizePlainText(params.ownerPatientName, 120),
      recipientLabel: sanitizePlainText(params.recipientLabel || 'Parent / Family Member', 100),
      sendCode: generateSecureCode('SND'),
      receiveCode: generateSecureCode('RCV'),
      consentConfirmed: true,
      sharedRecords: params.records,
      status: 'pending',
      expiresAt,
      createdAt: now.toISOString(),
    };

    const list = readShares();
    writeShares([share, ...list]);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'record_shares', share.id), share, { merge: true });
      } catch (e) {
        console.warn('Firestore record share sync warning:', e);
      }
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      email: params.ownerPatientId,
      role: 'patient',
      details: `Generated 2-way health record sharing codes (${share.id}) for ${share.recipientLabel} covering ${share.sharedRecords.length} record(s).`,
    });

    return { success: true, share };
  }

  async verifyAndAcceptShare(params: {
    recipientPatientId: string;
    recipientName: string;
    sendCode: string;
    receiveCode: string;
  }): Promise<{ success: boolean; share?: RecordShareRelationship; error?: string }> {
    const cleanSend = (params.sendCode || '').trim().toUpperCase();
    const cleanReceive = (params.receiveCode || '').trim().toUpperCase();
    if (!cleanSend || !cleanReceive) {
      return { success: false, error: 'Both Send Code and Receive Code are required.' };
    }

    const list = readShares();
    const idx = list.findIndex(
      (s) => s.sendCode.toUpperCase() === cleanSend && s.receiveCode.toUpperCase() === cleanReceive
    );
    if (idx === -1) {
      return { success: false, error: 'Invalid Send Code or Receive Code. Please verify both codes.' };
    }

    const target = list[idx];
    if (target.status === 'revoked') {
      return { success: false, error: 'This sharing link has been revoked by the record owner.' };
    }
    if (target.status === 'active') {
      return { success: false, error: 'These single-use sharing codes have already been redeemed.' };
    }
    if (new Date(target.expiresAt).getTime() <= Date.now()) {
      return { success: false, error: 'These sharing codes have expired.' };
    }
    if (target.ownerPatientId === params.recipientPatientId) {
      return { success: false, error: 'You cannot redeem your own sharing codes on the same account.' };
    }

    const now = new Date().toISOString();
    const updated: RecordShareRelationship = {
      ...target,
      recipientPatientId: params.recipientPatientId,
      recipientName: sanitizePlainText(params.recipientName, 120),
      status: 'active',
      acceptedAt: now,
    };

    const nextList = [...list];
    nextList[idx] = updated;
    writeShares(nextList);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'record_shares', updated.id), updated, { merge: true });
      } catch (e) {
        console.warn('Firestore record share accept warning:', e);
      }
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      email: params.recipientPatientId,
      role: 'patient',
      details: `Accepted shared health records (${updated.id}) from ${updated.ownerPatientName}.`,
    });

    return { success: true, share: updated };
  }

  async revokeShare(shareId: string, ownerPatientId: string): Promise<{ success: boolean; error?: string }> {
    const list = readShares();
    const idx = list.findIndex((s) => s.id === shareId && s.ownerPatientId === ownerPatientId);
    if (idx === -1) return { success: false, error: 'Sharing relationship not found.' };

    const updated: RecordShareRelationship = {
      ...list[idx],
      status: 'revoked',
      revokedAt: new Date().toISOString(),
    };
    const nextList = [...list];
    nextList[idx] = updated;
    writeShares(nextList);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'record_shares', updated.id), updated, { merge: true });
      } catch (e) {
        console.warn('Firestore record share revoke warning:', e);
      }
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'warning',
      email: ownerPatientId,
      role: 'patient',
      details: `Revoked health record sharing access (${shareId}).`,
    });

    return { success: true };
  }
}

export const recordSharingService = new RecordSharingService();
