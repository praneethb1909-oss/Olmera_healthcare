/**
 * Olmera Healthcare - Role-Aware Real-Time Notification & Synchronization Service
 *
 * Publishes PHI-safe clinical workflow notifications across Patient, Doctor,
 * Laboratory Staff, Pharmacy Staff, and Admin portals via Firestore (`notifications`)
 * with real-time localStorage fallback for demo/offline mode.
 */

import { db, isFirebaseConfigured } from '../../lib/firebase';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

export type ClinicalNotificationEvent =
  | 'lab_request_submitted'
  | 'lab_request_accepted'
  | 'lab_report_uploaded'
  | 'prescription_submitted'
  | 'pharmacy_medicine_unavailable'
  | 'pharmacy_ready_for_collection'
  | 'pharmacy_order_dispatched'
  | 'pharmacy_order_fulfilled'
  | 'appointment_update'
  | 'system';

export type NotificationCategory = 'appointment' | 'payment' | 'report' | 'pharmacy' | 'system' | 'alert';

export interface NotificationDeliveryChannels {
  inDashboard: boolean;
  email?: boolean;
  sms?: boolean;
  push?: boolean;
}

export interface ClinicalNotification {
  id: string;
  event: ClinicalNotificationEvent;
  type: NotificationCategory;
  title: string;
  /** PHI-safe summary preview (no sensitive diagnosis, test values, or medication names) */
  description: string;
  recipientId?: string;
  recipientRole: 'patient' | 'doctor' | 'lab_technician' | 'pharmacist' | 'admin' | 'all';
  referenceId?: string;
  referenceType?: 'lab_requisition' | 'pharmacy_order' | 'prescription' | 'appointment';
  channels: NotificationDeliveryChannels;
  isRead: boolean;
  createdAt: string;
}

const STORAGE_KEY = 'olmera_clinical_notifications_v1';
let memoryNotifications: ClinicalNotification[] = [];
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  });
}

function readLocalNotifications(): ClinicalNotification[] {
  if (typeof localStorage === 'undefined') return memoryNotifications;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeLocalNotifications(items: ClinicalNotification[]): void {
  const capped = items.slice(0, 100);
  if (typeof localStorage === 'undefined') {
    memoryNotifications = capped;
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
    } catch {
      // ignore storage quota errors
    }
  }
  notifyListeners();
}

export class NotificationService {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  publish(params: {
    event: ClinicalNotificationEvent;
    type: NotificationCategory;
    title: string;
    description: string;
    recipientId?: string;
    recipientRole: ClinicalNotification['recipientRole'];
    referenceId?: string;
    referenceType?: ClinicalNotification['referenceType'];
    channels?: Partial<NotificationDeliveryChannels>;
  }): ClinicalNotification {
    const now = new Date().toISOString();
    const record: ClinicalNotification = {
      id: `notif-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      event: params.event,
      type: params.type,
      title: params.title,
      description: params.description,
      ...(params.recipientId ? { recipientId: params.recipientId } : {}),
      recipientRole: params.recipientRole,
      ...(params.referenceId ? { referenceId: params.referenceId } : {}),
      ...(params.referenceType ? { referenceType: params.referenceType } : {}),
      channels: {
        inDashboard: true,
        email: Boolean(params.channels?.email),
        sms: Boolean(params.channels?.sms),
        push: Boolean(params.channels?.push),
      },
      isRead: false,
      createdAt: now,
    };

    const existing = readLocalNotifications();
    writeLocalNotifications([record, ...existing.filter((n) => n.id !== record.id)]);

    if (isFirebaseConfigured) {
      const firestorePayload = {
        ...record,
        user_id: params.recipientId || `role:${params.recipientRole}`,
        recipient_id: params.recipientId || '',
        recipient_role: params.recipientRole,
        time: now,
        read: false,
      };
      setDoc(doc(db, 'notifications', record.id), firestorePayload, { merge: true }).catch((e) =>
        console.warn('Firestore notifications publish warning:', e)
      );
    }

    return record;
  }

  getNotificationsForUser(userId?: string, role?: string): ClinicalNotification[] {
    const normalizedRole = String(role || 'patient').toLowerCase();
    const all = readLocalNotifications();
    return all.filter((n) => {
      if (n.recipientId && userId && n.recipientId === userId) return true;
      if (!n.recipientId && (n.recipientRole === normalizedRole || n.recipientRole === 'all')) return true;
      if (normalizedRole === 'admin' && n.recipientRole === 'admin') return true;
      return false;
    });
  }

  async fetchForUser(userId?: string, role?: string): Promise<ClinicalNotification[]> {
    const local = this.getNotificationsForUser(userId, role);
    if (!isFirebaseConfigured || !userId) return local;

    try {
      const normalizedRole = String(role || 'patient').toLowerCase();
      const queries = [
        getDocs(query(collection(db, 'notifications'), where('user_id', '==', userId))),
        getDocs(query(collection(db, 'notifications'), where('recipient_role', '==', normalizedRole))),
      ];
      const [userSnap, roleSnap] = await Promise.all(queries);
      const map = new Map<string, ClinicalNotification>();

      for (const n of local) map.set(n.id, n);
      for (const d of [...userSnap.docs, ...roleSnap.docs]) {
        const data = d.data() as any;
        if (data.recipient_id && data.recipient_id !== userId) continue;
        map.set(d.id, {
          id: d.id,
          event: data.event || 'system',
          type: data.type || 'system',
          title: data.title || 'Notification',
          description: data.description || data.message || '',
          recipientId: data.recipient_id || data.user_id,
          recipientRole: data.recipient_role || 'patient',
          referenceId: data.referenceId || data.requisition_id,
          referenceType: data.referenceType,
          channels: data.channels || { inDashboard: true },
          isRead: Boolean(data.isRead ?? data.read),
          createdAt: data.createdAt || data.created_at || data.time || new Date().toISOString(),
        });
      }

      return Array.from(map.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    } catch (e) {
      console.warn('Firestore notifications fetch fallback:', e);
      return local;
    }
  }

  subscribeFirestore(userId: string, role: string, onUpdate: (items: ClinicalNotification[]) => void): () => void {
    const unsubLocal = this.subscribe(() => {
      onUpdate(this.getNotificationsForUser(userId, role));
    });

    if (!isFirebaseConfigured || !userId) {
      return unsubLocal;
    }

    let unsubSnap = () => {};
    try {
      const q = query(collection(db, 'notifications'), where('user_id', '==', userId));
      unsubSnap = onSnapshot(
        q,
        () => {
          this.fetchForUser(userId, role).then(onUpdate).catch(() => {});
        },
        () => {
          // ignore snapshot permission errors
        }
      );
    } catch {
      // ignore
    }

    return () => {
      unsubLocal();
      unsubSnap();
    };
  }

  async markAsRead(notificationId: string): Promise<void> {
    const all = readLocalNotifications().map((n) =>
      n.id === notificationId ? { ...n, isRead: true } : n
    );
    writeLocalNotifications(all);

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'notifications', notificationId), { isRead: true, read: true }).catch(() => {});
    }
  }

  async markAllRead(userId?: string, role?: string): Promise<void> {
    const targetIds = new Set(this.getNotificationsForUser(userId, role).map((n) => n.id));
    const all = readLocalNotifications().map((n) =>
      targetIds.has(n.id) ? { ...n, isRead: true } : n
    );
    writeLocalNotifications(all);

    if (isFirebaseConfigured) {
      targetIds.forEach((id) => {
        updateDoc(doc(db, 'notifications', id), { isRead: true, read: true }).catch(() => {});
      });
    }
  }

  async deleteNotification(notificationId: string): Promise<void> {
    const all = readLocalNotifications().filter((n) => n.id !== notificationId);
    writeLocalNotifications(all);

    if (isFirebaseConfigured) {
      deleteDoc(doc(db, 'notifications', notificationId)).catch(() => {});
    }
  }
}

export const notificationService = new NotificationService();
