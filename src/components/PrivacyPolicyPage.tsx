import React from 'react';
import { ShieldCheck, Lock, FileText, Mail } from 'lucide-react';

export function PrivacyPolicyPage() {
  return (
    <article className="max-w-4xl mx-auto py-8 sm:py-12 space-y-8 font-ui text-[var(--color-ink)]">
      <header className="space-y-3 border-b border-[var(--color-line)] pb-6">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] text-xs font-semibold">
          <ShieldCheck size={14} aria-hidden="true" />
          Privacy &amp; Clinical Data Charter
        </span>
        <h1 className="font-display text-3xl sm:text-4xl font-semibold text-[var(--color-ink)]">
          Privacy Policy
        </h1>
        <p className="text-sm text-[var(--color-muted)]">
          Effective date: January 1, 2027 · Applies to Olmera Healthcare (www.olmerahealthcare.com)
        </p>
      </header>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold flex items-center gap-2">
          <Lock size={18} className="text-[var(--color-primary)]" aria-hidden="true" />
          1. Information We Collect
        </h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          We collect only the information needed to provide healthcare coordination: account identity details (name, email, phone, role), patient profile data you enter voluntarily (age, blood group, allergies, emergency contact), appointment scheduling records, uploaded diagnostic reports, approved prescriptions, vitals you choose to record, and care team messages.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold flex items-center gap-2">
          <FileText size={18} className="text-[var(--color-primary)]" aria-hidden="true" />
          2. How We Use &amp; Protect Your Data
        </h2>
        <ul className="list-disc pl-5 space-y-2 text-sm text-[var(--color-muted)] leading-relaxed">
          <li>All traffic is protected via HTTPS with strict transport security (HSTS).</li>
          <li>Access to patient records, appointments, prescriptions, and care team threads is restricted by authenticated role-based access rules.</li>
          <li>We do not sell personal or health information or use clinical records for third-party advertising.</li>
          <li>AI features redact obvious personal identifiers before sending prompts to external reasoning services where applicable. Note that client-side end-to-end encryption for Care Team Chat is currently suspended while a replacement layer is being prepared; existing legacy encrypted threads remain preserved.</li>
        </ul>
      </section>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold">3. Your Choices &amp; Rights</h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          You may view, update, export, or request deletion of your profile and uploaded records at any time. Consent authorizations for cross-hospital sharing can be revoked from your Patient Portal. For regulatory inquiries or grievance redressal under applicable healthcare and data-protection laws (including India&apos;s DPDP Act), contact us directly.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-2">
        <h2 className="font-display text-xl font-semibold flex items-center gap-2">
          <Mail size={18} className="text-[var(--color-primary)]" aria-hidden="true" />
          4. Privacy Contact &amp; Grievance Desk
        </h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          Email: <a href="mailto:support@olmerahealthcare.com" className="text-[var(--color-primary)] font-semibold hover:underline">support@olmerahealthcare.com</a>
        </p>
        <p className="text-xs text-[var(--color-muted)]">
          For medical emergencies, do not email — dial <strong>108</strong> immediately.
        </p>
      </section>
    </article>
  );
}
