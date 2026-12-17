import React, { useState, useRef, useEffect } from 'react';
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

export type DoctorLLMFile = DoctorAssistantFile;

type ResearchMode = 'Custom' | 'Deep Research' | 'Lab Correlation';
type AgentPersona = 'Clinical Agent' | 'Diagnostic Review' | 'Triage Assist';
type ModelRouting = 'Auto' | 'Gemini Multimodal' | 'Clinical Engine';

interface LLMMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachedFileNames?: string[];
  analysis?: DeepResearchAnalysis;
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
    template: 'Run deep clinical research across all attached files, correlate abnormal biomarkers, and highlight data gaps.',
  },
  {
    cmd: '/lab-correlation',
    label: 'Lab & Medication Correlation',
    template: 'Correlate uploaded laboratory values with active medications and renal/hepatic safety considerations.',
  },
  {
    cmd: '/differential',
    label: 'Differential Diagnosis',
    template: 'Synthesize a structured differential diagnosis and confirmatory diagnostic plan based on the attached clinical records.',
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
          'Welcome to the Olmera AI Doctor Assistant. Use the + button inside the composer below to upload clinical images, videos, PDFs, or documents, or type @ to attach encrypted files from your vault.',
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
    // ignore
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
    // ignore
  }
  return DEFAULT_THREADS;
}

function getCategoryIcon(category: ClinicalFileCategory) {
  switch (category) {
    case 'image':
      return <ImageIcon size={14} className="text-[var(--color-primary)] shrink-0" />;
    case 'video':
      return <Video size={14} className="text-[var(--color-primary)] shrink-0" />;
    case 'pdf':
      return <FileSpreadsheet size={14} className="text-[var(--color-primary)] shrink-0" />;
    default:
      return <FileText size={14} className="text-[var(--color-primary)] shrink-0" />;
  }
}

export function DoctorAIAssistantPage() {
  const { user, role } = useAuth();
  const isAuthorized = role === 'doctor' || role === 'admin';
  const actorEmail = (user?.email || 'doctor@olmera.health').trim().toLowerCase();

  const [files, setFiles] = useState<DoctorAssistantFile[]>(loadStoredFiles);
  const [threads, setThreads] = useState<LLMThread[]>(loadStoredThreads);
  const [selectedThreadId, setSelectedThreadId] = useState<string>(() => loadStoredThreads()[0]?.id || 'llm-thread-1');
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

  // Reference composer toolbar states
  const [researchMode, setResearchMode] = useState<ResearchMode>('Deep Research');
  const [agentPersona, setAgentPersona] = useState<AgentPersona>('Clinical Agent');
  const [modelRouting, setModelRouting] = useState<ModelRouting>('Auto');
  const [openMenu, setOpenMenu] = useState<'mode' | 'agent' | 'model' | 'context' | 'commands' | null>(null);
  const [isListening, setIsListening] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threads, selectedThreadId, isGenerating]);

  if (!isAuthorized) {
    return (
      <div className="max-w-xl mx-auto my-12 p-8 rounded-3xl border border-rose-200 bg-[var(--color-surface)] text-center space-y-3">
        <Lock size={28} className="mx-auto text-rose-600" />
        <h2 className="font-display text-xl font-semibold text-[var(--color-ink)]">
          Authorized Clinical Access Only
        </h2>
        <p className="text-xs text-[var(--color-muted)]">
          The AI Doctor Assistant and encrypted clinical file vault are restricted to verified physicians and administrators.
        </p>
      </div>
    );
  }

  const persistFiles = (next: DoctorAssistantFile[]) => {
    setFiles(next);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        setFileError('Browser storage quota reached. Remove older files to upload new clinical artifacts.');
      }
    }
  };

  const persistThreads = (next: LLMThread[]) => {
    setThreads(next);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(THREADS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }
  };

  const activeThread = threads.find((t) => t.id === selectedThreadId) || threads[0];
  const attachedFiles = files.filter((f) => attachedFileIds.includes(f.id));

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
      persistFiles([...newEntries, ...files]);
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
      title: `Clinical Research ${threads.length + 1}`,
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: `msg-${Date.now().toString(36)}`,
          role: 'assistant',
          content:
            'New clinical research session initialized. Upload medical files with + in the composer or type @ to attach stored records.',
          timestamp: new Date().toISOString(),
        },
      ],
    };
    persistThreads([newThread, ...threads]);
    setSelectedThreadId(newThread.id);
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

  const submitPrompt = async (promptText: string) => {
    const prompt = promptText.trim();
    if (!prompt || isGenerating || !activeThread) return;
    setOpenMenu(null);

    const userMsg: LLMMessage = {
      id: `msg-u-${Date.now().toString(36)}`,
      role: 'user',
      content: prompt,
      attachedFileNames: attachedFiles.map((f) => f.name),
      timestamp: new Date().toISOString(),
    };

    const updatedWithUser = threads.map((t) =>
      t.id === activeThread.id
        ? {
            ...t,
            title: t.messages.length <= 1 ? prompt.slice(0, 38) : t.title,
            updatedAt: new Date().toISOString(),
            messages: [...t.messages, userMsg],
          }
        : t
    );
    persistThreads(updatedWithUser);
    setDraftMessage('');
    setIsGenerating(true);

    try {
      const analysis = await runDeepResearchAnalysis({
        prompt,
        files: attachedFiles,
        actorEmail,
        userRole: role || 'doctor',
        researchMode,
        agentPersona,
        modelRouting,
      });

      const aiMsg: LLMMessage = {
        id: `msg-a-${Date.now().toString(36)}`,
        role: 'assistant',
        content: analysis.executiveSummary,
        analysis,
        timestamp: new Date().toISOString(),
      };

      persistThreads(
        updatedWithUser.map((t) =>
          t.id === activeThread.id
            ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, aiMsg] }
            : t
        )
      );
    } catch (err: any) {
      const errMsg: LLMMessage = {
        id: `msg-err-${Date.now().toString(36)}`,
        role: 'assistant',
        content: err?.message || 'Unable to complete clinical synthesis. Please verify permissions and retry.',
        timestamp: new Date().toISOString(),
      };
      persistThreads(
        updatedWithUser.map((t) =>
          t.id === activeThread.id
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
      submitPrompt(trimmed);
      return;
    }
    if (attachedFiles.length > 0) {
      setResearchMode('Deep Research');
      submitPrompt('Perform comprehensive cross-file deep research, extract abnormal findings, and identify clinical data gaps.');
      return;
    }
    setFileError('Enter patient symptoms or attach clinical files first, then click Deep Research.');
    textareaRef.current?.focus();
  };

  const filteredFiles =
    categoryFilter === 'all' ? files : files.filter((f) => f.category === categoryFilter);

  return (
    <div className="max-w-7xl mx-auto space-y-4 animate-fadeIn font-ui">
      {/* Compact Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--color-line)]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[var(--color-primary)] text-white flex items-center justify-center shrink-0">
            <Bot size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-xl sm:text-2xl font-semibold text-[var(--color-ink)]">
                AI Doctor Assistant
              </h1>
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider text-white"
                style={{ backgroundColor: 'var(--color-accent, #FF7A59)' }}
              >
                Deep Research
              </span>
            </div>
            <p className="text-xs text-[var(--color-muted)]">
              Multimodal clinical synthesis • AES-256-GCM encrypted vault • Physician-directed workflow
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setShowVaultDrawer((v) => !v)}
            className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <Folder size={14} />
            <span>{showVaultDrawer ? 'Hide Vault' : `Vault (${files.length})`}</span>
          </button>
          <button
            type="button"
            onClick={handleNewSession}
            className="btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <Plus size={14} /> New Session
          </button>
        </div>
      </div>

      {/* Hidden File Input shared by composer '+' and vault */}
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

      {/* Clinical Disclaimer */}
      <div
        data-testid="ai-clinical-disclaimer"
        className="px-4 py-2.5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] text-[11px] text-[var(--color-muted)] flex items-center gap-2"
      >
        <ShieldCheck size={15} className="text-[var(--color-primary)] shrink-0" />
        <span>{CLINICAL_DISCLAIMER}</span>
      </div>

      {/* Main Responsive Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Collapsible Left Vault & Sessions Panel */}
        {showVaultDrawer && (
          <aside className="lg:col-span-4 xl:col-span-3 space-y-4">
            {/* Sessions */}
            <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3.5 space-y-2">
              <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                Clinical Sessions
              </p>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {threads.map((thread) => {
                  const active = thread.id === activeThread?.id;
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => setSelectedThreadId(thread.id)}
                      className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors min-h-[44px] ${
                        active
                          ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/30 text-[var(--color-ink)]'
                          : 'bg-transparent border-transparent hover:bg-[var(--color-surface-subtle)] text-[var(--color-ink)]'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <MessageSquare size={13} className="text-[var(--color-primary)] shrink-0" />
                        <p className="text-xs font-semibold truncate">{thread.title}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Encrypted File Vault */}
            <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                  Encrypted Vault ({files.length})
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-semibold text-[var(--color-primary)] hover:underline"
                >
                  + Upload
                </button>
              </div>

              <div className="flex flex-wrap gap-1">
                {(['all', 'image', 'video', 'pdf', 'document'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-semibold capitalize ${
                      categoryFilter === cat
                        ? 'bg-[var(--color-primary)] text-white'
                        : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {filteredFiles.length === 0 ? (
                <p className="text-[11px] text-[var(--color-muted)] py-3 text-center border border-dashed border-[var(--color-line)] rounded-xl">
                  No files yet. Use <strong>+</strong> inside the chat box to upload.
                </p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                  {filteredFiles.map((file) => {
                    const isAttached = attachedFileIds.includes(file.id);
                    const isInspecting = inspectingFileId === file.id;
                    return (
                      <div
                        key={file.id}
                        data-testid="ai-vault-file-card"
                        className={`p-2.5 rounded-xl border text-xs space-y-2 ${
                          isAttached
                            ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/40'
                            : 'bg-[var(--color-surface-subtle)] border-[var(--color-line)]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--color-ink)] truncate flex items-center gap-1.5">
                              {getCategoryIcon(file.category)}
                              <span className="truncate">{file.name}</span>
                            </p>
                            <p className="text-[10px] text-[var(--color-muted)] mt-0.5 flex items-center gap-1">
                              <span>{Math.max(1, Math.round(file.sizeBytes / 1024))} KB</span>
                              <span>•</span>
                              <span className="inline-flex items-center gap-0.5 text-[var(--color-primary)] font-semibold">
                                <Lock size={9} /> AES-256
                              </span>
                            </p>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setInspectingFileId(isInspecting ? null : file.id)}
                              title="Inspect extracted text"
                              className="p-1 rounded-lg text-[var(--color-muted)] hover:text-[var(--color-primary)]"
                            >
                              <Eye size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadDecrypted(file)}
                              title="Decrypt & download"
                              className="p-1 rounded-lg text-[var(--color-muted)] hover:text-[var(--color-primary)]"
                            >
                              <Download size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteFile(file.id)}
                              title="Delete file"
                              className="p-1 rounded-lg text-[var(--color-muted)] hover:text-rose-600"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>

                        {isInspecting && (
                          <div className="p-2 rounded-lg bg-[var(--color-surface)] border border-[var(--color-line)]">
                            {file.category === 'video' ? (
                              <textarea
                                value={file.transcript || ''}
                                onChange={(e) => handleUpdateTranscript(file.id, e.target.value)}
                                rows={2}
                                className="w-full text-[11px] bg-transparent text-[var(--color-ink)] focus:outline-none"
                              />
                            ) : (
                              <p className="text-[11px] text-[var(--color-ink)] whitespace-pre-wrap max-h-24 overflow-y-auto">
                                {file.textPreview}
                              </p>
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => handleToggleAttach(file.id)}
                          className={`w-full py-1.5 px-2 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1 ${
                            isAttached
                              ? 'bg-[var(--color-primary)] text-white'
                              : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)]'
                          }`}
                        >
                          <Paperclip size={11} /> {isAttached ? 'Attached' : 'Attach'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Main Chat + Reference-Style Composer Column */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`${
            showVaultDrawer ? 'lg:col-span-8 xl:col-span-9' : 'lg:col-span-12'
          } rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-sm flex flex-col min-h-[620px] overflow-hidden relative`}
        >
          {/* Messages Area */}
          <div className="flex-1 p-5 sm:p-6 space-y-5 overflow-y-auto bg-[var(--color-bg)]/35">
            <div className="max-w-4xl mx-auto space-y-5">
              {activeThread?.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'items-start gap-3'}`}
                >
                  {msg.role === 'assistant' && (
                    <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0 mt-1">
                      <Sparkles size={15} />
                    </div>
                  )}
                  <div
                    className={`rounded-2xl p-4 text-sm shadow-sm space-y-3 ${
                      msg.role === 'user'
                        ? 'max-w-xl rounded-tr-sm bg-[var(--color-primary)] text-white'
                        : 'w-full rounded-tl-sm border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)]'
                    }`}
                  >
                    {msg.attachedFileNames && msg.attachedFileNames.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {msg.attachedFileNames.map((name, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 text-[11px] font-medium"
                          >
                            <Paperclip size={11} /> {name}
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="leading-relaxed whitespace-pre-line">{msg.content}</p>

                    {msg.analysis && (
                      <div className="space-y-3 pt-2 border-t border-[var(--color-line)]">
                        {msg.analysis.abnormalSignals.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {msg.analysis.abnormalSignals.map((sig, idx) => (
                              <div
                                key={idx}
                                className="p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-[var(--color-ink)]">{sig.marker}</span>
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                                    {sig.value} ({sig.severity})
                                  </span>
                                </div>
                                <p className="text-[11px] text-[var(--color-muted)] mt-1">{sig.context}</p>
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.analysis.researchSynthesis.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                              Clinical Assessment &amp; Next Steps
                            </p>
                            <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-ink)] leading-relaxed">
                              {msg.analysis.researchSynthesis.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {msg.analysis.crossFileCorrelations.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                              Cross-File Correlations
                            </p>
                            <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-ink)]">
                              {msg.analysis.crossFileCorrelations.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {msg.analysis.dataGaps.length > 0 && (
                          <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)] flex items-center gap-1.5">
                              <AlertTriangle size={12} className="text-amber-600" /> Identified Data Gaps
                            </p>
                            <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-muted)]">
                              {msg.analysis.dataGaps.map((gap, idx) => (
                                <li key={idx}>{gap}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {msg.analysis.followUpQuestions.length > 0 && (
                          <div data-testid="ai-followup-questions" className="space-y-2">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-primary)] flex items-center gap-1.5">
                              <HelpCircle size={13} /> Targeted Follow-Up Questions
                            </p>
                            {msg.analysis.followUpQuestions.map((fq) => (
                              <div
                                key={fq.id}
                                className="p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] space-y-2"
                              >
                                <p className="text-xs font-semibold text-[var(--color-ink)]">{fq.question}</p>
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

                        <p className="text-[10px] text-[var(--color-muted)]">{msg.analysis.disclaimer}</p>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {isGenerating && (
                <div className="flex items-center gap-3 max-w-sm">
                  <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                    <Bot size={15} />
                  </div>
                  <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                    <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                    <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                    <span className="text-[11px] text-[var(--color-muted)] ml-1.5">
                      Synthesizing clinical evidence...
                    </span>
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Bottom-Docked Reference-Style Chat Composer */}
          <div className="p-4 sm:p-5 border-t border-[var(--color-line)] bg-[var(--color-surface)]">
            <div className="max-w-4xl mx-auto space-y-2.5 relative">
              {fileError && (
                <div
                  data-testid="ai-file-error"
                  className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2">
                    <AlertTriangle size={14} className="shrink-0" />
                    {fileError}
                  </span>
                  <button type="button" onClick={() => setFileError(null)} aria-label="Dismiss error">
                    <X size={14} />
                  </button>
                </div>
              )}

              {fileToast && (
                <div className="px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-center gap-2">
                  <CheckCircle2 size={14} />
                  <span>{fileToast}</span>
                </div>
              )}

              {/* Context @ or Command / Popover */}
              {openMenu === 'context' && files.length > 0 && (
                <div className="absolute bottom-full left-0 mb-2 w-72 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-xl p-2 z-30 space-y-1">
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
                      className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-[var(--color-surface-subtle)] text-xs flex items-center gap-2 text-[var(--color-ink)]"
                    >
                      {getCategoryIcon(f.category)}
                      <span className="truncate">{f.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {openMenu === 'commands' && (
                <div className="absolute bottom-full left-0 mb-2 w-80 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-xl p-2 z-30 space-y-1">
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
                      className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-[var(--color-surface-subtle)] text-xs space-y-0.5"
                    >
                      <p className="font-semibold text-[var(--color-primary)]">{c.cmd}</p>
                      <p className="text-[11px] text-[var(--color-muted)]">{c.label}</p>
                    </button>
                  ))}
                </div>
              )}

              {/* Reference-Matched Rounded Composer Box */}
              <div
                data-testid="chat-composer-box"
                className={`rounded-2xl border transition-colors bg-[var(--color-surface-subtle)] p-3.5 space-y-3 ${
                  isDragging
                    ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/20'
                    : 'border-[var(--color-line)] focus-within:border-[var(--color-primary)]'
                }`}
              >
                {/* Top Row: Textarea + Sparkle Deep Research Trigger */}
                <div className="flex items-start gap-2">
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    value={draftMessage}
                    onChange={(e) => handleDraftChange(e.target.value)}
                    onKeyDown={handleTextareaKeyDown}
                    placeholder="@ for clinical context, / for commands, or upload files with +"
                    aria-label="AI Doctor Assistant message input"
                    className="flex-1 resize-none bg-transparent text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none leading-relaxed min-h-[48px]"
                  />
                  <button
                    type="button"
                    data-testid="ai-deep-research-btn"
                    onClick={handleRunDeepResearch}
                    disabled={isGenerating}
                    title={isGenerating ? 'Deep Research synthesis in progress' : 'Run Deep Research Synthesis'}
                    aria-label={isGenerating ? 'Deep Research synthesis in progress' : 'Run Deep Research Synthesis'}
                    aria-busy={isGenerating}
                    className="star-button shrink-0 min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold enabled:hover:bg-[var(--color-primary)] enabled:hover:border-[var(--color-primary)] enabled:hover:text-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)] disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200"
                  >
                    {isGenerating ? (
                      <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles size={16} className="text-[var(--color-primary)] group-hover:text-white" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">Deep Research</span>
                  </button>
                </div>

                {/* Upload Progress Inside Composer */}
                {uploadProgressList.length > 0 && (
                  <div data-testid="ai-upload-progress" className="space-y-1.5">
                    {uploadProgressList.map((item) => (
                      <div
                        key={item.fileName}
                        className="px-3 py-2 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--color-ink)] truncate">{item.fileName}</span>
                          <span className="text-[10px] text-[var(--color-muted)] capitalize">
                            {item.stage} • {item.progress}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[var(--color-surface-subtle)] overflow-hidden">
                          <div
                            className="h-full transition-all duration-300 rounded-full"
                            style={{
                              width: `${item.progress}%`,
                              backgroundColor: item.stage === 'error' ? '#e11d48' : 'var(--color-primary)',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Attached File Chips Inside Composer */}
                {attachedFiles.length > 0 && (
                  <div data-testid="composer-attached-files" className="flex flex-wrap gap-1.5">
                    {attachedFiles.map((file) => (
                      <span
                        key={file.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs text-[var(--color-ink)]"
                      >
                        {getCategoryIcon(file.category)}
                        <span className="max-w-[160px] truncate font-medium">{file.name}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleAttach(file.id)}
                          aria-label={`Remove ${file.name}`}
                          className="text-[var(--color-muted)] hover:text-rose-600"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Bottom Toolbar Inside Composer (Matches Reference Image) */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {/* Left Controls: + Upload, Mode Dropdown, Agent Dropdown */}
                  <div className="flex flex-wrap items-center gap-1.5 relative">
                    <button
                      type="button"
                      data-testid="composer-upload-btn"
                      onClick={() => fileInputRef.current?.click()}
                      title="Upload medical files, images, videos, or PDFs"
                      aria-label="Upload medical files, images, videos, or PDFs"
                      className="w-10 h-10 rounded-xl text-[var(--color-ink)] hover:bg-[var(--color-surface)] border border-transparent hover:border-[var(--color-line)] inline-flex items-center justify-center transition-colors"
                    >
                      <Plus size={18} />
                    </button>

                    {/* Mode Selector (Custom / Deep Research / Lab Correlation) */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setOpenMenu(openMenu === 'mode' ? null : 'mode')}
                        className="px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface)] inline-flex items-center gap-1.5 min-h-[40px]"
                      >
                        <Settings size={14} />
                        <span>{researchMode}</span>
                        <ChevronDown size={13} />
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
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs ${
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

                    {/* Agent Persona Selector */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setOpenMenu(openMenu === 'agent' ? null : 'agent')}
                        className="px-2.5 py-2 rounded-xl text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface)] inline-flex items-center gap-1.5 min-h-[40px]"
                      >
                        <Bot size={14} />
                        <span>{agentPersona}</span>
                        <ChevronDown size={13} />
                      </button>
                      {openMenu === 'agent' && (
                        <div className="absolute bottom-full left-0 mb-1.5 w-44 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-lg p-1 z-30">
                          {(['Clinical Agent', 'Diagnostic Review', 'Triage Assist'] as AgentPersona[]).map((p) => (
                            <button
                              key={p}
                              type="button"
                              onClick={() => {
                                setAgentPersona(p);
                                setOpenMenu(null);
                              }}
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs ${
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

                  {/* Right Controls: Auto Model Routing, Mic, Send Arrow */}
                  <div className="flex items-center gap-1.5 relative">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
                        className="px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--color-ink)] hover:bg-[var(--color-surface)] inline-flex items-center gap-1.5 min-h-[40px] relative"
                      >
                        <span>{modelRouting}</span>
                        <ChevronDown size={13} />
                        <span className="w-2 h-2 rounded-full bg-emerald-500 ml-0.5" />
                      </button>
                      {openMenu === 'model' && (
                        <div className="absolute bottom-full right-0 mb-1.5 w-44 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-lg p-1 z-30">
                          {(['Auto', 'Gemini Multimodal', 'Clinical Engine'] as ModelRouting[]).map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => {
                                setModelRouting(r);
                                setOpenMenu(null);
                              }}
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs ${
                                modelRouting === r
                                  ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] font-semibold'
                                  : 'text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                              }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleVoiceInput}
                      title={isListening ? 'Stop voice dictation' : 'Voice dictation'}
                      aria-label={isListening ? 'Stop voice dictation' : 'Voice dictation'}
                      className={`w-10 h-10 rounded-xl inline-flex items-center justify-center transition-colors ${
                        isListening
                          ? 'bg-rose-100 text-rose-600'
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
                      className="w-10 h-10 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-45 text-white inline-flex items-center justify-center transition-colors shadow-sm"
                    >
                      <ArrowUp size={18} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
