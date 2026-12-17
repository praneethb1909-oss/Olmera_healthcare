import { LabBiomarker } from '../../services/ai/reportExtractor';

interface Biomarker3DOrbitSceneProps {
  biomarkers: LabBiomarker[];
  selectedIndex: number;
  onSelectBiomarker: (index: number) => void;
}

/**
 * Interactive orbital biomarker visualizer in Olmera's Deep Fern, Mist,
 * Parchment, and Signal Coral design system.
 */
export function Biomarker3DOrbitScene({
  biomarkers,
  selectedIndex,
  onSelectBiomarker,
}: Biomarker3DOrbitSceneProps) {
  const normalCount = biomarkers.filter((b) => b.status === 'normal').length;
  const stabilityScore =
    biomarkers.length > 0 ? Math.round((normalCount / biomarkers.length) * 100) : 100;

  return (
    <div
      className="relative w-full h-72 sm:h-80 rounded-[18px] border border-[var(--color-line)] bg-[var(--color-surface-subtle)] overflow-hidden flex items-center justify-center select-none"
      aria-label="Interactive Biomarker Visualization"
    >
      {/* Subtle radial backdrop */}
      <div
        className="absolute inset-0 pointer-events-none opacity-60"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, var(--color-primary-subtle) 0%, transparent 68%)',
        }}
      />

      {/* Orbital Stage */}
      <div className="relative w-64 h-64 flex items-center justify-center">
        {/* Outer Orbital Ring */}
        <div className="absolute w-56 h-56 rounded-full border border-dashed border-[var(--color-primary)]/40" />

        {/* Secondary Ring */}
        <div className="absolute w-44 h-44 rounded-full border border-[var(--color-mist)]" />

        {/* Central Stability Core */}
        <div className="relative w-28 h-28 rounded-full bg-[var(--color-surface)] border-2 border-[var(--color-primary)] flex flex-col items-center justify-center shadow-lg z-10">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--color-muted)] font-ui">
            Stability
          </span>
          <span className="font-display text-3xl font-semibold text-[var(--color-ink)] leading-none mt-1">
            {biomarkers.length > 0 ? `${stabilityScore}%` : '—'}
          </span>
          <span className="text-[10px] text-[var(--color-primary)] font-medium mt-1 font-ui">
            {biomarkers.length > 0 ? `${normalCount}/${biomarkers.length} Optimal` : 'No Labs Yet'}
          </span>
        </div>

        {/* Orbiting Interactive Biomarker Nodes */}
        {biomarkers.slice(0, 6).map((b, idx) => {
          const total = Math.min(biomarkers.length, 6);
          const angle = (idx / Math.max(total, 1)) * Math.PI * 2 - Math.PI / 2;
          const radius = 104;
          const x = Math.cos(angle) * radius;
          const y = Math.sin(angle) * radius * 0.72;
          const isSelected = idx === selectedIndex;
          const isOut = b.status !== 'normal';

          return (
            <button
              key={`${b.testName}-${idx}`}
              type="button"
              onClick={() => onSelectBiomarker(idx)}
              style={{
                transform: `translate(${x}px, ${y}px)`,
              }}
              className={`absolute min-h-[44px] px-3 py-1.5 rounded-[12px] border text-left transition-all duration-200 cursor-pointer flex items-center gap-2 shadow-sm z-20 ${
                isSelected
                  ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)] scale-105'
                  : 'bg-[var(--color-surface)] text-[var(--color-ink)] border-[var(--color-line)] hover:border-[var(--color-primary)]'
              }`}
              title={`Inspect ${b.testName}`}
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  backgroundColor: isOut ? 'var(--color-accent)' : 'var(--color-primary)',
                }}
              />
              <span className="text-xs font-semibold font-ui whitespace-nowrap">
                {b.testName.split(' ').slice(0, 2).join(' ')}
              </span>
              <span
                className={`text-[11px] font-mono ${
                  isSelected ? 'text-white/90' : 'text-[var(--color-muted)]'
                }`}
              >
                {b.value}
              </span>
            </button>
          );
        })}
      </div>

      {/* Bottom-left subtle interaction hint */}
      {biomarkers.length > 0 && (
        <div className="absolute bottom-3 left-4 text-[11px] text-[var(--color-muted)] font-ui">
          Click any biomarker node to inspect reference ranges
        </div>
      )}
    </div>
  );
}
