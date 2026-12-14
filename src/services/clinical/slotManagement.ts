/**
 * Olmera Healthcare - Consultation Slot Management Engine
 *
 * Supports:
 * - Dynamic slot durations (10, 15, 20, 30, or any custom duration 5..120 min)
 * - Dual slot types (In-person vs Tele-consultation with independent schedules)
 * - Multiple non-contiguous availability windows per day (e.g., 10:00-11:00 & 11:30-13:00)
 * - Multi-location scheduling per window (different hospitals for different time ranges)
 * - Overlap validation & booked-appointment collision filtering
 */

export type ConsultationSlotType = 'In-person' | 'Tele-consultation';

export interface DoctorSlotWindow {
  id: string;
  slotType: ConsultationSlotType;
  startTime: string; // "HH:MM" 24-hour
  endTime: string;   // "HH:MM" 24-hour
  durationMinutes: number;
  locationId?: string;
  locationName: string;
  days?: string[]; // Optional day names, e.g. ['Monday', 'Wednesday']
}

export interface BookableSlot {
  time: string;       // "HH:MM:00"
  endTime: string;    // "HH:MM"
  durationMinutes: number;
  slotType: ConsultationSlotType;
  locationName: string;
  locationId?: string;
  label: string;
}

export interface BookedAppointmentSlot {
  appointment_time: string; // "HH:MM" or "HH:MM:SS"
  duration_minutes?: number;
  status?: string;
}

export interface DoctorScheduleConfig {
  available_days?: string[];
  available_hours_start?: string;
  available_hours_end?: string;
  slot_duration_minutes?: number;
  hospital_id?: string;
  hospital_name?: string;
  slot_windows?: DoctorSlotWindow[];
}

export const DEFAULT_HOSPITAL_LOCATIONS = [
  'Olmera Center for Health',
  'Olmera Institute of Medical Sciences',
  'Olmera Care Hospital',
  'Olmera Specialty Institute',
];

export function parseTimeToMinutes(hhmm: string): number {
  const parts = String(hhmm || '').trim().split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1] || 0);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return NaN;
  }
  return h * 60 + m;
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function validateSlotWindows(windows: DoctorSlotWindow[]): { valid: boolean; error?: string } {
  if (!Array.isArray(windows) || windows.length === 0) {
    return { valid: false, error: 'Add at least one availability window.' };
  }

  const parsedRanges: Array<{
    start: number;
    end: number;
    days: string[];
    slotType: ConsultationSlotType;
  }> = [];

  for (const w of windows) {
    const start = parseTimeToMinutes(w.startTime);
    const end = parseTimeToMinutes(w.endTime);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      return { valid: false, error: 'Every availability window must have valid start and end times.' };
    }
    if (start >= end) {
      return { valid: false, error: `Window ${w.startTime}–${w.endTime}: end time must be after start time.` };
    }
    const dur = Number(w.durationMinutes);
    if (!Number.isFinite(dur) || dur < 5 || dur > 120) {
      return { valid: false, error: 'Slot duration must be between 5 and 120 minutes.' };
    }
    if (end - start < dur) {
      return { valid: false, error: `Window ${w.startTime}–${w.endTime} is shorter than its ${dur}-minute slot duration.` };
    }
    if (w.slotType === 'In-person' && !String(w.locationName || '').trim()) {
      return { valid: false, error: `In-person window ${w.startTime}–${w.endTime} requires a hospital location.` };
    }

    const days = w.days && w.days.length > 0 ? w.days : ['*'];
    for (const prev of parsedRanges) {
      const daysOverlap =
        days.includes('*') ||
        prev.days.includes('*') ||
        days.some(d => prev.days.includes(d));
      if (daysOverlap && start < prev.end && end > prev.start) {
        return {
          valid: false,
          error: `Overlapping windows detected (${w.startTime}–${w.endTime} conflicts with ${formatMinutesToHHMM(prev.start)}–${formatMinutesToHHMM(prev.end)}).`,
        };
      }
    }

    parsedRanges.push({ start, end, days, slotType: w.slotType });
  }

  return { valid: true };
}

export function getDoctorLocationsForType(
  doctor: DoctorScheduleConfig,
  slotType: ConsultationSlotType
): string[] {
  const windows = (doctor.slot_windows || []).filter(w => w.slotType === slotType);
  if (windows.length === 0) {
    return slotType === 'Tele-consultation'
      ? ['Tele-consultation (Remote PSTN / Video)']
      : [doctor.hospital_name || 'Olmera Regional Care Hospital'];
  }
  const unique = new Set<string>();
  for (const w of windows) {
    if (w.locationName?.trim()) unique.add(w.locationName.trim());
  }
  return Array.from(unique);
}

export function formatLocalDateISO(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isSlotInPast(
  selectedDate: string,
  timeHHMM: string,
  now: Date = new Date(),
  leadTimeMinutes = 0
): boolean {
  const cleanDate = String(selectedDate || '').trim();
  if (!cleanDate) return true;
  const todayISO = formatLocalDateISO(now);
  if (cleanDate < todayISO) return true;
  if (cleanDate > todayISO) return false;
  const slotMin = parseTimeToMinutes(timeHHMM);
  if (Number.isNaN(slotMin)) return true;
  const minAllowed = now.getHours() * 60 + now.getMinutes() + Math.max(0, leadTimeMinutes);
  return slotMin < minAllowed;
}

export function generateBookableSlotsForDate(params: {
  doctor: DoctorScheduleConfig;
  appointmentType: ConsultationSlotType;
  dayName?: string;
  selectedDate?: string;
  now?: Date;
  leadTimeMinutes?: number;
  selectedLocation?: string;
  bookedAppointments?: BookedAppointmentSlot[];
}): BookableSlot[] {
  const {
    doctor,
    appointmentType,
    dayName,
    selectedDate,
    now = new Date(),
    leadTimeMinutes = 60,
    selectedLocation,
    bookedAppointments = [],
  } = params;

  if (
    dayName &&
    Array.isArray(doctor.available_days) &&
    doctor.available_days.length > 0 &&
    !doctor.available_days.some(d => String(d).toLowerCase() === dayName.toLowerCase())
  ) {
    return [];
  }

  let minStartMinutesForDate = -1;
  if (selectedDate) {
    const todayISO = formatLocalDateISO(now);
    if (selectedDate < todayISO) {
      return [];
    }
    if (selectedDate === todayISO) {
      minStartMinutesForDate = now.getHours() * 60 + now.getMinutes() + Math.max(0, leadTimeMinutes);
    }
  }

  const activeBookings = bookedAppointments
    .filter(b => {
      const st = String(b.status || '').toLowerCase();
      return st !== 'cancelled' && st !== 'rejected';
    })
    .map(b => {
      const start = parseTimeToMinutes(b.appointment_time);
      const dur = Number(b.duration_minutes || doctor.slot_duration_minutes || 20);
      return { start, end: start + dur };
    })
    .filter(b => !Number.isNaN(b.start));

  let windows: DoctorSlotWindow[] = Array.isArray(doctor.slot_windows)
    ? doctor.slot_windows.filter(w => {
        if (w.slotType !== appointmentType) return false;
        if (dayName && w.days && w.days.length > 0 && !w.days.includes(dayName)) {
          return false;
        }
        if (
          selectedLocation &&
          selectedLocation !== 'All' &&
          w.locationName !== selectedLocation
        ) {
          return false;
        }
        return true;
      })
    : [];

  // Fallback to legacy single contiguous window if doctor has no custom slot_windows configured
  if ((!doctor.slot_windows || doctor.slot_windows.length === 0) && doctor.available_hours_start && doctor.available_hours_end) {
    windows = [
      {
        id: 'legacy-default',
        slotType: appointmentType,
        startTime: doctor.available_hours_start.slice(0, 5),
        endTime: doctor.available_hours_end.slice(0, 5),
        durationMinutes: Number(doctor.slot_duration_minutes || 20),
        locationName:
          appointmentType === 'Tele-consultation'
            ? 'Tele-consultation (Remote PSTN / Video)'
            : doctor.hospital_name || 'Olmera Regional Care Hospital',
      },
    ];
  }

  const slots: BookableSlot[] = [];
  const seenStartTimes = new Set<number>();

  const sortedWindows = [...windows].sort(
    (a, b) => parseTimeToMinutes(a.startTime) - parseTimeToMinutes(b.startTime)
  );

  for (const w of sortedWindows) {
    const startMin = parseTimeToMinutes(w.startTime);
    const endMin = parseTimeToMinutes(w.endTime);
    const dur = Math.max(5, Number(w.durationMinutes || 20));
    if (Number.isNaN(startMin) || Number.isNaN(endMin) || startMin >= endMin) continue;

    for (let cursor = startMin; cursor + dur <= endMin; cursor += dur) {
      if (minStartMinutesForDate >= 0 && cursor < minStartMinutesForDate) continue;
      if (seenStartTimes.has(cursor)) continue;
      const slotEnd = cursor + dur;

      // Skip if overlapping any existing non-cancelled booking
      const conflicts = activeBookings.some(b => cursor < b.end && slotEnd > b.start);
      if (conflicts) continue;

      seenStartTimes.add(cursor);
      const startStr = formatMinutesToHHMM(cursor);
      const endStr = formatMinutesToHHMM(slotEnd);
      slots.push({
        time: `${startStr}:00`,
        endTime: endStr,
        durationMinutes: dur,
        slotType: w.slotType,
        locationName: w.locationName,
        locationId: w.locationId,
        label: `${startStr} – ${endStr} (${dur} min) • ${w.locationName}`,
      });
    }
  }

  return slots;
}
