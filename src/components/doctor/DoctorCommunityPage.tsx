import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  MessageSquare,
  ThumbsUp,
  Share2,
  Bookmark,
  Building2,
  FileText,
  Sparkles,
  UserPlus,
  UserCheck,
  Trash2,
  Send,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { masterAdminService, MasterDoctorRecord } from '../../services/admin/masterAdminService';

interface CommunityComment {
  id: string;
  authorName: string;
  authorEmail: string;
  text: string;
  createdAt: string;
}

interface CommunityPost {
  id: string;
  authorName: string;
  authorEmail: string;
  authorRole: string;
  hospital: string;
  createdAt: string;
  channel: string;
  content: string;
  attachmentLabel?: string;
  likedBy: string[];
  bookmarkedBy: string[];
  comments: CommunityComment[];
}

const POSTS_STORAGE_KEY = 'olmera_doctor_community_posts_v1';
const CONNECTIONS_STORAGE_KEY = 'olmera_doctor_community_connections_v1';

const CHANNELS = [
  'All Channels',
  'Cardiology & Critical Care',
  'Internal Medicine Rounds',
  'Diagnostics & Imaging',
];

const SEED_POSTS: CommunityPost[] = [
  {
    id: 'comm-post-1',
    authorName: 'Dr. Suresh',
    authorEmail: 'suresh.a@olmera.health',
    authorRole: 'Cardiology • Senior Consultant',
    hospital: 'Olmera Institute of Medical Sciences',
    createdAt: new Date(Date.now() - 3 * 3600000).toISOString(),
    channel: 'Cardiology & Critical Care',
    content:
      'Updated outpatient hypertension titration protocol: review 24-hour ambulatory BP trends before adjusting ACEi/ARB dosing in elderly patients.',
    attachmentLabel: 'Clinical Protocol Note',
    likedBy: ['ablesh@olmera.health'],
    bookmarkedBy: [],
    comments: [
      {
        id: 'cmt-1',
        authorName: 'Dr. Ablesh',
        authorEmail: 'ablesh@olmera.health',
        text: 'Aligned with our Internal Medicine outpatient follow-up checklist.',
        createdAt: new Date(Date.now() - 2 * 3600000).toISOString(),
      },
    ],
  },
  {
    id: 'comm-post-2',
    authorName: 'Dr. Ablesh',
    authorEmail: 'ablesh@olmera.health',
    authorRole: 'Internal Medicine • Senior Consultant',
    hospital: 'Olmera Center for Health',
    createdAt: new Date(Date.now() - 8 * 3600000).toISOString(),
    channel: 'Internal Medicine Rounds',
    content:
      'Grand rounds summary: early metabolic panel screening alongside fasting lipid profiles has improved pre-consultation triage accuracy.',
    likedBy: [],
    bookmarkedBy: [],
    comments: [],
  },
];

function readPosts(): CommunityPost[] {
  if (typeof localStorage === 'undefined') return SEED_POSTS;
  try {
    const raw = localStorage.getItem(POSTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore parse error
  }
  return SEED_POSTS;
}

function readConnections(): Record<string, string[]> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CONNECTIONS_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return {};
}

export function DoctorCommunityPage() {
  const { user } = useAuth();
  const currentEmail = (user?.email || 'suresh.a@olmera.health').trim().toLowerCase();

  const [activeDoctors, setActiveDoctors] = useState<MasterDoctorRecord[]>(() =>
    masterAdminService.getActiveDoctors()
  );
  const [posts, setPosts] = useState<CommunityPost[]>(readPosts);
  const [connectionsMap, setConnectionsMap] = useState<Record<string, string[]>>(readConnections);
  const [selectedChannel, setSelectedChannel] = useState<string>('All Channels');
  const [showSavedOnly, setShowSavedOnly] = useState(false);

  const [newPostContent, setNewPostContent] = useState('');
  const [newPostChannel, setNewPostChannel] = useState('Cardiology & Critical Care');
  const [newAttachmentLabel, setNewAttachmentLabel] = useState('');
  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);

  const syncDoctors = useCallback(() => {
    setActiveDoctors(masterAdminService.getActiveDoctors());
  }, []);

  useEffect(() => {
    syncDoctors();
    return masterAdminService.subscribe(syncDoctors);
  }, [syncDoctors]);

  const currentDoctorProfile = activeDoctors.find(
    (d) => d.email.trim().toLowerCase() === currentEmail
  );
  const currentName = currentDoctorProfile?.fullName || user?.displayName || 'Clinician';
  const currentRoleLabel = currentDoctorProfile
    ? `${currentDoctorProfile.specialization} • ${currentDoctorProfile.hierarchyRole === 'senior_consultant' ? 'Senior Consultant' : 'Resident'}`
    : 'Verified Specialist • Olmera Network';
  const currentHospital = currentDoctorProfile?.hospitalName || 'Olmera Network Facility';

  const persistPosts = (next: CommunityPost[]) => {
    setPosts(next);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(POSTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const myConnections = connectionsMap[currentEmail] || [];
  const peers = activeDoctors.filter((d) => d.email.trim().toLowerCase() !== currentEmail);

  const handleToggleConnect = (peerEmail: string, peerName: string) => {
    const key = peerEmail.trim().toLowerCase();
    const exists = myConnections.includes(key);
    const updated = exists
      ? myConnections.filter((e) => e !== key)
      : [...myConnections, key];
    const nextMap = { ...connectionsMap, [currentEmail]: updated };
    setConnectionsMap(nextMap);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CONNECTIONS_STORAGE_KEY, JSON.stringify(nextMap));
    }
    showToast(exists ? `Disconnected from ${peerName}.` : `Connected with ${peerName}.`);
  };

  const handlePublishPost = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newPostContent.trim();
    if (!content) return;

    const created: CommunityPost = {
      id: `comm-${Date.now().toString(36)}`,
      authorName: currentName,
      authorEmail: currentEmail,
      authorRole: currentRoleLabel,
      hospital: currentHospital,
      createdAt: new Date().toISOString(),
      channel: newPostChannel,
      content,
      ...(newAttachmentLabel.trim() ? { attachmentLabel: newAttachmentLabel.trim() } : {}),
      likedBy: [],
      bookmarkedBy: [],
      comments: [],
    };
    persistPosts([created, ...posts]);
    setNewPostContent('');
    setNewAttachmentLabel('');
    showToast('Clinical update published to Doctor Community.');
  };

  const handleToggleLike = (postId: string) => {
    persistPosts(
      posts.map((p) => {
        if (p.id !== postId) return p;
        const liked = p.likedBy.includes(currentEmail);
        return {
          ...p,
          likedBy: liked
            ? p.likedBy.filter((e) => e !== currentEmail)
            : [...p.likedBy, currentEmail],
        };
      })
    );
  };

  const handleToggleBookmark = (postId: string) => {
    persistPosts(
      posts.map((p) => {
        if (p.id !== postId) return p;
        const saved = p.bookmarkedBy.includes(currentEmail);
        return {
          ...p,
          bookmarkedBy: saved
            ? p.bookmarkedBy.filter((e) => e !== currentEmail)
            : [...p.bookmarkedBy, currentEmail],
        };
      })
    );
  };

  const handleAddComment = (postId: string) => {
    const text = (commentDrafts[postId] || '').trim();
    if (!text) return;
    const comment: CommunityComment = {
      id: `cmt-${Date.now().toString(36)}`,
      authorName: currentName,
      authorEmail: currentEmail,
      text,
      createdAt: new Date().toISOString(),
    };
    persistPosts(
      posts.map((p) => (p.id === postId ? { ...p, comments: [...p.comments, comment] } : p))
    );
    setCommentDrafts((prev) => ({ ...prev, [postId]: '' }));
    setExpandedComments((prev) => ({ ...prev, [postId]: true }));
  };

  const handleDeletePost = (postId: string) => {
    persistPosts(posts.filter((p) => p.id !== postId));
    showToast('Post removed from community feed.');
  };

  const filteredPosts = posts.filter((p) => {
    const matchesChannel = selectedChannel === 'All Channels' || p.channel === selectedChannel;
    const matchesSaved = !showSavedOnly || p.bookmarkedBy.includes(currentEmail);
    return matchesChannel && matchesSaved;
  });

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-fadeIn font-ui">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--color-line)]">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-[var(--color-primary-subtle)] text-[var(--color-primary)] mb-2">
            <Users size={13} /> Doctor Community
          </span>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--color-ink)]">
            Doctor Connectivity & Clinical Network
          </h1>
          <p className="text-sm text-[var(--color-muted)] mt-1">
            Collaborate with verified Olmera specialists, share clinical notes, and manage peer connections.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowSavedOnly(!showSavedOnly)}
          className={`px-4 py-2 rounded-xl border text-xs font-semibold transition-colors min-h-[44px] self-start sm:self-auto inline-flex items-center gap-1.5 ${
            showSavedOnly
              ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
              : 'bg-[var(--color-surface)] text-[var(--color-ink)] border-[var(--color-line)]'
          }`}
        >
          <Bookmark size={14} /> {showSavedOnly ? 'Showing Saved' : 'Saved Posts'}
        </button>
      </div>

      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={15} className="shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* 3-Column LinkedIn-Style Responsive Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Sidebar: Doctor Profile Card & Channels */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] overflow-hidden shadow-sm">
            <div className="h-16 bg-[var(--color-primary)]" />
            <div className="px-5 pb-5 -mt-8">
              <div className="w-16 h-16 rounded-2xl bg-[var(--color-surface)] border-2 border-[var(--color-line)] flex items-center justify-center text-[var(--color-primary)] font-display text-xl font-semibold shadow-sm">
                {currentName.replace(/^Dr\.?\s*/i, '').slice(0, 2).toUpperCase() || 'MD'}
              </div>
              <h2 className="font-display text-lg font-semibold text-[var(--color-ink)] mt-3">
                {currentName}
              </h2>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">{currentRoleLabel}</p>
              <p className="text-[11px] text-[var(--color-muted)] mt-1 flex items-center gap-1">
                <Building2 size={11} /> {currentHospital}
              </p>

              <div className="mt-4 pt-4 border-t border-[var(--color-line)] space-y-2.5 text-xs">
                <div className="flex items-center justify-between text-[var(--color-muted)]">
                  <span>Peer Connections</span>
                  <span className="font-semibold text-[var(--color-ink)]">{myConnections.length}</span>
                </div>
                <div className="flex items-center justify-between text-[var(--color-muted)]">
                  <span>Published Posts</span>
                  <span className="font-semibold text-[var(--color-ink)]">
                    {posts.filter((p) => p.authorEmail === currentEmail).length}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 shadow-sm space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--color-muted)]">
              Clinical Channels
            </h3>
            <div className="space-y-1.5 text-xs">
              {CHANNELS.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setSelectedChannel(ch)}
                  className={`w-full text-left px-3 py-2.5 rounded-xl font-medium transition-colors min-h-[40px] ${
                    selectedChannel === ch
                      ? 'bg-[var(--color-primary)] text-white'
                      : 'text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                  }`}
                >
                  {ch}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Center Feed: Post Composer + Interactive Feed */}
        <main className="lg:col-span-6 space-y-5">
          <form
            onSubmit={handlePublishPost}
            className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 shadow-sm space-y-3.5"
          >
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center font-semibold text-sm shrink-0">
                {currentName.replace(/^Dr\.?\s*/i, '').slice(0, 2).toUpperCase() || 'DR'}
              </div>
              <textarea
                rows={3}
                value={newPostContent}
                onChange={(e) => setNewPostContent(e.target.value)}
                placeholder="Share a clinical insight, anonymized case note, or protocol update..."
                aria-label="Write a clinical community post"
                className="w-full px-4 py-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-primary)] resize-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-line)]/70">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={newPostChannel}
                  onChange={(e) => setNewPostChannel(e.target.value)}
                  aria-label="Select clinical channel"
                  className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs font-medium text-[var(--color-ink)] min-h-[40px]"
                >
                  {CHANNELS.filter((c) => c !== 'All Channels').map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
                <div className="relative flex items-center">
                  <FileText size={13} className="absolute left-2.5 text-[var(--color-muted)] pointer-events-none" />
                  <input
                    type="text"
                    value={newAttachmentLabel}
                    onChange={(e) => setNewAttachmentLabel(e.target.value)}
                    placeholder="Optional case/note tag"
                    className="pl-7 pr-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs text-[var(--color-ink)] min-h-[40px]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={!newPostContent.trim()}
                className="px-4 py-2 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold min-h-[44px] inline-flex items-center gap-1.5"
              >
                <Send size={13} /> Publish Post
              </button>
            </div>
          </form>

          {filteredPosts.length === 0 ? (
            <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-10 text-center text-sm text-[var(--color-muted)]">
              No clinical posts match this filter yet.
            </div>
          ) : (
            filteredPosts.map((post) => {
              const isLiked = post.likedBy.includes(currentEmail);
              const isSaved = post.bookmarkedBy.includes(currentEmail);
              const commentsOpen = Boolean(expandedComments[post.id]);
              return (
                <article
                  key={post.id}
                  className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 sm:p-6 shadow-sm space-y-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center font-semibold text-sm shrink-0">
                        {post.authorName.replace(/^Dr\.?\s*/i, '').slice(0, 2).toUpperCase() || 'MD'}
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--color-ink)]">{post.authorName}</h3>
                        <p className="text-xs text-[var(--color-muted)]">{post.authorRole}</p>
                        <p className="text-[11px] text-[var(--color-muted)] flex items-center gap-1 mt-0.5">
                          <Building2 size={11} /> {post.hospital} • {new Date(post.createdAt).toLocaleString()}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="px-2.5 py-1 rounded-lg bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[11px] font-medium text-[var(--color-muted)]">
                        {post.channel}
                      </span>
                      {post.authorEmail === currentEmail && (
                        <button
                          type="button"
                          onClick={() => handleDeletePost(post.id)}
                          aria-label="Delete post"
                          className="p-2 rounded-lg text-[var(--color-muted)] hover:text-rose-600"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-sm text-[var(--color-ink)] leading-relaxed whitespace-pre-line">
                    {post.content}
                  </p>

                  {post.attachmentLabel && (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] text-xs font-medium">
                      <FileText size={13} /> {post.attachmentLabel}
                    </div>
                  )}

                  <div className="pt-3 border-t border-[var(--color-line)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleLike(post.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors min-h-[44px] ${
                          isLiked
                            ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] font-semibold'
                            : 'text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)]'
                        }`}
                      >
                        <ThumbsUp size={14} /> Appreciate ({post.likedBy.length})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)] min-h-[44px]"
                      >
                        <MessageSquare size={14} /> Comments ({post.comments.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => showToast('Post link copied for clinical peer sharing.')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)] min-h-[44px]"
                      >
                        <Share2 size={14} /> Share
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleBookmark(post.id)}
                      aria-label="Save post"
                      className={`p-2.5 rounded-xl min-h-[44px] min-w-[44px] flex items-center justify-center transition-colors ${
                        isSaved
                          ? 'text-[var(--color-primary)] bg-[var(--color-primary-subtle)]'
                          : 'text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)]'
                      }`}
                    >
                      <Bookmark size={15} />
                    </button>
                  </div>

                  {commentsOpen && (
                    <div className="pt-3 border-t border-[var(--color-line)]/60 space-y-3">
                      {post.comments.map((c) => (
                        <div
                          key={c.id}
                          className="p-3 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]/60 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[var(--color-ink)]">{c.authorName}</span>
                            <span className="text-[10px] text-[var(--color-muted)]">
                              {new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="text-[var(--color-ink)]">{c.text}</p>
                        </div>
                      ))}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={commentDrafts[post.id] || ''}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({ ...prev, [post.id]: e.target.value }))
                          }
                          placeholder="Add a clinical peer comment..."
                          className="flex-1 px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs text-[var(--color-ink)] min-h-[40px]"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddComment(post.id)}
                          className="px-3.5 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold min-h-[40px]"
                        >
                          Reply
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </main>

        {/* Right Sidebar: Verified Peer Directory */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 shadow-sm space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles size={15} className="text-[var(--color-primary)]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--color-muted)]">
                Verified Peer Network
              </h3>
            </div>
            <div className="space-y-3">
              {peers.length === 0 ? (
                <p className="text-xs text-[var(--color-muted)]">No other active peers currently listed.</p>
              ) : (
                peers.map((peer) => {
                  const isConnected = myConnections.includes(peer.email.trim().toLowerCase());
                  return (
                    <div
                      key={peer.id}
                      className="p-3 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]/60 space-y-2"
                    >
                      <div>
                        <p className="text-xs font-semibold text-[var(--color-ink)]">{peer.fullName}</p>
                        <p className="text-[11px] text-[var(--color-muted)]">
                          {peer.specialization} • {peer.hospitalName}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleConnect(peer.email, peer.fullName)}
                        className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold min-h-[38px] transition-colors ${
                          isConnected
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                            : 'bg-[var(--color-primary)] text-white hover:bg-[var(--color-primary-hover)]'
                        }`}
                      >
                        {isConnected ? <UserCheck size={13} /> : <UserPlus size={13} />}
                        {isConnected ? 'Connected' : 'Connect'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
