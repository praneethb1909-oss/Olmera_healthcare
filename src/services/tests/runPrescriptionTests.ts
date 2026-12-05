/**
 * Olmera Healthcare - Multi-Medicine Prescription Issuance Tests
 */

import assert from 'node:assert/strict';
import {
  PrescriptionMedicineItem,
  createEmptyMedicineItem,
  normalizePrescriptionItems,
  summarizePrescriptionItems,
  validatePrescriptionItems,
} from '../clinical/prescriptionProtocol';

function runPrescriptionTests(): void {
  // 1. Add multiple medicines to a single prescription
  const med1: PrescriptionMedicineItem = {
    id: 'med-1',
    medicineName: 'Amoxicillin',
    dosage: '500mg',
    frequency: '1-0-1 (Twice daily after meals)',
    quantity: '10 Capsules',
    duration: '5 Days',
    instructions: 'Complete full course after meals.',
  };

  const med2: PrescriptionMedicineItem = {
    id: 'med-2',
    medicineName: 'Paracetamol',
    dosage: '650mg',
    frequency: 'SOS (As needed for symptoms)',
    quantity: '10 Tablets',
    duration: '5 Days',
    instructions: 'Take only if fever exceeds 100.4°F.',
  };

  const med3 = createEmptyMedicineItem(3);
  med3.medicineName = 'Pantoprazole';
  med3.dosage = '40mg';
  med3.frequency = 'Before breakfast (Once daily empty stomach)';
  med3.quantity = '10 Tablets';
  med3.duration = '10 Days';
  med3.instructions = 'Take 30 minutes before breakfast.';

  let items = [med1, med2, med3];
  assert.equal(validatePrescriptionItems('patient-1', items).valid, true);

  // 2. Edit medicine #2 and remove medicine #3
  items[1] = { ...items[1], quantity: '15 Tablets' };
  items = items.filter(i => i.id !== med3.id);
  assert.equal(items.length, 2);
  assert.equal(items[1].quantity, '15 Tablets');

  // 3. Validation must block missing fields on any medicine entry
  assert.equal(validatePrescriptionItems('', items).valid, false);
  assert.equal(
    validatePrescriptionItems('patient-1', [med1, { ...med2, quantity: '' }]).valid,
    false
  );
  assert.equal(
    validatePrescriptionItems('patient-1', [med1, { ...med2, instructions: '  ' }]).valid,
    false
  );

  // 4. Consolidated summary & retrieval normalization
  const summary = summarizePrescriptionItems(items);
  assert.ok(summary.medications.includes('Amoxicillin (500mg)'));
  assert.ok(summary.medications.includes('Paracetamol (650mg)'));
  assert.ok(summary.duration.includes('15 Tablets'));

  const retrieved = normalizePrescriptionItems({ items, ...summary });
  assert.equal(retrieved.length, 2);
  assert.equal(retrieved[0].medicineName, 'Amoxicillin');
  assert.equal(retrieved[1].quantity, '15 Tablets');

  console.log('All Olmera Multi-Medicine Prescription tests passed.');
}

runPrescriptionTests();
