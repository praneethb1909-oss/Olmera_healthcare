import React from 'react';
import { FileCheck2, AlertCircle } from 'lucide-react';

export function TermsOfServicePage() {
  return (
    <article className="max-w-4xl mx-auto py-8 sm:py-12 space-y-8 font-ui text-[var(--color-ink)]">
      <header className="space-y-3 border-b border-[var(--color-line)] pb-6">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] text-xs font-semibold">
          <FileCheck2 size={14} aria-hidden="true" />
          Platform Terms
        </span>
        <h1 className="font-display text-3xl sm:text-4xl font-semibold text-[var(--color-ink)]">
          Terms of Service
        </h1>
        <p className="text-sm text-[var(--color-muted)]">
          Effective date: January 1, 2027 · Applies to Olmera Healthcare (www.olmerahealthcare.com)
        </p>
      </header>

      <section className="card-olmera p-6 space-y-3 border-l-4 border-l-[var(--color-rose)]">
        <h2 className="font-display text-lg font-semibold flex items-center gap-2 text-[var(--color-ink)]">
          <AlertCircle size={18} className="text-[var(--color-rose)]" aria-hidden="true" />
          Medical Emergency Notice
        </h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          Olmera Healthcare is a coordination and clinical-workflow platform, not an emergency room. If you experience chest pain, difficulty breathing, severe bleeding, stroke symptoms, or any life-threatening emergency, dial <strong>108</strong> immediately or visit the nearest emergency department.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold">1. Eligibility &amp; Accounts</h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          You are responsible for maintaining accurate account information and safeguarding your login credentials. Clinical roles (Doctors, Lab Staff, Pharmacists, and Administrators) require verification and approval by authorized administrators before gaining portal access.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold">2. Clinical Advice &amp; AI Assistance</h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          Automated tools — including OCR prescription extraction, symptom guidance, and the AI Doctor Assistant — are provided solely for workflow and informational support. All medical decisions, diagnoses, and prescriptions must be verified by a licensed healthcare professional.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold">3. Acceptable Use</h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          You agree not to attempt unauthorized access to another user&apos;s records, upload unlawful or malicious files, impersonate clinical personnel, or interfere with platform availability.
        </p>
      </section>

      <section className="card-olmera p-6 space-y-2">
        <h2 className="font-display text-xl font-semibold">4. Contact</h2>
        <p className="text-sm text-[var(--color-muted)] leading-relaxed">
          Questions about these terms may be sent to{' '}
          <a href="mailto:support@olmerahealthcare.com" className="text-[var(--color-primary)] font-semibold hover:underline">
            support@olmerahealthcare.com
          </a>.
        </p>
      </section>
    </article>
  );
}
