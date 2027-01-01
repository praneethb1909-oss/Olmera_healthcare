/**
 * Olmera Healthcare - Medication Intake Tracking, Time-Bound Windows, Dual Reminders & Rewards
 *
 * Single source of truth for:
 * 1. Doctor-approved prescription real-time publishing (Firestore + cross-tab/local sync bus)
 * 2. Configurable time-bound access windows for Morning, Afternoon, and Night doses
 * 3. Timestamped medication intake logs (taken or missed ONLY — partial intake removed)
 * 4. Points reward rules:
 *    - Full prescribed dosage taken within window: +1.0 point
 *    - Missed dosage: 0 points
 *    - Daily completion bonus (ALL scheduled doses taken): +2.0 bonus points
 * 5. Dual reminder evaluation (pre-dose upcoming alert + post-dose follow-up prompt)
 * 6. Day-wise points history breakdown
 */

import type { ParsedMedication } from '../ai/prescriptionParser';

export type IntakeStatus = 'taken' | 'missed';
export type DoseSlot = 'morning' | 'afternoon' | 'night';

export interface DoseTimeWindow {
  start: string; // HH:MM (24-hour)
  end: string;   // HH:MM (24-hour)
}

export type DoseTimeWindows = Record<DoseSlot, DoseTimeWindow>;

export interface DoseWindowEvaluation {
  open: boolean;
  slot: DoseSlot;
  start: string;
  end: string;
  label: string;
  statusMessage: string;
}

export interface MedicationIntakeLog {
  id: string;
  patientId: string;
  dateKey: string; // YYYY-MM-DD (local)
  medicationId: string;
  medicationName: string;
  prescribedDosage: string;
  slot: DoseSlot;
  status: IntakeStatus;
  pointsEarned: number;
  timestamp: string; // ISO
  notes?: string;
}

export interface MedicationReminder {
  id: string;
  type: 'pre_dose' | 'post_dose_followup';
  medicationId: string;
  medicationName: string;
  dosage: string;
  slot: DoseSlot;
  scheduledTime: string; // HH:MM
  minutesOffset: number; // positive = minutes until dose, negative = minutes since dose
  title: string;
  message: string;
}

export interface DailyPointsRecord {
  dateKey: string;
  totalScheduled: number;
  takenCount: number;
  missedCount: number;
  allTaken: boolean;
  basePoints: number;
  bonusPoints: number;
  totalPoints: number;
  entries: MedicationIntakeLog[];
}

export interface ApprovedPrescriptionRecord {
  id: string;
  patientId: string;
  doctorId: string;
  doctorName: string;
  approvedAt: string;
  approvedBy: string;
  medications: ParsedMedication[];
}

export const MEDICATION_SYNC_EVENT = 'olmera-medication-sync';
const LOGS_STORAGE_PREFIX = 'olmera_med_intake_logs_v2_';
const APPROVED_RX_STORAGE_KEY = 'olmera_approved_rx_v1';
const DOSE_WINDOWS_STORAGE_KEY = 'olmera_dose_time_windows_v1';
// Per-day snapshot of the scheduled dose count, so historical points history is
// scored against the schedule active on each day rather than today's schedule.
const SCHEDULED_BY_DAY_STORAGE_KEY = 'olmera_scheduled_doses_by_day_v1';

export const DEFAULT_DOSE_TIME_WINDOWS: DoseTimeWindows = {
  morning: { start: '06:00', end: '10:00' },
  afternoon: { start: '12:00', end: '15:00' },
  night: { start: '19:00', end: '22:30' },
};

export const POINTS_RULES = {
  TAKEN_DOSE: 1,
  MISSED_DOSE: 0,
  BONUS_ALL_TAKEN: 2,
} as const;

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emitSync(detail: { scope: 'logs' | 'windows' | 'prescriptions'; patientId?: string }) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MEDICATION_SYNC_EVENT, { detail }));
}

export function subscribeMedicationSync(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => cb();
  window.addEventListener(MEDICATION_SYNC_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(MEDICATION_SYNC_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

// ---------------------------------------------------------------------------
// Configurable Time-Bound Access Windows
// ---------------------------------------------------------------------------
const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeToMinutes(hhmm: string): number {
  const match = String(hhmm || '').trim().match(HHMM_REGEX);
  if (!match) return -1;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getDoseTimeWindows(): DoseTimeWindows {
  const saved = readJson<Partial<DoseTimeWindows>>(DOSE_WINDOWS_STORAGE_KEY, {});
  const pick = (slot: DoseSlot): DoseTimeWindow => {
    const candidate = saved?.[slot];
    if (
      candidate &&
      HHMM_REGEX.test(candidate.start) &&
      HHMM_REGEX.test(candidate.end) &&
      candidate.start !== candidate.end
    ) {
      return { start: candidate.start, end: candidate.end };
    }
    return { ...DEFAULT_DOSE_TIME_WINDOWS[slot] };
  };
  return {
    morning: pick('morning'),
    afternoon: pick('afternoon'),
    night: pick('night'),
  };
}

export function saveDoseTimeWindows(windows: DoseTimeWindows): DoseTimeWindows {
  const slots: DoseSlot[] = ['morning', 'afternoon', 'night'];
  for (const slot of slots) {
    const w = windows[slot];
    if (!w || !HHMM_REGEX.test(w.start) || !HHMM_REGEX.test(w.end)) {
      throw new Error(`Invalid ${slot} time format. Use 24-hour HH:MM (e.g., 06:00).`);
    }
    if (w.start === w.end) {
      throw new Error(`The ${slot} window start and end times cannot be identical.`);
    }
  }
  const normalized: DoseTimeWindows = {
    morning: { start: windows.morning.start, end: windows.morning.end },
    afternoon: { start: windows.afternoon.start, end: windows.afternoon.end },
    night: { start: windows.night.start, end: windows.night.end },
  };
  writeJson(DOSE_WINDOWS_STORAGE_KEY, normalized);
  emitSync({ scope: 'windows' });
  return normalized;
}

export function resetDoseTimeWindows(): DoseTimeWindows {
  const defaults: DoseTimeWindows = {
    morning: { ...DEFAULT_DOSE_TIME_WINDOWS.morning },
    afternoon: { ...DEFAULT_DOSE_TIME_WINDOWS.afternoon },
    night: { ...DEFAULT_DOSE_TIME_WINDOWS.night },
  };
  writeJson(DOSE_WINDOWS_STORAGE_KEY, defaults);
  emitSync({ scope: 'windows' });
  return defaults;
}

/**
 * Checks whether a given dose slot is currently accessible for intake logging.
 * Supports both same-day windows (06:00-10:00) and overnight windows (22:00-02:00).
 */
export function evaluateDoseWindow(
  slot: DoseSlot,
  windows: DoseTimeWindows = getDoseTimeWindows(),
  now: Date = new Date()
): DoseWindowEvaluation {
  const win = windows[slot] || DEFAULT_DOSE_TIME_WINDOWS[slot];
  const startMin = parseTimeToMinutes(win.start);
  const endMin = parseTimeToMinutes(win.end);
  const curMin = now.getHours() * 60 + now.getMinutes();

  const open =
    startMin < endMin
      ? curMin >= startMin && curMin <= endMin
      : curMin >= startMin || curMin <= endMin; // overnight window support

  const label = `${win.start}–${win.end}`;
  const statusMessage = open
    ? `Open now (${label})`
    : `Locked • Available ${label}`;

  return { open, slot, start: win.start, end: win.end, label, statusMessage };
}

// ---------------------------------------------------------------------------
// Real-time Doctor Approved Prescription Sync
// ---------------------------------------------------------------------------
export function publishApprovedPrescription(record: ApprovedPrescriptionRecord): void {
  const existing = readJson<ApprovedPrescriptionRecord[]>(APPROVED_RX_STORAGE_KEY, []);
  const next = [record, ...existing.filter((r) => r.id !== record.id)].slice(0, 100);
  writeJson(APPROVED_RX_STORAGE_KEY, next);
  emitSync({ scope: 'prescriptions', patientId: record.patientId });
}

export function getApprovedPrescriptionsForPatient(patientId?: string | null): ApprovedPrescriptionRecord[] {
  if (!patientId) return [];
  const all = readJson<ApprovedPrescriptionRecord[]>(APPROVED_RX_STORAGE_KEY, []);
  return all.filter((r) => r.patientId === patientId);
}

// ---------------------------------------------------------------------------
// Intake Logging & Points Engine (Taken vs Missed ONLY)
// ---------------------------------------------------------------------------
export function getIntakeLogs(patientId: string): MedicationIntakeLog[] {
  if (!patientId) return [];
  return readJson<MedicationIntakeLog[]>(`${LOGS_STORAGE_PREFIX}${patientId}`, []);
}

export function pointsForStatus(status: IntakeStatus): number {
  return status === 'taken' ? POINTS_RULES.TAKEN_DOSE : POINTS_RULES.MISSED_DOSE;
}

export function recordMedicationIntake(params: {
  patientId: string;
  medicationId: string;
  medicationName: string;
  prescribedDosage: string;
  slot: DoseSlot;
  status: IntakeStatus;
  dateKey?: string;
  notes?: string;
  now?: Date;
  enforceTimeWindow?: boolean;
  windows?: DoseTimeWindows;
}): { log: MedicationIntakeLog } {
  const now = params.now || new Date();
  const shouldEnforce = params.enforceTimeWindow !== false;

  if (shouldEnforce) {
    const check = evaluateDoseWindow(params.slot, params.windows || getDoseTimeWindows(), now);
    if (!check.open) {
      throw new Error(
        `Cannot log ${params.slot} dose outside its allowed window (${check.label}). Current time is locked.`
      );
    }
  }

  const dateKey = params.dateKey || getLocalDateKey(now);
  const pointsEarned = pointsForStatus(params.status);

  const log: MedicationIntakeLog = {
    id: `intake-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    patientId: params.patientId,
    dateKey,
    medicationId: params.medicationId,
    medicationName: params.medicationName,
    prescribedDosage: params.prescribedDosage,
    slot: params.slot,
    status: params.status,
    pointsEarned,
    timestamp: now.toISOString(),
    notes: params.notes,
  };

  // Prevent double-claiming / re-logging once a dose for this date + slot has been recorded
  const allLogs = getIntakeLogs(params.patientId);
  const alreadyLogged = allLogs.find(
    (e) => e.dateKey === dateKey && e.medicationId === params.medicationId && e.slot === params.slot
  );
  if (alreadyLogged) {
    throw new Error(
      `This ${params.slot} dose for ${params.medicationName} is already recorded (${alreadyLogged.status === 'taken' ? `+${alreadyLogged.pointsEarned} pt claimed` : 'missed'}). Points cannot be claimed twice.`
    );
  }

  writeJson(`${LOGS_STORAGE_PREFIX}${params.patientId}`, [log, ...allLogs].slice(0, 500));

  emitSync({ scope: 'logs', patientId: params.patientId });
  return { log };
}

/**
 * Returns remaining days for a medication course ("mission") based on
 * prescribedDate + durationDays. Returns null if prescribedDate is absent.
 * A 3-day course started on day 0 is active for days 0, 1, 2 and closed on day 3+.
 */
export function getMedicationDaysRemaining(
  med: ParsedMedication,
  now: Date = new Date()
): number | null {
  if (!med.prescribedDate || !med.durationDays || med.durationDays <= 0) return null;
  const startMatch = String(med.prescribedDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!startMatch) return null;
  const startLocal = new Date(
    Number(startMatch[1]),
    Number(startMatch[2]) - 1,
    Number(startMatch[3])
  );
  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const elapsedDays = Math.floor((todayLocal.getTime() - startLocal.getTime()) / (24 * 60 * 60 * 1000));
  if (elapsedDays < 0) return med.durationDays;
  return Math.max(0, med.durationDays - elapsedDays);
}

/**
 * True while a medication course is still within its prescribed duration.
 * Once the duration (e.g., 3 days or 7 days) has elapsed, returns false so
 * the course is automatically closed and hidden from active views.
 */
export function isMedicationActive(
  med: ParsedMedication,
  now: Date = new Date()
): boolean {
  const remaining = getMedicationDaysRemaining(med, now);
  return remaining === null || remaining > 0;
}

function readScheduledByDay(): Record<string, number> {
  return readJson<Record<string, number>>(SCHEDULED_BY_DAY_STORAGE_KEY, {});
}

function writeScheduledByDay(map: Record<string, number>): void {
  writeJson(SCHEDULED_BY_DAY_STORAGE_KEY, map);
}

export function getDailyPointsHistory(
  patientId: string,
  scheduledCountCurrent: number
): {
  totalLifetimePoints: number;
  todayRecord: DailyPointsRecord;
  days: DailyPointsRecord[];
} {
  const logs = getIntakeLogs(patientId);
  const byDate = new Map<string, MedicationIntakeLog[]>();
  const todayKey = getLocalDateKey();

  for (const entry of logs) {
    const arr = byDate.get(entry.dateKey) || [];
    arr.push(entry);
    byDate.set(entry.dateKey, arr);
  }
  if (!byDate.has(todayKey)) {
    byDate.set(todayKey, []);
  }

  // Snapshot today's schedule so this day keeps its correct count once it becomes
  // historical. Only persist when the value actually changes to avoid redundant
  // writes on every read (this runs on each medication sync tick). Days recorded
  // before per-day tracking existed fall back to the doses actually logged.
  const scheduledByDay = readScheduledByDay();
  if (scheduledByDay[todayKey] !== scheduledCountCurrent) {
    scheduledByDay[todayKey] = scheduledCountCurrent;
    writeScheduledByDay(scheduledByDay);
  }

  const days: DailyPointsRecord[] = Array.from(byDate.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateKey, entries]) => {
      const sortedEntries = [...entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      const takenCount = sortedEntries.filter((e) => e.status === 'taken').length;
      const missedCount = sortedEntries.filter((e) => e.status === 'missed').length;
      // Score against the schedule that was active on that specific day (per-day
      // snapshot). Only when no snapshot exists do we fall back to the logged dose
      // count, never to today's schedule.
      const totalScheduled =
        typeof scheduledByDay[dateKey] === 'number'
          ? scheduledByDay[dateKey]
          : takenCount + missedCount;
      const allTaken = totalScheduled > 0 && takenCount >= totalScheduled && missedCount === 0;
      const basePoints = sortedEntries.reduce((acc, e) => acc + e.pointsEarned, 0);
      const bonusPoints = allTaken ? POINTS_RULES.BONUS_ALL_TAKEN : 0;
      const totalPoints = basePoints + bonusPoints;

      return {
        dateKey,
        totalScheduled,
        takenCount,
        missedCount,
        allTaken,
        basePoints,
        bonusPoints,
        totalPoints,
        entries: sortedEntries,
      };
    });

  const rawLifetimePoints = days.reduce((acc, d) => acc + d.totalPoints, 0);
  const totalLifetimePoints = Number(rawLifetimePoints.toFixed(1));
  const todayRecord = days.find((d) => d.dateKey === todayKey) || days[0];
  return { totalLifetimePoints, todayRecord, days };
}

export function countScheduledDoses(medications: ParsedMedication[], slot: 'all' | DoseSlot = 'all'): number {
  let total = 0;
  for (const med of medications) {
    const validSlots = (med.scheduleSlots || ['morning']).filter(
      (s): s is DoseSlot => s === 'morning' || s === 'afternoon' || s === 'night'
    );
    const effective = validSlots.length > 0 ? validSlots : (['morning'] as DoseSlot[]);
    total += slot === 'all' ? effective.length : effective.filter((s) => s === slot).length;
  }
  return total;
}

export function computePeriodCompletion(
  medications: ParsedMedication[],
  logs: MedicationIntakeLog[],
  slot: 'all' | DoseSlot,
  dateKey = getLocalDateKey()
): { scheduled: number; taken: number; complete: boolean } {
  const scheduled = countScheduledDoses(medications, slot);
  const taken = logs.filter(
    (l) =>
      l.dateKey === dateKey &&
      (slot === 'all' || l.slot === slot) &&
      l.status === 'taken'
  ).length;
  return {
    scheduled,
    taken,
    complete: scheduled > 0 && taken >= scheduled,
  };
}

/**
 * Generates dual reminders for today based on each slot's configured time window:
 * - Pre-dose alert: within 30 minutes before the window starts
 * - Post-dose follow-up prompt: after the window start (while unlogged)
 */
export function evaluateDualReminders(
  medications: ParsedMedication[],
  logs: MedicationIntakeLog[],
  now = new Date(),
  windows: DoseTimeWindows = getDoseTimeWindows()
): MedicationReminder[] {
  const dateKey = getLocalDateKey(now);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const loggedKeys = new Set(
    logs.filter((l) => l.dateKey === dateKey).map((l) => `${l.medicationId}::${l.slot}`)
  );

  const reminders: MedicationReminder[] = [];
  for (const med of medications) {
    const slots = (med.scheduleSlots || ['morning']).filter(
      (s): s is DoseSlot => s === 'morning' || s === 'afternoon' || s === 'night'
    );
    for (const slot of slots) {
      if (loggedKeys.has(`${med.id}::${slot}`)) continue;
      const win = windows[slot];
      const startMin = parseTimeToMinutes(win.start);
      const diff = startMin - currentMinutes;

      if (diff > 0 && diff <= 30) {
        reminders.push({
          id: `rem-pre-${med.id}-${slot}-${dateKey}`,
          type: 'pre_dose',
          medicationId: med.id,
          medicationName: med.name,
          dosage: med.dosage,
          slot,
          scheduledTime: win.start,
          minutesOffset: diff,
          title: `Upcoming ${slot} window in ${diff} min`,
          message: `Reminder: ${med.name} (${med.dosage}) opens ${win.start}–${win.end}.`,
        });
      } else if (evaluateDoseWindow(slot, windows, now).open) {
        reminders.push({
          id: `rem-post-${med.id}-${slot}-${dateKey}`,
          type: 'post_dose_followup',
          medicationId: med.id,
          medicationName: med.name,
          dosage: med.dosage,
          slot,
          scheduledTime: win.start,
          minutesOffset: diff,
          title: `Window Open: Confirm ${med.name}`,
          message: `Active window ${win.start}–${win.end}. Mark Taken (+1 pt) or Missed before it locks.`,
        });
      }
    }
  }

  return reminders.slice(0, 6);
}
