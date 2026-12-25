import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ShieldCheck, Lock, Send, Paperclip, Download, Plus, X, Eye,
  Users, Search, AlertTriangle, FileText, Loader2, Stethoscope, User, Image as ImageIcon,
  Phone, Video, VideoOff, Mic, MicOff, PhoneOff, MessageSquare, UserPlus, KeyRound, RefreshCw
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import { doctorManagementService } from '../../services/clinical/doctorManagementService';
import {
  ALLOWED_CHAT_ATTACHMENT_ACCEPT,
  careTeamChatService,
  CareTeamMember,
  CareTeamMemberRole,
  DecryptedCareTeamMessage,
  DecryptedCareTeamRoom,
  formatAttachmentSize,
  validateAttachmentFile,
  type IdentityStatus,
} from '../../services/security/careTeamChatService';
import {
  listPatientDirectory,
  lookupPatientById,
  normalizePatientId,
  type PatientIdLookupResult,
} from '../../services/clinical/patientIdService';

interface CareTeamChatPanelProps {
  portalRole: CareTeamMemberRole;
}

const PORTAL_META: Record<
  CareTeamMemberRole,
  { title: string; subtitle: string; badge: string; emptyHint: string }
> = {
  patient: {
    title: 'My Care Team Chat',
    subtitle: 'Private, end-to-end encrypted messaging with your assigned junior and senior doctors.',
    badge: 'Patient Portal · Isolated',
    emptyHint: 'Only conversations where you are the assigned patient appear here.',
  },
  junior_resident: {
    title: 'Resident Care Team Chat',
    subtitle: 'Encrypted clinical collaboration with your supervising consultant and assigned patients.',
    badge: 'Junior Doctor Portal · Isolated',
    emptyHint: 'Only care teams assigned to your resident account are visible here.',
  },
  senior_consultant: {
    title: 'Consultant Care Team Chat',
    subtitle: 'End-to-end encrypted supervision and patient communication across your care teams.',
    badge: 'Senior Doctor Portal · Isolated',
    emptyHint: 'Only care teams under your direct supervision appear here.',
  },
};

const ROLE_LABELS: Record<CareTeamMemberRole, string> = {
  patient: 'Patient',
  junior_resident: 'Junior Doctor',
  senior_consultant: 'Senior Doctor',
};

interface ParticipantCandidate {
  uid: string;
  name: string;
  role: CareTeamMemberRole;
  detail: string;
}

/**
 * Doctor participants built from the local (offline/demo) doctor-management store.
 * Used only when Firebase is not configured; the ids here are store-local and never
 * match a real authenticated account.
 */
function buildLocalDoctorCandidates(): { seniors: ParticipantCandidate[]; juniors: ParticipantCandidate[] } {
  const all = doctorManagementService.getAllDoctors().filter((d) => d.status === 'active');
  const map = (role: CareTeamMemberRole) =>
    all
      .filter((d) => d.hierarchyRole === role)
      .map<ParticipantCandidate>((d) => ({ uid: d.id, name: d.fullName, role, detail: d.specialization }));
  return { seniors: map('senior_consultant'), juniors: map('junior_resident') };
}

type CallMode = 'voice' | 'video';
type CallStatus = 'connecting' | 'ringing' | 'active';

interface ActiveCall {
  mode: CallMode;
  status: CallStatus;
  startedAt: number | null;
  muted: boolean;
  cameraOn: boolean;
}

const CALL_STATUS_LABEL: Record<CallStatus, string> = {
  connecting: 'Connecting…',
  ringing: 'Ringing…',
  active: 'Connected',
};

function formatCallDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, totalSeconds) : 0;
  const minutes = Math.floor(safe / 60).toString().padStart(2, '0');
  const seconds = Math.floor(safe % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function initialsFrom(name: string): string {
  const parts = name.split(/[\s·]+/).filter(Boolean);
  const chars = parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '');
  return chars.join('') || 'O';
}

export function CareTeamChatPanel({ portalRole }: CareTeamChatPanelProps) {
  const { user, hospitalId } = useAuth();
  const currentUid = user?.uid || '';
  const currentName =
    user?.displayName || (user?.email ? user.email.split('@')[0] : ROLE_LABELS[portalRole]);
  const meta = PORTAL_META[portalRole];

  const [identityReady, setIdentityReady] = useState(false);
  const [identityStatus, setIdentityStatus] = useState<IdentityStatus | null>(null);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [keyModalMode, setKeyModalMode] = useState<'backup' | 'restore'>('backup');
  const [keyPassphrase, setKeyPassphrase] = useState('');
  const [keyActionBusy, setKeyActionBusy] = useState(false);
  const [keyActionError, setKeyActionError] = useState<string | null>(null);
  const [resyncingRoom, setResyncingRoom] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [rooms, setRooms] = useState<DecryptedCareTeamRoom[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [roomSearch, setRoomSearch] = useState('');

  const [messages, setMessages] = useState<DecryptedCareTeamMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftKind, setDraftKind] = useState<'text' | 'clinical_note'>('text');
  const [draftFile, setDraftFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [sendStage, setSendStage] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<{
    fileName: string;
    mimeType: string;
    blobUrl: string;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Create Care Team Modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [subject, setSubject] = useState('');
  const [department, setDepartment] = useState('General Medicine');
  const [careContext, setCareContext] = useState('');
  const [selectedPatientUid, setSelectedPatientUid] = useState('');
  const [selectedSeniorUid, setSelectedSeniorUid] = useState('');
  const [selectedJuniorUid, setSelectedJuniorUid] = useState('');
  const [creating, setCreating] = useState(false);
  const [patients, setPatients] = useState<ParticipantCandidate[]>([]);
  const [patientInputMode, setPatientInputMode] = useState<'dropdown' | 'manual_id'>('dropdown');
  const [patientDropdownSearch, setPatientDropdownSearch] = useState('');
  const [manualPatientId, setManualPatientId] = useState('');
  const [manualLookup, setManualLookup] = useState<PatientIdLookupResult | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  // Add Junior Doctor Modal
  const [showJuniorModal, setShowJuniorModal] = useState(false);
  const [juniorQuery, setJuniorQuery] = useState('');
  const [selectedJuniorInviteUid, setSelectedJuniorInviteUid] = useState('');
  const [addingJunior, setAddingJunior] = useState(false);

  // In-chat Call (voice + video)
  const [call, setCall] = useState<ActiveCall | null>(null);
  const [callView, setCallView] = useState<'call' | 'chat'>('chat');
  const [callElapsed, setCallElapsed] = useState(0);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // 1. Initialize ECDH identity key pair & detect cross-origin/device key drift
  useEffect(() => {
    if (!currentUid) return;
    let active = true;
    careTeamChatService
      .getIdentityStatus(currentUid)
      .then((status) => {
        if (!active) return;
        setIdentityStatus(status);
        setIdentityReady(true);
      })
      .catch((err) => {
        if (active) {
          setErrorBanner(err instanceof Error ? err.message : 'Unable to initialize end-to-end encryption keys.');
        }
      });
    return () => {
      active = false;
    };
  }, [currentUid, refreshTick]);

  // 2. Subscribe strictly to rooms matching (currentUid AND portalRole)
  useEffect(() => {
    if (!currentUid || !identityReady) return;
    setRoomsLoading(true);
    const unsub = careTeamChatService.subscribeRooms(
      currentUid,
      portalRole,
      (list) => {
        setRooms(list);
        setRoomsLoading(false);
        setSelectedRoomId((prev) =>
          prev && list.some((r) => r.id === prev) ? prev : list[0]?.id || null
        );
      },
      (err) => {
        setErrorBanner(err.message);
        setRoomsLoading(false);
      }
    );
    return () => unsub();
  }, [currentUid, portalRole, identityReady, refreshTick]);

  // 3. Subscribe strictly to messages in the active authorized room
  useEffect(() => {
    if (!selectedRoomId || !currentUid || !identityReady) {
      setMessages([]);
      return;
    }
    setMessagesLoading(true);
    const unsub = careTeamChatService.subscribeMessages(
      selectedRoomId,
      currentUid,
      portalRole,
      (msgs) => {
        setMessages(msgs);
        setMessagesLoading(false);
      },
      (err) => {
        setErrorBanner(err.message);
        setMessagesLoading(false);
      }
    );
    return () => unsub();
  }, [selectedRoomId, currentUid, portalRole, identityReady, refreshTick]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Load ALL available patients from patient directory + appointments when opening New Care Team modal
  useEffect(() => {
    if (!showNewModal) return;
    let cancelled = false;
    const loadPatients = async () => {
      try {
        if (portalRole === 'patient') {
          setPatients([{ uid: currentUid, name: currentName, role: 'patient', detail: user?.email || 'Your account' }]);
          setSelectedPatientUid(currentUid);
          return;
        }
        const seen = new Map<string, ParticipantCandidate>();
        const directory = await listPatientDirectory();
        directory.forEach((entry) => {
          if (entry.uid && !seen.has(entry.uid)) {
            seen.set(entry.uid, {
              uid: entry.uid,
              name: entry.fullName,
              role: 'patient',
              detail: entry.patientId,
            });
          }
        });
        if (isFirebaseConfigured && currentUid) {
          const q = query(collection(db, 'appointments'), where('doctor_id', '==', currentUid), limit(50));
          const snap = await getDocs(q);
          snap.docs.forEach((d) => {
            const data = d.data();
            const pid = data.patient_id as string | undefined;
            if (pid && !seen.has(pid)) {
              seen.set(pid, {
                uid: pid,
                name: (data.patient_name as string) || `Patient ${pid.slice(0, 6)}`,
                role: 'patient',
                detail: (data.patient_code as string) || 'Assigned appointment',
              });
            }
          });
        }
        if (!cancelled) {
          const list = Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
          setPatients(list);
          if (!selectedPatientUid && list[0]) setSelectedPatientUid(list[0].uid);
        }
      } catch {
        // Non-fatal: doctor can still enter Patient ID manually
      }
    };
    loadPatients();
    return () => {
      cancelled = true;
    };
  }, [showNewModal, portalRole, currentUid, currentName, user?.email, selectedPatientUid]);

  // Real-time Patient ID validation & name lookup when typing manually
  useEffect(() => {
    if (!showNewModal || portalRole === 'patient' || patientInputMode !== 'manual_id') return;
    const raw = manualPatientId.trim();
    if (!raw) {
      setManualLookup(null);
      setLookupLoading(false);
      return;
    }

    let cancelled = false;
    setLookupLoading(true);
    const timer = setTimeout(async () => {
      const result = await lookupPatientById(raw);
      if (cancelled) return;
      setManualLookup(result);
      setLookupLoading(false);
      if (result.found && result.patient?.uid) {
        setSelectedPatientUid(result.patient.uid);
      } else {
        setSelectedPatientUid('');
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [manualPatientId, patientInputMode, showNewModal, portalRole]);

  const filteredPatientCandidates = useMemo(() => {
    const q = patientDropdownSearch.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.detail.toLowerCase().includes(q) ||
        p.uid.toLowerCase().includes(q)
    );
  }, [patients, patientDropdownSearch]);

  // Care-team membership, the Firestore/Storage security rules (`request.auth.uid in memberIds`)
  // and the E2EE public-key registry (`care_team_keys/{uid}`) are all keyed by the participant's
  // authenticated Firebase UID. The local doctor store uses demo document ids that never match a
  // live account, so whenever Firebase is configured the directory is resolved from the
  // signed-in-readable `doctors` collection, where each record links to its account via `user_id`.
  const [doctorCandidates, setDoctorCandidates] = useState<{
    seniors: ParticipantCandidate[];
    juniors: ParticipantCandidate[];
  }>(() => (isFirebaseConfigured ? { seniors: [], juniors: [] } : buildLocalDoctorCandidates()));

  useEffect(() => {
    if (!isFirebaseConfigured) return;
    let cancelled = false;
    (async () => {
      try {
        const snap = await getDocs(collection(db, 'doctors'));
        const seniors: ParticipantCandidate[] = [];
        const juniors: ParticipantCandidate[] = [];
        snap.docs.forEach((docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          const uid = String(data.user_id || docSnap.id || '').trim();
          if (!uid || data.status === 'deactivated') return;
          const isJunior = String(data.hierarchyRole || '').toLowerCase() === 'junior_resident';
          const candidate: ParticipantCandidate = {
            uid,
            name: String(data.name || data.full_name || `Doctor ${uid.slice(0, 6)}`),
            role: isJunior ? 'junior_resident' : 'senior_consultant',
            detail: String(data.specialization || data.department || 'Care Team'),
          };
          (isJunior ? juniors : seniors).push(candidate);
        });
        if (cancelled) return;
        setDoctorCandidates(
          seniors.length || juniors.length ? { seniors, juniors } : buildLocalDoctorCandidates()
        );
      } catch (err) {
        console.warn('Could not load the doctor directory for care team chat:', err);
        if (!cancelled) setDoctorCandidates(buildLocalDoctorCandidates());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter(
      (r) =>
        r.metadata.subject.toLowerCase().includes(q) ||
        r.metadata.department.toLowerCase().includes(q) ||
        Object.values(r.members).some((m) => m.displayName.toLowerCase().includes(q))
    );
  }, [rooms, roomSearch]);

  const selectedRoom = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) || null,
    [rooms, selectedRoomId]
  );

  // A doctor member may invite ONE junior doctor when the room has none yet.
  const canAddJunior =
    portalRole !== 'patient' &&
    !!selectedRoom &&
    !selectedRoom.juniorDoctorId &&
    selectedRoom.memberIds.length < 3;

  const juniorInviteCandidates = useMemo(() => {
    const pool = doctorCandidates.juniors.filter(
      (d) => !selectedRoom?.memberIds.includes(d.uid)
    );
    const q = juniorQuery.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter(
      (d) => d.name.toLowerCase().includes(q) || d.detail.toLowerCase().includes(q)
    );
  }, [doctorCandidates.juniors, selectedRoom, juniorQuery]);

  const callParticipants = useMemo(
    () => (selectedRoom ? Object.values(selectedRoom.members).filter((m) => m.uid !== currentUid) : []),
    [selectedRoom, currentUid]
  );
  const callTitle = callParticipants.map((m) => m.displayName).join(' · ') || 'Care Team';

  // Advance the call lifecycle: connecting → ringing → active
  useEffect(() => {
    if (!call) return;
    if (call.status === 'connecting') {
      const t = setTimeout(() => setCall((c) => (c ? { ...c, status: 'ringing' } : c)), 1200);
      return () => clearTimeout(t);
    }
    if (call.status === 'ringing') {
      const t = setTimeout(
        () => setCall((c) => (c ? { ...c, status: 'active', startedAt: Date.now() } : c)),
        2600
      );
      return () => clearTimeout(t);
    }
    return undefined;
  }, [call?.status]);

  // Live call duration counter
  useEffect(() => {
    if (!call || call.status !== 'active' || !call.startedAt) return;
    const startedAt = call.startedAt;
    setCallElapsed(Math.floor((Date.now() - startedAt) / 1000));
    const id = setInterval(() => {
      setCallElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [call?.status, call?.startedAt]);

  const startCall = (mode: CallMode) => {
    if (!selectedRoom) return;
    setErrorBanner(null);
    setCallElapsed(0);
    setCall({ mode, status: 'connecting', startedAt: null, muted: false, cameraOn: mode === 'video' });
    setCallView('call');
  };

  const endCall = () => {
    setCall(null);
    setCallView('chat');
    setCallElapsed(0);
  };

  const closeJuniorModal = () => {
    setShowJuniorModal(false);
    setJuniorQuery('');
    setSelectedJuniorInviteUid('');
  };

  const handleInviteJunior = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom || !currentUid || !selectedJuniorInviteUid) return;
    const candidate = doctorCandidates.juniors.find((d) => d.uid === selectedJuniorInviteUid);
    if (!candidate) {
      setErrorBanner('Select a junior doctor to invite.');
      return;
    }

    setAddingJunior(true);
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const { room, sharedMessageCount } = await careTeamChatService.addJuniorDoctorToRoom({
        teamId: selectedRoom.id,
        actorUid: currentUid,
        actorRole: portalRole,
        juniorDoctor: { uid: candidate.uid, role: 'junior_resident', displayName: candidate.name },
      });
      setRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
      closeJuniorModal();
      setStatusBanner(
        `${candidate.name} joined the care team. ${sharedMessageCount} earlier message${
          sharedMessageCount === 1 ? '' : 's'
        } and all shared files were re-encrypted for them, so care continues seamlessly.`
      );
      setTimeout(() => setStatusBanner(null), 7000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to add the junior doctor.');
    } finally {
      setAddingJunior(false);
    }
  };

  const handleKeyModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUid) return;
    setKeyActionBusy(true);
    setKeyActionError(null);
    try {
      if (keyModalMode === 'backup') {
        await careTeamChatService.backupIdentityWithPassphrase(currentUid, keyPassphrase);
        const nextStatus = await careTeamChatService.getIdentityStatus(currentUid);
        setIdentityStatus(nextStatus);
        setShowKeyModal(false);
        setKeyPassphrase('');
        setStatusBanner('Encrypted key backup saved. Use this passphrase to unlock your chats on any device or browser.');
      } else {
        const nextStatus = await careTeamChatService.restoreIdentityWithPassphrase(currentUid, keyPassphrase);
        setIdentityStatus(nextStatus);
        setShowKeyModal(false);
        setKeyPassphrase('');
        setRefreshTick((t) => t + 1);
        setStatusBanner('Encryption key restored! Your care team threads are unlocking now.');
      }
      setTimeout(() => setStatusBanner(null), 6000);
    } catch (err) {
      setKeyActionError(err instanceof Error ? err.message : 'Key action failed.');
    } finally {
      setKeyActionBusy(false);
    }
  };

  const handleRotateKey = async () => {
    if (!currentUid) return;
    const confirmed = window.confirm(
      'Promote this device’s key as your active Care Team encryption key? Earlier rooms locked on this device can be unlocked when the other member clicks "Re-sync Keys" on their device.'
    );
    if (!confirmed) return;
    setKeyActionBusy(true);
    setErrorBanner(null);
    try {
      const nextStatus = await careTeamChatService.rotateIdentityKeyToThisDevice(currentUid);
      setIdentityStatus(nextStatus);
      setRefreshTick((t) => t + 1);
      setStatusBanner('This device’s key is now active. Ask your care team member to click "Re-sync Keys" to unlock older messages.');
      setTimeout(() => setStatusBanner(null), 7000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to rotate device key.');
    } finally {
      setKeyActionBusy(false);
    }
  };

  const handleResyncRoomKeys = async () => {
    if (!selectedRoom || !currentUid) return;
    setResyncingRoom(true);
    setErrorBanner(null);
    try {
      const { resyncedCount } = await careTeamChatService.resyncRoomKeysForMembers({
        teamId: selectedRoom.id,
        actorUid: currentUid,
        actorRole: portalRole,
      });
      setStatusBanner(
        `Re-synced encryption keys for ${resyncedCount} care team member${resyncedCount === 1 ? '' : 's'}. They can now decrypt this thread on their current device.`
      );
      setTimeout(() => setStatusBanner(null), 6000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not re-sync room keys.');
    } finally {
      setResyncingRoom(false);
    }
  };

  const callInitials = initialsFrom(callTitle);
  const showCallStage = !!call && callView === 'call';

  const handleSelectAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const check = validateAttachmentFile(file);
    if (!check.valid) {
      setErrorBanner(check.error || 'Unsupported attachment.');
      return;
    }
    setErrorBanner(null);
    setDraftFile(file);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom || !currentUid) return;
    if (!draftText.trim() && !draftFile) return;

    setSending(true);
    setSendStage(draftFile ? 'Encrypting file…' : 'Sending…');
    setErrorBanner(null);
    try {
      const sent = await careTeamChatService.sendEncryptedMessage({
        teamId: selectedRoom.id,
        senderUid: currentUid,
        senderRole: portalRole,
        text: draftText.trim(),
        kind: portalRole === 'patient' ? 'text' : draftKind,
        attachmentFile: draftFile,
        onStageChange: setSendStage,
      });
      setMessages((prev) => (prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]));
      setDraftText('');
      setDraftFile(null);
      setDraftKind('text');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to encrypt and send message.');
    } finally {
      setSending(false);
      setSendStage('');
    }
  };

  const closePreviewModal = () => {
    if (previewAttachment?.blobUrl) {
      URL.revokeObjectURL(previewAttachment.blobUrl);
    }
    setPreviewAttachment(null);
  };

  const handlePreviewAttachment = async (msg: DecryptedCareTeamMessage) => {
    if (!selectedRoom || !msg.payload?.attachment || !currentUid) return;
    setDownloadingId(msg.id);
    setErrorBanner(null);
    try {
      const { blobUrl } = await careTeamChatService.downloadAndDecryptAttachment({
        teamId: selectedRoom.id,
        uid: currentUid,
        portalRole,
        senderId: msg.senderId,
        attachment: msg.payload.attachment,
      });
      if (blobUrl) {
        if (previewAttachment?.blobUrl) {
          URL.revokeObjectURL(previewAttachment.blobUrl);
        }
        setPreviewAttachment({
          fileName: msg.payload.attachment.fileName,
          mimeType: msg.payload.attachment.mimeType,
          blobUrl,
        });
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to decrypt attachment.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadAttachment = async (msg: DecryptedCareTeamMessage) => {
    if (!selectedRoom || !msg.payload?.attachment || !currentUid) return;
    setDownloadingId(msg.id);
    setErrorBanner(null);
    try {
      const { blobUrl } = await careTeamChatService.downloadAndDecryptAttachment({
        teamId: selectedRoom.id,
        uid: currentUid,
        portalRole,
        senderId: msg.senderId,
        attachment: msg.payload.attachment,
      });
      if (blobUrl) {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = msg.payload.attachment.fileName;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to decrypt attachment.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUid) return;
    setCreating(true);
    setErrorBanner(null);
    setStatusBanner(null);

    try {
      if (portalRole !== 'patient' && patientInputMode === 'manual_id' && !manualLookup?.found) {
        throw new Error('Enter a valid Patient ID that matches an existing patient before creating the chat.');
      }

      const resolvedPatientUid = portalRole === 'patient'
        ? currentUid
        : patientInputMode === 'manual_id' && manualLookup?.patient?.uid
        ? manualLookup.patient.uid
        : selectedPatientUid.trim();
      const resolvedSeniorUid = portalRole === 'senior_consultant' ? currentUid : selectedSeniorUid.trim();
      const resolvedJuniorUid =
        portalRole === 'junior_resident' ? currentUid : selectedJuniorUid.trim() || null;

      if (!resolvedPatientUid || !resolvedSeniorUid) {
        throw new Error('Select both a patient and a supervising senior doctor.');
      }

      const patientObj: CareTeamMember = {
        uid: resolvedPatientUid,
        role: 'patient',
        displayName:
          (patientInputMode === 'manual_id' && manualLookup?.patient?.fullName) ||
          patients.find((p) => p.uid === resolvedPatientUid)?.name ||
          (resolvedPatientUid === currentUid ? currentName : `Patient ${resolvedPatientUid.slice(0, 6)}`),
      };
      const seniorObj: CareTeamMember = {
        uid: resolvedSeniorUid,
        role: 'senior_consultant',
        displayName:
          doctorCandidates.seniors.find((d) => d.uid === resolvedSeniorUid)?.name ||
          (resolvedSeniorUid === currentUid ? currentName : `Senior ${resolvedSeniorUid.slice(0, 6)}`),
      };
      const juniorObj: CareTeamMember | null = resolvedJuniorUid
        ? {
            uid: resolvedJuniorUid,
            role: 'junior_resident',
            displayName:
              doctorCandidates.juniors.find((d) => d.uid === resolvedJuniorUid)?.name ||
              (resolvedJuniorUid === currentUid ? currentName : `Junior ${resolvedJuniorUid.slice(0, 6)}`),
          }
        : null;

      const created = await careTeamChatService.createCareTeamRoom({
        creatorUid: currentUid,
        creatorRole: portalRole,
        patient: patientObj,
        seniorDoctor: seniorObj,
        juniorDoctor: juniorObj,
        metadata: {
          subject,
          department,
          careContext,
        },
      });

      setRooms((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      setSelectedRoomId(created.id);
      setShowNewModal(false);
      setSubject('');
      setCareContext('');
      setManualPatientId('');
      setManualLookup(null);
      setPatientDropdownSearch('');
      setStatusBanner('Encrypted care team channel created with a unique 256-bit room key.');
      setTimeout(() => setStatusBanner(null), 5000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to create encrypted care team chat.');
    } finally {
      setCreating(false);
    }
  };

  const resolvedDoctor = useMemo(
    () =>
      portalRole === 'patient'
        ? null
        : doctorManagementService.resolveActiveDoctor(user?.email, user?.uid, {
            displayName: user?.displayName,
            hospitalId,
          }),
    [portalRole, user?.email, user?.uid, user?.displayName, hospitalId]
  );

  return (
    <div className="space-y-5 font-ui text-[var(--color-ink)] max-w-[1400px] mx-auto pb-12">
      {/* Header Banner */}
      <section className="card-olmera p-5 sm:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-primary)]/20">
              <ShieldCheck size={13} aria-hidden="true" />
              End-to-End Encrypted · AES-256-GCM
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)]">
              {meta.badge}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold text-[var(--color-ink)]">
            {meta.title}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--color-muted)] max-w-2xl">
            {meta.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setKeyActionError(null);
              setKeyPassphrase('');
              setKeyModalMode(identityStatus?.keyDriftDetected && identityStatus?.hasBackup ? 'restore' : 'backup');
              setShowKeyModal(true);
            }}
            className={`btn-outline px-3.5 py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px] ${
              identityStatus?.keyDriftDetected ? 'border-amber-500/60 text-amber-700 dark:text-amber-300' : ''
            }`}
          >
            <KeyRound size={15} />
            <span>{identityStatus?.hasBackup ? 'Key Backup' : 'Set Up Key Backup'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="btn-primary px-4 py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-2 shrink-0 min-h-[44px]"
          >
            <Plus size={16} />
            <span>New Care Team</span>
          </button>
        </div>
      </section>

      {identityStatus?.keyDriftDetected && (
        <div
          role="alert"
          className="px-4 py-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300/80 dark:border-amber-800 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <KeyRound size={17} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Different encryption key detected on this browser</p>
              <p className="text-xs opacity-90 mt-0.5">
                Your existing rooms were encrypted on another device or origin (for example, localhost or a previous browser). Your messages are safe and have not been tampered with.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {identityStatus.hasBackup && (
              <button
                type="button"
                onClick={() => {
                  setKeyActionError(null);
                  setKeyPassphrase('');
                  setKeyModalMode('restore');
                  setShowKeyModal(true);
                }}
                className="btn-primary px-3.5 py-2 text-xs font-semibold min-h-[40px]"
              >
                Restore Backup
              </button>
            )}
            <button
              type="button"
              disabled={keyActionBusy}
              onClick={handleRotateKey}
              className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold min-h-[40px] disabled:opacity-60"
            >
              Use This Device Key
            </button>
          </div>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="px-4 py-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-xs sm:text-sm text-rose-800 dark:text-rose-200 flex items-center justify-between gap-3"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle size={16} className="shrink-0" />
            {errorBanner}
          </span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss error"
            className="min-w-[36px] min-h-[36px] rounded-lg inline-flex items-center justify-center"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className="px-4 py-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-xs sm:text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
        >
          <ShieldCheck size={16} className="shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Authorized Care Teams List */}
        <aside className="lg:col-span-4 card-olmera p-4 flex flex-col gap-3 min-h-[420px] max-h-[680px]">
          <div className="relative">
            <Search
              size={15}
              aria-hidden="true"
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
            />
            <input
              type="search"
              value={roomSearch}
              onChange={(e) => setRoomSearch(e.target.value)}
              placeholder="Search your care teams..."
              aria-label="Search care team conversations"
              className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-xs text-[var(--color-ink)] placeholder:text-[var(--color-muted)]/75 focus:outline-none focus:border-[var(--color-primary)]"
            />
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
            {roomsLoading ? (
              <div className="flex flex-col items-center justify-center py-12 text-xs text-[var(--color-muted)] gap-2">
                <Loader2 size={20} className="animate-spin text-[var(--color-primary)]" />
                <span>Unlocking encrypted threads…</span>
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="py-12 px-4 text-center rounded-2xl bg-[var(--color-bg)] border border-dashed border-[var(--color-line)] space-y-2">
                <Users size={22} className="mx-auto text-[var(--color-muted)]" />
                <p className="text-sm font-display font-semibold text-[var(--color-ink)]">
                  No care team threads
                </p>
                <p className="text-xs text-[var(--color-muted)]">{meta.emptyHint}</p>
              </div>
            ) : (
              filteredRooms.map((room) => {
                const selected = room.id === selectedRoomId;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => setSelectedRoomId(room.id)}
                    className={`w-full p-3.5 rounded-2xl border text-left transition-colors space-y-1.5 ${
                      selected
                        ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]'
                        : 'bg-[var(--color-bg)] border-[var(--color-line)] hover:border-[var(--color-primary)]/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-display font-semibold text-sm text-[var(--color-ink)] leading-snug">
                        {room.metadata.subject}
                      </p>
                      <Lock size={13} aria-hidden="true" className="text-[var(--color-primary)] shrink-0 mt-0.5" />
                    </div>
                    <p className="text-[11px] font-medium text-[var(--color-primary)]">
                      {room.metadata.department}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {Object.values(room.members).map((m) => (
                        <span
                          key={m.uid}
                          className="px-2 py-0.5 rounded-md bg-[var(--color-surface)] border border-[var(--color-line)] text-[10px] text-[var(--color-muted)]"
                        >
                          {m.displayName} · {ROLE_LABELS[m.role]}
                        </span>
                      ))}
                    </div>
                    {room.keyMismatch ? (
                      <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                        Encrypted on another device · Unlock needed
                      </p>
                    ) : room.tampered ? (
                      <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                        Metadata authentication warning
                      </p>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right: Active Encrypted Conversation */}
        <section className="lg:col-span-8 card-olmera flex flex-col min-h-[500px] max-h-[680px] overflow-hidden">
          {!selectedRoom ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)] flex items-center justify-center">
                <Lock size={22} />
              </div>
              <h2 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                Select an encrypted care team
              </h2>
              <p className="text-xs sm:text-sm text-[var(--color-muted)] max-w-md">
                Messages, attachments, and conversation metadata are encrypted inside your browser with a unique 256-bit key shared exclusively with the members of that care team.
              </p>
            </div>
          ) : (
            <>
              {/* Active Room Header */}
              <header className="p-4 sm:p-5 border-b border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-semibold text-[var(--color-ink)] truncate">
                      {selectedRoom.metadata.subject}
                    </h2>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-primary-subtle)] text-[var(--color-primary)]">
                      {selectedRoom.metadata.department}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-muted)]">
                    {Object.values(selectedRoom.members).map((m) => (
                      <span key={m.uid} className="inline-flex items-center gap-1 whitespace-nowrap">
                        {m.role === 'patient' ? (
                          <User size={12} className="text-[var(--color-primary)]" />
                        ) : (
                          <Stethoscope size={12} className="text-[var(--color-primary)]" />
                        )}
                        <strong className="font-medium text-[var(--color-ink)]">{m.displayName}</strong>
                        <span>({ROLE_LABELS[m.role]})</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-primary)] whitespace-nowrap">
                    <ShieldCheck size={14} /> Verified E2EE
                  </span>
                  {!selectedRoom.keyMismatch && !selectedRoom.tampered && (
                    <button
                      type="button"
                      disabled={resyncingRoom}
                      onClick={handleResyncRoomKeys}
                      className="btn-outline min-h-[44px] px-3 inline-flex items-center gap-1.5 text-[11px] font-semibold disabled:opacity-60"
                      title="Re-wrap this room key for teammates who switched browsers or devices"
                    >
                      <RefreshCw size={14} className={resyncingRoom ? 'animate-spin' : ''} />
                      <span className="hidden sm:inline">{resyncingRoom ? 'Re-syncing…' : 'Re-sync Keys'}</span>
                    </button>
                  )}
                  {canAddJunior && (
                    <button
                      type="button"
                      onClick={() => {
                        setJuniorQuery('');
                        setSelectedJuniorInviteUid('');
                        setShowJuniorModal(true);
                      }}
                      className="btn-outline min-h-[44px] px-3 inline-flex items-center gap-1.5 text-[11px] font-semibold"
                      aria-label="Add a junior doctor to this care team"
                    >
                      <UserPlus size={15} />
                      <span className="hidden sm:inline">Add Junior Doctor</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startCall('voice')}
                    className="btn-outline min-h-[44px] min-w-[44px] px-3 inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold"
                    aria-label="Start encrypted voice call"
                    title="Voice call"
                  >
                    <Phone size={15} />
                    <span className="hidden sm:inline">Call</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startCall('video')}
                    className="btn-outline min-h-[44px] min-w-[44px] px-3 inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold"
                    aria-label="Start encrypted video call"
                    title="Video call"
                  >
                    <Video size={15} />
                    <span className="hidden sm:inline">Video</span>
                  </button>
                </div>
              </header>

              {showCallStage && call ? (
                /* In-chat Call stage (voice + video) */
                <div className="flex-1 flex flex-col items-center justify-center gap-6 p-6 bg-[var(--color-monitor-bg)] text-[var(--color-ink)]">
                  <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-[var(--color-monitor-surface)] text-[var(--color-mist)] border border-[var(--color-monitor-line)]">
                    {call.status === 'active' ? (
                      <Phone size={13} aria-hidden="true" />
                    ) : (
                      <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    )}
                    {call.mode === 'video' ? 'Video call' : 'Voice call'} · {CALL_STATUS_LABEL[call.status]}
                    {call.status === 'active' && ` · ${formatCallDuration(callElapsed)}`}
                  </span>

                  <div className="w-full max-w-md aspect-video rounded-3xl bg-[var(--color-monitor-surface)] border border-[var(--color-monitor-line)] flex flex-col items-center justify-center gap-3 relative overflow-hidden">
                    <div className="w-16 h-16 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center text-xl font-display font-semibold">
                      {callInitials}
                    </div>
                    <p className="text-sm font-semibold text-[var(--color-mist)] px-4 text-center">
                      {callTitle}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)]">
                      {call.mode === 'video'
                        ? call.cameraOn
                          ? 'Camera on'
                          : 'Camera off'
                        : 'Audio only'}
                    </p>
                    {call.status === 'active' && (
                      <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/30 text-[10px] font-semibold text-white">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-mist)] animate-pulse" />
                        Live
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCall((c) => (c ? { ...c, muted: !c.muted } : c))}
                      aria-pressed={call.muted}
                      aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                      className={`min-w-[52px] min-h-[52px] rounded-full border inline-flex items-center justify-center transition-colors ${
                        call.muted
                          ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                          : 'bg-[var(--color-monitor-surface)] text-[var(--color-mist)] border-[var(--color-monitor-line)] hover:border-[var(--color-primary)]'
                      }`}
                    >
                      {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
                    </button>

                    {call.mode === 'video' && (
                      <button
                        type="button"
                        onClick={() => setCall((c) => (c ? { ...c, cameraOn: !c.cameraOn } : c))}
                        aria-pressed={!call.cameraOn}
                        aria-label={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
                        className={`min-w-[52px] min-h-[52px] rounded-full border inline-flex items-center justify-center transition-colors ${
                          call.cameraOn
                            ? 'bg-[var(--color-monitor-surface)] text-[var(--color-mist)] border-[var(--color-monitor-line)] hover:border-[var(--color-primary)]'
                            : 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                        }`}
                      >
                        {call.cameraOn ? <Video size={20} /> : <VideoOff size={20} />}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setCallView('chat')}
                      aria-label="Return to chat"
                      className="min-w-[52px] min-h-[52px] rounded-full bg-[var(--color-monitor-surface)] text-[var(--color-mist)] border border-[var(--color-monitor-line)] hover:border-[var(--color-primary)] inline-flex items-center justify-center transition-colors"
                    >
                      <MessageSquare size={20} />
                    </button>

                    <button
                      type="button"
                      onClick={endCall}
                      aria-label="End call"
                      className="min-w-[52px] min-h-[52px] rounded-full bg-[var(--color-rose)] text-white inline-flex items-center justify-center transition-colors hover:opacity-90"
                    >
                      <PhoneOff size={20} />
                    </button>
                  </div>

                  <p className="text-[11px] text-[var(--color-muted)] text-center max-w-sm">
                    This call stays inside your encrypted care team workspace. Switch back to chat at any time without ending the call.
                  </p>
                </div>
              ) : (
                <>
                  {call && (
                    <div className="px-4 py-2.5 bg-[var(--color-primary-subtle)] border-b border-[var(--color-line)] flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-primary)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-primary)] animate-pulse" />
                        {call.mode === 'video' ? 'Video' : 'Voice'} call · {CALL_STATUS_LABEL[call.status]}
                        {call.status === 'active' && ` · ${formatCallDuration(callElapsed)}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setCallView('call')}
                        className="btn-outline min-h-[36px] px-3 text-[11px] font-semibold inline-flex items-center gap-1.5"
                      >
                        <Phone size={13} /> Return to call
                      </button>
                    </div>
                  )}

              {/* Message Feed */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 bg-[var(--color-bg)]/60">
                {selectedRoom.keyMismatch && (
                  <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300/80 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                    <p className="font-semibold flex items-center gap-2">
                      <KeyRound size={15} className="shrink-0" />
                      This conversation is locked on this browser
                    </p>
                    <p className="leading-relaxed opacity-90">
                      These messages were encrypted with a key stored on a different browser, device, or origin (for example, localhost vs. production). They have <strong>not</strong> been tampered with. To unlock them here: restore your Key Backup, or ask the other member to open this chat on their original device and click <strong>Re-sync Keys</strong>.
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setKeyActionError(null);
                          setKeyPassphrase('');
                          setKeyModalMode(identityStatus?.hasBackup ? 'restore' : 'backup');
                          setShowKeyModal(true);
                        }}
                        className="btn-primary px-3.5 py-2 text-xs font-semibold min-h-[38px]"
                      >
                        {identityStatus?.hasBackup ? 'Restore Key Backup' : 'Manage Key Backup'}
                      </button>
                      {identityStatus?.keyDriftDetected && (
                        <button
                          type="button"
                          disabled={keyActionBusy}
                          onClick={handleRotateKey}
                          className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold min-h-[38px]"
                        >
                          Use This Device Key
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {messagesLoading ? (
                  <div className="flex items-center justify-center py-12 gap-2 text-xs text-[var(--color-muted)]">
                    <Loader2 size={18} className="animate-spin text-[var(--color-primary)]" />
                    <span>Decrypting messages locally…</span>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="text-center py-12 text-xs text-[var(--color-muted)] space-y-1">
                    <p className="font-medium text-[var(--color-ink)]">No messages yet</p>
                    <p>Start a private, encrypted conversation with this care team.</p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isSelf = msg.senderId === currentUid;
                    return (
                      <div key={msg.id} className={`flex ${isSelf ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] sm:max-w-[72%] rounded-2xl px-4 py-3 text-xs sm:text-sm space-y-1.5 border ${
                            msg.keyMismatch
                              ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-300/80 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                              : msg.decryptionError
                              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                              : isSelf
                              ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                              : 'bg-[var(--color-surface)] text-[var(--color-ink)] border-[var(--color-line)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3 text-[10px] opacity-80">
                            <span className="font-semibold">
                              {isSelf ? 'You' : msg.senderName} · {ROLE_LABELS[msg.senderRole]}
                            </span>
                            <span className="tabular-nums">
                              {new Date(msg.createdAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>

                          {msg.decryptionError ? (
                            <p className="text-xs font-medium inline-flex items-center gap-1.5">
                              <AlertTriangle size={14} /> {msg.decryptionError}
                            </p>
                          ) : (
                            <>
                              {msg.payload?.kind === 'clinical_note' && (
                                <span
                                  className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                    isSelf
                                      ? 'bg-white/20 text-white'
                                      : 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)]'
                                  }`}
                                >
                                  Clinical Update
                                </span>
                              )}
                              {msg.payload?.text && (
                                <p className="whitespace-pre-wrap leading-relaxed break-words">
                                  {msg.payload.text}
                                </p>
                              )}
                              {msg.payload?.attachment && (() => {
                                const att = msg.payload.attachment;
                                const isImage = att.mimeType.startsWith('image/');
                                const isPdf = att.mimeType === 'application/pdf';
                                return (
                                  <div
                                    className={`mt-1.5 rounded-xl border p-2.5 flex items-center justify-between gap-2.5 ${
                                      isSelf
                                        ? 'bg-white/10 border-white/25 text-white'
                                        : 'bg-[var(--color-bg)] border-[var(--color-line)] text-[var(--color-ink)]'
                                    }`}
                                  >
                                    <div className="inline-flex items-center gap-2 min-w-0">
                                      {isImage ? (
                                        <ImageIcon size={16} className="shrink-0" aria-hidden="true" />
                                      ) : (
                                        <FileText size={16} className="shrink-0" aria-hidden="true" />
                                      )}
                                      <div className="min-w-0">
                                        <p className="text-xs font-medium truncate">{att.fileName}</p>
                                        <p className="text-[10px] opacity-75">
                                          {isPdf ? 'PDF Document' : isImage ? 'Encrypted Image' : 'Encrypted File'} · {formatAttachmentSize(att.sizeBytes)}
                                        </p>
                                      </div>
                                    </div>
                                    <div className="inline-flex items-center gap-1 shrink-0">
                                      {isImage && (
                                        <button
                                          type="button"
                                          disabled={downloadingId === msg.id}
                                          onClick={() => handlePreviewAttachment(msg)}
                                          aria-label={`Preview ${att.fileName}`}
                                          title="Preview decrypted image"
                                          className={`min-w-[34px] min-h-[34px] rounded-lg inline-flex items-center justify-center transition-colors ${
                                            isSelf ? 'hover:bg-white/20' : 'hover:bg-[var(--color-surface-subtle)]'
                                          }`}
                                        >
                                          <Eye size={14} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        disabled={downloadingId === msg.id}
                                        onClick={() => handleDownloadAttachment(msg)}
                                        aria-label={`Download ${att.fileName}`}
                                        title="Decrypt & download"
                                        className={`min-w-[34px] min-h-[34px] rounded-lg inline-flex items-center justify-center transition-colors ${
                                          isSelf ? 'hover:bg-white/20' : 'hover:bg-[var(--color-surface-subtle)]'
                                        }`}
                                      >
                                        {downloadingId === msg.id ? (
                                          <Loader2 size={14} className="animate-spin" />
                                        ) : (
                                          <Download size={14} />
                                        )}
                                      </button>
                                    </div>
                                  </div>
                                );
                              })()}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer */}
              <form onSubmit={handleSend} className="p-4 border-t border-[var(--color-line)] bg-[var(--color-surface)] space-y-2.5">
                {sending && sendStage && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] text-xs font-medium text-[var(--color-primary)]"
                  >
                    <Loader2 size={13} className="animate-spin shrink-0" aria-hidden="true" />
                    <span>{sendStage}</span>
                  </div>
                )}
                {draftFile && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] text-xs text-[var(--color-primary)]">
                    <span className="inline-flex items-center gap-2 truncate">
                      <Lock size={13} className="shrink-0" />
                      <span className="truncate">
                        Ready to encrypt: {draftFile.name} ({formatAttachmentSize(draftFile.size)})
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => setDraftFile(null)}
                      aria-label="Remove attachment"
                      className="p-1 rounded hover:bg-black/5 disabled:opacity-50"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <label className="min-w-[44px] min-h-[44px] rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] hover:border-[var(--color-primary)] text-[var(--color-ink)] inline-flex items-center justify-center cursor-pointer transition-colors" title="Attach encrypted file — JPG, PNG, WebP, HEIC, PDF, Word, Excel, CSV or TXT up to 10 MB">
                    <Paperclip size={17} aria-hidden="true" />
                    <input
                      type="file"
                      accept={ALLOWED_CHAT_ATTACHMENT_ACCEPT}
                      onChange={handleSelectAttachment}
                      aria-label="Attach encrypted file"
                      className="sr-only"
                    />
                  </label>

                  {portalRole !== 'patient' && (
                    <button
                      type="button"
                      onClick={() => setDraftKind((k) => (k === 'clinical_note' ? 'text' : 'clinical_note'))}
                      className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold whitespace-nowrap transition-colors ${
                        draftKind === 'clinical_note'
                          ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)] text-[var(--color-primary)]'
                          : 'bg-[var(--color-bg)] border-[var(--color-line)] text-[var(--color-muted)]'
                      }`}
                    >
                      Clinical Update
                    </button>
                  )}

                  <input
                    type="text"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder={
                      selectedRoom.keyMismatch
                        ? 'Unlock or re-sync encryption key before sending…'
                        : 'Write an encrypted message to your care team...'
                    }
                    aria-label="Encrypted message"
                    disabled={sending || Boolean(selectedRoom.keyMismatch)}
                    className="flex-1 min-w-[180px] min-h-[44px] px-4 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)]/75 focus:outline-none focus:border-[var(--color-primary)] disabled:opacity-60"
                  />

                  <button
                    type="submit"
                    disabled={sending || Boolean(selectedRoom.keyMismatch) || (!draftText.trim() && !draftFile)}
                    aria-label="Send encrypted message"
                    className="btn-primary min-w-[44px] min-h-[44px] px-4 inline-flex items-center justify-center gap-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                    <span className="hidden sm:inline">{sending ? (sendStage || 'Sending…') : 'Send'}</span>
                  </button>
                </div>
              </form>
                </>
              )}
            </>
          )}
        </section>
      </div>

      {/* Modal: Create Encrypted Care Team */}
      {showNewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-care-team-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="card-olmera w-full max-w-lg p-6 sm:p-7 shadow-2xl space-y-4 my-8">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div>
                <h2 id="new-care-team-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                  Start Encrypted Care Team
                </h2>
                <p className="text-xs text-[var(--color-muted)]">
                  Keys are wrapped exclusively for the members selected below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateRoom} className="space-y-3.5 text-xs">
              <div>
                <label htmlFor="ct-subject" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Conversation Subject (Encrypted)
                </label>
                <input
                  id="ct-subject"
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Post-visit Cardiology Follow-up"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)]"
                />
              </div>

              <div>
                <label htmlFor="ct-dept" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Department (Encrypted)
                </label>
                <input
                  id="ct-dept"
                  type="text"
                  required
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)]"
                />
              </div>

              {portalRole !== 'patient' && (
                <div className="p-3.5 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Select Patient
                    </span>
                    <div
                      role="tablist"
                      aria-label="Patient selection method"
                      className="inline-flex p-0.5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={patientInputMode === 'dropdown'}
                        onClick={() => setPatientInputMode('dropdown')}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                          patientInputMode === 'dropdown'
                            ? 'bg-[var(--color-primary)] text-white'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                        }`}
                      >
                        Directory List
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={patientInputMode === 'manual_id'}
                        onClick={() => setPatientInputMode('manual_id')}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                          patientInputMode === 'manual_id'
                            ? 'bg-[var(--color-primary)] text-white'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                        }`}
                      >
                        Enter Patient ID
                      </button>
                    </div>
                  </div>

                  {patientInputMode === 'dropdown' ? (
                    <div className="space-y-2">
                      <div className="relative">
                        <Search
                          size={14}
                          aria-hidden="true"
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
                        />
                        <input
                          type="search"
                          value={patientDropdownSearch}
                          onChange={(e) => setPatientDropdownSearch(e.target.value)}
                          placeholder="Filter patients by name or Patient ID..."
                          aria-label="Search patients in dropdown"
                          className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)]"
                        />
                      </div>
                      <select
                        id="ct-patient-select"
                        required
                        aria-label="Choose patient from directory"
                        value={selectedPatientUid}
                        onChange={(e) => setSelectedPatientUid(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-sm text-[var(--color-ink)]"
                      >
                        <option value="">
                          {filteredPatientCandidates.length === 0
                            ? 'No matching patients found'
                            : `Select a patient (${filteredPatientCandidates.length} available)…`}
                        </option>
                        {filteredPatientCandidates.map((p) => (
                          <option key={p.uid} value={p.uid}>
                            {p.name} — {p.detail}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <label htmlFor="ct-manual-patient-id" className="sr-only">
                        Manual Patient ID
                      </label>
                      <input
                        id="ct-manual-patient-id"
                        type="text"
                        required
                        value={manualPatientId}
                        onChange={(e) => setManualPatientId(normalizePatientId(e.target.value))}
                        placeholder="e.g. PRA482913"
                        aria-describedby="ct-patient-id-feedback"
                        className={`w-full min-h-[44px] px-3.5 rounded-xl border bg-[var(--color-surface)] font-mono text-sm tracking-wider text-[var(--color-ink)] focus:outline-none ${
                          manualLookup?.found
                            ? 'border-emerald-500 ring-1 ring-emerald-500/30'
                            : manualLookup && !manualLookup.found
                            ? 'border-rose-400 ring-1 ring-rose-400/20'
                            : 'border-[var(--color-line)] focus:border-[var(--color-primary)]'
                        }`}
                      />
                      <div id="ct-patient-id-feedback" aria-live="polite" className="min-h-[20px] text-[11px]">
                        {lookupLoading ? (
                          <span className="inline-flex items-center gap-1.5 text-[var(--color-muted)]">
                            <Loader2 size={12} className="animate-spin" />
                            Validating Patient ID…
                          </span>
                        ) : manualLookup?.found && manualLookup.patient ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-semibold">
                            <ShieldCheck size={13} />
                            Matched: {manualLookup.patient.fullName} ({manualLookup.patient.patientId})
                            {manualLookup.patient.status === 'deleted' ? ' · Previously deactivated' : ''}
                          </span>
                        ) : manualLookup?.error ? (
                          <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-medium">
                            <AlertTriangle size={13} />
                            {manualLookup.error}
                          </span>
                        ) : (
                          <span className="text-[var(--color-muted)]">
                            Enter 3 letters of patient’s name followed by 4–10 numeric digits.
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {portalRole !== 'senior_consultant' && (
                <div>
                  <label htmlFor="ct-senior" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Senior Doctor
                  </label>
                  <select
                    id="ct-senior"
                    required
                    value={selectedSeniorUid}
                    onChange={(e) => setSelectedSeniorUid(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)]"
                  >
                    <option value="">Select supervising senior doctor…</option>
                    {doctorCandidates.seniors.map((d) => (
                      <option key={d.uid} value={d.uid}>
                        {d.name} ({d.detail})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {portalRole !== 'junior_resident' && (
                <div>
                  <label htmlFor="ct-junior" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Junior Doctor (Optional)
                  </label>
                  <select
                    id="ct-junior"
                    value={selectedJuniorUid}
                    onChange={(e) => setSelectedJuniorUid(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)]"
                  >
                    <option value="">None (Patient + Senior Doctor only)</option>
                    {doctorCandidates.juniors.map((d) => (
                      <option key={d.uid} value={d.uid}>
                        {d.name} ({d.detail})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="ct-context" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Care Context (Encrypted, Optional)
                </label>
                <textarea
                  id="ct-context"
                  rows={2}
                  value={careContext}
                  onChange={(e) => setCareContext(e.target.value)}
                  placeholder="Brief visit summary or follow-up reason..."
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)] resize-none"
                />
              </div>

              <p className="text-[11px] text-[var(--color-muted)]">
                Signed in as <strong className="text-[var(--color-ink)]">{resolvedDoctor?.fullName && portalRole !== 'patient' ? resolvedDoctor.fullName : currentName}</strong> ({ROLE_LABELS[portalRole]}). Unrelated doctors, patients, and admins cannot access or decrypt this channel.
              </p>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px] inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {creating ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />}
                  <span>Create Encrypted Chat</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Junior Doctor */}
      {showJuniorModal && selectedRoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-junior-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="card-olmera w-full max-w-md p-6 sm:p-7 shadow-2xl space-y-4 my-8">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div className="min-w-0">
                <h2 id="add-junior-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                  Add Junior Doctor
                </h2>
                <p className="text-xs text-[var(--color-muted)] truncate">
                  Join “{selectedRoom.metadata.subject}”
                </p>
              </div>
              <button
                type="button"
                onClick={closeJuniorModal}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] shrink-0"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleInviteJunior} className="space-y-3.5 text-xs">
              <div className="p-3.5 rounded-2xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] flex gap-2.5">
                <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                <p className="text-[11px] leading-relaxed text-[var(--color-primary)]">
                  The junior doctor will automatically gain access to the full previous conversation — every
                  message, clinical update, and shared file — so care stays continuous. The room key is re-wrapped
                  for them only.
                </p>
              </div>

              <div>
                <label
                  htmlFor="add-junior-search"
                  className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5"
                >
                  Search Junior Doctors
                </label>
                <div className="relative">
                  <Search
                    size={14}
                    aria-hidden="true"
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
                  />
                  <input
                    id="add-junior-search"
                    type="search"
                    value={juniorQuery}
                    onChange={(e) => setJuniorQuery(e.target.value)}
                    placeholder="Filter by name or specialty..."
                    className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)]/75 focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
                {juniorInviteCandidates.length === 0 ? (
                  <div className="py-8 px-4 text-center rounded-2xl bg-[var(--color-bg)] border border-dashed border-[var(--color-line)] space-y-1">
                    <Users size={20} className="mx-auto text-[var(--color-muted)]" />
                    <p className="text-[11px] text-[var(--color-muted)]">
                      No matching junior doctors available to invite.
                    </p>
                  </div>
                ) : (
                  juniorInviteCandidates.map((d) => {
                    const active = d.uid === selectedJuniorInviteUid;
                    return (
                      <button
                        type="button"
                        key={d.uid}
                        onClick={() => setSelectedJuniorInviteUid(d.uid)}
                        aria-pressed={active}
                        className={`w-full p-3 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors ${
                          active
                            ? 'bg-[var(--color-primary-subtle)] border-[var(--color-primary)]'
                            : 'bg-[var(--color-bg)] border-[var(--color-line)] hover:border-[var(--color-primary)]/60'
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-[var(--color-ink)] truncate">
                            {d.name}
                          </span>
                          <span className="block text-[11px] text-[var(--color-muted)] truncate">
                            {d.detail} · Junior Doctor
                          </span>
                        </span>
                        {active && (
                          <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeJuniorModal}
                  className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addingJunior || !selectedJuniorInviteUid}
                  className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px] inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {addingJunior ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />}
                  <span>{addingJunior ? 'Sharing history…' : 'Add to Care Team'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal: Zero-Knowledge E2EE Key Backup / Restore */}
      {showKeyModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="key-backup-modal-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4"
        >
          <div className="card-olmera w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div>
                <h2 id="key-backup-modal-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                  Encryption Key Backup
                </h2>
                <p className="text-xs text-[var(--color-muted)]">
                  Zero-knowledge passphrase backup for multi-device access
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="inline-flex p-1 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] w-full">
              <button
                type="button"
                onClick={() => { setKeyModalMode('backup'); setKeyActionError(null); }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-colors ${
                  keyModalMode === 'backup' ? 'bg-[var(--color-primary)] text-white' : 'text-[var(--color-muted)]'
                }`}
              >
                Save Backup
              </button>
              <button
                type="button"
                onClick={() => { setKeyModalMode('restore'); setKeyActionError(null); }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-colors ${
                  keyModalMode === 'restore' ? 'bg-[var(--color-primary)] text-white' : 'text-[var(--color-muted)]'
                }`}
              >
                Restore Backup
              </button>
            </div>

            <form onSubmit={handleKeyModalSubmit} className="space-y-3 text-xs">
              <p className="text-[var(--color-muted)] leading-relaxed">
                {keyModalMode === 'backup'
                  ? 'Your private key is encrypted with PBKDF2-SHA256 (150k iterations) + AES-256-GCM before storage. Olmera never sees your passphrase or private key.'
                  : 'Enter your recovery passphrase to restore your original encryption key and unlock rooms created on another browser or device.'}
              </p>

              <div>
                <label htmlFor="e2ee-passphrase" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Recovery Passphrase
                </label>
                <input
                  id="e2ee-passphrase"
                  type="password"
                  minLength={6}
                  required
                  value={keyPassphrase}
                  onChange={(e) => setKeyPassphrase(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)]"
                />
              </div>

              {keyActionError && (
                <p role="alert" className="text-rose-600 dark:text-rose-400 font-medium">
                  {keyActionError}
                </p>
              )}

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowKeyModal(false)}
                  className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={keyActionBusy}
                  className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px] inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {keyActionBusy && <Loader2 size={14} className="animate-spin" />}
                  <span>{keyModalMode === 'backup' ? 'Save Encrypted Backup' : 'Restore Key'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Decrypted Image Preview */}
      {previewAttachment && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewAttachment.fileName}`}
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[110] flex items-center justify-center p-4"
        >
          <div className="card-olmera w-full max-w-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3">
              <div className="min-w-0">
                <p className="font-display text-base font-semibold text-[var(--color-ink)] truncate">
                  {previewAttachment.fileName}
                </p>
                <p className="text-[11px] text-[var(--color-primary)] inline-flex items-center gap-1">
                  <ShieldCheck size={12} /> Decrypted in memory · Not cached externally
                </p>
              </div>
              <button
                type="button"
                onClick={closePreviewModal}
                aria-label="Close preview"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                <X size={18} />
              </button>
            </div>
            <div className="rounded-2xl overflow-hidden bg-[var(--color-bg)] border border-[var(--color-line)] flex items-center justify-center max-h-[65vh]">
              <img
                src={previewAttachment.blobUrl}
                alt={previewAttachment.fileName}
                className="max-w-full max-h-[65vh] object-contain"
              />
            </div>
            <div className="flex justify-end gap-2">
              <a
                href={previewAttachment.blobUrl}
                download={previewAttachment.fileName}
                className="btn-primary px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
              >
                <Download size={14} /> Download
              </a>
              <button
                type="button"
                onClick={closePreviewModal}
                className="btn-outline px-4 py-2 rounded-xl text-xs font-semibold min-h-[40px]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
