import React, { useMemo, useState } from 'react';
import {
  CreditCard,
  ShieldCheck,
  ArrowRight,
  CheckCircle2,
  Building2,
  Tag,
  Download,
  AlertCircle,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { jsPDF } from 'jspdf';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { maskEmail } from '../utils/masking';
import {
  getOrCreateCsrfToken,
  validateCsrfToken,
} from '../services/security/securityControls';

const PLATFORM_FEE_INR = 45;

interface ServerVerifiedPricing {
  valid: boolean;
  serviceKey: string;
  baseAmount: number;
  discountAmount: number;
  platformFee: number;
  totalDue: number;
  error?: string;
}

class PaymentApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'PaymentApiError';
    this.status = status;
  }
}

async function verifyPricingWithServer(params: {
  serviceKey: string;
  claimedBaseAmount: number;
  couponCode?: string;
  bookingType?: string;
  paymentMethod?: string;
  appointmentId?: string;
  doctorId?: string;
}): Promise<ServerVerifiedPricing> {
  const csrfToken = getOrCreateCsrfToken();
  if (!validateCsrfToken(csrfToken)) {
    throw new PaymentApiError('Security session expired. Please refresh the page and try again.', 403);
  }

  // Attach Firebase ID token so /api/payments/verify authenticates the caller in production.
  let idToken = '';
  if (auth.currentUser) {
    try {
      idToken = await auth.currentUser.getIdToken();
    } catch {
      throw new PaymentApiError('Your login session expired. Please sign in again.', 401);
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-CSRF-Token': csrfToken,
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }

  const response = await fetch('/api/payments/verify', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      serviceKey: params.serviceKey,
      claimedBaseAmount: params.claimedBaseAmount,
      ...(params.bookingType ? { bookingType: params.bookingType } : {}),
      ...(params.paymentMethod ? { paymentMethod: params.paymentMethod } : {}),
      ...(params.couponCode ? { couponCode: params.couponCode } : {}),
      ...(params.appointmentId ? { appointmentId: params.appointmentId } : {}),
      ...(params.doctorId ? { doctorId: params.doctorId } : {}),
    }),
  });

  const payload = (await response.json().catch(() => null)) as ServerVerifiedPricing | null;
  if (!response.ok || !payload?.valid || typeof payload.totalDue !== 'number') {
    const serverMessage =
      typeof payload?.error === 'string' && payload.error.trim().length > 0
        ? payload.error.trim()
        : response.status === 401
          ? 'Please sign in again to complete your payment.'
          : response.status === 429
            ? 'Too many payment attempts. Please wait a moment and try again.'
            : 'Unable to verify payment details right now. Please try again.';
    throw new PaymentApiError(serverMessage, response.status);
  }
  return payload;
}

function getSafePaymentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof PaymentApiError && error.message) {
    return error.message;
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  if (code === 'permission-denied') {
    return 'Unable to record this payment due to account permissions. Please sign in again.';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded') {
    return 'Network connection issue while recording payment. Please try again.';
  }
  return fallback;
}

interface PaymentPageProps {
  amount: number;
  appointmentId?: string;
  doctorId?: string;
  bookingType?: 'In-person' | 'Tele-consultation';
  onSuccess: () => void;
  onCancel: () => void;
}

export function PaymentPage({
  amount,
  appointmentId,
  doctorId,
  bookingType,
  onSuccess,
  onCancel,
}: PaymentPageProps) {
  const effectiveBookingType =
    bookingType ||
    (typeof sessionStorage !== 'undefined' &&
    sessionStorage.getItem('olmera_pending_booking_type') === 'Tele-consultation'
      ? 'Tele-consultation'
      : 'In-person');
  const effectiveAppointmentId =
    appointmentId ||
    (typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem('olmera_pending_appointment_id') || undefined
      : undefined);
  const effectiveDoctorId =
    doctorId ||
    (typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem('olmera_pending_doctor_id') || undefined
      : undefined);

  const isTeleconsultation = effectiveBookingType === 'Tele-consultation';
  const serviceKey = isTeleconsultation ? 'telemedicine_visit' : 'general_consultation';
  const serviceLabel = isTeleconsultation ? 'Tele-consultation' : 'General Consultation';

  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'upi' | 'netbanking' | 'pay_at_hospital'>('card');
  const [coupon, setCoupon] = useState('');
  const [couponError, setCouponError] = useState('');
  const [couponApplied, setCouponApplied] = useState('');
  const [discount, setDiscount] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [verifiedReceipt, setVerifiedReceipt] = useState<ServerVerifiedPricing | null>(null);

  // Card details state
  const [cardDetails, setCardDetails] = useState({
    number: '',
    expiry: '',
    cvv: '',
  });
  const [upiId, setUpiId] = useState('');

  const handleCouponChange = (val: string) => {
    const formatted = val.toUpperCase().replace(/[^A-Z0-9]/g, '');
    setCoupon(formatted);
    setCouponError('');
    if (couponApplied && formatted !== couponApplied) {
      setCouponApplied('');
      setDiscount(0);
    }
  };

  const handleCardNumberChange = (val: string) => {
    const formatted = val.replace(/\D/g, '').slice(0, 16);
    setCardDetails((prev) => ({ ...prev, number: formatted }));
    setFormError(null);
  };

  const handleExpiryChange = (val: string) => {
    let formatted = val.replace(/\D/g, '').slice(0, 4);
    if (formatted.length >= 2) {
      const month = parseInt(formatted.slice(0, 2), 10);
      if (month < 1 || month > 12) {
        formatted = formatted[0] === '0' || formatted[0] === '1' ? formatted[0] : '';
      } else {
        formatted = formatted.slice(0, 2) + '/' + formatted.slice(2);
      }
    }
    setCardDetails((prev) => ({ ...prev, expiry: formatted }));
    setFormError(null);
  };

  const handleCVVChange = (val: string) => {
    const formatted = val.replace(/\D/g, '').slice(0, 3);
    setCardDetails((prev) => ({ ...prev, cvv: formatted }));
    setFormError(null);
  };

  const validateExpiry = (expiry: string) => {
    if (expiry.length !== 5) return false;
    const [m, y] = expiry.split('/').map((n) => parseInt(n, 10));
    if (!m || !y) return false;
    const now = new Date();
    const currentYear = now.getFullYear() % 100;
    const currentMonth = now.getMonth() + 1;
    if (y < currentYear) return false;
    if (y === currentYear && m < currentMonth) return false;
    return true;
  };

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (isTeleconsultation && paymentMethod === 'pay_at_hospital') {
      setFormError('Pay at Hospital is not available for Tele-consultation bookings. Please select Card, UPI, or Net Banking.');
      setPaymentMethod('card');
      return;
    }

    if (paymentMethod === 'card') {
      if (cardDetails.number.length !== 16) {
        setFormError('Card number must be exactly 16 digits.');
        return;
      }
      if (!validateExpiry(cardDetails.expiry)) {
        setFormError('Please enter a valid, unexpired card expiry date (MM/YY).');
        return;
      }
      if (cardDetails.cvv.length !== 3) {
        setFormError('CVV must be exactly 3 digits.');
        return;
      }
    }

    if (paymentMethod === 'upi' && !upiId.includes('@')) {
      setFormError('Please enter a valid UPI ID (for example, name@upi).');
      return;
    }

    setLoading(true);
    try {
      const verifiedPricing = await verifyPricingWithServer({
        serviceKey,
        claimedBaseAmount: amount,
        couponCode: couponApplied || undefined,
        bookingType: effectiveBookingType,
        paymentMethod,
        appointmentId: effectiveAppointmentId,
        doctorId: effectiveDoctorId,
      });

      // Record transaction in Firestore using exclusively server-returned pricing.
      if (user) {
        await addDoc(collection(db, 'transactions'), {
          patient_id: user.uid,
          appointment_id: effectiveAppointmentId || null,
          amount: verifiedPricing.totalDue,
          base_amount: verifiedPricing.baseAmount,
          discount_amount: verifiedPricing.discountAmount,
          platform_fee: verifiedPricing.platformFee,
          date: serverTimestamp(),
          method:
            paymentMethod === 'card'
              ? 'Credit Card'
              : paymentMethod === 'upi'
                ? 'UPI'
                : paymentMethod === 'netbanking'
                  ? 'Net Banking'
                  : 'Pay at Hospital',
          status: paymentMethod === 'pay_at_hospital' ? 'pay-at-hospital' : 'paid',
          serviceName: serviceLabel,
          provider: 'Olmera Care Network',
        });
      }

      try {
        sessionStorage.removeItem('olmera_pending_booking_type');
        sessionStorage.removeItem('olmera_pending_appointment_id');
        sessionStorage.removeItem('olmera_pending_doctor_id');
      } catch {
        // Ignore storage errors
      }

      setVerifiedReceipt(verifiedPricing);
      setLoading(false);
      setSuccess(true);
    } catch (error) {
      console.error('Payment processing error:', error);
      setFormError(getSafePaymentErrorMessage(error, 'Error processing payment. Please try again.'));
      setLoading(false);
    }
  };

  const applyCoupon = async () => {
    setCouponError('');
    setFormError(null);
    const code = coupon.trim().toUpperCase();
    if (!code) return;
    try {
      const check = await verifyPricingWithServer({
        serviceKey,
        claimedBaseAmount: amount,
        couponCode: code,
        bookingType: effectiveBookingType,
        paymentMethod,
        appointmentId: effectiveAppointmentId,
        doctorId: effectiveDoctorId,
      });
      setDiscount(check.discountAmount);
      setCouponApplied(code);
    } catch (err) {
      setDiscount(0);
      setCouponApplied('');
      setCouponError(getSafePaymentErrorMessage(err, 'Invalid promotional code.'));
    }
  };

  const totalDue = useMemo(
    () => Math.max(100, amount - discount + PLATFORM_FEE_INR),
    [amount, discount]
  );

  const generateInvoicePDF = () => {
    const doc = new jsPDF();
    const dateStr = new Date().toLocaleDateString();
    const invoiceNum = Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
    const receiptBase = verifiedReceipt?.baseAmount ?? amount;
    const receiptDiscount = verifiedReceipt?.discountAmount ?? discount;
    const receiptPlatformFee = verifiedReceipt?.platformFee ?? PLATFORM_FEE_INR;
    const receiptTotal = verifiedReceipt?.totalDue ?? totalDue;

    doc.setFontSize(22);
    doc.setTextColor(12, 84, 77); // Deep Fern
    doc.text('Olmera Care Invoice', 20, 20);

    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.text(`Invoice #: OL-${invoiceNum}`, 150, 20);
    doc.text(`Date: ${dateStr}`, 150, 25);

    doc.setFontSize(12);
    doc.setTextColor(0);
    doc.text('Olmera Multispecialty Health Network', 20, 40);
    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.text('Main Road, Health City', 20, 45);
    doc.text('Careline: 1800-OLMERA (24/7 Verified Support)', 20, 50);

    doc.setFontSize(12);
    doc.setTextColor(0);
    doc.text('Patient Details:', 20, 70);
    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.text(`Name: ${user?.displayName || 'Valued Patient'}`, 20, 75);
    doc.text(`Email: ${maskEmail(user?.email)}`, 20, 80);

    doc.setDrawColor(200);
    doc.line(20, 90, 190, 90);

    doc.setFontSize(11);
    doc.setTextColor(0);
    doc.text('Service Description', 25, 100);
    doc.text('Amount', 160, 100);
    doc.line(20, 105, 190, 105);

    doc.setFontSize(10);
    doc.setTextColor(100);
    let y = 115;
    doc.text(`${serviceLabel} Fee`, 25, y);
    doc.text(`INR ${receiptBase.toLocaleString('en-IN')}.00`, 160, y);

    if (receiptDiscount > 0) {
      y += 10;
      doc.text('Discount Applied', 25, y);
      doc.text(`- INR ${receiptDiscount.toLocaleString('en-IN')}.00`, 160, y);
    }

    y += 10;
    doc.text('Platform Fee', 25, y);
    doc.text(`INR ${receiptPlatformFee.toLocaleString('en-IN')}.00`, 160, y);

    y += 10;
    doc.line(130, y, 190, y);
    y += 10;
    doc.setFontSize(12);
    doc.setTextColor(0);
    doc.text('Total Amount:', 130, y);
    doc.text(`INR ${receiptTotal.toLocaleString('en-IN')}.00`, 160, y);

    doc.setFontSize(10);
    doc.setTextColor(150);
    doc.text('Thank you for choosing Olmera. Care, quietly connected.', 105, 190, { align: 'center' });
    doc.text('This is a computer-generated invoice and does not require a signature.', 105, 195, { align: 'center' });

    doc.save(`Olmera_Invoice_${invoiceNum}.pdf`);
  };

  if (success) {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 animate-fadeIn">
        <div className="w-20 h-20 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-full flex items-center justify-center mb-6 border border-[var(--color-line)]">
          <CheckCircle2 size={44} aria-hidden="true" />
        </div>
        <h2 className="text-3xl font-display font-semibold text-[var(--color-ink)] mb-2">
          Payment Successful
        </h2>
        <p className="text-[var(--color-muted)] text-center max-w-md">
          Your {paymentMethod === 'pay_at_hospital' ? 'booking confirmation and invoice' : 'payment'} of{' '}
          <strong className="text-[var(--color-ink)]">
            ₹{(verifiedReceipt?.totalDue ?? totalDue).toLocaleString('en-IN')}
          </strong>{' '}
          has been recorded in INR.
        </p>

        <div className="mt-8 flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={generateInvoicePDF}
            className="btn-primary flex items-center gap-2 min-h-[44px] px-6 py-3 font-semibold"
          >
            <Download size={18} aria-hidden="true" />
            Download Invoice (PDF)
          </button>

          <button
            type="button"
            onClick={onSuccess}
            className="text-[var(--color-primary)] hover:underline font-semibold min-h-[44px] px-4"
          >
            Return to Dashboard
          </button>
        </div>

        <p className="text-sm text-[var(--color-muted)] mt-10">Thank you for your trust.</p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto animate-fadeIn">
      <div className="mb-8">
        <h2 className="text-3xl font-display font-semibold text-[var(--color-ink)] mb-2">Checkout</h2>
        <p className="text-[var(--color-muted)]">Complete your payment securely in Indian Rupees (INR).</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-2 space-y-5">
          <div className="card-olmera p-6">
            <h3 className="font-display font-semibold text-lg text-[var(--color-ink)] mb-5 flex items-center gap-2">
              <CreditCard size={20} className="text-[var(--color-primary)]" aria-hidden="true" />
              Payment Method
            </h3>

            {isTeleconsultation && (
              <div className="mb-4 p-3 rounded-xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] text-xs font-medium text-[var(--color-ink)]">
                Tele-consultation requires online payment. Pay at Hospital is unavailable for remote visits.
              </div>
            )}

            <div className="grid grid-cols-1 gap-3" role="radiogroup" aria-label="Payment method">
              {[
                { id: 'card', label: 'Credit / Debit Card', icon: CreditCard },
                { id: 'upi', label: 'UPI (GPay, PhonePe, etc.)', icon: ShieldCheck },
                { id: 'netbanking', label: 'Net Banking', icon: ArrowRight },
                ...(!isTeleconsultation
                  ? [{ id: 'pay_at_hospital', label: 'Pay at Hospital', icon: Building2 }]
                  : []),
              ].map((method) => {
                const selected = paymentMethod === method.id;
                return (
                  <button
                    key={method.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setPaymentMethod(method.id as typeof paymentMethod);
                      setFormError(null);
                    }}
                    className={`flex items-center justify-between min-h-[48px] p-4 rounded-xl border transition-colors text-left ${
                      selected
                        ? 'border-[var(--color-primary)] bg-[var(--color-primary-subtle)] text-[var(--color-ink)]'
                        : 'border-[var(--color-line)] bg-[var(--color-bg)] hover:border-[var(--color-primary)]/60 text-[var(--color-ink)]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <method.icon
                        size={20}
                        aria-hidden="true"
                        className={selected ? 'text-[var(--color-primary)]' : 'text-[var(--color-muted)]'}
                      />
                      <span className="font-semibold text-sm">{method.label}</span>
                    </div>
                    {selected && (
                      <div className="w-2.5 h-2.5 bg-[var(--color-primary)] rounded-full shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handlePayment} className="mt-7 space-y-5">
              {/* Discount Coupon */}
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
                <div>
                  <label
                    htmlFor="payment-coupon-input"
                    className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5"
                  >
                    Discount Coupon
                  </label>
                  <div className="relative">
                    <Tag
                      size={16}
                      aria-hidden="true"
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
                    />
                    <input
                      id="payment-coupon-input"
                      value={coupon}
                      onChange={(e) => handleCouponChange(e.target.value)}
                      placeholder="Enter code (e.g., OLMERA10)"
                      className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    />
                  </div>
                  {couponError && (
                    <p role="alert" className="text-[var(--color-rose)] text-xs font-medium mt-1.5">
                      {couponError}
                    </p>
                  )}
                  {couponApplied && !couponError && (
                    <p className="text-[var(--color-primary)] text-xs font-medium mt-1.5">
                      Coupon {couponApplied} applied (-₹{discount.toLocaleString('en-IN')}).
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={applyCoupon}
                  disabled={!coupon.trim()}
                  className="sm:self-end min-h-[44px] px-5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] font-semibold text-sm hover:border-[var(--color-primary)] disabled:opacity-50 transition-colors"
                >
                  Apply
                </button>
              </div>

              {paymentMethod === 'card' && (
                <>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="payment-card-number"
                      className="text-xs font-semibold text-[var(--color-muted)] uppercase tracking-wider block"
                    >
                      Card Number
                    </label>
                    <input
                      id="payment-card-number"
                      type="text"
                      inputMode="numeric"
                      autoComplete="cc-number"
                      value={cardDetails.number}
                      onChange={(e) => handleCardNumberChange(e.target.value)}
                      placeholder="XXXX XXXX XXXX XXXX"
                      className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="payment-card-expiry"
                        className="text-xs font-semibold text-[var(--color-muted)] uppercase tracking-wider block"
                      >
                        Expiry Date
                      </label>
                      <input
                        id="payment-card-expiry"
                        type="text"
                        inputMode="numeric"
                        autoComplete="cc-exp"
                        value={cardDetails.expiry}
                        onChange={(e) => handleExpiryChange(e.target.value)}
                        placeholder="MM/YY"
                        className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="payment-card-cvv"
                        className="text-xs font-semibold text-[var(--color-muted)] uppercase tracking-wider block"
                      >
                        CVV
                      </label>
                      <input
                        id="payment-card-cvv"
                        type="password"
                        inputMode="numeric"
                        autoComplete="cc-csc"
                        value={cardDetails.cvv}
                        onChange={(e) => handleCVVChange(e.target.value)}
                        placeholder="***"
                        className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                        required
                      />
                    </div>
                  </div>
                </>
              )}

              {paymentMethod === 'upi' && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="payment-upi-id"
                    className="text-xs font-semibold text-[var(--color-muted)] uppercase tracking-wider block"
                  >
                    UPI ID
                  </label>
                  <input
                    id="payment-upi-id"
                    type="text"
                    value={upiId}
                    onChange={(e) => {
                      setUpiId(e.target.value.trim());
                      setFormError(null);
                    }}
                    placeholder="yourname@upi"
                    className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    required
                  />
                </div>
              )}

              {paymentMethod === 'pay_at_hospital' && (
                <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[var(--color-ink)] text-sm">
                  Present this invoice at the hospital billing counter. No online payment required.
                </div>
              )}

              {formError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-700 dark:text-rose-200 text-sm flex items-start gap-2.5"
                >
                  <AlertCircle size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full btn-primary min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {loading ? (
                  <MedicareWaveLoader variant="button" text="Processing Payment..." />
                ) : (
                  <>
                    <span>
                      {paymentMethod === 'pay_at_hospital'
                        ? 'Confirm & Generate Invoice'
                        : `Pay ₹${totalDue.toLocaleString('en-IN')}`}
                    </span>
                    <ArrowRight size={18} aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="text-[var(--color-muted)] hover:text-[var(--color-ink)] text-sm font-medium min-h-[44px] px-2 transition-colors"
          >
            Cancel and return
          </button>
        </div>

        <div className="space-y-5">
          <div className="card-olmera p-6">
            <h3 className="font-display font-semibold text-lg text-[var(--color-ink)] mb-4">
              Order Summary
            </h3>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-[var(--color-muted)]">{serviceLabel} Fee</span>
                <span className="font-semibold text-[var(--color-ink)] tabular-nums">
                  ₹{amount.toLocaleString('en-IN')}
                </span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between gap-3">
                  <span className="text-[var(--color-muted)]">Discount</span>
                  <span className="font-semibold text-[var(--color-primary)] tabular-nums">
                    - ₹{discount.toLocaleString('en-IN')}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <span className="text-[var(--color-muted)]">Platform Fee</span>
                <span className="font-semibold text-[var(--color-ink)] tabular-nums">
                  ₹{PLATFORM_FEE_INR}
                </span>
              </div>
              <div className="pt-3 border-t border-[var(--color-line)] flex justify-between gap-3">
                <span className="font-semibold text-[var(--color-ink)]">Total</span>
                <span className="font-semibold text-[var(--color-primary)] tabular-nums">
                  ₹{totalDue.toLocaleString('en-IN')}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-start gap-3 p-4 bg-[var(--color-primary-subtle)] border border-[var(--color-line)] rounded-xl text-[var(--color-ink)] text-xs leading-relaxed">
            <ShieldCheck size={20} className="shrink-0 text-[var(--color-primary)] mt-0.5" aria-hidden="true" />
            <p>
              Your payment is verified server-side and encrypted in transit. All amounts are processed in{' '}
              <strong>INR</strong>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
