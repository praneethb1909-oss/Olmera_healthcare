import { useState, useEffect, useCallback } from 'react';
import { db } from '../lib/firebase';
import { doc, getDoc, onSnapshot, collection, addDoc, query, where, getDocs } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { Calendar, Clock, ArrowLeft, CheckCircle, User, Video, Users, MapPin, Navigation, Plus, Trash2 } from 'lucide-react';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { IndianPhoneInput } from './common/IndianPhoneInput';
import {
  familyService,
  FamilyMember,
  DuplicateFamilyMemberError,
  persistFamilyMemberToFirestore,
  deleteFamilyMemberFromFirestore,
  familyMemberDisplayLabel,
  familyMemberRemovalMessage,
} from '../services/clinical/familyService';
import { locationService } from '../services/location/locationService';
import { facilitiesService } from '../services/location/facilitiesService';
import {
  BookableSlot,
  BookedAppointmentSlot,
  DoctorSlotWindow,
  generateBookableSlotsForDate,
  getDoctorLocationsForType,
} from '../services/clinical/slotManagement';

interface Doctor {
  id: string;
  name: string;
  specialization: string | null;
  hospital_id?: string;
  hospital_name?: string;
  available_days: string[];
  available_hours_start: string;
  available_hours_end: string;
  slot_duration_minutes?: number;
  slot_windows?: DoctorSlotWindow[];
  fee?: number;
}

interface BookingFormProps {
  doctorId: string;
  onBack: () => void;
  onSuccess: (bookingInfo?: { appointmentType: 'In-person' | 'Tele-consultation'; fee?: number }) => void;
}

export function BookingForm({ doctorId, onBack, onSuccess }: BookingFormProps) {
  const { user } = useAuth();
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [appointmentDate, setAppointmentDate] = useState('');
  const [appointmentTime, setAppointmentTime] = useState('');
  const [appointmentType, setAppointmentType] = useState<'In-person' | 'Tele-consultation'>('In-person');
  const [isEmergency, setIsEmergency] = useState(false);
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [bookedSlots, setBookedSlots] = useState<BookedAppointmentSlot[]>([]);
  const [selectedLocation, setSelectedLocation] = useState<string>('All');
  const [dayFullyBooked, setDayFullyBooked] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  // Family Member proxy booking
  const [bookingFor, setBookingFor] = useState<'self' | 'family'>('self');
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [selectedFamilyMemberId, setSelectedFamilyMemberId] = useState<string>('');
  const [showAddFamilyForm, setShowAddFamilyForm] = useState(false);
  const [newFamName, setNewFamName] = useState('');
  const [newFamRelationship, setNewFamRelationship] = useState('Parent');
  const [newFamAge, setNewFamAge] = useState('');
  const [newFamGender, setNewFamGender] = useState<'Male' | 'Female' | 'Other'>('Female');
  const [newFamPhone, setNewFamPhone] = useState('');
  const [newFamError, setNewFamError] = useState('');
  const [savingFamily, setSavingFamily] = useState(false);

  const handleAddFamilyMember = async () => {
    setNewFamError('');
    const trimmedName = newFamName.trim();
    const parsedAge = Number(newFamAge);
    if (trimmedName.length < 2) {
      setNewFamError('Enter the family member’s full name (at least 2 characters).');
      return;
    }
    if (!Number.isFinite(parsedAge) || parsedAge < 0 || parsedAge > 120) {
      setNewFamError('Enter a valid age between 0 and 120.');
      return;
    }
    const trimmedPhone = newFamPhone.trim();
    if (trimmedPhone && !/^[+\d\s\-()]{7,18}$/.test(trimmedPhone)) {
      setNewFamError('Enter a valid contact phone number.');
      return;
    }

    const effectiveUserId = user?.uid || localStorage.getItem('olmera_demo_uid') || 'demo-patient-uid';
    setSavingFamily(true);
    try {
      const created = familyService.addFamilyMember(effectiveUserId, {
        fullName: trimmedName,
        relationship: newFamRelationship,
        age: parsedAge,
        gender: newFamGender,
        bloodGroup: 'Unknown',
        knownAllergies: [],
        chronicConditions: [],
        ...(trimmedPhone ? { emergencyContactPhone: trimmedPhone } : {}),
      });

      if (user?.uid) {
        try {
          await persistFamilyMemberToFirestore(user.uid, created);
        } catch (syncErr) {
          // Local familyService store remains authoritative when the cloud sync
          // is unavailable (offline / rules). The record is still persisted locally.
          console.warn('[BookingForm] Family member cloud sync deferred:', syncErr);
        }
      }

      const updatedList = familyService.getFamilyMembers(effectiveUserId);
      setFamilyMembers(updatedList);
      setSelectedFamilyMemberId(created.id);
      setNewFamName('');
      setNewFamAge('');
      setNewFamPhone('');
      setShowAddFamilyForm(false);
    } catch (err: any) {
      if (err instanceof DuplicateFamilyMemberError || err?.code === 'FAMILY_MEMBER_DUPLICATE') {
        setNewFamError(err.message);
      } else {
        setNewFamError(err?.message || 'Unable to save family member. Please try again.');
      }
    } finally {
      setSavingFamily(false);
    }
  };

  const handleRemoveFamilyMember = async (memberId?: string) => {
    const effectiveUserId = user?.uid || localStorage.getItem('olmera_demo_uid') || 'demo-patient-uid';
    const id = memberId ?? selectedFamilyMemberId;
    const member = familyMembers.find(m => m.id === id);
    if (!member) {
      if (familyMembers.length === 0) {
        setNewFamError('There are no family members to remove.');
      }
      return;
    }

    setNewFamError('');
    const confirmed = window.confirm(
      `Remove ${familyMemberDisplayLabel(member)} from your family members?`
    );
    if (!confirmed) return;

    const removed = familyService.removeFamilyMember(member.id, effectiveUserId);
    if (!removed) {
      setNewFamError('Unable to remove the selected family member. Please try again.');
      return;
    }

    if (user?.uid) {
      try {
        await deleteFamilyMemberFromFirestore(user.uid, member);
      } catch (syncErr) {
        console.warn('[BookingForm] Family member cloud delete deferred:', syncErr);
      }
    }

    const updatedList = familyService.getFamilyMembers(effectiveUserId);
    setFamilyMembers(updatedList);
    setSelectedFamilyMemberId(updatedList.length > 0 ? updatedList[0].id : '');
    setShowAddFamilyForm(updatedList.length === 0);

    // Corresponding alert identifying exactly which option was removed.
    window.alert(familyMemberRemovalMessage(member));
  };

  useEffect(() => {
    if (user) {
      const list = familyService.getFamilyMembers(user.uid);
      setFamilyMembers(list);
      if (list.length > 0) {
        setSelectedFamilyMemberId(list[0].id);
      }
    }
  }, [user]);

  const loadDoctor = useCallback(async () => {
    try {
      const docRef = doc(db, 'doctors', doctorId);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        setDoctor({ id: docSnap.id, ...docSnap.data() } as Doctor);
      }
    } catch (error) {
      console.error('Error loading doctor:', error);
    }
  }, [doctorId]);

  useEffect(() => {
    if (!doctorId) return;
    loadDoctor();
    const unsub = onSnapshot(
      doc(db, 'doctors', doctorId),
      snap => {
        if (snap.exists()) {
          setDoctor({ id: snap.id, ...snap.data() } as Doctor);
        }
      },
      err => {
        console.warn('[BookingForm] Doctor schedule listener warning:', err);
      }
    );
    return unsub;
  }, [doctorId, loadDoctor]);

  const loadBookedSlots = useCallback(async () => {
    try {
      const q = query(
        collection(db, 'appointments'),
        where('doctor_id', '==', doctorId),
        where('appointment_date', '==', appointmentDate)
      );
      const querySnapshot = await getDocs(q);
      const validDocs = querySnapshot.docs
        .filter(d => d.data().status !== 'cancelled');
      const booked: BookedAppointmentSlot[] = validDocs.map(d => ({
        appointment_time: d.data().appointment_time,
        duration_minutes: d.data().duration_minutes,
        status: d.data().status,
      }));
      setBookedSlots(booked);
      // Daily capacity rule
      const MAX_APPTS_PER_DAY = 20;
      setDayFullyBooked(validDocs.length >= MAX_APPTS_PER_DAY);
    } catch (error) {
      console.error('Error loading booked slots:', error);
    }
  }, [appointmentDate, doctorId]);

  useEffect(() => {
    if (appointmentDate && doctorId) {
      loadBookedSlots();
    }
  }, [appointmentDate, doctorId, loadBookedSlots]);

  

  const availableLocations = doctor
    ? getDoctorLocationsForType(doctor, appointmentType)
    : [];

  const getBookableSlots = (): BookableSlot[] => {
    if (!doctor || !appointmentDate || dayFullyBooked) return [];
    const dayName = new Date(appointmentDate + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' });
    return generateBookableSlotsForDate({
      doctor,
      appointmentType,
      dayName,
      selectedLocation: appointmentType === 'In-person' ? selectedLocation : undefined,
      bookedAppointments: bookedSlots,
    });
  };

  const bookableSlots = getBookableSlots();
  const selectedSlotObj = bookableSlots.find(s => s.time === appointmentTime) || null;

  const isDateAvailable = (date: string) => {
    if (!doctor) return false;
    const dayName = new Date(date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' });
    // Default to Mon-Sat if not provided
    const defaultDays = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const allowedDays = (doctor.available_days && doctor.available_days.length > 0) ? doctor.available_days : defaultDays;
    if (isEmergency) {
      // Allow Sunday for emergencies
      return allowedDays.includes(dayName) || dayName === 'Sunday';
    }
    return allowedDays.includes(dayName);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      // For development purposes, if skip login is enabled, we allow a mock user ID
      const effectiveUserId = user?.uid || 'dev-user-id';
      
      if (!isDateAvailable(appointmentDate)) {
        throw new Error('Doctor is not available on this day');
      }

      // Final check for slot availability
      const checkQuery = query(
        collection(db, 'appointments'),
        where('doctor_id', '==', doctorId),
        where('appointment_date', '==', appointmentDate),
        where('appointment_time', '==', appointmentTime)
      );
      const checkSnapshot = await getDocs(checkQuery);
      const isActuallyBooked = checkSnapshot.docs.some(doc => doc.data().status !== 'cancelled');
      
      if (isActuallyBooked) {
        throw new Error('This time slot has just been booked. Please choose another one.');
      }

      const selectedMember = bookingFor === 'family' 
        ? familyMembers.find(m => m.id === selectedFamilyMemberId)
        : null;

      await addDoc(collection(db, 'appointments'), {
        patient_id: effectiveUserId,
        doctor_id: doctorId,
        doctor_name: doctor?.name || null,
        hospital_id: doctor?.hospital_id || null,
        location_name: selectedSlotObj?.locationName || doctor?.hospital_name || 'Olmera Regional Care Hospital',
        appointment_date: appointmentDate,
        appointment_time: appointmentTime,
        duration_minutes: selectedSlotObj?.durationMinutes || doctor?.slot_duration_minutes || 20,
        type: isEmergency ? 'emergency' : appointmentType,
        requires_online_payment: appointmentType === 'Tele-consultation',
        notes: notes || null,
        status: 'pending',
        booking_for: bookingFor,
        family_member_id: selectedMember?.id || null,
        family_member_name: selectedMember?.fullName || null,
        family_member_relationship: selectedMember?.relationship || null,
        created_at: new Date().toISOString()
      });

      try {
        sessionStorage.setItem('olmera_pending_booking_type', appointmentType);
      } catch {
        // Ignore storage errors in restricted environments
      }

      setSuccess(true);
      setTimeout(() => {
        onSuccess({ appointmentType, fee: doctor?.fee || 1200 });
      }, 2000);
    } catch (err: any) {
      setError(err.message || 'Failed to book appointment');
    } finally {
      setLoading(false);
    }
  };

  if (!doctor) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Loading Specialist Profile & Schedule..." 
        subtitle="Verifying physician consultation slots and hospital ward availability"
        className="my-12 min-h-[300px]"
      />
    );
  }

  if (success) {
    return (
      <div className="card p-12 text-center max-w-lg mx-auto animate-fadeIn">
        <div className="w-20 h-20 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-6 shadow-lg shadow-emerald-100">
          <CheckCircle size={40} />
        </div>
        <h2 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">Booking Confirmed!</h2>
        <p className="text-slate-500 dark:text-slate-300 mb-8">Your appointment request has been sent to Dr. {doctor?.name}. You'll receive a notification once it's confirmed.</p>
        <div className="animate-pulse flex items-center justify-center gap-2 text-blue-600 font-bold">
          <div className="w-2 h-2 bg-blue-600 rounded-full"></div>
          Redirecting to Dashboard...
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto animate-fadeIn">
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-slate-500 hover:text-blue-600 mb-8 font-medium transition-colors group"
      >
        <ArrowLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
        Back to Specialist
      </button>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Doctor Summary */}
        <div className="lg:col-span-1">
          <div className="card p-6 sticky top-24">
            <div className="flex flex-col items-center text-center">
              <div className="w-24 h-24 bg-blue-50 dark:bg-blue-950/50 rounded-3xl flex items-center justify-center text-blue-600 dark:text-blue-300 mb-4 shadow-sm">
                <User size={48} />
              </div>
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">{doctor?.name}</h3>
              <p className="text-blue-600 dark:text-blue-400 font-bold text-sm uppercase tracking-wider mb-6">{doctor?.specialization}</p>
              
              <div className="w-full space-y-4 pt-6 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-500 dark:text-slate-300">Consultation</span>
                  <span className="font-extrabold text-slate-900 dark:text-white">
                    ₹{(doctor?.fee ?? 1200).toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-500 dark:text-slate-300">Duration</span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    {selectedSlotObj?.durationMinutes || doctor?.slot_duration_minutes || 20} Mins
                  </span>
                </div>
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-left">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Facility / Channel</span>
                  <p className="text-xs font-semibold text-slate-800 dark:text-white flex items-center gap-1">
                    <MapPin size={12} className="text-emerald-600 shrink-0" />
                    <span>{selectedSlotObj?.locationName || doctor?.hospital_name || 'Olmera Regional Care Hospital'}</span>
                  </p>
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1 font-medium">
                    <Navigation size={10} />
                    <span>GPS Navigation & Geofence Check-In Active</span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Booking Form */}
        <div className="lg:col-span-2">
          <div className="card p-8">
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-6 flex items-center gap-2">
              <Calendar size={24} className="text-blue-600 dark:text-blue-400" />
              Book Consultation
            </h2>

            <form onSubmit={handleSubmit} className="space-y-8">
              {/* Patient / Family Member Selector */}
              <div className="space-y-2 p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-800">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Users size={14} className="text-blue-600" />
                  Who is this consultation for?
                </label>
                <div className="flex flex-wrap gap-4 text-slate-800 dark:text-slate-100">
                  <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="radio"
                      name="bookingFor"
                      value="self"
                      checked={bookingFor === 'self'}
                      onChange={() => setBookingFor('self')}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span>For Myself</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="radio"
                      name="bookingFor"
                      value="family"
                      checked={bookingFor === 'family'}
                      onChange={() => setBookingFor('family')}
                      className="text-blue-600 focus:ring-blue-500"
                    />
                    <span>For a Family Member / Dependent</span>
                  </label>
                </div>

                {bookingFor === 'family' && (
                  <div className="pt-2 space-y-3 animate-fadeIn">
                    {familyMembers.length > 0 ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">Select Family Member</label>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              disabled={!selectedFamilyMemberId}
                              onClick={() => handleRemoveFamilyMember()}
                              className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1 disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
                            >
                              <Trash2 size={13} /> Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowAddFamilyForm(prev => !prev)}
                              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
                            >
                              <Plus size={13} /> {showAddFamilyForm ? 'Cancel' : 'Add Family Member'}
                            </button>
                          </div>
                        </div>
                        <select
                          value={selectedFamilyMemberId}
                          onChange={(e) => setSelectedFamilyMemberId(e.target.value)}
                          className="w-full px-3 py-2 bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold"
                        >
                          {familyMembers.map(m => (
                            <option key={m.id} value={m.id}>
                              {familyMemberDisplayLabel(m)}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <p className="text-xs text-amber-800 dark:text-amber-200">
                          No family members registered yet. Add a dependent profile below to book on their behalf.
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowAddFamilyForm(true)}
                          className="btn-primary px-3.5 py-2 text-xs font-semibold shrink-0 flex items-center justify-center gap-1.5"
                        >
                          <Plus size={14} /> Add Family Member
                        </button>
                      </div>
                    )}

                    {(showAddFamilyForm || familyMembers.length === 0) && (
                      <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-3">
                        <p className="text-xs font-bold text-slate-900 dark:text-white">New Family Member Profile</p>
                        {newFamError && (
                          <p className="text-xs text-red-600 dark:text-red-300 font-medium">{newFamError}</p>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Full Name *</label>
                            <input
                              type="text"
                              value={newFamName}
                              onChange={e => setNewFamName(e.target.value)}
                              placeholder="e.g. Lakshmi Rao"
                              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Relationship *</label>
                            <select
                              value={newFamRelationship}
                              onChange={e => setNewFamRelationship(e.target.value)}
                              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                            >
                              <option value="Parent">Parent</option>
                              <option value="Spouse">Spouse</option>
                              <option value="Child">Child</option>
                              <option value="Sibling">Sibling</option>
                              <option value="Grandparent">Grandparent</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Age (years) *</label>
                            <input
                              type="number"
                              min={0}
                              max={120}
                              value={newFamAge}
                              onChange={e => setNewFamAge(e.target.value)}
                              placeholder="e.g. 62"
                              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Gender</label>
                            <select
                              value={newFamGender}
                              onChange={e => setNewFamGender(e.target.value as 'Male' | 'Female' | 'Other')}
                              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                            >
                              <option value="Female">Female</option>
                              <option value="Male">Male</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Contact Phone (India +91, Optional)</label>
                            <IndianPhoneInput
                              value={newFamPhone}
                              onChange={val => setNewFamPhone(val)}
                              placeholder="98765 43210"
                              inputClassName="text-xs py-2"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={savingFamily}
                            onClick={handleAddFamilyMember}
                            className="btn-primary px-4 py-2 text-xs font-semibold"
                          >
                            {savingFamily ? 'Saving...' : 'Save Family Member'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Appointment Date</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <Calendar size={16} />
                    </div>
                    <input
                      type="date"
                      value={appointmentDate}
                      onChange={(e) => setAppointmentDate(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-900 dark:text-white rounded-xl focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm"
                      required
                      min={new Date().toISOString().split('T')[0]}
                    />
                  </div>
                  {appointmentDate && !isDateAvailable(appointmentDate) && (
                    <p className="text-xs text-red-500 font-bold mt-1">Specialist is not available on this day.</p>
                  )}
                  {appointmentDate && dayFullyBooked && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 font-bold mt-1">Fully booked for the selected day.</p>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Available Time</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <Clock size={16} />
                    </div>
                    <select
                      value={appointmentTime}
                      onChange={(e) => setAppointmentTime(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-900 dark:text-white rounded-xl focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm appearance-none disabled:opacity-60"
                      required
                      disabled={!appointmentDate || !isDateAvailable(appointmentDate) || dayFullyBooked}
                    >
                      <option value="">
                        {bookableSlots.length === 0 && appointmentDate
                          ? `No ${appointmentType} slots available`
                          : 'Select Time Slot'}
                      </option>
                      {bookableSlots.map((slot) => (
                        <option key={`${slot.time}-${slot.locationName}`} value={slot.time}>
                          {slot.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {selectedSlotObj && (
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium mt-1">
                      {selectedSlotObj.slotType} • {selectedSlotObj.durationMinutes} min • {selectedSlotObj.locationName}
                    </p>
                  )}
                </div>
              </div>

              {appointmentType === 'In-person' && availableLocations.length > 1 && (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    Hospital Location
                  </label>
                  <select
                    value={selectedLocation}
                    onChange={(e) => {
                      setSelectedLocation(e.target.value);
                      setAppointmentTime('');
                    }}
                    className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-900 dark:text-white rounded-xl text-sm"
                  >
                    <option value="All">All Practice Locations ({availableLocations.length})</option>
                    {availableLocations.map(loc => (
                      <option key={loc} value={loc}>{loc}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Consultation Type</label>
                <div className="grid grid-cols-2 gap-4">
                  <button
                    type="button"
                    onClick={() => {
                      setAppointmentType('In-person');
                      setAppointmentTime('');
                    }}
                    className={`flex items-center justify-center gap-3 p-4 rounded-xl border-2 transition-all ${
                      appointmentType === 'In-person'
                        ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-500 text-blue-800 dark:text-blue-200 shadow-sm'
                        : 'bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-200 dark:hover:border-slate-600'
                    }`}
                  >
                    <User size={20} />
                    <span className="font-bold">In-person</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAppointmentType('Tele-consultation');
                      setAppointmentTime('');
                    }}
                    className={`flex items-center justify-center gap-3 p-4 rounded-xl border-2 transition-all ${
                      appointmentType === 'Tele-consultation'
                        ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-500 text-blue-800 dark:text-blue-200 shadow-sm'
                        : 'bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-200 dark:hover:border-slate-600'
                    }`}
                  >
                    <Video size={20} />
                    <span className="font-bold">Tele-consultation</span>
                  </button>
                </div>
                {appointmentType === 'Tele-consultation' && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 p-3 rounded-xl border border-emerald-200 dark:border-emerald-800 font-medium">
                    Online prepayment is required for Tele-consultation bookings (Pay at Hospital is disabled). Once confirmed, you can place a number-masked voice call directly from your appointment.
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Emergency</label>
                <label className="flex items-center gap-2 text-sm font-bold text-amber-700 dark:text-amber-400">
                  <input type="checkbox" checked={isEmergency} onChange={(e) => setIsEmergency(e.target.checked)} />
                  Allow Sundays for emergency booking
                </label>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Reason for Visit (Optional)</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-900 dark:text-white dark:placeholder-slate-400 rounded-xl focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm min-h-[120px] resize-none"
                  placeholder="Tell us more about your symptoms..."
                ></textarea>
              </div>

              {error && (
                <div className="bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 p-4 rounded-xl text-sm font-bold border border-red-100 dark:border-red-800">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading || !appointmentDate || !appointmentTime || !isDateAvailable(appointmentDate) || dayFullyBooked}
                className="w-full btn-primary py-4 text-lg shadow-xl shadow-blue-100 flex items-center justify-center gap-2"
              >
                {loading ? (
                  <MedicareWaveLoader variant="button" text="Scheduling..." />
                ) : (
                  <>
                    <CheckCircle size={20} />
                    Confirm Appointment
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
