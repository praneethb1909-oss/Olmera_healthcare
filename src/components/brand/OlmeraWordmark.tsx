import React from 'react';
import logoMarkDark from '../../../brand/assets/logo-mark-dark-on-light.svg';
import logoMarkLight from '../../../brand/assets/logo-mark-light-on-dark.svg';

interface OlmeraWordmarkProps {
  className?: string;
  variant?: 'auto' | 'light' | 'dark';
}

export function OlmeraWordmark({ className = 'h-8 w-auto', variant = 'auto' }: OlmeraWordmarkProps) {
  const isLight = variant === 'light';
  const isDark = variant === 'dark';

  return (
    <div
      className={`inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap select-none ${className}`}
      aria-label="Olmera Healthcare"
    >
      {isLight ? (
        <img src={logoMarkLight} alt="" aria-hidden="true" className="h-full w-auto shrink-0 block" />
      ) : isDark ? (
        <img src={logoMarkDark} alt="" aria-hidden="true" className="h-full w-auto shrink-0 block" />
      ) : (
        <>
          <img src={logoMarkDark} alt="" aria-hidden="true" className="h-full w-auto shrink-0 block dark:hidden" />
          <img src={logoMarkLight} alt="" aria-hidden="true" className="h-full w-auto shrink-0 hidden dark:block" />
        </>
      )}

      <span className="inline-flex flex-col justify-center leading-none">
        <span
          className={`text-[1.35rem] font-semibold italic tracking-tight leading-[0.95] ${
            isLight
              ? 'text-[#F4EFE6]'
              : isDark
                ? 'text-[#10201E]'
                : 'text-[var(--color-ink)]'
          }`}
          style={{ fontFamily: 'var(--font-wordmark)' }}
        >
          Olmera
        </span>
        <span
          className={`text-[0.5625rem] font-semibold uppercase tracking-[0.24em] leading-none font-ui ${
            isLight
              ? 'text-[#CFE3DD]'
              : isDark
                ? 'text-[#4D5E5A]'
                : 'text-[var(--color-muted)]'
          }`}
        >
          Healthcare
        </span>
      </span>
    </div>
  );
}
