/**
 * Olmera Healthcare - Production Telephony Provider Adapter
 *
 * Supports Twilio SMS & Voice PSTN Call Bridging with:
 * - Virtual number masking (neither party sees the other's personal number)
 * - Automatic exponential-backoff retries on transient 429/5xx provider errors
 * - Fallback virtual number pool management
 * - Sandbox mode for automated E2E/CI testing when provider credentials are absent
 */

import * as crypto from 'node:crypto';

export type CanonicalCallStatus =
  | 'Connecting'
  | 'Ringing'
  | 'Ongoing'
  | 'Hold'
  | 'Completed'
  | 'Busy'
  | 'Declined'
  | 'Failed';

export interface SmsDispatchResult {
  delivered: boolean;
  provider: 'twilio' | 'sandbox';
  messageSid: string;
}

export interface BridgeCallRequest {
  fromVirtualNumber: string;
  initiatorPhoneE164: string;
  recipientPhoneE164: string;
  maxDurationSeconds: number;
  statusCallbackUrl: string;
  callId: string;
}

export interface BridgeCallResult {
  provider: 'twilio' | 'sandbox';
  providerCallSid: string;
  status: CanonicalCallStatus;
  virtualNumber: string;
}

const DEFAULT_VIRTUAL_POOL = [
  '+918045681001',
  '+918045681002',
  '+918045681003',
  '+918045681004',
  '+918045681005',
];

export function getConfiguredVirtualNumberPool(): string[] {
  const raw = process.env.TELEPHONY_VIRTUAL_NUMBER_POOL || '';
  const parsed = raw
    .split(',')
    .map(n => n.trim())
    .filter(n => /^\+[1-9]\d{7,14}$/.test(n));
  return parsed.length > 0 ? parsed : DEFAULT_VIRTUAL_POOL;
}

function getTwilioCreds(): { accountSid: string; authToken: string; smsFrom: string } | null {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const smsFrom = process.env.TWILIO_SMS_FROM?.trim() || getConfiguredVirtualNumberPool()[0];
  if (!accountSid || !authToken) return null;
  return { accountSid, authToken, smsFrom };
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status < 500 && res.status !== 429) {
        return res;
      }
      lastError = new Error(`Telephony provider HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    if (attempt < maxRetries) {
      await new Promise(resolve => setTimeout(resolve, 250 * Math.pow(2, attempt)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Telephony provider unavailable');
}

export async function sendVerificationSms(
  toE164: string,
  otpCode: string,
  ttlSeconds: number
): Promise<SmsDispatchResult> {
  const creds = getTwilioCreds();
  if (!creds) {
    if ((process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') && process.env.TELEPHONY_ALLOW_SANDBOX !== 'true') {
      throw new Error('SMS telephony provider credentials are not configured.');
    }
    return {
      delivered: true,
      provider: 'sandbox',
      messageSid: `SM_SANDBOX_${crypto.randomBytes(6).toString('hex')}`,
    };
  }

  const body = new URLSearchParams({
    To: toE164,
    From: creds.smsFrom,
    Body: `Olmera Doctor Verification Code: ${otpCode}. Valid for ${Math.ceil(ttlSeconds / 60)} minutes. Do not share this code.`,
  });

  const authHeader = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64');
  const res = await fetchWithRetry(
    `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    }
  );

  if (!res.ok) {
    throw new Error('Unable to deliver verification SMS. Please check the number and retry.');
  }
  const data = (await res.json()) as { sid?: string };
  return {
    delivered: true,
    provider: 'twilio',
    messageSid: data.sid || `SM_${Date.now()}`,
  };
}

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Initiates a number-masked PSTN voice bridge:
 * 1. Calls the initiator from the disposable virtual number.
 * 2. Upon answer, TwiML <Dial callerId="virtualNumber"> bridges to the recipient's real number.
 * Neither device screen ever sees the other party's personal phone number.
 */
export async function initiateMaskedBridgeCall(
  req: BridgeCallRequest
): Promise<BridgeCallResult> {
  const creds = getTwilioCreds();
  if (!creds) {
    if ((process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') && process.env.TELEPHONY_ALLOW_SANDBOX !== 'true') {
      throw new Error('Voice telephony provider credentials are not configured.');
    }
    return {
      provider: 'sandbox',
      providerCallSid: `CA_SANDBOX_${crypto.randomBytes(8).toString('hex')}`,
      status: 'Connecting',
      virtualNumber: req.fromVirtualNumber,
    };
  }

  const callbackUrl = `${req.statusCallbackUrl}?callId=${encodeURIComponent(req.callId)}`;
  const twiml = [
    '<Response>',
    `<Dial callerId="${escapeXml(req.fromVirtualNumber)}" timeLimit="${escapeXml(req.maxDurationSeconds)}" answerOnBridge="true">`,
    `<Number statusCallback="${escapeXml(callbackUrl)}" statusCallbackEvent="initiated ringing answered completed">${escapeXml(req.recipientPhoneE164)}</Number>`,
    '</Dial>',
    '</Response>',
  ].join('');

  const body = new URLSearchParams({
    To: req.initiatorPhoneE164,
    From: req.fromVirtualNumber,
    Twiml: twiml,
    TimeLimit: String(req.maxDurationSeconds),
    StatusCallback: `${req.statusCallbackUrl}?callId=${encodeURIComponent(req.callId)}`,
    StatusCallbackEvent: 'initiated ringing answered completed',
  });

  const authHeader = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64');
  const res = await fetchWithRetry(
    `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Calls.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    }
  );

  if (!res.ok) {
    throw new Error('Voice call connection could not be established.');
  }

  const data = (await res.json()) as { sid?: string };
  return {
    provider: 'twilio',
    providerCallSid: data.sid || `CA_${Date.now()}`,
    status: 'Connecting',
    virtualNumber: req.fromVirtualNumber,
  };
}

export async function updateActiveProviderCall(
  providerCallSid: string,
  action: 'hold' | 'resume' | 'end'
): Promise<void> {
  const creds = getTwilioCreds();
  if (!creds || providerCallSid.startsWith('CA_SANDBOX_')) {
    return;
  }

  const authHeader = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64');
  const params = new URLSearchParams();
  if (action === 'end') {
    params.set('Status', 'completed');
  } else if (action === 'hold') {
    params.set(
      'Twiml',
      '<Response><Say voice="alice">Your Olmera consultation call is on hold. Please stay on the line.</Say><Pause length="60"/></Response>'
    );
  }

  const res = await fetchWithRetry(
    `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Calls/${encodeURIComponent(providerCallSid)}.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    }
  );

  if (!res.ok) {
    throw new Error('Failed to update call status');
  }
}

export function mapProviderStatusToCanonical(providerStatus: string): CanonicalCallStatus {
  switch ((providerStatus || '').toLowerCase()) {
    case 'queued':
    case 'initiated':
      return 'Connecting';
    case 'ringing':
      return 'Ringing';
    case 'in-progress':
    case 'answered':
      return 'Ongoing';
    case 'completed':
      return 'Completed';
    case 'busy':
      return 'Busy';
    case 'no-answer':
    case 'canceled':
      return 'Declined';
    case 'failed':
    default:
      return 'Failed';
  }
}

export function verifyTwilioSignature(
  fullUrl: string,
  params: Record<string, string>,
  signatureHeader: string
): boolean {
  const creds = getTwilioCreds();
  if (!creds) {
    return process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1';
  }
  if (!signatureHeader) return false;

  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  const expected = crypto
    .createHmac('sha1', creds.authToken)
    .update(Buffer.from(data, 'utf-8'))
    .digest('base64');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
