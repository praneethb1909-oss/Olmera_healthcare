import React, { useState, useEffect, useRef } from 'react';
import {
  MessageSquare, Send, ShieldCheck, CheckCheck, Search, AlertCircle
} from 'lucide-react';
import { db } from '../lib/firebase';
import {
  collection, query, where, orderBy, addDoc, serverTimestamp, onSnapshot
} from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';

interface Message {
  id: string;
  sender: 'user' | 'support';
  text: string;
  time: any;
  status: 'sent' | 'delivered' | 'read';
}

export function SupportChatPage() {
  const { user } = useAuth();
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      setMessages([]);
      return;
    }

    const q = query(
      collection(db, 'support_chats'),
      where('user_id', '==', user.uid),
      orderBy('time', 'asc')
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const msgs = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() } as Message));
        setMessages(msgs);
        setLoading(false);
        setErrorMsg(null);
        setTimeout(() => {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }
        }, 60);
      },
      (err) => {
        console.error('Error subscribing to support_chats:', err);
        setErrorMsg('Unable to load your messages right now. Please try again shortly.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [user]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text || !user || sending) return;

    setSending(true);
    setErrorMsg(null);
    setInputText('');

    try {
      await addDoc(collection(db, 'support_chats'), {
        user_id: user.uid,
        sender: 'user',
        text,
        time: serverTimestamp(),
        status: 'sent',
      });
    } catch (error) {
      console.error('Error sending support message:', error);
      setInputText(text);
      setErrorMsg('Message could not be sent. Please check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  const formatTime = (timestamp: any) => {
    if (!timestamp) return 'Sending...';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const formatDateLabel = (timestamp: any) => {
    if (!timestamp) return '';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  const lastMessage = messages[messages.length - 1];
  const visibleMessages = searchTerm.trim()
    ? messages.filter((m) => m.text.toLowerCase().includes(searchTerm.trim().toLowerCase()))
    : messages;

  return (
    <div className="h-[calc(100vh-160px)] min-h-[520px] flex flex-col animate-fadeIn font-ui">
      <div className="flex-1 flex overflow-hidden card-olmera shadow-sm">
        {/* Thread Sidebar */}
        <aside className="hidden md:flex w-80 border-r border-[var(--color-line)] flex-col bg-[var(--color-surface)]">
          <div className="p-5 border-b border-[var(--color-line)] space-y-3">
            <h2 className="text-xl font-display font-semibold text-[var(--color-ink)]">Care Concierge</h2>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={14} />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search messages..."
                aria-label="Search care concierge messages"
                className="input-field w-full pl-9 py-2 min-h-[40px] text-xs"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            <div className="p-3.5 rounded-2xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] flex items-center gap-3">
              <div className="w-11 h-11 bg-[var(--color-primary)] rounded-xl flex items-center justify-center text-white shrink-0">
                <ShieldCheck size={20} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex justify-between items-baseline gap-2">
                  <h4 className="text-sm font-semibold text-[var(--color-ink)] truncate">Olmera Support</h4>
                  {lastMessage && (
                    <span className="text-[10px] text-[var(--color-muted)] shrink-0">
                      {formatTime(lastMessage.time)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--color-muted)] truncate mt-0.5">
                  {lastMessage ? lastMessage.text : 'No messages yet'}
                </p>
              </div>
            </div>
          </div>
        </aside>

        {/* Conversation Area */}
        <section className="flex-1 flex flex-col bg-[var(--color-bg)] min-w-0">
          {/* Header */}
          <div className="p-4 sm:p-5 bg-[var(--color-surface)] border-b border-[var(--color-line)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 bg-[var(--color-primary)] rounded-xl flex items-center justify-center text-white shrink-0">
                <ShieldCheck size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-display font-semibold text-[var(--color-ink)] truncate">
                  Olmera Care Concierge
                </h3>
                <p className="text-xs text-[var(--color-muted)]">
                  Messages are delivered to our care coordination desk
                </p>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mx-4 mt-4 p-3 rounded-xl border border-[var(--color-rose)]/40 bg-[var(--color-surface-subtle)] flex items-center gap-2 text-xs text-[var(--color-rose)]"
            >
              <AlertCircle size={15} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
            {loading ? (
              <div className="flex items-center justify-center h-full py-12">
                <MedicareWaveLoader variant="inline" text="Loading conversation..." />
              </div>
            ) : !user ? (
              <div className="flex flex-col items-center justify-center h-full text-center max-w-sm mx-auto space-y-2">
                <MessageSquare size={36} className="text-[var(--color-muted)] opacity-50" />
                <p className="text-sm font-semibold text-[var(--color-ink)]">Sign in required</p>
                <p className="text-xs text-[var(--color-muted)]">
                  Sign in to your patient account to message the Care Concierge.
                </p>
              </div>
            ) : visibleMessages.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center max-w-sm mx-auto space-y-2">
                <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] flex items-center justify-center text-[var(--color-muted)]">
                  <MessageSquare size={24} />
                </div>
                <p className="text-sm font-semibold text-[var(--color-ink)]">
                  {searchTerm.trim() ? 'No matching messages' : 'No messages yet'}
                </p>
                <p className="text-xs text-[var(--color-muted)] leading-relaxed">
                  {searchTerm.trim()
                    ? 'Try another search term or clear the search box.'
                    : 'Send a question about appointments, billing, or records and our team will respond here.'}
                </p>
              </div>
            ) : (
              visibleMessages.map((msg, idx) => {
                const prevDate = idx > 0 ? formatDateLabel(visibleMessages[idx - 1].time) : '';
                const currDate = formatDateLabel(msg.time);
                const showDate = currDate && currDate !== prevDate;
                return (
                  <React.Fragment key={msg.id}>
                    {showDate && (
                      <div className="text-center py-1">
                        <span className="text-[11px] font-medium text-[var(--color-muted)] bg-[var(--color-surface)] border border-[var(--color-line)] px-3 py-1 rounded-full">
                          {currDate}
                        </span>
                      </div>
                    )}
                    <div className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[82%] sm:max-w-[70%] flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}>
                        <div
                          className={`px-4 py-3 rounded-2xl text-sm leading-relaxed border ${
                            msg.sender === 'user'
                              ? 'bg-[var(--color-primary)] text-white border-transparent rounded-tr-sm'
                              : 'bg-[var(--color-surface)] text-[var(--color-ink)] border-[var(--color-line)] rounded-tl-sm'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1.5 text-[11px] text-[var(--color-muted)]">
                          <span>{formatTime(msg.time)}</span>
                          {msg.sender === 'user' && (
                            <CheckCheck
                              size={13}
                              className={msg.status === 'read' ? 'text-[var(--color-primary)]' : 'text-[var(--color-muted)]'}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  </React.Fragment>
                );
              })
            )}
          </div>

          {/* Input */}
          <div className="p-4 bg-[var(--color-surface)] border-t border-[var(--color-line)]">
            <form onSubmit={handleSend} className="flex items-center gap-2.5">
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={!user || sending}
                placeholder={user ? 'Write a message to Care Concierge...' : 'Sign in to send a message'}
                aria-label="Message to Care Concierge"
                className="input-field flex-1 min-h-[44px] px-4 py-2.5 text-sm"
              />
              <button
                type="submit"
                disabled={!user || !inputText.trim() || sending}
                aria-label="Send message"
                className="btn-primary min-w-[44px] min-h-[44px] px-4 rounded-xl inline-flex items-center justify-center gap-2 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Send size={18} />
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
