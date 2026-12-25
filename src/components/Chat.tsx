import { useState, useEffect, useRef } from 'react';
import { db } from '../lib/firebase';
import { collection, query, where, addDoc, onSnapshot } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { Send, X, MessageCircle, AlertCircle } from 'lucide-react';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { e2eeService, EncryptedHealthEnvelope } from '../services/security/e2eeService';

interface Message {
  id: string;
  content: string;
  encrypted_envelope?: EncryptedHealthEnvelope;
  sender_id: string;
  created_at: string;
  isLegacyUnreadable?: boolean;
}

interface ChatProps {
  appointmentId: string;
  doctorName: string;
  isOpen: boolean;
  onClose: () => void;
}

export function Chat({ appointmentId, doctorName, isOpen, onClose }: ChatProps) {
  const { user } = useAuth();
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen || !appointmentId) return;

    setLoading(true);
    setError(null);
    const q = query(
      collection(db, 'messages'),
      where('appointment_id', '==', appointmentId)
    );

    const unsubscribe = onSnapshot(
      q,
      async (snapshot) => {
        const rawDocs = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() } as Message));
        const resolved = await Promise.all(
          rawDocs.map(async (m) => {
            // Preserve read-only compatibility for legacy messages encrypted before
            // the temporary removal of chat encryption.
            if (m.encrypted_envelope && m.content === '[Encrypted Clinical Message]') {
              try {
                const plain = await e2eeService.decryptWithPassphrase(
                  m.encrypted_envelope,
                  appointmentId
                );
                return { ...m, content: plain };
              } catch {
                return {
                  ...m,
                  content: 'Previous encrypted message (unavailable).',
                  isLegacyUnreadable: true,
                };
              }
            }
            return m;
          })
        );
        resolved.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
        setMessages(resolved);
        setLoading(false);
      },
      (err) => {
        console.error('Error loading chat messages:', err);
        setError('Unable to load messages for this consultation. Please try again.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [isOpen, appointmentId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = newMessage.trim();
    if (!text || !user) return;

    setSending(true);
    setError(null);
    try {
      await addDoc(collection(db, 'messages'), {
        appointment_id: appointmentId,
        sender_id: user.uid,
        content: text,
        created_at: new Date().toISOString(),
      });

      setNewMessage('');
    } catch (err) {
      console.error('Error sending message:', err);
      setError('Could not send your message. Please check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  if (!isOpen) return null;

  const displayDoctorName = doctorName?.trim() || 'Specialist Physician';

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consultation-chat-title"
    >
      <div className="bg-[var(--color-surface)] text-[var(--color-ink)] border border-[var(--color-line)] rounded-t-[var(--radius-card)] sm:rounded-[var(--radius-card)] shadow-2xl w-full sm:max-w-md h-[85dvh] sm:h-[30rem] sm:max-h-[85vh] flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3.5 border-b border-[var(--color-line)] bg-[var(--color-surface)]">
          <div className="min-w-0">
            <h3
              id="consultation-chat-title"
              className="font-display font-semibold text-base text-[var(--color-ink)] truncate"
            >
              Chat with {displayDoctorName}
            </h3>
            <p className="text-[11px] font-medium text-[var(--color-muted)] flex items-center gap-1 mt-0.5">
              <MessageCircle className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
              <span>Private consultation messaging</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] rounded-xl min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0 transition-colors"
            aria-label="Close chat"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="shrink-0 mx-4 mt-3 px-3 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-200 text-xs flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 bg-[var(--color-bg)]">
          {loading ? (
            <div className="flex items-center justify-center h-full py-8">
              <MedicareWaveLoader variant="inline" text="Loading messages..." />
            </div>
          ) : messages.length === 0 ? (
            <div className="flex items-center justify-center h-full text-sm text-[var(--color-muted)] text-center px-4">
              <p>No messages yet. Start the conversation!</p>
            </div>
          ) : (
            messages.map((msg) => {
              const isMine = msg.sender_id === user?.uid;
              return (
                <div
                  key={msg.id}
                  className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] px-3.5 py-2.5 rounded-2xl break-words ${
                      msg.isLegacyUnreadable
                        ? 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] italic'
                        : isMine
                          ? 'bg-[var(--color-primary)] text-white rounded-br-md'
                          : 'bg-[var(--color-surface)] text-[var(--color-ink)] border border-[var(--color-line)] rounded-bl-md'
                    }`}
                  >
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                    <p
                      className={`text-[10px] mt-1 tabular-nums ${
                        isMine && !msg.isLegacyUnreadable ? 'text-white/80' : 'text-[var(--color-muted)]'
                      }`}
                    >
                      {msg.created_at
                        ? new Date(msg.created_at).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : ''}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        <form
          onSubmit={handleSendMessage}
          className="shrink-0 p-3.5 border-t border-[var(--color-line)] bg-[var(--color-surface)]"
        >
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder="Type a message..."
              aria-label="Message text"
              className="flex-1 min-w-0 min-h-[44px] px-4 py-2 bg-[var(--color-bg)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)] border border-[var(--color-line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-transparent text-sm"
              disabled={sending}
            />
            <button
              type="submit"
              disabled={sending || !newMessage.trim()}
              aria-label="Send message"
              className="btn-primary min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
