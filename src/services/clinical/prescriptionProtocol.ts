/**
 * Olmera Healthcare - Multi-Medicine Prescription Protocol Helper
 */

export type FoodInteractionType =
  | 'before_food'
  | 'after_food'
  | 'with_food'
  | 'empty_stomach'
  | 'any';

export const FOOD_INTERACTION_OPTIONS: Array<{ value: FoodInteractionType; label: string }> = [
  { value: 'after_food', label: 'After Food' },
  { value: 'before_food', label: 'Before Food' },
  { value: 'with_food', label: 'With Food' },
  { value: 'empty_stomach', label: 'Empty Stomach' },
  { value: 'any', label: 'Any Time (Food Independent)' },
];

export interface ConsultationAttachment {
  id: string;
  title: string;
  fileName: string;
  fileUrl: string;
  docType: 'handwritten_prescription' | 'test_request' | 'supporting_document';
  uploadedAt: string;
}

export interface PrescriptionMedicineItem {
  id: string;
  medicineName: string;
  dosage: string;
  frequency: string;
  quantity: string;
  duration: string;
  instructions: string;
  timing?: string;
  foodInteraction?: FoodInteractionType;
  precautions?: string;
  doctorNotes?: string;
}

export const FREQUENCY_PRESET_OPTIONS = [
  '1-0-0 (Once daily - Morning)',
  '0-0-1 (Once daily - Night)',
  '1-0-1 (Twice daily after meals)',
  '1-1-1 (Three times daily after meals)',
  '1-1-1-1 (Four times daily)',
  'Before breakfast (Once daily empty stomach)',
  'SOS (As needed for symptoms)',
];

export const DURATION_PRESET_OPTIONS = [
  '3 Days',
  '5 Days',
  '7 Days',
  '10 Days',
  '14 Days',
  '1 Month',
  '3 Months',
  'Ongoing / Long-term',
];

export function createEmptyMedicineItem(index = 1): PrescriptionMedicineItem {
  return {
    id: `med-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    medicineName: '',
    dosage: '',
    frequency: '',
    quantity: '',
    duration: '',
    instructions: '',
    timing: '',
    foodInteraction: 'after_food',
    precautions: '',
    doctorNotes: '',
  };
}

export function validatePrescriptionItems(
  patientId: string,
  items: PrescriptionMedicineItem[]
): { valid: boolean; error?: string } {
  if (!String(patientId || '').trim()) {
    return { valid: false, error: 'Please select an assigned patient.' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, error: 'Add at least one medicine to the prescription.' };
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const label = `Medicine #${i + 1}`;
    if (!item.medicineName.trim()) {
      return { valid: false, error: `${label}: Medicine name is required.` };
    }
    if (!item.dosage.trim()) {
      return { valid: false, error: `${label}: Dosage (e.g. 500mg) is required.` };
    }
    if (!item.frequency.trim()) {
      return { valid: false, error: `${label}: Frequency is required.` };
    }
    if (!item.quantity.trim()) {
      return { valid: false, error: `${label}: Quantity (e.g. 10 Tablets) is required.` };
    }
    if (!item.duration.trim()) {
      return { valid: false, error: `${label}: Duration is required.` };
    }
    if (!item.instructions.trim()) {
      return { valid: false, error: `${label}: Special instructions are required.` };
    }
  }

  return { valid: true };
}

export function summarizePrescriptionItems(items: PrescriptionMedicineItem[]): {
  medications: string;
  dosage: string;
  duration: string;
  instructions: string;
} {
  return {
    medications: items.map(i => `${i.medicineName.trim()} (${i.dosage.trim()})`).join(', '),
    dosage: items.map(i => `${i.medicineName.trim()}: ${i.frequency.trim()}`).join(' | '),
    duration: items.map(i => `${i.medicineName.trim()}: ${i.duration.trim()} (${i.quantity.trim()})`).join(' | '),
    instructions: items.map(i => `${i.medicineName.trim()}: ${i.instructions.trim()}`).join(' | '),
  };
}

export function normalizePrescriptionItems(legacy: {
  items?: PrescriptionMedicineItem[];
  medications?: string;
  dosage?: string;
  duration?: string;
  instructions?: string;
}): PrescriptionMedicineItem[] {
  if (Array.isArray(legacy.items) && legacy.items.length > 0) {
    return legacy.items;
  }
  return [
    {
      id: 'med-legacy-1',
      medicineName: legacy.medications || '',
      dosage: '',
      frequency: legacy.dosage || '',
      quantity: '',
      duration: legacy.duration || '',
      instructions: legacy.instructions || '',
    },
  ];
}
