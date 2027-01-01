/**
 * Olmera Healthcare - Extended Vitals, Symptoms & Device Sync Service
 * Supports multidimensional vitals, activity/sleep tracking, and wearable synchronization.
 */

export interface VitalsEntry {
  bloodPressureSystolic?: number;
  bloodPressureDiastolic?: number;
  pulseBpm?: number;
  spo2Percent?: number;
  weightKg?: number;
  bloodGlucoseFasting?: number; // mg/dL
  bloodGlucosePostPrandial?: number; // mg/dL
  dailySteps?: number;
  activeMinutes?: number;
  sleepHours?: number;
  sleepQualityScore?: number; // 0 - 100
  symptoms?: string[];
  recordedAt: string;
  source: 'manual' | 'apple_health' | 'health_connect' | 'device_bluetooth';
}

export interface WearableDeviceState {
  platform: 'apple_health' | 'google_health_connect' | 'fitbit';
  deviceName: string;
  isConnected: boolean;
  batteryLevel?: number;
  lastSyncTimestamp: string | null;
  syncMetrics: string[];
}

const STORAGE_VITALS_KEY = 'olmera_vitals_telemetry';
const STORAGE_DEVICES_KEY = 'olmera_wearable_devices';

export class VitalsDeviceService {
  getVitalsHistory(patientId: string): VitalsEntry[] {
    if (!patientId) return [];
    try {
      if (typeof localStorage !== 'undefined') {
        const data = localStorage.getItem(`${STORAGE_VITALS_KEY}_${patientId}`);
        if (data) {
          const parsed = JSON.parse(data);
          return Array.isArray(parsed) ? parsed : [];
        }
      }
    } catch (e) {
      console.warn('Vitals parsing warning:', e);
    }

    return [];
  }

  saveVitalsEntry(patientId: string, entry: Omit<VitalsEntry, 'recordedAt'>): VitalsEntry {
    const list = this.getVitalsHistory(patientId);
    const newEntry: VitalsEntry = {
      ...entry,
      recordedAt: new Date().toISOString()
    };

    list.unshift(newEntry);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`${STORAGE_VITALS_KEY}_${patientId}`, JSON.stringify(list));
      }
    } catch (e) {
      console.error('Failed to save vitals entry', e);
    }
    return newEntry;
  }

  getConnectedDevices(patientId: string): WearableDeviceState[] {
    if (!patientId) return [];
    try {
      if (typeof localStorage !== 'undefined') {
        const data = localStorage.getItem(`${STORAGE_DEVICES_KEY}_${patientId}`);
        if (data) {
          const parsed = JSON.parse(data);
          return Array.isArray(parsed) ? parsed : [];
        }
      }
    } catch (e) {
      console.warn('Devices parsing warning:', e);
    }

    return [];
  }

  toggleDeviceConnection(patientId: string, platform: 'apple_health' | 'google_health_connect' | 'fitbit', connect: boolean): WearableDeviceState[] {
    const devices = this.getConnectedDevices(patientId);
    const dev = devices.find(d => d.platform === platform);
    if (dev) {
      dev.isConnected = connect;
      dev.lastSyncTimestamp = connect ? new Date().toISOString() : dev.lastSyncTimestamp;
    } else if (connect) {
      devices.push({
        platform,
        deviceName: platform === 'apple_health' ? 'Apple HealthKit' : platform === 'fitbit' ? 'Fitbit' : 'Google Health Connect',
        isConnected: true,
        lastSyncTimestamp: new Date().toISOString(),
        syncMetrics: [],
      });
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`${STORAGE_DEVICES_KEY}_${patientId}`, JSON.stringify(devices));
      }
    } catch (e) {
      console.warn('Wearable device persistence failed', e);
    }
    return devices;
  }

  recordManualVitals(patientId: string, params: {
    systolicBp?: number;
    bloodPressureSystolic?: number;
    diastolicBp?: number;
    bloodPressureDiastolic?: number;
    heartRate?: number;
    pulseBpm?: number;
    spo2Percent?: number;
    weightKg?: number;
    bloodGlucose?: number;
    bloodGlucoseFasting?: number;
    bloodGlucosePostPrandial?: number;
    sleepHours?: number;
    sleepQualityScore?: number;
    stepCount?: number;
    dailySteps?: number;
    activeMinutes?: number;
    symptoms?: string[];
  }): VitalsEntry & { systolicBp?: number; diastolicBp?: number; heartRate?: number; flags: string[] } {
    const systolic = params.systolicBp ?? params.bloodPressureSystolic;
    const diastolic = params.diastolicBp ?? params.bloodPressureDiastolic;
    const heartRate = params.heartRate ?? params.pulseBpm;
    const glucose = params.bloodGlucose ?? params.bloodGlucoseFasting;
    const steps = params.stepCount ?? params.dailySteps;
    const flags: string[] = [];

    if ((systolic !== undefined && systolic >= 130) || (diastolic !== undefined && diastolic >= 85)) {
      flags.push('High Blood Pressure');
    }
    if (glucose !== undefined && glucose > 140) {
      flags.push('Elevated Blood Glucose');
    }
    if (heartRate !== undefined && heartRate > 100) {
      flags.push('Tachycardia');
    }

    const entry: VitalsEntry & { systolicBp?: number; diastolicBp?: number; heartRate?: number; flags: string[] } = {
      ...(systolic !== undefined ? { bloodPressureSystolic: systolic, systolicBp: systolic } : {}),
      ...(diastolic !== undefined ? { bloodPressureDiastolic: diastolic, diastolicBp: diastolic } : {}),
      ...(heartRate !== undefined ? { pulseBpm: heartRate, heartRate } : {}),
      ...(params.spo2Percent !== undefined ? { spo2Percent: params.spo2Percent } : {}),
      ...(params.weightKg !== undefined ? { weightKg: params.weightKg } : {}),
      ...(glucose !== undefined ? { bloodGlucoseFasting: glucose } : {}),
      ...(params.bloodGlucosePostPrandial !== undefined ? { bloodGlucosePostPrandial: params.bloodGlucosePostPrandial } : {}),
      ...(params.sleepHours !== undefined ? { sleepHours: params.sleepHours } : {}),
      ...(params.sleepQualityScore !== undefined ? { sleepQualityScore: params.sleepQualityScore } : {}),
      ...(steps !== undefined ? { dailySteps: steps } : {}),
      ...(params.activeMinutes !== undefined ? { activeMinutes: params.activeMinutes } : {}),
      symptoms: params.symptoms || [],
      source: 'manual',
      recordedAt: new Date().toISOString(),
      flags,
    };

    return this.saveVitalsEntry(patientId, entry) as VitalsEntry & {
      systolicBp?: number;
      diastolicBp?: number;
      heartRate?: number;
      flags: string[];
    };
  }

  syncWearableData(
    patientId: string,
    platform: 'apple_health' | 'google_health_connect' | string,
    payload?: Omit<VitalsEntry, 'recordedAt' | 'source'>
  ): {
    syncedCount: number;
    supported: boolean;
    latestEntry: VitalsEntry | null;
    source: string;
    message?: string;
  } {
    if (!payload || Object.keys(payload).length === 0) {
      return {
        syncedCount: 0,
        supported: false,
        latestEntry: null,
        source: platform,
        message: 'No live wearable bridge is connected in this browser session. Log your actual readings manually.',
      };
    }

    const devices = this.getConnectedDevices(patientId);
    const dev = devices.find(d => d.platform === platform);
    if (dev) {
      dev.lastSyncTimestamp = new Date().toISOString();
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(`${STORAGE_DEVICES_KEY}_${patientId}`, JSON.stringify(devices));
        }
      } catch (e) {
        console.warn('Wearable device persistence failed', e);
      }
    }

    const saved = this.saveVitalsEntry(patientId, {
      ...payload,
      source: platform as VitalsEntry['source'],
    });

    return {
      syncedCount: 1,
      supported: true,
      latestEntry: saved,
      source: platform,
    };
  }
}

export const vitalsDeviceService = new VitalsDeviceService();

async function loadVitalsFirestore() {
  const [{ db, isFirebaseConfigured }, firestore] = await Promise.all([
    import('../../lib/firebase'),
    import('firebase/firestore'),
  ]);
  return { db, isFirebaseConfigured, firestore };
}

export async function persistVitalsEntryToFirestore(
  patientId: string,
  entry: VitalsEntry
): Promise<void> {
  if (!patientId) return;
  const { db, isFirebaseConfigured, firestore } = await loadVitalsFirestore();
  if (!isFirebaseConfigured) return;

  const existing = vitalsDeviceService.getVitalsHistory(patientId).slice(0, 50);
  const summary: Record<string, unknown> = {
    updated_at: entry.recordedAt,
    source: entry.source,
    history: existing,
  };
  if (entry.bloodPressureSystolic !== undefined && entry.bloodPressureDiastolic !== undefined) {
    summary.blood_pressure = `${entry.bloodPressureSystolic}/${entry.bloodPressureDiastolic}`;
  }
  if (entry.pulseBpm !== undefined) summary.pulse = entry.pulseBpm;
  if (entry.spo2Percent !== undefined) summary.spo2 = entry.spo2Percent;
  if (entry.bloodGlucoseFasting !== undefined) summary.blood_glucose_fasting = entry.bloodGlucoseFasting;
  if (entry.weightKg !== undefined) summary.weight_kg = entry.weightKg;
  if (entry.dailySteps !== undefined) summary.daily_steps = entry.dailySteps;
  if (entry.activeMinutes !== undefined) summary.active_minutes = entry.activeMinutes;
  if (entry.sleepHours !== undefined) summary.sleep_hours = entry.sleepHours;
  if (entry.sleepQualityScore !== undefined) summary.sleep_quality_score = entry.sleepQualityScore;

  await firestore.setDoc(
    firestore.doc(db, 'patient_vitals', patientId),
    summary,
    { merge: true }
  );
}

export async function hydrateVitalsFromFirestore(patientId: string): Promise<VitalsEntry[]> {
  if (!patientId) return [];
  try {
    const { db, isFirebaseConfigured, firestore } = await loadVitalsFirestore();
    if (!isFirebaseConfigured) return vitalsDeviceService.getVitalsHistory(patientId);
    const snap = await firestore.getDoc(firestore.doc(db, 'patient_vitals', patientId));
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      if (Array.isArray(data.history) && data.history.length > 0) {
        const remoteHistory = data.history as VitalsEntry[];
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(`${STORAGE_VITALS_KEY}_${patientId}`, JSON.stringify(remoteHistory));
        }
        return remoteHistory;
      }
    }
  } catch (e) {
    console.warn('Firestore vitals hydration deferred:', e);
  }
  return vitalsDeviceService.getVitalsHistory(patientId);
}
