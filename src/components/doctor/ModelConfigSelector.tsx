import React, { useEffect, useState } from 'react';
import { Check, Cpu, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  FALLBACK_ENGINE_ID,
  PRIMARY_MEDICAL_MODEL_ID,
  getModelDescriptor,
  listChatCapableModels,
  listSupportingModels,
} from '../../services/ai/llm/modelCatalog';
import {
  DEFAULT_MODEL_CONFIGURATION,
  loadModelConfiguration,
  saveModelConfiguration,
  syncModelConfiguration,
  type ModelConfiguration,
} from '../../services/ai/llm/modelSelectionService';
import {
  listModelVersions,
  requestTrainingRun,
} from '../../services/ai/training/continuousTrainingPipeline';
import type { ModelVersion } from '../../services/ai/training/trainingTypes';

interface ModelConfigSelectorProps {
  /** Called whenever the clinician saves a new configuration. */
  onConfigurationChange?: (config: ModelConfiguration) => void;
}

const PRIMARY_OPTIONS = listChatCapableModels().filter(
  (m) => m.id !== FALLBACK_ENGINE_ID
);
const SUPPORTING_OPTIONS = listSupportingModels();
const FALLBACK_DESCRIPTOR = getModelDescriptor(FALLBACK_ENGINE_ID);

/**
 * User-facing model configuration selector for the AI Doctor Assistant.
 *
 * Lets a clinician choose the Primary Medical LLM and which supporting
 * multimodal/general/predictive models participate in the answer fleet. The
 * offline fallback engine is fixed (never removable) so the assistant always
 * has a safe, non-fabricated path, and it is the model the continuous training
 * pipeline iteratively improves.
 */
export function ModelConfigSelector({ onConfigurationChange }: ModelConfigSelectorProps) {
  const [config, setConfig] = useState<ModelConfiguration>(() => loadModelConfiguration());
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [versions, setVersions] = useState<ModelVersion[]>([]);
  const [training, setTraining] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const synced = await syncModelConfiguration();
        if (!cancelled) setConfig(synced);
      } catch {
        // local cache already applied
      }
      try {
        const list = await listModelVersions(5);
        if (!cancelled) setVersions(list);
      } catch {
        // offline
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeVersion = versions.find((v) => v.status === 'active');

  const toggleSupporting = (id: string) => {
    setSaved(false);
    setConfig((prev) => {
      const enabled = prev.supportingModelIds.includes(id);
      return {
        ...prev,
        supportingModelIds: enabled
          ? prev.supportingModelIds.filter((x) => x !== id)
          : [...prev.supportingModelIds, id],
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const persisted = await saveModelConfiguration(config);
      setConfig(persisted);
      setSaved(true);
      onConfigurationChange?.(persisted);
      setTimeout(() => setSaved(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setSaved(false);
    setConfig({ ...DEFAULT_MODEL_CONFIGURATION });
    onConfigurationChange?.({ ...DEFAULT_MODEL_CONFIGURATION });
  };

  const handleTrainNow = async () => {
    setTraining(true);
    try {
      const version = await requestTrainingRun();
      if (version) setVersions((prev) => [version, ...prev].slice(0, 5));
    } finally {
      setTraining(false);
    }
  };

  const primaryDescriptor = getModelDescriptor(config.primaryModelId);

  return (
    <section
      aria-label="AI model configuration"
      className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 sm:p-5 space-y-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-9 h-9 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] inline-flex items-center justify-center shrink-0">
            <Cpu size={17} aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-display text-base font-semibold text-[var(--color-ink)]">
              Model configuration
            </h2>
            <p className="text-[11px] text-[var(--color-muted)]">
              Choose which models answer your questions. The offline engine is always the fallback.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-2 rounded-xl text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            {saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            {saved ? 'Saved' : 'Save'}
          </button>
        </div>
      </header>

      {/* Primary Medical LLM */}
      <fieldset className="space-y-2">
        <legend className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
          Primary medical model
        </legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {PRIMARY_OPTIONS.map((model) => {
            const selected = model.id === config.primaryModelId;
            return (
              <button
                key={model.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  setSaved(false);
                  setConfig((prev) => ({ ...prev, primaryModelId: model.id }));
                }}
                className={`text-left p-3 rounded-xl border transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                  selected
                    ? 'border-[var(--color-primary)] bg-[var(--color-primary-subtle)]'
                    : 'border-[var(--color-line)] hover:bg-[var(--color-surface-subtle)]'
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--color-ink)]">{model.label}</span>
                  {selected && <Check size={15} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />}
                </span>
                <span className="block text-[11px] text-[var(--color-muted)] mt-0.5 leading-snug">{model.summary}</span>
              </button>
            );
          })}
        </div>
        {primaryDescriptor && (
          <p className="text-[11px] text-[var(--color-muted)]">
            Answers start with <span className="font-semibold text-[var(--color-ink)]">{primaryDescriptor.label}</span>
            {PRIMARY_MEDICAL_MODEL_ID === primaryDescriptor.id ? ' (recommended default).' : '.'}
          </p>
        )}
      </fieldset>

      {/* Supporting models */}
      <fieldset className="space-y-2">
        <legend className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
          Supporting models
        </legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {SUPPORTING_OPTIONS.map((model) => {
            const enabled = config.supportingModelIds.includes(model.id);
            return (
              <label
                key={model.id}
                className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors min-h-[44px] ${
                  enabled
                    ? 'border-[var(--color-primary)] bg-[var(--color-primary-subtle)]'
                    : 'border-[var(--color-line)] hover:bg-[var(--color-surface-subtle)]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={() => toggleSupporting(model.id)}
                  className="mt-0.5 h-4 w-4 accent-[var(--color-primary)] shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--color-ink)]">
                    {model.label}
                    {!model.chatCapable && (
                      <span className="ml-1.5 text-[10px] font-medium text-[var(--color-muted)]">structured-data only</span>
                    )}
                  </span>
                  <span className="block text-[11px] text-[var(--color-muted)] mt-0.5 leading-snug">{model.summary}</span>
                </span>
              </label>
            );
          })}
        </div>

        <label className="flex items-center gap-2.5 pt-1 min-h-[44px] cursor-pointer">
          <input
            type="checkbox"
            checked={config.autoRoute}
            onChange={(e) => {
              setSaved(false);
              setConfig((prev) => ({ ...prev, autoRoute: e.target.checked }));
            }}
            className="h-4 w-4 accent-[var(--color-primary)] shrink-0"
          />
          <span className="text-xs text-[var(--color-ink)]">
            Automatically fall through to the next model if one is unavailable
          </span>
        </label>
      </fieldset>

      {/* Fixed offline fallback */}
      <div className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
        <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--color-ink)]">
            Offline fallback: {FALLBACK_DESCRIPTOR?.label || FALLBACK_ENGINE_ID}
          </p>
          <p className="text-[11px] text-[var(--color-muted)] leading-snug">
            Always available, never fabricated. It is continuously improved from de-identified outcomes of the models above.
          </p>
        </div>
      </div>

      {/* Continuous training status */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--color-line)]">
        <div className="text-[11px] text-[var(--color-muted)]">
          <span className="font-semibold text-[var(--color-ink)]">Continuous training: </span>
          {activeVersion
            ? `v${activeVersion.version} active · ${activeVersion.metrics?.samplesUsed ?? 0} samples`
            : 'learning from each consultation in the background'}
        </div>
        <button
          type="button"
          onClick={handleTrainNow}
          disabled={training}
          className="px-3 py-2 rounded-xl text-xs font-semibold text-[var(--color-primary)] border border-[var(--color-line)] hover:bg-[var(--color-primary-subtle)] inline-flex items-center gap-1.5 min-h-[44px] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
        >
          {training ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
          Improve engine now
        </button>
      </div>
    </section>
  );
}

export default ModelConfigSelector;
