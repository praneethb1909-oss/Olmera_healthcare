/**
 * Olmera Healthcare - Telephony Provider Status Webhook
 *
 * Verifies provider HMAC signature, maps provider call statuses to canonical
 * Olmera states, updates Firestore for real-time Patient/Doctor UI sync,
 * and recycles disposable virtual numbers on terminal call completion.
 */

import { getFirestore } from 'firebase-admin/firestore';
import {
  mapProviderStatusToCanonical,
  verifyTwilioSignature,
} from '../../lib/telecalling/telephonyProvider.js';
import { recycleVirtualNumber } from './calls.js';
import {
  ensureFirebaseAdmin,
  sendRedactedJson,
  writeTelephonyAuditLog,
} from '../../lib/telecalling/serverAuth.js';

const TERMINAL_STATUSES = new Set(['Completed', 'Busy', 'Declined', 'Failed']);

export default async function handler(req: any, res: any): Promise<void> {
  if (req.method !== 'POST') {
    sendRedactedJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const params: Record<string, string> =
    typeof req.body === 'object' && req.body !== null ? req.body : {};
  const signature = String(req.headers?.['x-twilio-signature'] || '');
  const fullUrl = `${req.headers?.['x-forwarded-proto'] || 'https'}://${req.headers?.host || 'olmera.health'}${req.url || '/api/telecalling/webhook'}`;

  if (!verifyTwilioSignature(fullUrl, params, signature)) {
    sendRedactedJson(res, 403, { error: 'Invalid telephony webhook signature.' });
    return;
  }

  const callId = String(req.query?.callId || params.callId || '').trim();
  const providerStatus = String(params.CallStatus || params.Status || '').trim();
  if (!callId || !providerStatus) {
    sendRedactedJson(res, 400, { error: 'Missing callId or CallStatus.' });
    return;
  }

  ensureFirebaseAdmin();
  const db = getFirestore();
  const callRef = db.collection('telephony_calls').doc(callId);
  const callSnap = await callRef.get();
  if (!callSnap.exists) {
    sendRedactedJson(res, 404, { error: 'Call record not found.' });
    return;
  }

  const callData = callSnap.data()!;
  const canonicalStatus = mapProviderStatusToCanonical(providerStatus);
  const nowIso = new Date().toISOString();

  const updateFields: Record<string, unknown> = {
    status: canonicalStatus,
    updatedAt: nowIso,
  };
  if (TERMINAL_STATUSES.has(canonicalStatus)) {
    updateFields.endedAt = nowIso;
    if (params.CallDuration) {
      updateFields.durationSeconds = Number(params.CallDuration);
    }
    await recycleVirtualNumber(db, callData.virtualNumberId);
  }

  await callRef.set(updateFields, { merge: true });
  if (callData.appointmentId) {
    await db.collection('appointments').doc(callData.appointmentId).set(
      {
        lastCallStatus: canonicalStatus,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }

  await writeTelephonyAuditLog({
    eventType: 'call_status_webhook',
    actorUid: 'telephony-webhook',
    actorRole: 'system',
    appointmentId: callData.appointmentId,
    callId,
    virtualNumberMasked: callData.virtualNumberMasked,
    status: canonicalStatus,
  });

  sendRedactedJson(res, 200, { received: true, status: canonicalStatus });
}
