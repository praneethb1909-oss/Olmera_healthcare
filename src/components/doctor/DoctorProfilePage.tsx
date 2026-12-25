import React, { useState, useEffect, useMemo } from 'react';
import {
  User, Mail, Phone, Building2, Award, ShieldCheck, Clock,
  Edit3, Save, Camera, UserPlus, CheckCircle2, XCircle, AlertTriangle,
  ClipboardList, Activity, Lock, RefreshCw, Send, History,
  UserCheck, UserX, X, Copy, Check, ArrowRight, Stethoscope, Loader2, Trash2, type LucideIcon
} from 'lucide-react';
import { collection, doc, getDoc, getDocs, limit, query, setDoc, where } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import {
  doctorManagementService,
  DoctorAccount,
  ClinicalSubmission,
  DoctorActivityEntry,
  SubmissionType
} from '../../services/clinical/doctorManagementService';
import {
  ALLOWED_AVATAR_TYPES,
  uploadAndPersistAvatar,
  validateAvatarFile,
} from '../../services/storage/avatarUpload';
import { masterAdminService } from '../../services/admin/masterAdminService';
import { DoctorPhoneVerificationModal } from '../telecalling/DoctorPhoneVerificationModal';
import {
  fetchDoctorPhoneStatus,
  startDoctorPhoneReverification,
} from '../../services/telecalling/telecallingClient';

type ProfileTab = 'profile' | 'junior_team' | 'clinical_reviews' | 'activity_audit';
type ReviewFilter = 'all' | 'pending_review' | 'approved' | 'modification_requested' | 'rejected';

function formatYearsLabel(years: number): string {
  const safe = Number.isFinite(years) ? Math.max(0, years) : 0;
  return `${safe} ${safe === 1 ? 'Year' : 'Years'}`;
}

export function DoctorProfilePage() {
  const { user, hospitalId } = useAuth();
  const [activeTab, setActiveTab] = useState<ProfileTab>('profile');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [copiedId, setCopiedId] = useState(false);

  const [activeDoctor, setActiveDoctor] = useState<DoctorAccount>(() =>
    doctorManagementService.resolveActiveDoctor(user?.email, user?.uid, {
      displayName: user?.displayName,
      hospitalId,
    })
  );
  const [juniorDoctors, setJuniorDoctors] = useState<DoctorAccount[]>([]);
  const [submissions, setSubmissions] = useState<ClinicalSubmission[]>([]);
  const [activities, setActivities] = useState<DoctorActivityEntry[]>([]);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [firestoreDocId, setFirestoreDocId] = useState<string | null>(null);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState<string | null>(null);
  const [avatarFeedback, setAvatarFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [saveStageText, setSaveStageText] = useState<string>('Saving…');
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [phoneVerifiedState, setPhoneVerifiedState] = useState<{ verified: boolean; maskedPhone: string | null }>({
    verified: false,
    maskedPhone: null,
  });
  const [showPhoneChangeModal, setShowPhoneChangeModal] = useState(false);

  useEffect(() => {
    fetchDoctorPhoneStatus(user?.uid)
      .then((status) => {
        setPhoneVerifiedState({
          verified: status.verified,
          maskedPhone: status.maskedPhone,
        });
      })
      .catch(() => {});
  }, [user?.uid]);

  // Own profile edit state
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({
    fullName: activeDoctor.fullName,
    qualification: activeDoctor.qualification,
    specialization: activeDoctor.specialization,
    experienceYears: activeDoctor.experienceYears,
    phone: activeDoctor.phone,
    hospitalName: activeDoctor.hospitalName,
    bio: activeDoctor.bio,
  });

  // Senior Doctor: Create / Edit Junior Doctor Modal
  const [showJuniorModal, setShowJuniorModal] = useState(false);
  const [editingJuniorId, setEditingJuniorId] = useState<string | null>(null);
  const [juniorForm, setJuniorForm] = useState({
    fullName: '',
    email: '',
    accessCode: '',
    qualification: 'MBBS, MD Resident',
    specialization: 'Internal Medicine',
    experienceYears: 2,
    licenseNumber: '',
    phone: '',
    bio: '',
  });

  // Junior Doctor: Submit Clinical Recommendation Modal
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submissionForm, setSubmissionForm] = useState({
    submissionType: 'prescription' as SubmissionType,
    patientId: 'demo-patient-uid',
    patientName: 'Demo Patient',
    title: '',
    clinicalDetails: '',
    medName: '',
    medDosage: '',
    medFrequency: 'Twice daily (1-0-1)',
    medDuration: '14 days',
  });

  // Junior Doctor: Resubmit Modified Recommendation Modal
  const [resubmittingItem, setResubmittingItem] = useState<ClinicalSubmission | null>(null);
  const [resubmitForm, setResubmitForm] = useState({ title: '', clinicalDetails: '' });

  // Senior Doctor: Review Modal
  const [reviewingSubmission, setReviewingSubmission] = useState<ClinicalSubmission | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  // History expanded toggle
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  const reloadAll = (docAccount?: DoctorAccount) => {
    const current =
      docAccount ||
      doctorManagementService.resolveActiveDoctor(user?.email, user?.uid, {
        displayName: user?.displayName,
        hospitalId,
      });
    setActiveDoctor(current);
    setProfileForm({
      fullName: current.fullName,
      qualification: current.qualification,
      specialization: current.specialization,
      experienceYears: current.experienceYears,
      phone: current.phone,
      hospitalName: current.hospitalName,
      bio: current.bio,
    });

    // Authoritative priority: Firestore photoUrl -> Auth photoURL -> local cache (keyed by auth uid first)
    const cachedAvatar =
      (user?.uid ? localStorage.getItem(`olmera_avatar_${user.uid}`) : null) ||
      localStorage.getItem(`olmera_avatar_${current.id}`);
    setAvatarUrl(current.photoUrl || user?.photoURL || cachedAvatar || null);

    const seniorId =
      current.hierarchyRole === 'senior_consultant'
        ? current.id
        : current.assignedSeniorDoctorId || current.id;

    setJuniorDoctors(doctorManagementService.getJuniorDoctorsForSenior(seniorId));
    setSubmissions(doctorManagementService.getSubmissionsForDoctor(current));
    setActivities(doctorManagementService.getSupervisedActivityLog(seniorId));
  };

  useEffect(() => {
    reloadAll();
    if (!isFirebaseConfigured || (!user?.uid && !user?.email)) return;

    let cancelled = false;
    const hydrateFromFirestore = async () => {
      try {
        let docData: Record<string, any> | null = null;
        let resolvedDocId: string | null = null;
        if (user?.uid) {
          const byUserId = await getDocs(query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1)));
          if (!byUserId.empty) {
            resolvedDocId = byUserId.docs[0].id;
            docData = byUserId.docs[0].data();
          } else {
            const byDocId = await getDoc(doc(db, 'doctors', user.uid));
            if (byDocId.exists()) {
              resolvedDocId = byDocId.id;
              docData = byDocId.data();
            }
          }
        }
        if (!docData && user?.email) {
          const byEmail = await getDocs(
            query(collection(db, 'doctors'), where('email', '==', user.email.trim().toLowerCase()), limit(1))
          );
          if (!byEmail.empty) {
            resolvedDocId = byEmail.docs[0].id;
            docData = byEmail.docs[0].data();
          }
        }
        if (cancelled) return;
        setFirestoreDocId(resolvedDocId || user?.uid || null);

        const base = doctorManagementService.resolveActiveDoctor(user?.email, user?.uid, {
          displayName: docData?.name || docData?.fullName || user?.displayName,
          hospitalId: docData?.hospital_id || docData?.hospitalId || hospitalId,
          hospitalName: docData?.hospital_name || docData?.hospitalName,
          qualification: docData?.qualification,
          specialization: docData?.specialty || docData?.specialization,
          experienceYears: typeof docData?.experience_years === 'number' ? docData.experience_years : docData?.experienceYears,
          licenseNumber: docData?.license_number || docData?.licenseNumber,
          phone: docData?.phone,
          bio: docData?.bio,
        });

        const synced =
          doctorManagementService.syncAuthenticatedDoctorProfile(base.id, {
            fullName: docData?.name || docData?.fullName || user?.displayName || undefined,
            email: user?.email || undefined,
            qualification: docData?.qualification,
            specialization: docData?.specialty || docData?.specialization,
            experienceYears:
              typeof docData?.experience_years === 'number'
                ? docData.experience_years
                : docData?.experienceYears,
            licenseNumber: docData?.license_number || docData?.licenseNumber,
            hospitalId: docData?.hospital_id || docData?.hospitalId || hospitalId || undefined,
            hospitalName: docData?.hospital_name || docData?.hospitalName,
            phone: docData?.phone,
            bio: docData?.bio,
            photoUrl: docData?.photo_url || undefined,
          }) || base;

        if (!cancelled) {
          if (docData?.photo_url && user?.uid) {
            try {
              localStorage.setItem(`olmera_avatar_${user.uid}`, docData.photo_url);
            } catch {
              // ignore cache errors
            }
          }
          reloadAll(synced);
        }
      } catch {
        // Offline / unconfigured Firestore: rely on local resolved profile
      }
    };

    hydrateFromFirestore();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.email, user?.uid, user?.displayName, hospitalId]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedbackBanner({ type, text });
    setTimeout(() => setFeedbackBanner(null), 5000);
  };

  const isSenior = activeDoctor.hierarchyRole === 'senior_consultant';

  const submissionCounts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let modified = 0;
    let rejected = 0;
    for (const s of submissions) {
      if (s.status === 'pending_review') pending++;
      else if (s.status === 'approved') approved++;
      else if (s.status === 'modification_requested') modified++;
      else if (s.status === 'rejected') rejected++;
    }
    return { all: submissions.length, pending, approved, modified, rejected };
  }, [submissions]);

  const filteredSubmissions = useMemo(() => {
    if (reviewFilter === 'all') return submissions;
    return submissions.filter((s) => s.status === reviewFilter);
  }, [submissions, reviewFilter]);

  const permissionsList = useMemo(() => {
    if (isSenior) {
      return [
        { label: 'Register & manage junior doctors', allowed: true },
        { label: 'Approve or reject clinical submissions', allowed: true },
        { label: 'Publish official prescriptions directly', allowed: true },
        { label: 'Monitor team activity & audit history', allowed: true },
        { label: 'Access assigned patient records', allowed: true },
        { label: 'Communicate & manage patient follow-ups', allowed: true },
      ];
    }
    return [
      { label: 'Access assigned patient records', allowed: true },
      { label: 'Submit prescriptions & notes for review', allowed: true },
      { label: 'Communicate & manage patient follow-ups', allowed: true },
      { label: 'Publish prescriptions without approval', allowed: false },
      { label: 'Approve or reject clinical submissions', allowed: false },
      { label: 'Register & manage junior doctors', allowed: false },
    ];
  }, [isSenior]);

  const shortDoctorId =
    activeDoctor.id.length > 14
      ? `${activeDoctor.id.slice(0, 6)}…${activeDoctor.id.slice(-4)}`
      : activeDoctor.id;

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(activeDoctor.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      showToast('error', 'Could not copy profile ID.');
    }
  };

  // Revoke object URL on unmount or preview change
  useEffect(() => {
    return () => {
      if (pendingAvatarPreview) {
        URL.revokeObjectURL(pendingAvatarPreview);
      }
    };
  }, [pendingAvatarPreview]);

  const clearPendingAvatar = () => {
    if (pendingAvatarPreview) {
      URL.revokeObjectURL(pendingAvatarPreview);
    }
    setPendingAvatarFile(null);
    setPendingAvatarPreview(null);
    setAvatarFeedback(null);
  };

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so re-selecting the same file triggers onChange again
    e.target.value = '';

    // Strict guard: NEVER stage or upload when edit mode is not active
    if (!isEditingProfile) {
      setAvatarFeedback({
        type: 'error',
        text: 'Click "Edit Profile" before selecting a new profile picture.',
      });
      showToast('error', 'Activate Edit Profile before changing your profile picture.');
      return;
    }

    const validation = validateAvatarFile(file, {
      isEditing: isEditingProfile,
      userId: user?.uid || activeDoctor.id,
    });
    if (!validation.valid) {
      setAvatarFeedback({ type: 'error', text: validation.error });
      showToast('error', validation.error);
      return;
    }

    if (pendingAvatarPreview) {
      URL.revokeObjectURL(pendingAvatarPreview);
    }
    const previewUrl = URL.createObjectURL(file!);
    setPendingAvatarFile(file!);
    setPendingAvatarPreview(previewUrl);
    setAvatarFeedback({
      type: 'info',
      text: 'Preview ready. Click "Save Changes" to upload and save this photo.',
    });
  };

  const handleSaveOwnProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEditingProfile) {
      showToast('error', 'Activate Edit Profile before saving changes.');
      return;
    }

    const authUid = user?.uid;
    const targetDocId = firestoreDocId || authUid;

    setSavingProfile(true);
    setSaveStageText(pendingAvatarFile ? 'Preparing photo…' : 'Saving profile…');

    try {
      let savedPhotoUrl: string | undefined;
      let warningMessage: string | undefined;

      const firestoreFields: Record<string, unknown> = {
        name: profileForm.fullName.trim(),
        fullName: profileForm.fullName.trim(),
        qualification: profileForm.qualification.trim(),
        specialization: profileForm.specialization.trim(),
        specialty: profileForm.specialization.trim(),
        experience_years: Number(profileForm.experienceYears) || 0,
        experienceYears: Number(profileForm.experienceYears) || 0,
        phone: profileForm.phone.trim(),
        hospital_name: profileForm.hospitalName.trim(),
        hospitalName: profileForm.hospitalName.trim(),
        bio: profileForm.bio.trim(),
        updated_at: new Date().toISOString(),
      };

      if (pendingAvatarFile) {
        const result = await uploadAndPersistAvatar({
          file: pendingAvatarFile,
          userId: authUid || activeDoctor.id,
          collectionName: 'doctors',
          firestoreDocId: targetDocId || activeDoctor.id,
          isEditing: isEditingProfile,
          profileFields: firestoreFields,
          onStageChange: (msg) => setSaveStageText(msg),
        });
        savedPhotoUrl = result.photoUrl;
        warningMessage = result.warning;
      } else if (isFirebaseConfigured && targetDocId) {
        setSaveStageText('Saving profile…');
        await setDoc(doc(db, 'doctors', targetDocId), firestoreFields, { merge: true });
      }

      const updated = doctorManagementService.updateOwnProfile(activeDoctor.id, {
        ...profileForm,
        ...(savedPhotoUrl ? { photoUrl: savedPhotoUrl } : {}),
      });

      clearPendingAvatar();
      setIsEditingProfile(false);
      if (savedPhotoUrl) {
        setAvatarUrl(savedPhotoUrl);
      }
      if (updated) {
        reloadAll(updated);
      }

      if (warningMessage) {
        showToast('success', `Profile saved. ${warningMessage}`);
      } else if (savedPhotoUrl) {
        showToast('success', 'Profile details and photo uploaded and saved to your account.');
      } else {
        showToast('success', 'Doctor profile details saved to your account.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save profile changes. Please try again.';
      setAvatarFeedback({ type: 'error', text: msg });
      showToast('error', msg);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCancelEdit = () => {
    clearPendingAvatar();
    setProfileForm({
      fullName: activeDoctor.fullName,
      qualification: activeDoctor.qualification,
      specialization: activeDoctor.specialization,
      experienceYears: activeDoctor.experienceYears,
      phone: activeDoctor.phone,
      hospitalName: activeDoctor.hospitalName,
      bio: activeDoctor.bio,
    });
    setIsEditingProfile(false);
  };

  const openCreateJuniorModal = () => {
    setEditingJuniorId(null);
    setJuniorForm({
      fullName: '',
      email: '',
      accessCode: '',
      qualification: 'MBBS, MD Resident',
      specialization: activeDoctor.specialization,
      experienceYears: 2,
      licenseNumber: `APMC-2026-${Math.floor(10000 + Math.random() * 89999)}`,
      phone: '',
      bio: '',
    });
    setShowJuniorModal(true);
  };

  const openEditJuniorModal = (jr: DoctorAccount) => {
    setEditingJuniorId(jr.id);
    setJuniorForm({
      fullName: jr.fullName,
      email: jr.email,
      accessCode: jr.accessCode,
      qualification: jr.qualification,
      specialization: jr.specialization,
      experienceYears: jr.experienceYears,
      licenseNumber: jr.licenseNumber,
      phone: jr.phone,
      bio: jr.bio,
    });
    setShowJuniorModal(true);
  };

  const handleSaveJuniorDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editingJuniorId) {
      const res = doctorManagementService.updateJuniorDoctor(activeDoctor, editingJuniorId, {
        fullName: juniorForm.fullName,
        qualification: juniorForm.qualification,
        specialization: juniorForm.specialization,
        experienceYears: Number(juniorForm.experienceYears),
        licenseNumber: juniorForm.licenseNumber,
        phone: juniorForm.phone,
        bio: juniorForm.bio,
        accessCode: juniorForm.accessCode,
      });
      if (!res.success) {
        showToast('error', res.error || 'Failed to update Junior Doctor.');
        return;
      }
      showToast('success', `Updated Junior Doctor profile for ${juniorForm.fullName}.`);
    } else {
      const res = doctorManagementService.createJuniorDoctor(activeDoctor, juniorForm);
      if (!res.success) {
        showToast('error', res.error || 'Failed to register Junior Doctor.');
        return;
      }
      await masterAdminService.submitDoctorRegistrationRequest({
        fullName: juniorForm.fullName,
        email: juniorForm.email,
        phone: juniorForm.phone,
        specialization: juniorForm.specialization,
        qualification: juniorForm.qualification,
        experienceYears: juniorForm.experienceYears,
        hospitalName: activeDoctor.hospitalName,
        hierarchyRole: 'junior_resident',
        licenseNumber: juniorForm.licenseNumber,
      });
      showToast('success', `Submitted Junior Doctor ${juniorForm.fullName} for Master Admin approval.`);
    }
    setShowJuniorModal(false);
    reloadAll();
  };

  const handleToggleJuniorStatus = (jr: DoctorAccount) => {
    const res = doctorManagementService.toggleJuniorDoctorStatus(activeDoctor, jr.id);
    if (!res.success) {
      showToast('error', res.error || 'Action denied.');
      return;
    }
    showToast(
      'success',
      `${jr.fullName} is now ${res.doctor?.status === 'active' ? 'Active' : 'Deactivated'}.`
    );
    reloadAll();
  };

  const handleSubmitRecommendation = (e: React.FormEvent) => {
    e.preventDefault();
    const meds =
      submissionForm.submissionType === 'prescription' && submissionForm.medName.trim()
        ? [
            {
              name: submissionForm.medName.trim(),
              dosage: submissionForm.medDosage.trim() || 'As directed',
              frequency: submissionForm.medFrequency,
              duration: submissionForm.medDuration,
            },
          ]
        : undefined;

    const res = doctorManagementService.submitClinicalRecommendation(activeDoctor, {
      submissionType: submissionForm.submissionType,
      patientId: submissionForm.patientId,
      patientName: submissionForm.patientName,
      title: submissionForm.title,
      clinicalDetails: submissionForm.clinicalDetails,
      medicationList: meds,
    });

    if (!res.success) {
      showToast('error', res.error || 'Submission failed.');
      return;
    }

    setShowSubmitModal(false);
    setSubmissionForm({
      submissionType: 'prescription',
      patientId: 'demo-patient-uid',
      patientName: 'Demo Patient',
      title: '',
      clinicalDetails: '',
      medName: '',
      medDosage: '',
      medFrequency: 'Twice daily (1-0-1)',
      medDuration: '14 days',
    });
    reloadAll();
    showToast('success', 'Submitted to your supervising Senior Doctor for mandatory approval.');
  };

  const handleSeniorDecision = (decision: 'approved' | 'rejected' | 'modification_requested') => {
    if (!reviewingSubmission) return;
    if ((decision === 'rejected' || decision === 'modification_requested') && !reviewNotes.trim()) {
      showToast('error', 'Please enter clinical review notes explaining the rejection or requested changes.');
      return;
    }

    const res = doctorManagementService.reviewClinicalSubmission(
      activeDoctor,
      reviewingSubmission.id,
      decision,
      reviewNotes || 'Reviewed and approved by Senior Consultant.'
    );

    if (!res.success) {
      showToast('error', res.error || 'Review action denied.');
      return;
    }

    setReviewingSubmission(null);
    setReviewNotes('');
    reloadAll();
    showToast(
      'success',
      decision === 'approved'
        ? 'Approved! Decision is now official and visible to the patient.'
        : decision === 'rejected'
        ? 'Submission rejected and logged in clinical audit history.'
        : 'Modification requested. Returned to Junior Doctor.'
    );
  };

  const handleResubmitModified = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resubmittingItem) return;
    const res = doctorManagementService.resubmitModifiedRecommendation(
      activeDoctor,
      resubmittingItem.id,
      resubmitForm
    );
    if (!res.success) {
      showToast('error', res.error || 'Resubmission failed.');
      return;
    }
    setResubmittingItem(null);
    reloadAll();
    showToast('success', 'Revised clinical submission sent back to Senior Doctor for review.');
  };

  const tabItems: { id: ProfileTab; label: string; count?: number; icon: LucideIcon }[] = [
    { id: 'profile', label: 'Profile & Access', icon: User },
    {
      id: 'junior_team',
      label: isSenior ? 'Junior Doctors' : 'Supervision',
      count: isSenior ? juniorDoctors.length : undefined,
      icon: Activity,
    },
    {
      id: 'clinical_reviews',
      label: isSenior ? 'Approval Queue' : 'My Submissions',
      count: isSenior ? submissionCounts.pending : submissions.length,
      icon: ClipboardList,
    },
    {
      id: 'activity_audit',
      label: 'Activity Log',
      count: activities.length,
      icon: History,
    },
  ];

  const inputClass =
    'w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)]/75 focus:outline-none focus:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/30 transition-colors';

  return (
    <div className="space-y-6 animate-fadeIn pb-16 font-ui text-[var(--color-ink)] max-w-[1400px] mx-auto">
      {/* Feedback Banner */}
      {feedbackBanner && (
        <div
          role={feedbackBanner.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`px-4 py-3.5 rounded-2xl border text-xs sm:text-sm font-medium flex items-center justify-between gap-3 animate-fadeIn ${
            feedbackBanner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {feedbackBanner.type === 'success' ? (
              <CheckCircle2 size={18} className="shrink-0" />
            ) : (
              <AlertTriangle size={18} className="shrink-0" />
            )}
            <span>{feedbackBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            aria-label="Dismiss notification"
            className="min-w-[36px] min-h-[36px] rounded-lg inline-flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Top Profile Header Card */}
      <section className="card-olmera p-6 sm:p-8 shadow-sm">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 min-w-0">
            {/* Avatar — upload trigger only active in Edit Mode */}
            <div className="relative shrink-0">
              <div
                className={`w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border flex items-center justify-center overflow-hidden font-display font-semibold text-3xl sm:text-4xl ${
                  pendingAvatarPreview
                    ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/30'
                    : 'border-[var(--color-line)]'
                }`}
              >
                {savingProfile && pendingAvatarFile ? (
                  <Loader2 size={28} className="animate-spin text-[var(--color-primary)]" aria-label="Uploading photo" />
                ) : (pendingAvatarPreview || avatarUrl) ? (
                  <img
                    src={pendingAvatarPreview || avatarUrl || ''}
                    alt={activeDoctor.fullName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  activeDoctor.fullName.replace(/^Dr\.?\s*/i, '')[0]?.toUpperCase() || 'D'
                )}
              </div>
              {isEditingProfile && (
                <label
                  className={`absolute -bottom-2 -right-2 w-9 h-9 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white flex items-center justify-center shadow-sm transition-colors border-2 border-[var(--color-surface)] focus-within:ring-2 focus-within:ring-[var(--color-primary)] ${
                    savingProfile ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                  }`}
                  title="Choose a new profile photo (saves when you click Save Changes)"
                >
                  <Camera size={15} aria-hidden="true" />
                  <input
                    type="file"
                    accept={ALLOWED_AVATAR_TYPES.join(',')}
                    disabled={!isEditingProfile || savingProfile}
                    aria-label="Choose profile photo"
                    onChange={handleAvatarUpload}
                    className="sr-only"
                  />
                </label>
              )}
              {pendingAvatarPreview && isEditingProfile && (
                <span className="absolute -top-2 -left-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-primary)] text-white shadow-sm whitespace-nowrap">
                  Unsaved
                </span>
              )}
            </div>

            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-display font-semibold text-[var(--color-ink)] leading-tight">
                  {activeDoctor.fullName}
                </h1>
                <span
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold tracking-wide whitespace-nowrap border ${
                    isSenior
                      ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border-[var(--color-primary)]/25'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] border-[var(--color-line)]'
                  }`}
                >
                  {isSenior ? 'Senior Consultant' : 'Junior Resident'}
                </span>
              </div>

              <p className="text-sm text-[var(--color-muted)] font-medium">
                {activeDoctor.qualification} · {activeDoctor.specialization}
              </p>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--color-muted)] pt-0.5">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Building2 size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                  {activeDoctor.hospitalName}
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Clock size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                  {formatYearsLabel(activeDoctor.experienceYears)} Experience
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <ShieldCheck size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                  {activeDoctor.licenseNumber}
                </span>
              </div>

              {!isSenior && activeDoctor.assignedSeniorDoctorName && (
                <p className="text-xs text-[var(--color-primary)] font-semibold pt-0.5 inline-flex items-center gap-1.5">
                  <UserCheck size={14} aria-hidden="true" />
                  Supervised by {activeDoctor.assignedSeniorDoctorName}
                </p>
              )}
            </div>
          </div>

          {/* Primary Actions (single Signal Coral button per screen) */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isSenior ? (
              <button
                type="button"
                onClick={openCreateJuniorModal}
                className="btn-accent px-4 py-2.5 text-xs inline-flex items-center justify-center gap-2 whitespace-nowrap min-h-[44px]"
              >
                <UserPlus size={15} />
                <span>Register Junior Doctor</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowSubmitModal(true)}
                className="btn-accent px-4 py-2.5 text-xs inline-flex items-center justify-center gap-2 whitespace-nowrap min-h-[44px]"
              >
                <Send size={15} />
                <span>Submit for Review</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab('profile');
                if (isEditingProfile) handleCancelEdit();
                else setIsEditingProfile(true);
              }}
              className="btn-outline px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap min-h-[44px]"
            >
              {isEditingProfile ? <X size={15} /> : <Edit3 size={15} />}
              <span>{isEditingProfile ? 'Cancel Edit' : 'Edit Profile'}</span>
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Doctor profile sections"
          className="flex flex-nowrap overflow-x-auto gap-2 mt-6 pt-5 border-t border-[var(--color-line)] pb-0.5"
        >
          {tabItems.map((tab) => {
            const selected = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`shrink-0 whitespace-nowrap px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                  selected
                    ? 'bg-[var(--color-primary)] text-white shadow-sm'
                    : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)] border border-[var(--color-line)]'
                }`}
              >
                <Icon size={15} />
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[11px] tabular-nums leading-none ${
                      selected
                        ? 'bg-white/20 text-white'
                        : 'bg-[var(--color-surface)] text-[var(--color-muted)] border border-[var(--color-line)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* TAB 1: PROFILE & ACCESS */}
      {activeTab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Main Column */}
          <div className="lg:col-span-8 space-y-6">
            {/* Compact Live Snapshot Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {isSenior ? (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveTab('junior_team')}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Junior Doctors</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {juniorDoctors.length}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">Under your supervision</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setReviewFilter('pending_review');
                      setActiveTab('clinical_reviews');
                    }}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Pending Reviews</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {submissionCounts.pending}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">Awaiting sign-off</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('activity_audit')}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Activity Logged</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {activities.length}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">Audited team events</p>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewFilter('all');
                      setActiveTab('clinical_reviews');
                    }}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Total Submissions</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {submissionCounts.all}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">Recommendations sent</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setReviewFilter('pending_review');
                      setActiveTab('clinical_reviews');
                    }}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Pending Approval</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {submissionCounts.pending}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">With senior consultant</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setReviewFilter('approved');
                      setActiveTab('clinical_reviews');
                    }}
                    className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-colors group"
                  >
                    <div className="flex items-center justify-between text-xs text-[var(--color-muted)]">
                      <span className="font-medium">Approved Decisions</span>
                      <ArrowRight size={14} className="opacity-60 group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)] transition-all" />
                    </div>
                    <p className="font-display text-3xl font-semibold text-[var(--color-ink)] mt-2 tabular-nums">
                      {submissionCounts.approved}
                    </p>
                    <p className="text-[11px] text-[var(--color-muted)] mt-1">Official &amp; published</p>
                  </button>
                </>
              )}
            </div>

            {/* Personal & Clinical Credentials Card */}
            <section className="card-olmera p-6 sm:p-7 space-y-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] pb-4">
                <div>
                  <h2 className="text-xl font-display font-semibold text-[var(--color-ink)]">
                    Personal &amp; Clinical Credentials
                  </h2>
                  <p className="text-xs text-[var(--color-muted)] mt-0.5">
                    Details shown on your hospital profile and patient-facing consultations
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCopyId}
                  title={`Copy profile ID: ${activeDoctor.id}`}
                  aria-label="Copy profile ID"
                  className="inline-flex items-center gap-1.5 px-3 min-h-[36px] rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[11px] font-mono text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors"
                >
                  <span>ID: {shortDoctorId}</span>
                  {copiedId ? (
                    <Check size={13} className="text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy size={13} />
                  )}
                </button>
              </div>

              {isEditingProfile ? (
                <form onSubmit={handleSaveOwnProfile} className="space-y-4">
                  {/* Profile Photo Staging Control (uploads only on Save Changes) */}
                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-xs font-semibold text-[var(--color-ink)]">
                        Profile Picture
                      </p>
                      <p className="text-[11px] text-[var(--color-muted)]">
                        JPG, PNG, or WebP up to 5 MB. Photo uploads only when you click Save Changes.
                      </p>
                      {avatarFeedback && (
                        <p
                          role={avatarFeedback.type === 'error' ? 'alert' : 'status'}
                          className={`text-[11px] font-medium pt-1 ${
                            avatarFeedback.type === 'error'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-[var(--color-primary)]'
                          }`}
                        >
                          {avatarFeedback.text}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <label
                        className={`px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] text-xs font-semibold text-[var(--color-ink)] inline-flex items-center gap-1.5 min-h-[40px] transition-colors ${
                          savingProfile ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                        }`}
                      >
                        <Camera size={14} aria-hidden="true" />
                        <span>{pendingAvatarFile ? 'Change Selected Photo' : 'Choose Photo'}</span>
                        <input
                          type="file"
                          accept={ALLOWED_AVATAR_TYPES.join(',')}
                          disabled={!isEditingProfile || savingProfile}
                          aria-label="Select profile picture"
                          onChange={handleAvatarUpload}
                          className="sr-only"
                        />
                      </label>
                      {pendingAvatarFile && (
                        <button
                          type="button"
                          disabled={savingProfile}
                          onClick={clearPendingAvatar}
                          className="px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] hover:border-rose-400 text-xs font-medium text-rose-600 dark:text-rose-400 inline-flex items-center gap-1.5 min-h-[40px] transition-colors disabled:opacity-60"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>Discard</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="doc-full-name" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Full Name
                      </label>
                      <input
                        id="doc-full-name"
                        type="text"
                        value={profileForm.fullName}
                        onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                        className={inputClass}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="doc-phone" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Contact Phone
                      </label>
                      <input
                        id="doc-phone"
                        type="text"
                        value={profileForm.phone}
                        onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="doc-qual" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Qualifications
                      </label>
                      <input
                        id="doc-qual"
                        type="text"
                        value={profileForm.qualification}
                        onChange={(e) => setProfileForm({ ...profileForm, qualification: e.target.value })}
                        className={inputClass}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="doc-spec" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Specialization
                      </label>
                      <input
                        id="doc-spec"
                        type="text"
                        value={profileForm.specialization}
                        onChange={(e) => setProfileForm({ ...profileForm, specialization: e.target.value })}
                        className={inputClass}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="doc-exp" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Experience (Years)
                      </label>
                      <input
                        id="doc-exp"
                        type="number"
                        min={0}
                        max={65}
                        value={profileForm.experienceYears}
                        onChange={(e) => setProfileForm({ ...profileForm, experienceYears: Number(e.target.value) })}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="doc-hosp" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                        Hospital Affiliation
                      </label>
                      <input
                        id="doc-hosp"
                        type="text"
                        value={profileForm.hospitalName}
                        onChange={(e) => setProfileForm({ ...profileForm, hospitalName: e.target.value })}
                        className={inputClass}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="doc-bio" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                      Clinical Biography
                    </label>
                    <textarea
                      id="doc-bio"
                      rows={3}
                      value={profileForm.bio}
                      onChange={(e) => setProfileForm({ ...profileForm, bio: e.target.value })}
                      className={`${inputClass} resize-none`}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="btn-primary px-5 py-2.5 text-xs font-semibold inline-flex items-center gap-2 min-h-[44px] disabled:opacity-70"
                    >
                      {savingProfile ? (
                        <>
                          <Loader2 size={15} className="animate-spin" />
                          <span>{saveStageText}</span>
                        </>
                      ) : (
                        <>
                          <Save size={15} />
                          <span>{pendingAvatarFile ? 'Save Changes & Upload Photo' : 'Save Changes'}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={savingProfile}
                      onClick={handleCancelEdit}
                      className="btn-outline px-5 py-2.5 rounded-xl text-xs font-semibold min-h-[44px] disabled:opacity-60"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Email (Login ID)
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2 break-all">
                      <Mail size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.email}</span>
                    </dd>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Contact Phone
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2 tabular-nums">
                      <Phone size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.phone || 'Not provided'}</span>
                    </dd>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Qualifications
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2">
                      <Award size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.qualification}</span>
                    </dd>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Specialization
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2">
                      <Stethoscope size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.specialization}</span>
                    </dd>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Hospital Affiliation
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2">
                      <Building2 size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.hospitalName}</span>
                    </dd>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Medical Registration
                    </dt>
                    <dd className="font-medium text-[var(--color-ink)] mt-1.5 flex items-center gap-2">
                      <ShieldCheck size={14} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                      <span>{activeDoctor.licenseNumber}</span>
                    </dd>
                  </div>

                  <div className="sm:col-span-2 p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Clinical Biography
                    </dt>
                    <dd className="text-sm text-[var(--color-ink)] mt-1.5 leading-relaxed">
                      {activeDoctor.bio || 'No clinical biography added yet.'}
                    </dd>
                  </div>
                </dl>
              )}
            </section>
          </div>

          {/* Right Sidebar Column */}
          <div className="lg:col-span-4 space-y-6">
            {/* Verified Clinical Mobile */}
            <section className="card-olmera p-6 shadow-sm space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[var(--color-primary)] font-semibold text-sm">
                  <Phone size={16} aria-hidden="true" />
                  <span>Verified Clinical Mobile</span>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap ${
                    phoneVerifiedState.verified
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20'
                      : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-500/20'
                  }`}
                >
                  {phoneVerifiedState.verified ? 'Confirmed' : 'Pending'}
                </span>
              </div>
              <p className="text-xs text-[var(--color-muted)] leading-relaxed">
                {phoneVerifiedState.verified && phoneVerifiedState.maskedPhone
                  ? `Active calling line: ${phoneVerifiedState.maskedPhone}. Your number stays encrypted and hidden from patients.`
                  : 'Verify your mobile number once to unlock masked PSTN patient calling.'}
              </p>
              <button
                type="button"
                data-testid="profile-change-phone-btn"
                onClick={() => {
                  if (phoneVerifiedState.verified) {
                    startDoctorPhoneReverification().catch(() => {});
                  }
                  setShowPhoneChangeModal(true);
                }}
                className="w-full py-2.5 px-4 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] hover:border-[var(--color-primary)] text-xs font-semibold text-[var(--color-ink)] transition-colors min-h-[44px]"
              >
                {phoneVerifiedState.verified ? 'Change Verified Number' : 'Verify Mobile Number'}
              </button>
            </section>

            {/* Permissions & Role Access */}
            <section className="card-olmera p-6 shadow-sm space-y-4">
              <div className="flex items-center gap-2 text-[var(--color-primary)] font-semibold text-sm">
                <Lock size={16} aria-hidden="true" />
                <span>Permissions &amp; Role Access</span>
              </div>
              <ul className="space-y-2 text-xs">
                {permissionsList.map((perm) => (
                  <li
                    key={perm.label}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border ${
                      perm.allowed
                        ? 'bg-[var(--color-bg)] border-[var(--color-line)] text-[var(--color-ink)]'
                        : 'bg-[var(--color-surface-subtle)]/60 border-[var(--color-line)]/70 text-[var(--color-muted)]'
                    }`}
                  >
                    <span className="font-medium leading-snug">{perm.label}</span>
                    {perm.allowed ? (
                      <CheckCircle2 size={15} aria-label="Allowed" className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle size={15} aria-label="Restricted" className="text-[var(--color-muted)]/70 shrink-0" />
                    )}
                  </li>
                ))}
              </ul>
            </section>

            {/* Account & Session Notice */}
            <section className="card-olmera p-5 shadow-sm space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                  Active Session
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                    activeDoctor.status === 'active'
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {activeDoctor.status}
                </span>
              </div>
              <p className="text-xs font-medium text-[var(--color-ink)] break-all">
                {activeDoctor.email}
              </p>
              <p className="text-[11px] text-[var(--color-muted)] leading-relaxed">
                For clinical security, each doctor signs in with their own credentials. Sign out from the sidebar to switch accounts.
              </p>
            </section>
          </div>
        </div>
      )}

      {/* TAB 2: JUNIOR DOCTOR TEAM MANAGEMENT */}
      {activeTab === 'junior_team' && (
        <section className="card-olmera p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--color-line)] pb-4">
            <div>
              <h2 className="text-xl font-display font-semibold text-[var(--color-ink)]">
                {isSenior ? 'Managed Junior Doctor Roster' : 'Clinical Supervision Hierarchy'}
              </h2>
              <p className="text-xs text-[var(--color-muted)] mt-1">
                {isSenior
                  ? 'Register, edit, monitor, and manage individual login accounts for Junior Doctors under your supervision.'
                  : `You report to ${activeDoctor.assignedSeniorDoctorName || 'your supervising Senior Consultant'}. Clinical recommendations require sign-off before reaching patients.`}
              </p>
            </div>
            {isSenior && (
              <button
                type="button"
                onClick={openCreateJuniorModal}
                className="btn-primary px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-2 shrink-0 min-h-[44px]"
              >
                <UserPlus size={15} />
                <span>Add Junior Doctor</span>
              </button>
            )}
          </div>

          {juniorDoctors.length === 0 ? (
            <div className="py-14 px-6 text-center rounded-2xl bg-[var(--color-bg)] border border-dashed border-[var(--color-line)]">
              <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)] flex items-center justify-center mx-auto mb-3.5">
                <UserPlus size={22} />
              </div>
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                {isSenior ? 'No junior doctors registered yet' : 'No team roster assigned yet'}
              </h3>
              <p className="text-xs sm:text-sm text-[var(--color-muted)] mt-1 max-w-md mx-auto">
                {isSenior
                  ? 'Add resident physicians to delegate case preparation while retaining final clinical approval authority.'
                  : 'Your supervising consultant manages the resident team mapped to this department.'}
              </p>
              {isSenior && (
                <button
                  type="button"
                  onClick={openCreateJuniorModal}
                  className="btn-primary px-5 py-2.5 text-xs font-semibold inline-flex items-center gap-2 mt-5 min-h-[44px]"
                >
                  <UserPlus size={15} />
                  <span>Register First Junior Doctor</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {juniorDoctors.map((jr) => (
                <div
                  key={jr.id}
                  className={`p-5 rounded-2xl border transition-colors space-y-3 ${
                    jr.status === 'active'
                      ? 'bg-[var(--color-bg)] border-[var(--color-line)]'
                      : 'bg-[var(--color-surface-subtle)]/70 border-rose-300/60 dark:border-rose-900/50 opacity-85'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display font-semibold text-base text-[var(--color-ink)]">
                          {jr.fullName}
                        </h3>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                            jr.status === 'active'
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {jr.status}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-muted)] mt-0.5">
                        {jr.qualification} · {jr.specialization}
                      </p>
                      <p className="text-[11px] font-mono text-[var(--color-primary)] mt-1 break-all">
                        {jr.email} · {jr.licenseNumber}
                      </p>
                    </div>
                  </div>

                  <div className="text-xs text-[var(--color-muted)] flex flex-wrap gap-x-4 gap-y-1 pt-1">
                    <span>
                      Experience: <strong className="text-[var(--color-ink)]">{formatYearsLabel(jr.experienceYears)}</strong>
                    </span>
                    <span>
                      Patients: <strong className="text-[var(--color-ink)]">{jr.assignedPatientIds.length}</strong>
                    </span>
                    <span>
                      Supervisor: <strong className="text-[var(--color-ink)]">{jr.assignedSeniorDoctorName}</strong>
                    </span>
                  </div>

                  {isSenior && (
                    <div className="flex flex-wrap gap-2 pt-3 border-t border-[var(--color-line)]">
                      <button
                        type="button"
                        onClick={() => openEditJuniorModal(jr)}
                        className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
                      >
                        <Edit3 size={13} />
                        <span>Edit Profile</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleJuniorStatus(jr)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border min-h-[40px] transition-colors ${
                          jr.status === 'active'
                            ? 'border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/30'
                            : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/30'
                        }`}
                      >
                        {jr.status === 'active' ? <UserX size={13} /> : <UserCheck size={13} />}
                        <span>{jr.status === 'active' ? 'Deactivate' : 'Reactivate'}</span>
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: CLINICAL SUBMISSIONS & SENIOR REVIEW QUEUE */}
      {activeTab === 'clinical_reviews' && (
        <section className="card-olmera p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--color-line)] pb-4">
            <div>
              <h2 className="text-xl font-display font-semibold text-[var(--color-ink)]">
                {isSenior ? 'Approval & Supervision Queue' : 'My Clinical Submissions'}
              </h2>
              <p className="text-xs text-[var(--color-muted)] mt-1">
                Only submissions approved by the supervising Senior Consultant become official medical decisions visible to the patient.
              </p>
            </div>
            {!isSenior && (
              <button
                type="button"
                onClick={() => setShowSubmitModal(true)}
                className="btn-primary px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-2 shrink-0 min-h-[44px]"
              >
                <Send size={15} />
                <span>New Submission</span>
              </button>
            )}
          </div>

          {submissions.length > 0 && (
            <div className="flex flex-nowrap overflow-x-auto gap-2 pb-1">
              {[
                { id: 'all' as const, label: 'All', count: submissionCounts.all },
                { id: 'pending_review' as const, label: 'Pending', count: submissionCounts.pending },
                { id: 'approved' as const, label: 'Approved', count: submissionCounts.approved },
                { id: 'modification_requested' as const, label: 'Needs Edit', count: submissionCounts.modified },
                { id: 'rejected' as const, label: 'Rejected', count: submissionCounts.rejected },
              ].map((pill) => {
                const active = reviewFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setReviewFilter(pill.id)}
                    className={`shrink-0 whitespace-nowrap px-3.5 min-h-[38px] rounded-xl text-xs font-medium inline-flex items-center gap-1.5 border transition-colors ${
                      active
                        ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)] font-semibold'
                        : 'bg-[var(--color-bg)] text-[var(--color-muted)] border-[var(--color-line)] hover:text-[var(--color-ink)]'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className="tabular-nums opacity-80">{pill.count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {filteredSubmissions.length === 0 ? (
            <div className="py-14 px-6 text-center rounded-2xl bg-[var(--color-bg)] border border-dashed border-[var(--color-line)]">
              <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)] flex items-center justify-center mx-auto mb-3.5">
                <ClipboardList size={22} />
              </div>
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                {reviewFilter === 'all' ? 'No clinical submissions yet' : 'No submissions match this filter'}
              </h3>
              <p className="text-xs sm:text-sm text-[var(--color-muted)] mt-1 max-w-md mx-auto">
                {reviewFilter !== 'all'
                  ? 'Try switching filters to view other clinical review items.'
                  : isSenior
                  ? 'When junior doctors submit prescriptions or clinical notes, they will appear here for your review.'
                  : 'Submit a prescription, diagnosis, or follow-up plan to request senior sign-off.'}
              </p>
              {reviewFilter !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setReviewFilter('all')}
                  className="btn-outline px-4 py-2 rounded-xl text-xs font-semibold mt-5 min-h-[40px]"
                >
                  Show All Submissions
                </button>
              ) : (
                !isSenior && (
                  <button
                    type="button"
                    onClick={() => setShowSubmitModal(true)}
                    className="btn-primary px-5 py-2.5 text-xs font-semibold inline-flex items-center gap-2 mt-5 min-h-[44px]"
                  >
                    <Send size={15} />
                    <span>Submit Recommendation</span>
                  </button>
                )
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {filteredSubmissions.map((sub) => (
                <article
                  key={sub.id}
                  className="p-5 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-[var(--color-surface)] border border-[var(--color-line)] text-[10px] font-semibold uppercase text-[var(--color-primary)]">
                          {sub.submissionType.replace(/_/g, ' ')}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                            sub.status === 'approved'
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : sub.status === 'rejected'
                              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                              : sub.status === 'modification_requested'
                              ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                              : 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)]'
                          }`}
                        >
                          {sub.status.replace(/_/g, ' ')}
                        </span>
                        {sub.isOfficialDecision && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--color-primary)] text-white text-[10px] font-semibold">
                            Official Decision
                          </span>
                        )}
                      </div>
                      <h3 className="font-display font-semibold text-base text-[var(--color-ink)]">
                        {sub.title}
                      </h3>
                      <p className="text-xs text-[var(--color-muted)]">
                        Patient: <strong className="text-[var(--color-ink)]">{sub.patientName}</strong> · By{' '}
                        <strong className="text-[var(--color-ink)]">{sub.juniorDoctorName}</strong> →{' '}
                        <strong className="text-[var(--color-ink)]">{sub.seniorDoctorName}</strong>
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2 shrink-0">
                      {isSenior && sub.status === 'pending_review' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReviewingSubmission(sub);
                            setReviewNotes('');
                          }}
                          className="btn-primary px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
                        >
                          <ShieldCheck size={14} />
                          <span>Review &amp; Decide</span>
                        </button>
                      )}
                      {!isSenior && sub.status === 'modification_requested' && (
                        <button
                          type="button"
                          onClick={() => {
                            setResubmittingItem(sub);
                            setResubmitForm({ title: sub.title, clinicalDetails: sub.clinicalDetails });
                          }}
                          className="btn-primary px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
                        >
                          <RefreshCw size={14} />
                          <span>Revise &amp; Resubmit</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedHistoryId(expandedHistoryId === sub.id ? null : sub.id)}
                        className="btn-outline px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
                      >
                        <History size={13} />
                        <span>History ({sub.history.length})</span>
                      </button>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-xs space-y-2">
                    <p className="text-[var(--color-ink)] leading-relaxed">{sub.clinicalDetails}</p>
                    {sub.medicationList && sub.medicationList.length > 0 && (
                      <div className="pt-2 border-t border-[var(--color-line)] space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                          Proposed Medications
                        </p>
                        {sub.medicationList.map((m, idx) => (
                          <p key={idx} className="font-mono text-[11px] text-[var(--color-primary)]">
                            · {m.name} {m.dosage} — {m.frequency} ({m.duration})
                          </p>
                        ))}
                      </div>
                    )}
                    {sub.seniorReviewNotes && (
                      <p className="pt-2 border-t border-[var(--color-line)] text-[var(--color-primary)] font-medium">
                        Review Notes: {sub.seniorReviewNotes}
                      </p>
                    )}
                  </div>

                  {expandedHistoryId === sub.id && (
                    <div className="p-3.5 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] space-y-2 animate-fadeIn">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                        Submission Audit History
                      </p>
                      {sub.history.map((h) => (
                        <div key={h.id} className="flex items-start justify-between gap-3 text-xs border-l-2 border-[var(--color-primary)] pl-3 py-1">
                          <div>
                            <p className="font-semibold text-[var(--color-ink)] capitalize">
                              {h.action.replace(/_/g, ' ')} by {h.actorName}
                            </p>
                            <p className="text-[var(--color-muted)]">{h.notes}</p>
                          </div>
                          <span className="text-[10px] font-mono text-[var(--color-muted)] shrink-0">
                            {new Date(h.timestamp).toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: SUPERVISED ACTIVITY & AUDIT LOG */}
      {activeTab === 'activity_audit' && (
        <section className="card-olmera p-6 sm:p-8 shadow-sm space-y-5">
          <div className="border-b border-[var(--color-line)] pb-4">
            <h2 className="text-xl font-display font-semibold text-[var(--color-ink)]">
              Clinical Activity &amp; Audit Log
            </h2>
            <p className="text-xs text-[var(--color-muted)] mt-1">
              Timestamped record of registrations, patient interactions, follow-ups, submissions, and sign-offs.
            </p>
          </div>

          {activities.length === 0 ? (
            <div className="py-14 px-6 text-center rounded-2xl bg-[var(--color-bg)] border border-dashed border-[var(--color-line)]">
              <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border border-[var(--color-line)] flex items-center justify-center mx-auto mb-3.5">
                <History size={22} />
              </div>
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                No activity recorded yet
              </h3>
              <p className="text-xs sm:text-sm text-[var(--color-muted)] mt-1 max-w-md mx-auto">
                Actions taken across your team — including profile updates, submissions, and approvals — will be logged here automatically.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {activities.map((act) => (
                <li
                  key={act.id}
                  className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--color-ink)]">{act.doctorName}</span>
                      <span className="px-2 py-0.5 rounded-md bg-[var(--color-surface)] border border-[var(--color-line)] text-[10px] font-mono uppercase text-[var(--color-primary)]">
                        {act.actionType.replace(/_/g, ' ')}
                      </span>
                      {act.patientName && (
                        <span className="text-[var(--color-muted)]">Patient: {act.patientName}</span>
                      )}
                    </div>
                    <p className="text-[var(--color-muted)]">{act.summary}</p>
                  </div>
                  <span className="text-[11px] font-mono text-[var(--color-muted)] shrink-0">
                    {new Date(act.timestamp).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* MODAL: CREATE / EDIT JUNIOR DOCTOR (Senior Only) */}
      {showJuniorModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="junior-modal-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="card-olmera w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-5 my-8">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 id="junior-modal-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                {editingJuniorId ? 'Edit Junior Doctor Profile' : 'Register Junior Doctor'}
              </h3>
              <button
                type="button"
                onClick={() => setShowJuniorModal(false)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveJuniorDoctor} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="jr-name" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="jr-name"
                    type="text"
                    value={juniorForm.fullName}
                    onChange={(e) => setJuniorForm({ ...juniorForm, fullName: e.target.value })}
                    placeholder="Dr. Priya Nair"
                    className={inputClass}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-email" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Login Email
                  </label>
                  <input
                    id="jr-email"
                    type="email"
                    disabled={!!editingJuniorId}
                    value={juniorForm.email}
                    onChange={(e) => setJuniorForm({ ...juniorForm, email: e.target.value })}
                    placeholder="priya.nair@olmera.health"
                    className={`${inputClass} disabled:opacity-60`}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-code" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Access Code
                  </label>
                  <input
                    id="jr-code"
                    type="text"
                    value={juniorForm.accessCode}
                    onChange={(e) => setJuniorForm({ ...juniorForm, accessCode: e.target.value })}
                    placeholder="Minimum 6 characters"
                    className={`${inputClass} font-mono`}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-license" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Registration ID
                  </label>
                  <input
                    id="jr-license"
                    type="text"
                    value={juniorForm.licenseNumber}
                    onChange={(e) => setJuniorForm({ ...juniorForm, licenseNumber: e.target.value })}
                    className={`${inputClass} font-mono`}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-qual" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Qualification
                  </label>
                  <input
                    id="jr-qual"
                    type="text"
                    value={juniorForm.qualification}
                    onChange={(e) => setJuniorForm({ ...juniorForm, qualification: e.target.value })}
                    className={inputClass}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-spec" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Specialization
                  </label>
                  <input
                    id="jr-spec"
                    type="text"
                    value={juniorForm.specialization}
                    onChange={(e) => setJuniorForm({ ...juniorForm, specialization: e.target.value })}
                    className={inputClass}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="jr-exp" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Experience (Years)
                  </label>
                  <input
                    id="jr-exp"
                    type="number"
                    min={0}
                    max={40}
                    value={juniorForm.experienceYears}
                    onChange={(e) => setJuniorForm({ ...juniorForm, experienceYears: Number(e.target.value) })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="jr-phone" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Contact Phone
                  </label>
                  <input
                    id="jr-phone"
                    type="text"
                    value={juniorForm.phone}
                    onChange={(e) => setJuniorForm({ ...juniorForm, phone: e.target.value })}
                    placeholder="+91 98480 00000"
                    className={inputClass}
                  />
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] text-xs text-[var(--color-primary)] font-medium">
                Mapped automatically under supervising consultant <strong>{activeDoctor.fullName}</strong>.
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowJuniorModal(false)} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">
                  Cancel
                </button>
                <button type="submit" className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px]">
                  {editingJuniorId ? 'Save Changes' : 'Register Junior Doctor'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: JUNIOR SUBMIT CLINICAL RECOMMENDATION */}
      {showSubmitModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="submit-modal-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="card-olmera w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-5 my-8">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div>
                <h3 id="submit-modal-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                  Submit Clinical Recommendation
                </h3>
                <p className="text-xs text-[var(--color-muted)]">
                  Sent to {activeDoctor.assignedSeniorDoctorName || 'your Senior Consultant'} for approval
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSubmitModal(false)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitRecommendation} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="sub-type" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Submission Type
                  </label>
                  <select
                    id="sub-type"
                    value={submissionForm.submissionType}
                    onChange={(e) => setSubmissionForm({ ...submissionForm, submissionType: e.target.value as SubmissionType })}
                    className={inputClass}
                  >
                    <option value="prescription">Prescription</option>
                    <option value="treatment_recommendation">Treatment Recommendation</option>
                    <option value="diagnosis">Provisional Diagnosis</option>
                    <option value="medical_note">Medical Note</option>
                    <option value="follow_up">Follow-up Plan</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sub-patient" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                    Patient Name
                  </label>
                  <input
                    id="sub-patient"
                    type="text"
                    value={submissionForm.patientName}
                    onChange={(e) => setSubmissionForm({ ...submissionForm, patientName: e.target.value })}
                    className={inputClass}
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="sub-title" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Clinical Title
                </label>
                <input
                  id="sub-title"
                  type="text"
                  value={submissionForm.title}
                  onChange={(e) => setSubmissionForm({ ...submissionForm, title: e.target.value })}
                  placeholder="e.g. Antihypertensive Dose Adjustment"
                  className={inputClass}
                  required
                />
              </div>

              {submissionForm.submissionType === 'prescription' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)]">
                  <input
                    type="text"
                    aria-label="Medicine Name"
                    placeholder="Medicine (e.g. Telmisartan)"
                    value={submissionForm.medName}
                    onChange={(e) => setSubmissionForm({ ...submissionForm, medName: e.target.value })}
                    className={inputClass}
                  />
                  <input
                    type="text"
                    aria-label="Dosage"
                    placeholder="Dosage (e.g. 40 mg)"
                    value={submissionForm.medDosage}
                    onChange={(e) => setSubmissionForm({ ...submissionForm, medDosage: e.target.value })}
                    className={inputClass}
                  />
                </div>
              )}

              <div>
                <label htmlFor="sub-details" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Observations &amp; Recommendation
                </label>
                <textarea
                  id="sub-details"
                  rows={4}
                  value={submissionForm.clinicalDetails}
                  onChange={(e) => setSubmissionForm({ ...submissionForm, clinicalDetails: e.target.value })}
                  placeholder="Enter clinical rationale, vitals context, and recommended treatment plan..."
                  className={`${inputClass} resize-none`}
                  required
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowSubmitModal(false)} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">
                  Cancel
                </button>
                <button type="submit" className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px]">
                  Submit to Senior Doctor
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: SENIOR DOCTOR REVIEW DECISION */}
      {reviewingSubmission && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-modal-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
        >
          <div className="card-olmera w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <div>
                <h3 id="review-modal-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                  Clinical Review Decision
                </h3>
                <p className="text-xs text-[var(--color-muted)]">
                  By {reviewingSubmission.juniorDoctorName} · Patient: {reviewingSubmission.patientName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewingSubmission(null)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] text-xs space-y-2">
              <p className="font-semibold text-[var(--color-ink)]">{reviewingSubmission.title}</p>
              <p className="text-[var(--color-muted)] leading-relaxed">{reviewingSubmission.clinicalDetails}</p>
            </div>

            <div className="space-y-1.5 text-xs">
              <label htmlFor="review-notes" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block">
                Review Notes (Required for Reject / Request Edit)
              </label>
              <textarea
                id="review-notes"
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Enter approval notes, rejection reason, or requested edits..."
                className={`${inputClass} resize-none`}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => handleSeniorDecision('approved')}
                className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <CheckCircle2 size={14} /> Approve
              </button>
              <button
                type="button"
                onClick={() => handleSeniorDecision('modification_requested')}
                className="py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <RefreshCw size={14} /> Request Edit
              </button>
              <button
                type="button"
                onClick={() => handleSeniorDecision('rejected')}
                className="py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <XCircle size={14} /> Reject
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: JUNIOR DOCTOR REVISE & RESUBMIT */}
      {resubmittingItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="resubmit-modal-title"
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
        >
          <div className="card-olmera w-full max-w-lg p-6 sm:p-8 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 id="resubmit-modal-title" className="text-lg font-display font-semibold text-[var(--color-ink)]">
                Revise &amp; Resubmit
              </h3>
              <button
                type="button"
                onClick={() => setResubmittingItem(null)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] rounded-xl inline-flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {resubmittingItem.seniorReviewNotes && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300/70 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
                <strong>Senior Feedback:</strong> {resubmittingItem.seniorReviewNotes}
              </div>
            )}

            <form onSubmit={handleResubmitModified} className="space-y-3.5 text-xs">
              <div>
                <label htmlFor="resub-title" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Title
                </label>
                <input
                  id="resub-title"
                  type="text"
                  value={resubmitForm.title}
                  onChange={(e) => setResubmitForm({ ...resubmitForm, title: e.target.value })}
                  className={inputClass}
                  required
                />
              </div>
              <div>
                <label htmlFor="resub-details" className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                  Revised Clinical Details
                </label>
                <textarea
                  id="resub-details"
                  rows={4}
                  value={resubmitForm.clinicalDetails}
                  onChange={(e) => setResubmitForm({ ...resubmitForm, clinicalDetails: e.target.value })}
                  className={`${inputClass} resize-none`}
                  required
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setResubmittingItem(null)} className="btn-outline flex-1 py-2.5 rounded-xl min-h-[44px]">
                  Cancel
                </button>
                <button type="submit" className="btn-primary flex-1 py-2.5 font-semibold min-h-[44px]">
                  Resubmit for Approval
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <DoctorPhoneVerificationModal
        isOpen={showPhoneChangeModal}
        isReverification={phoneVerifiedState.verified}
        existingMaskedPhone={phoneVerifiedState.maskedPhone}
        mandatory={false}
        onVerified={(masked) => {
          setPhoneVerifiedState({ verified: true, maskedPhone: masked });
          setShowPhoneChangeModal(false);
          setFeedbackBanner({
            type: 'success',
            text: `Clinical calling number updated and verified (${masked}).`,
          });
        }}
        onClose={() => setShowPhoneChangeModal(false)}
      />
    </div>
  );
}
