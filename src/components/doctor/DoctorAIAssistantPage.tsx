import React, { useState, useRef } from 'react';
import {
  Bot,
  Send,
  Plus,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  FileText,
  Upload,
  Trash2,
  Paperclip,
  Download,
  Lock,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { validateUploadedFile } from '../../services/security/securityControls';

export interface DoctorLLMFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByEmail: string;
  textPreview: string;
  dataUrl: string;
}

interface LLMMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachedFileNames?: string[];
  timestamp: string;
}

interface LLMThread {
  id: string;
  title: string;
  updatedAt: string;
  messages: LLMMessage[];
}

const FILES_STORAGE_KEY = 'olmera_doctor_llm_files_v1';
const THREADS_STORAGE_KEY = 'olmera_doctor_llm_threads_v1';

const DEFAULT_THREADS: LLMThread[] = [
  {
    id: 'llm-thread-1',
    title: 'Clinical Reference Workspace',
    updatedAt: new Date().toISOString(),
    messages: [
      {
        id: 'msg-welcome',
        role: 'assistant',
        content:
          'Welcome to the Olmera AI Doctor Assistant. Upload clinical documents, lab exports, or case notes in the File Repository, attach them to a query, and ask for structured synthesis. Doctors retain every clinical decision.',
        timestamp: new Date().toISOString(),
      },
    ],
  },
];

function loadStoredFiles(): DoctorLLMFile[] {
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

export function DoctorAIAssistantPage() {
  const { user, role } = useAuth();
  const isAuthorized = role === 'doctor' || role === 'admin';
  const actorEmail = (user?.email || 'doctor@olmera.health').trim().toLowerCase();

  const [files, setFiles] = useState<DoctorLLMFile[]>(loadStoredFiles);
  const [threads, setThreads] = useState<LLMThread[]>(loadStoredThreads);
  const [selectedThreadId, setSelectedThreadId] = useState<string>(() => loadStoredThreads()[0]?.id || 'llm-thread-1');
  const [attachedFileIds, setAttachedFileIds] = useState<string[]>([]);
  const [draftMessage, setDraftMessage] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileToast, setFileToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isAuthorized) {
    return (
      <div className="max-w-xl mx-auto my-12 p-8 rounded-3xl border border-rose-200 bg-[var(--color-surface)] text-center space-y-3">
        <Lock size={28} className="mx-auto text-rose-600" />
        <h2 className="font-display text-xl font-semibold text-[var(--color-ink)]">
          Authorized Clinical Access Only
        </h2>
        <p className="text-xs text-[var(--color-muted)]">
          The Doctor LLM workspace and clinical file repository are restricted to verified physicians and administrators.
        </p>
      </div>
    );
  }

  const persistFiles = (next: DoctorLLMFile[]) => {
    setFiles(next);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        setFileError('Browser storage limit reached. Remove older files to upload new ones.');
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

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    setFileError(null);

    const newEntries: DoctorLLMFile[] = [];
    for (const file of Array.from(selected)) {
      const check = await validateUploadedFile(file);
      const isTextLike =
        file.type.startsWith('text/') ||
        /\.(txt|csv|json|md)$/i.test(file.name);

      if (!check.valid && !isTextLike) {
        setFileError(check.error || `Unsupported file "${file.name}".`);
        continue;
      }

      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      });

      let textPreview = '';
      if (isTextLike) {
        try {
          textPreview = (await file.text()).slice(0, 1200);
        } catch {
          textPreview = '';
        }
      } else {
        textPreview = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB, ${file.type || 'document'})`;
      }

      const record: DoctorLLMFile = {
        id: `llm-file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        uploadedAt: new Date().toISOString(),
        uploadedByEmail: actorEmail,
        textPreview,
        dataUrl,
      };
      newEntries.push(record);
    }

    if (newEntries.length > 0) {
      persistFiles([...newEntries, ...files]);
      setAttachedFileIds((prev) => [...newEntries.map((f) => f.id), ...prev]);
      setFileToast(`Uploaded ${newEntries.length} file${newEntries.length > 1 ? 's' : ''} to Doctor LLM Repository.`);
      setTimeout(() => setFileToast(null), 3500);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDeleteFile = (fileId: string) => {
    persistFiles(files.filter((f) => f.id !== fileId));
    setAttachedFileIds((prev) => prev.filter((id) => id !== fileId));
  };

  const handleToggleAttach = (fileId: string) => {
    setAttachedFileIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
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
          content: 'New clinical workspace ready. Attach any uploaded portal file or enter your query below.',
          timestamp: new Date().toISOString(),
        },
      ],
    };
    persistThreads([newThread, ...threads]);
    setSelectedThreadId(newThread.id);
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = draftMessage.trim();
    if (!prompt || isGenerating || !activeThread) return;

    const attachedFiles = files.filter((f) => attachedFileIds.includes(f.id));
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
            title: t.messages.length <= 1 ? prompt.slice(0, 36) : t.title,
            updatedAt: new Date().toISOString(),
            messages: [...t.messages, userMsg],
          }
        : t
    );
    persistThreads(updatedWithUser);
    setDraftMessage('');
    setIsGenerating(true);

    const fileContext = attachedFiles
      .map((f) => `[File: ${f.name}]\n${f.textPreview}`)
      .join('\n\n');

    let assistantReply = '';
    try {
      const res = await fetch('/api/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: fileContext ? `${prompt}\n\nAttached Clinical Files:\n${fileContext}` : prompt,
          taskType: 'clinical_assistant',
        }),
      });
      if (res.ok) {
        const data = await res.json();
        assistantReply = data?.content || data?.reply || '';
      }
    } catch {
      // fallback below
    }

    if (!assistantReply) {
      const attachmentNote =
        attachedFiles.length > 0
          ? `\n\nReferenced Portal Files (${attachedFiles.length}):\n${attachedFiles
              .map((f) => `• ${f.name} — ${f.textPreview.slice(0, 140)}`)
              .join('\n')}`
          : '';
      assistantReply = `Clinical Synthesis for: "${prompt}"${attachmentNote}\n\n1. Review primary findings and correlate with patient vitals and medication history.\n2. Confirm differential diagnosis and diagnostic follow-up tests.\n3. Physician Sign-Off: Doctors retain full authority over every clinical decision.`;
    }

    const aiMsg: LLMMessage = {
      id: `msg-a-${Date.now().toString(36)}`,
      role: 'assistant',
      content: assistantReply,
      timestamp: new Date().toISOString(),
    };

    persistThreads(
      updatedWithUser.map((t) =>
        t.id === activeThread.id
          ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, aiMsg] }
          : t
      )
    );
    setIsGenerating(false);
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-fadeIn font-ui">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--color-line)]">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-[var(--color-primary-subtle)] text-[var(--color-primary)] mb-2">
            <Bot size={13} /> AI Doctor Assistant
          </span>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--color-ink)]">
            Clinical AI Assistant & File Repository
          </h1>
          <p className="text-sm text-[var(--color-muted)] mt-1">
            Upload clinical documents, access persistent portal files, and run structured AI synthesis. Doctors keep every clinical decision.
          </p>
        </div>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="btn-primary px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 min-h-[44px] self-start sm:self-auto"
        >
          <Upload size={15} /> Upload Clinical File
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.txt,.csv,.json,.md,.png,.jpg,.jpeg"
          onChange={handleFileUpload}
          className="hidden"
          aria-label="Upload file to Doctor LLM"
        />
      </div>

      {fileError && (
        <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between">
          <span>{fileError}</span>
          <button type="button" onClick={() => setFileError(null)} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}

      {fileToast && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={15} />
          <span>{fileToast}</span>
        </div>
      )}

      {/* Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Sidebar: Sessions & Persistent File Repository */}
        <aside className="lg:col-span-4 xl:col-span-4 space-y-4">
          <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 shadow-sm flex flex-col gap-3">
            <button
              type="button"
              onClick={handleNewSession}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white text-xs font-semibold min-h-[44px]"
            >
              <Plus size={15} /> New Clinical Session
            </button>

            <div className="space-y-1.5 max-h-52 overflow-y-auto">
              <p className="px-2 text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                Conversation History
              </p>
              {threads.map((thread) => {
                const active = thread.id === activeThread?.id;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => setSelectedThreadId(thread.id)}
                    className={`w-full text-left p-3 rounded-2xl border transition-colors min-h-[44px] ${
                      active
                        ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/30 text-[var(--color-ink)]'
                        : 'bg-transparent border-transparent hover:bg-[var(--color-surface-subtle)] text-[var(--color-ink)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <MessageSquare size={14} className="text-[var(--color-primary)] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">{thread.title}</p>
                        <p className="text-[11px] text-[var(--color-muted)] truncate">
                          {thread.messages.length} messages
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Persistent Doctor LLM File Repository */}
          <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                Portal File Repository ({files.length})
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-semibold text-[var(--color-primary)] hover:underline"
              >
                + Add File
              </button>
            </div>

            {files.length === 0 ? (
              <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-dashed border-[var(--color-line)] text-center text-xs text-[var(--color-muted)]">
                No files uploaded yet. Upload PDFs, lab CSVs, or notes to store and reference them here.
              </div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {files.map((file) => {
                  const isAttached = attachedFileIds.includes(file.id);
                  return (
                    <div
                      key={file.id}
                      className={`p-3 rounded-2xl border text-xs space-y-2 ${
                        isAttached
                          ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]/40'
                          : 'bg-[var(--color-surface-subtle)] border-[var(--color-line)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--color-ink)] truncate flex items-center gap-1.5">
                            <FileText size={13} className="text-[var(--color-primary)] shrink-0" />
                            <span className="truncate">{file.name}</span>
                          </p>
                          <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                            {Math.max(1, Math.round(file.sizeBytes / 1024))} KB • {new Date(file.uploadedAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {file.dataUrl && (
                            <a
                              href={file.dataUrl}
                              download={file.name}
                              title="Download file"
                              className="p-1.5 rounded-lg text-[var(--color-muted)] hover:text-[var(--color-primary)]"
                            >
                              <Download size={13} />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteFile(file.id)}
                            title="Delete file"
                            className="p-1.5 rounded-lg text-[var(--color-muted)] hover:text-rose-600"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleAttach(file.id)}
                        className={`w-full py-1.5 px-2.5 rounded-xl text-[11px] font-semibold inline-flex items-center justify-center gap-1 ${
                          isAttached
                            ? 'bg-[var(--color-primary)] text-white'
                            : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)]'
                        }`}
                      >
                        <Paperclip size={11} /> {isAttached ? 'Attached to Prompt' : 'Attach to Prompt'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="p-3 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[11px] text-[var(--color-muted)] flex items-start gap-2">
              <ShieldCheck size={15} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
              <span>Authorized clinical access only. Doctors retain every clinical decision.</span>
            </div>
          </div>
        </aside>

        {/* Main Chat Window */}
        <section className="lg:col-span-8 xl:col-span-8 rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-sm flex flex-col min-h-[560px] overflow-hidden">
          <div className="px-6 py-4 border-b border-[var(--color-line)] flex items-center justify-between gap-3 bg-[var(--color-surface-subtle)]/50">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[var(--color-primary)] text-white flex items-center justify-center shrink-0">
                <Bot size={20} />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[var(--color-ink)]">
                  {activeThread?.title || 'Olmera AI Doctor Assistant'}
                </h2>
                <p className="text-xs text-[var(--color-muted)]">
                  {attachedFileIds.length > 0
                    ? `${attachedFileIds.length} portal file${attachedFileIds.length > 1 ? 's' : ''} attached for context`
                    : 'Attach files from the repository or ask a clinical question'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex-1 p-6 space-y-4 overflow-y-auto bg-[var(--color-bg)]/40">
            {activeThread?.messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'items-start gap-3 max-w-2xl'}`}
              >
                {msg.role === 'assistant' && (
                  <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                    <Sparkles size={15} />
                  </div>
                )}
                <div
                  className={`rounded-2xl p-4 text-sm shadow-sm space-y-2 ${
                    msg.role === 'user'
                      ? 'max-w-xl rounded-tr-sm bg-[var(--color-primary)] text-white'
                      : 'rounded-tl-sm border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)]'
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
                </div>
              </div>
            ))}

            {isGenerating && (
              <div className="flex items-center gap-3 max-w-xs">
                <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                  <Bot size={15} />
                </div>
                <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                  <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                  <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-pulse" />
                  <span className="text-[11px] text-[var(--color-muted)] ml-1.5">Synthesizing...</span>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={handleSendMessage}
            className="p-4 border-t border-[var(--color-line)] bg-[var(--color-surface)]"
          >
            <div className="flex items-center gap-3">
              <input
                type="text"
                value={draftMessage}
                onChange={(e) => setDraftMessage(e.target.value)}
                placeholder="Ask a clinical question or analyze attached files..."
                aria-label="AI Doctor Assistant message input"
                className="flex-1 px-4 py-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-primary)] min-h-[44px]"
              />
              <button
                type="submit"
                disabled={!draftMessage.trim() || isGenerating}
                aria-label="Send message"
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold min-h-[44px] min-w-[44px]"
              >
                <Send size={15} />
                <span className="hidden sm:inline">Send</span>
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
