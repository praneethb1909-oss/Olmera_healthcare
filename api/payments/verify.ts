/**
 * Olmera Healthcare - Server-Side Payment & Price Verification Endpoint
 *
 * Prevents client-side tampering of consultation prices, platform fees,
 * or promotional discounts by computing totals from the authoritative catalog.
 */

import { getFirestore } from 'firebase-admin/firestore';
import {
  isOriginAllowed,
  checkPersistentRateLimit,
  validateDoubleSubmitCsrf,
  verifyFirebaseIdTokenLocally,
  getFirebaseAdminApp,
} from '../llm.js';

const AUTHORITATIVE_FEES: Record<string, number> = {
  general_consultation: 1200,
  cardiology_consultation: 1500,
  telemedicine_visit: 800,
  emergency_triage: 1800,
};

const AUTHORITATIVE_COUPONS: Record<string, number> = {
  OLMERA10: 0.1,
  CAREFIRST: 0.15,
  SENIORCARE: 0.2,
};

export function validatePaymentMethodForBookingType(
  serviceKey: string,
  bookingType: string,
  paymentMethod: string
): { valid: boolean; error?: string } {
  const isTeleconsultation =
    serviceKey === 'telemedicine_visit' ||
    bookingType === 'tele-consultation' ||
    bookingType === 'teleconsultation' ||
    bookingType === 'telehealth';

  if (isTeleconsultation && paymentMethod === 'pay_at_hospital') {
    return {
      valid: false,
      error: 'Pay at Hospital is not available for Tele-consultation bookings. Please select an online payment method.',
    };
  }
  return { valid: true };
}

export default async function handler(req: any, res: any) {
  // CORS — same logic as /api/auth/rate-limit and /api/llm
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  const originPermitted = isOriginAllowed(origin);

  if (origin && !originPermitted) {
    return res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
  }
  if (originPermitted) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  /**
   * CSRF — Double-Submit Cookie Pattern (shared constant-time helper).
   */
  const csrfCheck = validateDoubleSubmitCsrf(req);
  if (!csrfCheck.valid) {
    return res.status(403).json({ error: csrfCheck.error || 'Missing or invalid CSRF token.' });
  }

  // Require authenticated Firebase ID token when Firebase is configured
  const firebaseApiKey = process.env.VITE_FIREBASE_API_KEY;
  if (firebaseApiKey && !firebaseApiKey.includes('Demo') && !firebaseApiKey.includes('placeholder')) {
    const authHeader = String(req.headers?.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    try {
      const verified = await verifyFirebaseIdTokenLocally(idToken);
      if (!verified) {
        return res.status(401).json({ error: 'Invalid or expired authentication token.' });
      }
    } catch (err: any) {
      console.error('[api/payments/verify] Firebase ID token verification failed:', err?.code || err?.message || err);
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  }

  // Authoritative server-side persistent rate limiting
  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  try {
    const rateStatus = await checkPersistentRateLimit(clientIp, 'payments');
    if (rateStatus.limited) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please wait before retrying.' });
    }
  } catch {
    return res.status(503).json({ error: 'Rate limiting service unavailable.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const serviceKey = typeof body.serviceKey === 'string' ? body.serviceKey : 'general_consultation';
    const bookingType = typeof body.bookingType === 'string' ? body.bookingType.trim().toLowerCase() : '';
    const paymentMethod = typeof body.paymentMethod === 'string' ? body.paymentMethod.trim().toLowerCase() : '';
    const couponCode = typeof body.couponCode === 'string' ? body.couponCode.trim().toUpperCase() : '';
    const claimedBase = Number(body.claimedBaseAmount);

    const doctorId = typeof body.doctorId === 'string' ? body.doctorId.trim() : '';
    const hospitalId = typeof body.hospitalId === 'string' ? body.hospitalId.trim() : '';
    const appointmentId = typeof body.appointmentId === 'string' ? body.appointmentId.trim() : '';

    const methodValidation = validatePaymentMethodForBookingType(serviceKey, bookingType, paymentMethod);
    if (!methodValidation.valid) {
      return res.status(400).json({
        valid: false,
        error: methodValidation.error,
      });
    }

    // Resolve authoritative fee from Firestore doctor/hospital/appointment record with safe fallback
    let baseAmount = AUTHORITATIVE_FEES[serviceKey] ?? 1200;
    try {
      const db = getFirestore(getFirebaseAdminApp());
      let resolvedDoctorId = doctorId;
      let resolvedHospitalId = hospitalId;

      if (!resolvedDoctorId && appointmentId) {
        const apptSnap = await db.collection('appointments').doc(appointmentId).get();
        if (apptSnap.exists) {
          const apptData = apptSnap.data();
          resolvedDoctorId = String(apptData?.doctor_id || '').trim();
          resolvedHospitalId = resolvedHospitalId || String(apptData?.hospital_id || '').trim();
        }
      }

      if (resolvedDoctorId) {
        const docSnap = await db.collection('doctors').doc(resolvedDoctorId).get();
        if (docSnap.exists) {
          const docData = docSnap.data() || {};
          const isTele =
            serviceKey === 'telemedicine_visit' ||
            bookingType === 'tele-consultation' ||
            bookingType === 'teleconsultation' ||
            bookingType === 'telehealth';
          const docFee = Number(
            isTele
              ? (docData.teleconsultation_fee ?? docData.fee ?? docData.consultation_fee)
              : (docData.fee ?? docData.consultation_fee)
          );
          if (Number.isFinite(docFee) && docFee >= 100) {
            baseAmount = docFee;
          }
        }
      } else if (resolvedHospitalId) {
        const hospSnap = await db.collection('hospitals').doc(resolvedHospitalId).get();
        if (hospSnap.exists) {
          const hospFee = Number(hospSnap.data()?.default_consultation_fee);
          if (Number.isFinite(hospFee) && hospFee >= 100) {
            baseAmount = hospFee;
          }
        }
      }
    } catch (err) {
      // Safe fallback to AUTHORITATIVE_FEES when Firestore Admin is unavailable.
      // Logged so that authoritative fee resolution silently falling back to the
      // static defaults can be diagnosed in production.
      console.warn('[payments/verify] Authoritative fee lookup failed; using static defaults:', err);
    }

    if (Number.isFinite(claimedBase) && claimedBase !== baseAmount) {
      return res.status(400).json({
        valid: false,
        error: 'Price integrity check failed. Client amount does not match authoritative schedule.',
      });
    }

    let discountRate = 0;
    if (couponCode) {
      if (AUTHORITATIVE_COUPONS[couponCode] === undefined) {
        return res.status(400).json({ valid: false, error: 'Invalid promotional code.' });
      }
      discountRate = AUTHORITATIVE_COUPONS[couponCode];
    }

    const discountAmount = Math.round(baseAmount * discountRate);
    const platformFee = 45;
    const totalDue = Math.max(100, baseAmount - discountAmount + platformFee);

    return res.status(200).json({
      valid: true,
      serviceKey,
      baseAmount,
      discountAmount,
      platformFee,
      totalDue,
    });
  } catch {
    return res.status(400).json({ valid: false, error: 'Invalid payment verification payload.' });
  }
}
