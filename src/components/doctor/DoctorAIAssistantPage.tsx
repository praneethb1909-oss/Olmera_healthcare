import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Bot,
  Plus,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  FileText,
  Trash2,
  Paperclip,
  Download,
  Lock,
  CheckCircle2,
  Check,
  Copy,
  X,
  Image as ImageIcon,
  Video,
  FileSpreadsheet,
  AlertTriangle,
  HelpCircle,
  Eye,
  Settings,
  ChevronDown,
  Mic,
  MicOff,
  ArrowUp,
  Folder,
  Loader2,
  Cpu,
  RotateCcw,
  Stethoscope,
  Activity,
  FlaskConical,
  Pill,
  BookOpen,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  CLINICAL_DISCLAIMER,
  ClinicalFileCategory,
  ClinicalUploadProgress,
  DeepResearchAnalysis,
  DoctorAssistantFile,
  decryptClinicalFileDataUrl,
  processClinicalFileUpload,
  runDeepResearchAnalysis,
} from '../../services/ai/doctorAssistantEngine';
import { ModelConfigSelector } from './ModelConfigSelector';
import { getModelDescriptor } from '../../services/ai/llm/modelCatalog';
import {
  loadModelConfiguration,
  syncModelConfiguration,
  type ModelConfiguration,
} from '../../services/ai/llm/modelSelectionService';

export type DoctorLLMFile = DoctorAssistantFile;

type ResearchMode = 'Custom' | 'Deep Research' | 'Lab Correlation';
type AgentPersona = 'Clinical Agent' | 'Diagnostic Review' | 'Triage Assist';

interface LLMMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachedFileNames?: string[];
  analysis?: DeepResearchAnalysis;
  isError?: boolean;
  retryPrompt?: string;
  timestamp: string;
}

interface LLMThread {
  id: string;
  title: string;
  updatedAt: string;
  messages: LLMMessage[];
}

const FILES_STORAGE_KEY = 'olmera_doctor_llm_files_v2';
const THREADS_STORAGE_KEY = 'olmera_doctor_llm_threads_v2';

const SLASH_COMMANDS: Array<{ cmd: string; label: string; template: string }> = [
  {
    cmd: '/deep-research',
    label: 'Deep Research Synthesis',
    template:
      'Run deep clinical research across all attached files, correlate abnormal biomarkers, and highlight data gaps.',
  },
  {
    cmd: '/lab-correlation',
    label: 'Lab & Medication Correlation',
    template:
      'Correlate uploaded laboratory values with active medications and renal/hepatic safety considerations.',
  },
  {
    cmd: '/differential',
    label: 'Differential Diagnosis',
    template:
      'Synthesize a structured differential diagnosis and confirmatory diagnostic plan based on the attached clinical records.',
  },
  {
    cmd: '/red-flags',
    label: 'Acute Red-Flag Screen',
    template:
      'Screen presenting symptoms and vitals for emergency red flags and outline immediate triage stabilization steps.',
  },
];

const QUICK_STARTERS: Array<{
  title: string;
  subtitle: string;
  mode: ResearchMode;
  persona: AgentPersona;
  prompt: string;
  icon: typeof Activity;
}> = [
  {
    title: 'Chest Pain Triage',
    subtitle: 'ACS/PE differential & urgent workup',
    mode: 'Deep Research',
    persona: 'Triage Assist',
    prompt:
      '62M with substernal chest pain radiating to left arm, dyspnea, diaphoresis, BP 162/98, HR 112, SpO2 92%. Provide urgent triage, differential, and immediate workup.',
    icon: Activity,
  },
  {
    title: 'Diabetes & Renal Labs',
    subtitle: 'HbA1c, eGFR & metformin safety',
    mode: 'Lab Correlation',
    persona: 'Diagnostic Review',
    prompt:
      'Review HbA1c 9.2%, Serum Creatinine 2.4 mg/dL, eGFR 34 mL/min/1.73m2 in a patient taking metformin 1000mg BID. Outline renal-safe adjustments and follow-up labs.',
    icon: FlaskConical,
  },
  {
    title: 'Allergy & Rx Check',
    subtitle: 'Empiric choice with penicillin allergy',
    mode: 'Custom',
    persona: 'Clinical Agent',
    prompt:
      '42F presenting with fever 101.6F, productive cough, and focal crackles; documented severe penicillin allergy. Recommend allergy-safe workup and guideline-aligned therapy considerations.',
    icon: Pill,
  },
  {
    title: 'Post-Visit Differential',
    subtitle: 'Structured synthesis & data gaps',
    mode: 'Deep Research',
    persona: 'Diagnostic Review',
    prompt:
      'Synthesize a concise differential diagnosis, confirmatory testing plan, and missing history items for persistent fatigue, myalgia, and low-grade fever over 5 days.',
    icon: Stethoscope,
  },
];

const DEFAULT_THREADS: LLMThread[] = [
  {
    id: 'llm-thread-1',
    title: 'Clinical Research Workspace',
    updatedAt: new Date().toISOString(),
    messages: [
      {
        id: 'msg-welcome',
        role: 'assistant',
        content:
          'Submit clinical notes, symptoms, lab PDFs, images, or video transcripts using + or @. Responses return direct clinical insights, differential diagnoses, treatment recommendations, and cited guidelines with zero filler.',
        timestamp: new Date().toISOString(),
      },
    ],
  },
];

function loadStoredFiles(): DoctorAssistantFile[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(FILES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

function loadStoredThreads(): LLMThread[] {
  if (typeof localStorage === 'undefined') return DEFAULT_THREADS;
  try {
    const raw = localStorage.getItem(THREADS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_THREADS;
}

function getCategoryIcon(category: ClinicalFileCategory) {
  switch (category) {
    case 'image':
      return <ImageIcon size={14} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />;
    case 'video':
      return <Video size={14} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />;
    case 'pdf':
      return <FileSpreadsheet size={14} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />;
    default:
      return <FileText size={14} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />;
  }
}

function modelLabelFor(analysis?: DeepResearchAnalysis): string {
  const id = analysis?.answerModelId || analysis?.modelUsed;
  if (!id) return 'Olmera engine';
  return getModelDescriptor(id)?.label || id;
}

function severityPillClass(severity: string): string {
  if (severity === 'critical') {
    return 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/35 dark:text-rose-200';
  }
  return 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200';
}

export function DoctorAIAssistantPage() {
  const { user, role } = useAuth();
  const isAuthorized = role === 'doctor' || role === 'admin';
  const actorEmail = (user?.email || 'doctor@olmera.health').trim().toLowerCase();

  const [files, setFiles] = useState<DoctorAssistantFile[]>(loadStoredFiles);
  const [threads, setThreads] = useState<LLMThread[]>(loadStoredThreads);
  const [selectedThreadId, setSelectedThreadId] = useState<string>(
    () => loadStoredThreads()[0]?.id || 'llm-thread-1'
  );
  const [attachedFileIds, setAttachedFileIds] = useState<string[]>([]);
  const [draftMessage, setDraftMessage] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileToast, setFileToast] = useState<string | null>(null);
  const [uploadProgressList, setUploadProgressList] = useState<ClinicalUploadProgress[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ClinicalFileCategory>('all');
  const [inspectingFileId, setInspectingFileId] = useState<string | null>(null);
  const [showVaultDrawer, setShowVaultDrawer] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [showModelPanel, setShowModelPanel] = useState(false);
  const [modelConfig, setModelConfig] = useState<ModelConfiguration>(() => loadModelConfiguration());

  const [researchMode, setResearchMode] = useState<ResearchMode>('Deep Research');
  const [agentPersona, setAgentPersona] = useState<AgentPersona>('Clinical Agent');
  const [openMenu, setOpenMenu] = useState<'mode' | 'agent' | 'context' | 'commands' | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [expandedResponses, setExpandedResponses] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threads, selectedThreadId, isGenerating]);

  useEffect(() => {
    let cancelled = false;
    void syncModelConfiguration()
      .then((config) => {
        if (!cancelled) setModelConfig(config);
      })
      .catch(() => {
        // local cache already applied
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Dismiss menus & mobile drawer on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Dismiss composer popovers when clicking outside
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [openMenu]);

  const handleCopySummary = useCallback(async (msg: LLMMessage) => {
    const lines = [msg.content];
    if (msg.analysis?.treatmentRecommendations.length) {
      lines.push('', 'Recommended Next Steps:', ...msg.analysis.treatmentRecommendations.map((r) => `- ${r}`));
    }
    if (msg.analysis?.differentialDiagnoses.length) {
      lines.push(
        '',
        'Differential Diagnoses:',
        ...msg.analysis.differentialDiagnoses.map((d) => `- ${d.condition} (${d.likelihood}): ${d.rationale}`)
      );
    }
    if (msg.analysis?.citations.length) {
      lines.push(
        '',
        'References:',
        ...msg.analysis.citations.map((c) => `- ${c.title} (${c.source})`)
      );
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId((curr) => (curr === msg.id ? null : curr)), 2000);
    } catch {
      setFileError('Clipboard copy was blocked by your browser.');
    }
  }, []);

  // Role-aware access gate with calm patient guidance
  if (!isAuthorized) {
    return (
      <div className="max-w-xl mx-auto my-12 px-4 font-ui">
        <div className="card-olmera p-7 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)] flex items-center justify-center mx-auto">
            <Lock size={22} aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-semibold text-[var(--color-ink)]">
              Clinician Workspace Only
            </h1>
            <p className="text-sm text-[var(--color-muted)] leading-relaxed">
              The AI Doctor Assistant and encrypted clinical document vault are reserved for verified physicians and administrators.
            </p>
          </div>
          {role === 'patient' && (
            <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] text-left text-xs text-[var(--color-muted)] space-y-1.5">
              <p className="font-semibold text-[var(--color-ink)]">Looking for patient care tools?</p>
              <p>
                Use <strong className="text-[var(--color-ink)]">Pre-Visit Prep</strong> inside My Appointments to share symptoms before your consultation, or message your assigned doctor in <strong className="text-[var(--color-ink)]">My Care Team Chat</strong>.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const persistFiles = (updater: DoctorAssistantFile[] | ((prev: DoctorAssistantFile[]) => DoctorAssistantFile[])) => {
    setFiles((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(next));
        } catch {
          setFileError('Browser storage quota reached. Remove older files to upload new clinical artifacts.');
        }
      }
      return next;
    });
  };

  const persistThreads = (updater: LLMThread[] | ((prev: LLMThread[]) => LLMThread[])) => {
    setThreads((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(THREADS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
      }
      return next;
    });
  };

  const activeThread = threads.find((t) => t.id === selectedThreadId) || threads[0];
  const attachedFiles = files.filter((f) => attachedFileIds.includes(f.id));
  const hasUserMessages = Boolean(activeThread?.messages.some((m) => m.role === 'user'));
  const activePrimaryModel = getModelDescriptor(modelConfig.primaryModelId)?.label || modelConfig.primaryModelId;

  const handleIncomingFiles = async (selected: FileList | File[]) => {
    const fileArray = Array.from(selected);
    if (fileArray.length === 0) return;
    setFileError(null);

    const newEntries: DoctorAssistantFile[] = [];
    for (const file of fileArray) {
      try {
        const record = await processClinicalFileUpload(file, actorEmail, (update) => {
          setUploadProgressList((prev) => {
            const without = prev.filter((p) => p.fileName !== update.fileName);
            return [update, ...without].slice(0, 6);
          });
        });
        newEntries.push(record);
      } catch (err: any) {
        setFileError(err?.message || `Failed to upload "${file.name}".`);
      }
    }

    if (newEntries.length > 0) {
      persistFiles((prev) => [...newEntries, ...prev]);
      setAttachedFileIds((prev) => Array.from(new Set([...newEntries.map((f) => f.id), ...prev])));
      setFileToast(
        `Encrypted & attached ${newEntries.length} clinical file${newEntries.length > 1 ? 's' : ''} (AES-256-GCM).`
      );
      setTimeout(() => {
        setFileToast(null);
        setUploadProgressList((prev) => prev.filter((p) => p.stage === 'error'));
      }, 3500);
    }

    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      await handleIncomingFiles(e.target.files);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      await handleIncomingFiles(e.dataTransfer.files);
    }
  };

  const handleDeleteFile = (fileId: string) => {
    persistFiles(files.filter((f) => f.id !== fileId));
    setAttachedFileIds((prev) => prev.filter((id) => id !== fileId));
    if (inspectingFileId === fileId) setInspectingFileId(null);
  };

  const handleToggleAttach = (fileId: string) => {
    setAttachedFileIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
  };

  const handleUpdateTranscript = (fileId: string, nextTranscript: string) => {
    persistFiles(
      files.map((f) =>
        f.id === fileId
          ? {
              ...f,
              transcript: nextTranscript,
              extractedText: nextTranscript || f.extractedText,
              textPreview: (nextTranscript || f.extractedText).slice(0, 1200),
            }
          : f
      )
    );
  };

  const handleDownloadDecrypted = async (file: DoctorAssistantFile) => {
    const dataUrl = await decryptClinicalFileDataUrl(file, actorEmail);
    if (!dataUrl) {
      setFileError(`Decrypted binary preview unavailable for "${file.name}".`);
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = dataUrl;
    anchor.download = file.name;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  const handleNewSession = () => {
    const newThread: LLMThread = {
      id: `llm-thread-${Date.now().toString(36)}`,
      title: `Clinical Session ${threads.length + 1}`,
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: `msg-${Date.now().toString(36)}`,
          role: 'assistant',
          content:
            'New clinical session ready. Attach medical files with + or @, or submit symptoms and structured notes directly.',
          timestamp: new Date().toISOString(),
        },
      ],
    };
    persistThreads([newThread, ...threads]);
    setSelectedThreadId(newThread.id);
    setMobileDrawerOpen(false);
    textareaRef.current?.focus();
  };

  const handleDeleteSession = (threadId: string) => {
    const remaining = threads.filter((t) => t.id !== threadId);
    if (remaining.length === 0) {
      const fresh: LLMThread = {
        id: `llm-thread-${Date.now().toString(36)}`,
        title: 'Clinical Research Workspace',
        updatedAt: new Date().toISOString(),
        messages: DEFAULT_THREADS[0].messages,
      };
      persistThreads([fresh]);
      setSelectedThreadId(fresh.id);
      return;
    }
    persistThreads(remaining);
    if (selectedThreadId === threadId) {
      setSelectedThreadId(remaining[0].id);
    }
  };

  const handleVoiceInput = () => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setFileError('Voice dictation is not supported in this browser. Please type your clinical query.');
      return;
    }
    if (isListening) {
      setIsListening(false);
      return;
    }
    try {
      const recognition = new SpeechRecognition();
      recognition.lang = 'en-US';
      recognition.interimResults = false;
      setIsListening(true);
      recognition.onresult = (event: any) => {
        const transcript = event?.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          setDraftMessage((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
        setIsListening(false);
      };
      recognition.onerror = () => setIsListening(false);
      recognition.onend = () => setIsListening(false);
      recognition.start();
    } catch {
      setIsListening(false);
    }
  };

  const submitPrompt = async (
    promptText: string,
    overrides?: { mode?: ResearchMode; persona?: AgentPersona }
  ) => {
    const prompt = promptText.trim();
    if (!prompt || isGenerating || !activeThread) return;
    setOpenMenu(null);
    setFileError(null);

    const activeMode = overrides?.mode ?? researchMode;
    const activePersona = overrides?.persona ?? agentPersona;

    const targetThreadId = activeThread.id;
    const attachedNames = attachedFiles.map((f) => f.name);
    const attachedSnapshot = [...attachedFiles];

    const userMsg: LLMMessage = {
      id: `msg-u-${Date.now().toString(36)}`,
      role: 'user',
      content: prompt,
      attachedFileNames: attachedNames,
      timestamp: new Date().toISOString(),
    };

    persistThreads((prev) =>
      prev.map((t) =>
        t.id === targetThreadId
          ? {
              ...t,
              title: t.messages.length <= 1 ? prompt.slice(0, 40) : t.title,
              updatedAt: new Date().toISOString(),
              messages: [...t.messages, userMsg],
            }
          : t
      )
    );
    setDraftMessage('');
    setIsGenerating(true);

    try {
      const analysis = await runDeepResearchAnalysis({
        prompt,
        files: attachedSnapshot,
        actorEmail,
        userRole: role || 'doctor',
        researchMode: activeMode,
        agentPersona: activePersona,
        modelConfiguration: modelConfig,
      });

      const aiMsg: LLMMessage = {
        id: `msg-a-${Date.now().toString(36)}`,
        role: 'assistant',
        content: analysis.executiveSummary,
        analysis,
        timestamp: new Date().toISOString(),
      };

      persistThreads((prev) =>
        prev.map((t) =>
          t.id === targetThreadId
            ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, aiMsg] }
            : t
        )
      );
    } catch (err: any) {
      const errMsg: LLMMessage = {
        id: `msg-err-${Date.now().toString(36)}`,
        role: 'assistant',
        isError: true,
        retryPrompt: prompt,
        content:
          err?.message || 'Unable to complete clinical synthesis. Please verify permissions and retry.',
        timestamp: new Date().toISOString(),
      };
      persistThreads((prev) =>
        prev.map((t) =>
          t.id === targetThreadId
            ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, errMsg] }
            : t
        )
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDraftChange = (val: string) => {
    setDraftMessage(val);
    if (val.endsWith('@')) {
      setOpenMenu('context');
    } else if (val === '/') {
      setOpenMenu('commands');
    } else if (openMenu === 'context' || openMenu === 'commands') {
      if (!val.includes('@') && !val.startsWith('/')) {
        setOpenMenu(null);
      }
    }
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitPrompt(draftMessage);
    }
  };

  const handleRunDeepResearch = () => {
    const trimmed = draftMessage.trim();
    if (trimmed) {
      setResearchMode('Deep Research');
      submitPrompt(trimmed, { mode: 'Deep Research' });
      return;
    }
    if (attachedFiles.length > 0) {
      setResearchMode('Deep Research');
      submitPrompt(
        'Perform comprehensive cross-file deep research, extract abnormal findings, and identify clinical data gaps.',
        { mode: 'Deep Research' }
      );
      return;
    }
    setFileError('Enter patient symptoms or attach clinical files first, then click Deep Research.');
    textareaRef.current?.focus();
  };

  const filteredFiles =
    categoryFilter === 'all' ? files : files.filter((f) => f.category === categoryFilter);

  const renderSidebarContent = (isMobileOverlay = false) => (
    <div className="flex flex-col gap-4 h-full">
      {isMobileOverlay && (
        <div className="flex items-center justify-between pb-3 border-b border-[var(--color-line)] shrink-0">
          <h2 className="font-display text-lg font-semibold text-[var(--color-ink)]">
            Sessions &amp; Vault
          </h2>
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(false)}
            aria-label="Close vault drawer"
            className="min-w-[44px] min-h-[44px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {/* Sessions */}
      <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3.5 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between px-0.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
            Clinical Sessions ({threads.length})
          </p>
          <button
            type="button"
            onClick={handleNewSession}
            className="text-xs font-semibold text-[var(--color-primary)] hover:underline min-h-[44px] px-2 inline-flex items-center gap-1"
          >
            <Plus size={13} aria-hidden="true" /> New
          </button>
        </div>
        <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
          {threads.map((thread) => {
            const active = thread.id === activeThread?.id;
            return (
              <div
                key={thread.id}
                className={`group flex items-center gap-1 rounded-xl border transition-colors ${
                  active
                    ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/35'
                    : 'bg-transparent border-transparent hover:bg-[var(--color-surface-subtle)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedThreadId(thread.id);
                    setMobileDrawerOpen(false);
                  }}
                  className="flex-1 min-w-0 text-left px-3 py-2.5 min-h-[44px] flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded-xl"
                >
                  <MessageSquare
                    size={14}
                    className="text-[var(--color-primary)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-[var(--color-ink)] truncate">
                    {thread.title}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteSession(thread.id)}
                  aria-label={`Delete session ${thread.title}`}
                  title="Delete session"
                  className="min-w-[44px] min-h-[44px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-rose-600 transition-colors shrink-0"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Encrypted File Vault */}
      <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3.5 space-y-3 flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-between gap-2 shrink-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
            Encrypted Vault ({files.length})
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="text-xs font-semibold text-[var(--color-primary)] hover:underline min-h-[44px] px-2 inline-flex items-center gap-1"
          >
            <Plus size={13} aria-hidden="true" /> Upload
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 shrink-0" role="tablist" aria-label="Filter vault files">
          {(['all', 'image', 'video', 'pdf', 'document'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={categoryFilter === cat}
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold capitalize min-h-[40px] transition-colors ${
                categoryFilter === cat
                  ? 'bg-[var(--color-primary)] text-white'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {attachedFileIds.length > 0 && (
          <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-[var(--color-primary-subtle)] text-[11px] text-[var(--color-primary)] shrink-0">
            <span className="font-semibold">{attachedFileIds.length} attached to prompt</span>
            <button
              type="button"
              onClick={() => setAttachedFileIds([])}
              className="font-semibold hover:underline"
            >
              Clear
            </button>
          </div>
        )}

        {filteredFiles.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-6 px-3 border border-dashed border-[var(--color-line)] rounded-xl text-[11px] text-[var(--color-muted)] space-y-1.5">
            <Folder size={20} className="text-[var(--color-muted)]/70" aria-hidden="true" />
            <p>
              No files yet. Use <strong>+</strong> in the composer or drop PDFs, images, or notes here.
            </p>
          </div>
        ) : (
          <div className="space-y-2 overflow-y-auto pr-0.5 flex-1 min-h-0">
            {filteredFiles.map((file) => {
              const isAttached = attachedFileIds.includes(file.id);
              const isInspecting = inspectingFileId === file.id;
              return (
                <div
                  key={file.id}
                  data-testid="ai-vault-file-card"
                  className={`p-3 rounded-xl border text-xs space-y-2 transition-colors ${
                    isAttached
                      ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/45'
                      : 'bg-[var(--color-surface-subtle)] border-[var(--color-line)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--color-ink)] truncate flex items-center gap-1.5">
                        {getCategoryIcon(file.category)}
                        <span className="truncate">{file.name}</span>
                      </p>
                      <p className="text-[10px] text-[var(--color-muted)] mt-0.5 flex items-center gap-1.5">
                        <span className="tabular-nums">{Math.max(1, Math.round(file.sizeBytes / 1024))} KB</span>
                        <span aria-hidden="true">•</span>
                        <span className="inline-flex items-center gap-0.5 text-[var(--color-primary)] font-semibold">
                          <Lock size={9} aria-hidden="true" /> AES-256
                        </span>
                      </p>
                    </div>
                  </div>

                  {isInspecting && (
                    <div className="p-2.5 rounded-lg bg-[var(--color-surface)] border border-[var(--color-line)]">
                      {file.category === 'video' ? (
                        <textarea
                          value={file.transcript || ''}
                          onChange={(e) => handleUpdateTranscript(file.id, e.target.value)}
                          rows={2}
                          aria-label={`Transcript for ${file.name}`}
                          placeholder="Add clinical observation or transcript..."
                          className="w-full text-[11px] bg-transparent text-[var(--color-ink)] focus:outline-none"
                        />
                      ) : (
                        <p className="text-[11px] text-[var(--color-ink)] whitespace-pre-wrap max-h-24 overflow-y-auto">
                          {file.textPreview || 'No extracted text preview available.'}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleToggleAttach(file.id)}
                      className={`flex-1 min-w-0 min-h-[44px] px-2 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors ${
                        isAttached
                          ? 'bg-[var(--color-primary)] text-white'
                          : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)] hover:border-[var(--color-primary)]'
                      }`}
                    >
                      <Paperclip size={11} aria-hidden="true" className="shrink-0" />
                      <span className="truncate">{isAttached ? 'Attached' : 'Attach'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspectingFileId(isInspecting ? null : file.id)}
                      title="Inspect extracted text"
                      aria-label={`Inspect ${file.name}`}
                      className="min-w-[44px] min-h-[44px] rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-primary)] inline-flex items-center justify-center transition-colors shrink-0"
                    >
                      <Eye size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadDecrypted(file)}
                      title="Decrypt and download"
                      aria-label={`Download ${file.name}`}
                      className="min-w-[44px] min-h-[44px] rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-primary)] inline-flex items-center justify-center transition-colors shrink-0"
                    >
                      <Download size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteFile(file.id)}
                      title="Delete file"
                      aria-label={`Delete ${file.name}`}
                      className="min-w-[44px] min-h-[44px] rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-rose-600 inline-flex items-center justify-center transition-colors shrink-0"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="max-w-[1440px] mx-auto space-y-4 animate-fadeIn font-ui pb-6">
      {/* Header Bar */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 border-b border-[var(--color-line)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary)] text-white flex items-center justify-center shrink-0">
            <Bot size={21} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl sm:text-2xl font-semibold text-[var(--color-ink)] truncate">
                AI Doctor Assistant
              </h1>
              <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)]">
                <Cpu size={11} aria-hidden="true" />
                {activePrimaryModel}
              </span>
            </div>
            <p className="text-xs text-[var(--color-muted)] truncate">
              Direct, citation-grounded clinical decision support · AES-256 encrypted vault
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowModelPanel((v) => !v)}
            aria-expanded={showModelPanel}
            className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            <Cpu size={14} aria-hidden="true" />
            <span>{showModelPanel ? 'Hide Models' : 'Models'}</span>
          </button>

          {/* Desktop vault toggle */}
          <button
            type="button"
            onClick={() => setShowVaultDrawer((v) => !v)}
            aria-expanded={showVaultDrawer}
            className="hidden lg:inline-flex btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            <Folder size={14} aria-hidden="true" />
            <span>{showVaultDrawer ? 'Hide Vault' : `Vault (${files.length})`}</span>
          </button>

          {/* Mobile/Tablet drawer toggle */}
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            aria-expanded={mobileDrawerOpen}
            className="lg:hidden btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            <Folder size={14} aria-hidden="true" />
            <span>Vault ({files.length})</span>
          </button>

          <button
            type="button"
            onClick={handleNewSession}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            <Plus size={15} aria-hidden="true" />
            <span>New Session</span>
          </button>
        </div>
      </header>

      {/* Hidden Shared File Input */}
      <input
        ref={fileInputRef}
        data-testid="ai-file-input"
        type="file"
        multiple
        accept=".pdf,.txt,.csv,.json,.md,.rtf,.doc,.docx,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov"
        onChange={handleFileUpload}
        className="hidden"
        aria-label="Upload medical files, images, videos, or documents"
      />

      {/* Model Configuration Panel */}
      {showModelPanel && <ModelConfigSelector onConfigurationChange={setModelConfig} />}

      {/* Mobile/Tablet Slide-Over Drawer for Sessions & Vault */}
      {mobileDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Clinical sessions and encrypted vault"
          className="fixed inset-0 z-50 lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-[min(22rem,90vw)] h-full bg-[var(--color-bg)] border-r border-[var(--color-line)] p-4 overflow-y-auto shadow-2xl">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main Responsive Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Desktop Sidebar */}
        {showVaultDrawer && (
          <aside className="hidden lg:flex lg:col-span-4 xl:col-span-3 flex-col h-[calc(100dvh-12.5rem)] min-h-[540px] max-h-[860px]">
            {renderSidebarContent(false)}
          </aside>
        )}

        {/* Primary Clinical Console */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsDragging(false);
            }
          }}
          onDrop={handleDrop}
          aria-label="AI Doctor Assistant conversation"
          className={`${
            showVaultDrawer ? 'lg:col-span-8 xl:col-span-9' : 'lg:col-span-12'
          } rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-surface)] shadow-sm flex flex-col h-[calc(100dvh-12.5rem)] min-h-[520px] max-h-[860px] overflow-hidden relative`}
        >
          {/* Drag-and-drop overlay */}
          {isDragging && (
            <div className="absolute inset-0 z-40 bg-[var(--color-primary-subtle)]/90 backdrop-blur-sm border-2 border-dashed border-[var(--color-primary)] rounded-[var(--radius-card)] flex flex-col items-center justify-center gap-2 pointer-events-none">
              <Paperclip size={28} className="text-[var(--color-primary)]" aria-hidden="true" />
              <p className="font-display text-lg font-semibold text-[var(--color-ink)]">
                Drop clinical files to encrypt &amp; attach
              </p>
              <p className="text-xs text-[var(--color-muted)]">
                Supports PDF, DOCX, TXT, CSV, images, and clinical video clips
              </p>
            </div>
          )}

          {/* Active Conversation Header */}
          <div className="shrink-0 px-4 sm:px-6 py-3 border-b border-[var(--color-line)] bg-[var(--color-surface)] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-display text-sm sm:text-base font-semibold text-[var(--color-ink)] truncate">
                {activeThread?.title || 'Clinical Research Workspace'}
              </p>
              <p className="text-[11px] text-[var(--color-muted)]">
                {agentPersona} · {researchMode}
                {attachedFiles.length > 0 ? ` · ${attachedFiles.length} file${attachedFiles.length > 1 ? 's' : ''} attached` : ''}
              </p>
            </div>
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--color-primary)] shrink-0">
              <ShieldCheck size={14} aria-hidden="true" />
              HIPAA/GDPR Scrubbed
            </span>
          </div>

          {/* Messages Feed */}
          <div className="flex-1 min-h-0 p-4 sm:p-6 space-y-5 overflow-y-auto overscroll-contain scroll-smooth bg-[var(--color-bg)]/40">
            <div className="max-w-4xl mx-auto space-y-5">
              {activeThread?.messages.map((msg) => {
                const analysis = msg.analysis;
                const isExpanded = !!expandedResponses[msg.id];
                const hasDetails =
                  !!analysis &&
                  (analysis.clinicalInsights.length > 0 ||
                    analysis.differentialDiagnoses.length > 0 ||
                    analysis.researchSynthesis.length > 0 ||
                    analysis.crossFileCorrelations.length > 0 ||
                    analysis.citations.length > 0 ||
                    analysis.dataGaps.length > 0 ||
                    analysis.followUpQuestions.length > 0);

                return (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'items-start gap-3'}`}
                  >
                    {msg.role === 'assistant' && (
                      <div
                        aria-hidden="true"
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-1 ${
                          msg.isError
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                            : 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)]'
                        }`}
                      >
                        {msg.isError ? <AlertTriangle size={15} /> : <Sparkles size={15} />}
                      </div>
                    )}

                    {msg.role === 'user' ? (
                      <div className="max-w-[88%] sm:max-w-xl rounded-2xl rounded-tr-sm bg-[var(--color-primary)] text-white p-4 text-sm shadow-sm space-y-2">
                        {msg.attachedFileNames && msg.attachedFileNames.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {msg.attachedFileNames.map((name, i) => (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 text-[11px] font-medium"
                              >
                                <Paperclip size={11} aria-hidden="true" /> {name}
                              </span>
                            ))}
                          </div>
                        )}
                        <p className="leading-relaxed whitespace-pre-line break-words">{msg.content}</p>
                      </div>
                    ) : (
                      <div
                        className={`w-full min-w-0 rounded-2xl rounded-tl-sm border p-4 sm:p-5 shadow-sm space-y-4 ${
                          msg.isError
                            ? 'border-rose-300 bg-rose-50/70 dark:border-rose-800 dark:bg-rose-950/25 text-rose-900 dark:text-rose-100'
                            : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)]'
                        }`}
                      >
                        {/* Direct Answer */}
                        <p
                          className={`text-sm sm:text-[15px] leading-relaxed font-medium whitespace-pre-line break-words ${
                            msg.isError
                              ? ''
                              : 'rounded-r-xl border-l-4 border-[var(--color-primary)] bg-[var(--color-primary-subtle)]/45 px-4 py-3'
                          }`}
                        >
                          {msg.content}
                        </p>

                        {msg.isError && msg.retryPrompt && (
                          <button
                            type="button"
                            onClick={() => submitPrompt(msg.retryPrompt!)}
                            className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px]"
                          >
                            <RotateCcw size={14} aria-hidden="true" /> Retry Request
                          </button>
                        )}

                        {/* Abnormal Values */}
                        {analysis && analysis.abnormalSignals.length > 0 && (
                          <div className="rounded-xl border border-amber-300 bg-amber-50/80 dark:border-amber-800 dark:bg-amber-950/25 px-4 py-3 space-y-2">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                              <AlertTriangle size={13} aria-hidden="true" /> Values to review
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {analysis.abnormalSignals.map((sig, idx) => (
                                <span
                                  key={idx}
                                  title={sig.context}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium ${severityPillClass(sig.severity)}`}
                                >
                                  <span className="font-semibold">{sig.marker}</span>
                                  <span>{sig.value}</span>
                                  <span className="uppercase text-[10px] opacity-80">({sig.severity})</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Actionable Next Steps */}
                        {analysis && analysis.treatmentRecommendations.length > 0 && (
                          <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] px-4 py-3 space-y-2">
                            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-primary)]">
                              What to do next
                            </h3>
                            <ol className="space-y-1.5">
                              {analysis.treatmentRecommendations.map((item, idx) => (
                                <li
                                  key={idx}
                                  className="flex items-start gap-2.5 text-xs sm:text-sm text-[var(--color-ink)] leading-relaxed"
                                >
                                  <span
                                    className="mt-2 w-1.5 h-1.5 rounded-full bg-[var(--color-primary)] shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ol>
                          </section>
                        )}

                        {/* Progressive Disclosure Details */}
                        {analysis && hasDetails && (
                          <div className="space-y-3">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedResponses((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              aria-expanded={isExpanded}
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-primary)] hover:underline min-h-[44px] px-1 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                            >
                              <ChevronDown
                                size={15}
                                className={`transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                                aria-hidden="true"
                              />
                              <span>
                                {isExpanded
                                  ? 'Hide clinical details'
                                  : `Show clinical details (${analysis.differentialDiagnoses.length} Dx · ${analysis.citations.length} cited)`}
                              </span>
                            </button>

                            {isExpanded && (
                              <div className="space-y-3 pt-1">
                                {analysis.clinicalInsights.length > 0 && (
                                  <div className="space-y-1">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                      Clinical notes
                                    </p>
                                    <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-ink)] leading-relaxed">
                                      {analysis.clinicalInsights.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {analysis.differentialDiagnoses.length > 0 && (
                                  <div className="space-y-1.5">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                      Differential diagnoses
                                    </p>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      {analysis.differentialDiagnoses.map((dx, idx) => (
                                        <div
                                          key={idx}
                                          className="p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs space-y-1"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-semibold text-[var(--color-ink)]">
                                              {dx.condition}
                                            </span>
                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-primary)] shrink-0">
                                              {dx.likelihood}
                                            </span>
                                          </div>
                                          <p className="text-[11px] text-[var(--color-muted)] leading-relaxed">
                                            {dx.rationale}
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {analysis.researchSynthesis.length > 0 && (
                                  <div className="space-y-1">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                      Clinical assessment
                                    </p>
                                    <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-ink)] leading-relaxed">
                                      {analysis.researchSynthesis.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {analysis.crossFileCorrelations.length > 0 && (
                                  <div className="space-y-1">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                      Linked findings across files
                                    </p>
                                    <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-ink)]">
                                      {analysis.crossFileCorrelations.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {analysis.citations.length > 0 && (
                                  <div className="p-3 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] space-y-1.5">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)] flex items-center gap-1.5">
                                      <BookOpen size={12} aria-hidden="true" /> Clinical guidelines
                                    </p>
                                    <ul className="space-y-1 text-[11px] text-[var(--color-muted)]">
                                      {analysis.citations.map((ref, idx) => (
                                        <li key={idx}>
                                          <strong className="text-[var(--color-ink)]">{ref.title}</strong> ({ref.source}) — {ref.relevance}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {analysis.dataGaps.length > 0 && (
                                  <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-1">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                      Still needed
                                    </p>
                                    <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-muted)]">
                                      {analysis.dataGaps.map((gap, idx) => (
                                        <li key={idx}>{gap}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {analysis.followUpQuestions.length > 0 && (
                                  <div data-testid="ai-followup-questions" className="space-y-2">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-primary)] flex items-center gap-1.5">
                                      <HelpCircle size={13} aria-hidden="true" /> Follow-up clarifications
                                    </p>
                                    {analysis.followUpQuestions.map((fq) => (
                                      <div
                                        key={fq.id}
                                        className="p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] space-y-2"
                                      >
                                        <p className="text-xs font-semibold text-[var(--color-ink)]">
                                          {fq.question}
                                        </p>
                                        <div className="flex flex-wrap gap-1.5">
                                          {fq.suggestions.map((suggestion, sIdx) => (
                                            <button
                                              key={sIdx}
                                              type="button"
                                              onClick={() => submitPrompt(suggestion)}
                                              className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] hover:bg-[var(--color-primary-subtle)] text-xs font-medium text-[var(--color-ink)] text-left transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                                            >
                                              {suggestion}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Provenance Footer + Copy */}
                        {!msg.isError && analysis?.generatedBy !== 'conversation' && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-line)]">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--color-muted)]">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--color-line)] bg-[var(--color-surface-subtle)]">
                                <Cpu size={10} aria-hidden="true" /> {modelLabelFor(analysis)}
                              </span>
                              {analysis?.validationChecks && (
                                <>
                                  <span
                                    className={`px-2 py-0.5 rounded-full border ${
                                      analysis.validationChecks.privacyCompliant
                                        ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border-[var(--color-primary)]/25'
                                        : 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/40 dark:text-rose-200'
                                    }`}
                                  >
                                    {analysis.validationChecks.privacyCompliant ? 'PHI redacted' : 'Privacy warning'}
                                  </span>
                                  {analysis.validationChecks.guidelineAligned && (
                                    <span className="px-2 py-0.5 rounded-full border bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border-[var(--color-primary)]/25">
                                      Guidelines checked
                                    </span>
                                  )}
                                </>
                              )}
                              {typeof analysis?.latencyMs === 'number' && (
                                <span className="tabular-nums">{analysis.latencyMs}ms</span>
                              )}
                              {analysis?.traceId && (
                                <span className="font-mono opacity-80">Trace {analysis.traceId.slice(0, 8)}</span>
                              )}
                            </div>

                            {analysis && (
                              <button
                                type="button"
                                onClick={() => handleCopySummary(msg)}
                                aria-label="Copy clinical summary"
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-medium text-[var(--color-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] min-h-[44px] transition-colors"
                              >
                                {copiedId === msg.id ? (
                                  <>
                                    <Check size={13} aria-hidden="true" /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy size={13} aria-hidden="true" /> Copy
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Quick Clinical Starters on Empty Session */}
              {!hasUserMessages && !isGenerating && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  {QUICK_STARTERS.map((starter) => (
                    <button
                      key={starter.title}
                      type="button"
                      onClick={() => {
                        setResearchMode(starter.mode);
                        setAgentPersona(starter.persona);
                        submitPrompt(starter.prompt, {
                          mode: starter.mode,
                          persona: starter.persona,
                        });
                      }}
                      className="p-4 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] hover:bg-[var(--color-primary-subtle)]/35 text-left transition-colors space-y-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                    >
                      <div className="flex items-center gap-2 text-[var(--color-primary)]">
                        <starter.icon size={15} aria-hidden="true" />
                        <span className="font-display font-semibold text-sm text-[var(--color-ink)]">
                          {starter.title}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-muted)]">{starter.subtitle}</p>
                    </button>
                  ))}
                </div>
              )}

              {isGenerating && (
                <div role="status" aria-live="polite" className="flex items-center gap-3 max-w-sm">
                  <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                    <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  </div>
                  <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 text-xs text-[var(--color-muted)] font-medium">
                    Synthesizing clinical evidence...
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Bottom-Docked Composer */}
          <div
            ref={composerRef}
            className="shrink-0 p-3 sm:p-5 border-t border-[var(--color-line)] bg-[var(--color-surface)]"
          >
            <div className="max-w-4xl mx-auto space-y-2.5 relative">
              {fileError && (
                <div
                  role="alert"
                  data-testid="ai-file-error"
                  className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    <span className="break-words">{fileError}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFileError(null)}
                    aria-label="Dismiss error"
                    className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center shrink-0 rounded-lg hover:bg-black/5"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {fileToast && (
                <div
                  role="status"
                  aria-live="polite"
                  className="px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-center gap-2"
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>{fileToast}</span>
                </div>
              )}

              {/* @ Vault Attachment Popover */}
              {openMenu === 'context' && files.length > 0 && (
                <div className="absolute bottom-full left-0 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-xl p-2 z-30 space-y-1">
                  <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                    Attach Vault File (@)
                  </p>
                  {files.slice(0, 5).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        if (!attachedFileIds.includes(f.id)) handleToggleAttach(f.id);
                        setDraftMessage((prev) => prev.replace(/@$/, ''));
                        setOpenMenu(null);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-[var(--color-surface-subtle)] text-xs flex items-center gap-2 text-[var(--color-ink)] min-h-[40px]"
                    >
                      {getCategoryIcon(f.category)}
                      <span className="truncate">{f.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* / Slash Commands Popover */}
              {openMenu === 'commands' && (
                <div className="absolute bottom-full left-0 mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-xl p-2 z-30 space-y-1">
                  <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                    Clinical Commands (/)
                  </p>
                  {SLASH_COMMANDS.map((c) => (
                    <button
                      key={c.cmd}
                      type="button"
                      onClick={() => {
                        setDraftMessage(c.template);
                        setOpenMenu(null);
                        textareaRef.current?.focus();
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-[var(--color-surface-subtle)] text-xs space-y-0.5 min-h-[44px]"
                    >
                      <p className="font-semibold text-[var(--color-primary)]">{c.cmd}</p>
                      <p className="text-[11px] text-[var(--color-muted)]">{c.label}</p>
                    </button>
                  ))}
                </div>
              )}

              {/* Composer Container */}
              <div
                data-testid="chat-composer-box"
                className={`rounded-2xl border transition-colors bg-[var(--color-surface-subtle)] p-3 sm:p-3.5 space-y-2.5 ${
                  isDragging
                    ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/20'
                    : 'border-[var(--color-line)] focus-within:border-[var(--color-primary)]'
                }`}
              >
                <div className="flex items-start gap-2">
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    value={draftMessage}
                    onChange={(e) => handleDraftChange(e.target.value)}
                    onKeyDown={handleTextareaKeyDown}
                    placeholder="Enter symptoms, structured notes, @ for vault files, or / for commands…"
                    aria-label="AI Doctor Assistant message input"
                    className="flex-1 min-w-0 resize-none bg-transparent text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none leading-relaxed min-h-[48px]"
                  />
                  <button
                    type="button"
                    data-testid="ai-deep-research-btn"
                    onClick={handleRunDeepResearch}
                    disabled={isGenerating}
                    title={isGenerating ? 'Synthesis in progress' : 'Run Deep Research'}
                    aria-label={isGenerating ? 'Synthesis in progress' : 'Run Deep Research'}
                    aria-busy={isGenerating}
                    className="shrink-0 min-h-[44px] min-w-[44px] px-3 rounded-xl inline-flex items-center justify-center gap-1.5 border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold enabled:hover:bg-[var(--color-primary)] enabled:hover:border-[var(--color-primary)] enabled:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {isGenerating ? (
                      <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles size={16} className="text-[var(--color-primary)]" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">Deep Research</span>
                  </button>
                </div>

                {uploadProgressList.length > 0 && (
                  <div data-testid="ai-upload-progress" className="space-y-1.5">
                    {uploadProgressList.map((item) => (
                      <div
                        key={item.fileName}
                        className="px-3 py-2 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--color-ink)] truncate">{item.fileName}</span>
                          <span className="text-[10px] text-[var(--color-muted)] capitalize tabular-nums">
                            {item.stage} • {item.progress}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[var(--color-surface-subtle)] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 rounded-full ${
                              item.stage === 'error' ? 'bg-rose-600' : 'bg-[var(--color-primary)]'
                            }`}
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {attachedFiles.length > 0 && (
                  <div data-testid="composer-attached-files" className="flex flex-wrap gap-1.5">
                    {attachedFiles.map((file) => (
                      <span
                        key={file.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs text-[var(--color-ink)]"
                      >
                        {getCategoryIcon(file.category)}
                        <span className="max-w-[150px] truncate font-medium">{file.name}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleAttach(file.id)}
                          aria-label={`Remove ${file.name}`}
                          className="min-w-[24px] min-h-[24px] inline-flex items-center justify-center rounded-md text-[var(--color-muted)] hover:text-rose-600"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid="composer-upload-btn"
                      onClick={() => fileInputRef.current?.click()}
                      title="Upload medical files, images, videos, or PDFs"
                      aria-label="Upload medical files, images, videos, or PDFs"
                      className="min-w-[44px] min-h-[44px] rounded-xl text-[var(--color-ink)] hover:bg-[var(--color-surface)] border border-transparent hover:border-[var(--color-line)] inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                    >
                      <Plus size={18} />
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        aria-expanded={openMenu === 'mode'}
                        onClick={() => setOpenMenu(openMenu === 'mode' ? null : 'mode')}
                        className="px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface)] inline-flex items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                      >
                        <Settings size={14} aria-hidden="true" />
                        <span>{researchMode}</span>
                        <ChevronDown size={13} aria-hidden="true" />
                      </button>
                      {openMenu === 'mode' && (
                        <div className="absolute bottom-full left-0 mb-1.5 w-44 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-lg p-1 z-30">
                          {(['Custom', 'Deep Research', 'Lab Correlation'] as ResearchMode[]).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => {
                                setResearchMode(m);
                                setOpenMenu(null);
                              }}
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs min-h-[40px] ${
                                researchMode === m
                                  ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] font-semibold'
                                  : 'text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="relative">
                      <button
                        type="button"
                        aria-expanded={openMenu === 'agent'}
                        onClick={() => setOpenMenu(openMenu === 'agent' ? null : 'agent')}
                        className="px-2.5 py-2 rounded-xl text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface)] inline-flex items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                      >
                        <Bot size={14} aria-hidden="true" />
                        <span className="hidden sm:inline">{agentPersona}</span>
                        <ChevronDown size={13} aria-hidden="true" />
                      </button>
                      {openMenu === 'agent' && (
                        <div className="absolute bottom-full left-0 mb-1.5 w-48 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-lg p-1 z-30">
                          {(['Clinical Agent', 'Diagnostic Review', 'Triage Assist'] as AgentPersona[]).map((p) => (
                            <button
                              key={p}
                              type="button"
                              onClick={() => {
                                setAgentPersona(p);
                                setOpenMenu(null);
                              }}
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs min-h-[40px] ${
                                agentPersona === p
                                  ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] font-semibold'
                                  : 'text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                              }`}
                            >
                              {p}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleVoiceInput}
                      title={isListening ? 'Stop voice dictation' : 'Voice dictation'}
                      aria-label={isListening ? 'Stop voice dictation' : 'Voice dictation'}
                      aria-pressed={isListening}
                      className={`min-w-[44px] min-h-[44px] rounded-xl inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                        isListening
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                          : 'text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface)]'
                      }`}
                    >
                      {isListening ? <MicOff size={17} /> : <Mic size={17} />}
                    </button>

                    <button
                      type="button"
                      data-testid="composer-send-btn"
                      onClick={() => submitPrompt(draftMessage)}
                      disabled={!draftMessage.trim() || isGenerating}
                      aria-label="Send message"
                      className="btn-primary min-w-[44px] min-h-[44px] px-3.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs font-semibold disabled:opacity-45 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                    >
                      <ArrowUp size={18} aria-hidden="true" />
                      <span className="hidden sm:inline">Send</span>
                    </button>
                  </div>
                </div>
              </div>

              <p
                data-testid="ai-clinical-disclaimer"
                className="text-[11px] text-[var(--color-muted)] text-center leading-snug px-2"
              >
                {CLINICAL_DISCLAIMER}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
