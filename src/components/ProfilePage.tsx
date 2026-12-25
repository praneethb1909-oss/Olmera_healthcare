import React, { useState, useEffect, useCallback } from 'react';
import { db } from '../lib/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { User, Mail, Phone, MapPin, Building2, Save, UserCircle, Edit3, Camera, AlertCircle, CheckCircle2, Trash2 } from 'lucide-react';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { ALLOWED_AVATAR_TYPES, uploadAndPersistAvatar, validateAvatarFile } from '../services/storage/avatarUpload';
import { PatientIdBadge } from './common/PatientIdBadge';
import { getOrAssignPersistentPatientId } from '../services/clinical/patientIdService';

export function ProfilePage() {
  const { user, role } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveStageText, setSaveStageText] = useState('Saving...');
  const [profileData, setProfileData] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState<string | null>(null);
  const [patientCode, setPatientCode] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [formData, setFormData] = useState({
    full_name: '',
    email: '',
    phone: '',
    address: '',
    specialization: '', // for doctors
  });

  const loadProfile = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    
    try {
      setLoading(true);
      if (role === 'admin') {
        const cachedAvatar = localStorage.getItem(`olmera_avatar_${user.uid}`);
        setProfileData({ full_name: user.email?.split('@')[0], email: user.email, photo_url: cachedAvatar || user.photoURL });
        setFormData(prev => ({ ...prev, full_name: user.email?.split('@')[0] || '', email: user.email || '' }));
        return;
      }

      const collectionName = role === 'doctor' ? 'doctors' : 'patients';
      const docRef = doc(db, collectionName, user.uid);
      const docSnap = await getDoc(docRef);

      const cachedAvatar = localStorage.getItem(`olmera_avatar_${user.uid}`);
      if (docSnap.exists()) {
        const data = docSnap.data();
        setProfileData({ ...data, photo_url: data.photo_url || cachedAvatar || user.photoURL });
        setFormData({
          full_name: data.full_name || data.name || '',
          email: data.email || user.email || '',
          phone: data.phone || '',
          address: data.address || '',
          specialization: data.specialization || '',
        });
        if (role !== 'doctor' && user.email) {
          if (data.patient_code) {
            setPatientCode(String(data.patient_code));
          } else {
            getOrAssignPersistentPatientId({
              uid: user.uid,
              email: user.email,
              fullName: data.full_name || data.name || user.displayName || user.email.split('@')[0],
            })
              .then((rec) => setPatientCode(rec.patientId))
              .catch(() => {});
          }
        }
      } else if (cachedAvatar) {
        setProfileData({ photo_url: cachedAvatar });
      }
    } catch (err) {
      console.error('Error loading profile:', err);
    } finally {
      setLoading(false);
    }
  }, [user, role]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);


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
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';

    // Strict guard: never stage or upload unless edit mode is active
    if (!isEditing) {
      setFeedback({ type: 'error', text: 'Click "Edit Profile" before changing your profile picture.' });
      return;
    }

    const validation = validateAvatarFile(file, {
      isEditing,
      userId: user?.uid,
    });
    if (!validation.valid) {
      setFeedback({ type: 'error', text: validation.error });
      return;
    }

    if (pendingAvatarPreview) {
      URL.revokeObjectURL(pendingAvatarPreview);
    }
    const previewUrl = URL.createObjectURL(file!);
    setPendingAvatarFile(file!);
    setPendingAvatarPreview(previewUrl);
    setFeedback({ type: 'info', text: 'Preview ready. Click "Save Changes" to upload and save your photo.' });
  };

  const handleCancelEdit = () => {
    clearPendingAvatar();
    setFeedback(null);
    setIsEditing(false);
    if (profileData) {
      setFormData({
        full_name: profileData.full_name || profileData.name || '',
        email: profileData.email || user?.email || '',
        phone: profileData.phone || '',
        address: profileData.address || '',
        specialization: profileData.specialization || '',
      });
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setFeedback({ type: 'error', text: 'You must be signed in to update your profile.' });
      return;
    }
    if (!isEditing) {
      setFeedback({ type: 'error', text: 'Activate Edit Profile before saving changes.' });
      return;
    }

    setSaving(true);
    setFeedback(null);
    setSaveStageText(pendingAvatarFile ? 'Uploading photo...' : 'Saving...');

    try {
      const collectionName = role === 'doctor' ? 'doctors' : 'patients';
      const updatePayload: Record<string, unknown> = {
        phone: formData.phone,
        address: formData.address,
        email: formData.email,
        specialization: formData.specialization,
        updated_at: new Date().toISOString(),
      };

      if (role === 'doctor') {
        updatePayload.name = formData.full_name;
      } else {
        updatePayload.full_name = formData.full_name;
      }

      const hadPendingAvatar = Boolean(pendingAvatarFile);
      let warning: string | undefined;
      if (pendingAvatarFile) {
        const res = await uploadAndPersistAvatar({
          file: pendingAvatarFile,
          userId: user.uid,
          collectionName,
          firestoreDocId: user.uid,
          isEditing,
          profileFields: updatePayload,
          onStageChange: setSaveStageText,
        });
        warning = res.warning;
        setProfileData((prev: any) => ({ ...(prev || {}), ...updatePayload, photo_url: res.photoUrl }));
      } else {
        await setDoc(doc(db, collectionName, user.uid), updatePayload, { merge: true });
      }

      clearPendingAvatar();
      setIsEditing(false);
      await loadProfile();
      setFeedback({
        type: 'success',
        text: warning
          ? `Profile saved. ${warning}`
          : hadPendingAvatar
          ? 'Profile and photo uploaded and saved successfully.'
          : 'Profile updated successfully.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update profile. Please try again.';
      console.error('Error updating profile:', err);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Loading Clinical Profile..." 
        subtitle="Retrieving verified identity, contact credentials, and health history"
        className="my-12 min-h-[320px]"
      />
    );
  }

  return (
    <div className="max-w-4xl mx-auto animate-fadeIn">
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`mb-5 px-4 py-3 rounded-2xl border text-xs sm:text-sm font-medium flex items-center gap-2.5 ${
            feedback.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200'
              : feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-[var(--color-primary-subtle)] border-[var(--color-line)] text-[var(--color-primary)]'
          }`}
        >
          {feedback.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
        <div className="flex items-center gap-6">
          <div className="relative group">
            <div className={`w-24 h-24 bg-[var(--color-primary-subtle)] rounded-[2rem] flex items-center justify-center text-[var(--color-primary)] overflow-hidden relative border-2 ${pendingAvatarPreview ? 'border-[var(--color-primary)]' : 'border-[var(--color-line)]'}`}>
              {saving && pendingAvatarFile ? (
                <div className="flex flex-col items-center justify-center p-2">
                  <MedicareWaveLoader variant="inline" text="" />
                </div>
              ) : (pendingAvatarPreview || profileData?.photo_url || user?.photoURL) ? (
                <img
                  src={pendingAvatarPreview || profileData?.photo_url || user?.photoURL}
                  alt={formData.full_name || 'Profile'}
                  className="w-full h-full object-cover rounded-[2rem]"
                />
              ) : (
                <UserCircle size={64} />
              )}
            </div>
            {isEditing && (
              <label
                className={`absolute bottom-0 right-0 p-2 bg-[var(--color-surface)] rounded-xl shadow-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] transition-all ${saving ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
                title="Choose profile picture (uploads when you click Save Changes)"
              >
                <Camera size={16} className="text-[var(--color-primary)]" />
                <input
                  type="file"
                  className="hidden"
                  accept={ALLOWED_AVATAR_TYPES.join(',')}
                  onChange={handlePhotoUpload}
                  disabled={!isEditing || saving}
                  aria-label="Choose profile picture"
                />
              </label>
            )}
          </div>
          <div>
            <h1 className="text-3xl font-display font-semibold text-[var(--color-ink)] mb-1 tracking-tight">{formData.full_name || 'My Profile'}</h1>
            <p className="text-[var(--color-muted)] font-semibold uppercase tracking-[0.2em] text-[10px] flex items-center gap-2">
              <span className="w-2 h-2 bg-emerald-500 rounded-full"></span>
              {role} Account
            </p>
            {role !== 'doctor' && patientCode && (
              <div className="mt-3">
                <PatientIdBadge patientId={patientCode} label="Patient ID" />
              </div>
            )}
            {isEditing && pendingAvatarFile && (
              <button
                type="button"
                disabled={saving}
                onClick={clearPendingAvatar}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline"
              >
                <Trash2 size={12} /> Discard selected photo
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => (isEditing ? handleCancelEdit() : setIsEditing(true))}
          className="btn-outline flex items-center gap-2 self-start md:self-center min-h-[44px]"
        >
          {isEditing ? 'Cancel Editing' : <><Edit3 size={18} /> Edit Profile</>}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="md:col-span-2 space-y-8">
          <div className="card p-8">
            <form onSubmit={handleUpdate} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Full Name</label>
                  <div className="relative">
                    <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="text"
                      value={formData.full_name}
                      onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Email Address</label>
                  <div className="relative">
                    <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Phone Number</label>
                  <div className="relative">
                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="text"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                      placeholder="+91 XXXX XXX XXX"
                    />
                  </div>
                </div>

                {role === 'doctor' && (
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Specialization</label>
                    <div className="relative">
                      <Building2 className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input
                        type="text"
                        value={formData.specialization}
                        onChange={(e) => setFormData({ ...formData, specialization: e.target.value })}
                        disabled={!isEditing}
                        className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Address</label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-4 text-slate-400" size={18} />
                  <textarea
                    value={formData.address}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    disabled={!isEditing}
                    rows={4}
                    className="input-field pl-12 pt-4 disabled:bg-slate-50 dark:disabled:bg-slate-800 resize-none"
                    placeholder="Street, City, PIN"
                  ></textarea>
                </div>
              </div>

              {isEditing && (
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full btn-primary py-4 flex items-center justify-center gap-2 min-h-[44px]"
                >
                  {saving ? (
                    <MedicareWaveLoader variant="button" text={saveStageText} />
                  ) : (
                    <><Save size={20} /> {pendingAvatarFile ? 'Save Changes & Upload Photo' : 'Save Changes'}</>
                  )}
                </button>
              )}
            </form>
          </div>
        </div>

        <div className="space-y-6">
          <div className="card p-6 bg-blue-600 text-white border-none shadow-xl shadow-blue-200 dark:shadow-none">
            <h3 className="font-bold text-xl mb-4">Account Security</h3>
            <p className="text-blue-100 text-sm mb-6 leading-relaxed">
              Maintain your account security by updating your password regularly.
            </p>
            <button className="w-full py-3 bg-white/10 hover:bg-white/20 rounded-xl font-bold transition-colors">
              Change Password
            </button>
          </div>

          <div className="card p-6">
            <h3 className="font-bold text-slate-800 dark:text-white mb-4">System Details</h3>
            <div className="space-y-4">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400 font-bold uppercase tracking-wider">User ID</span>
                <span className="font-mono text-slate-600 dark:text-slate-400">{user?.uid.slice(0, 8)}...</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400 font-bold uppercase tracking-wider">Joined On</span>
                <span className="text-slate-600 dark:text-slate-400">Mar 01, 2026</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400 font-bold uppercase tracking-wider">Last Login</span>
                <span className="text-slate-600 dark:text-slate-400">Just Now</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
