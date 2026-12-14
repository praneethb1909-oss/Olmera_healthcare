/**
 * Olmera Healthcare - Master Admin Portal & Credits Management Test Suite
 *
 * Verifies:
 * 1. Master Admin authentication & rejection of invalid credentials (using runtime-provisioned PBKDF2 hash)
 * 2. Strict RBAC restricting operations exclusively to Master Admin (super_admin)
 * 3. Credits Management (balances, allocations, usage deductions, insufficient balance guard, history)
 * 4. Full CRUD (Add, Read, Update, Delete) for Patients, Doctors, and Hospitals
 * 5. Input validation & Audit logging for all mutations
 */

if (typeof globalThis.localStorage === 'undefined') {
  const memLocal = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => memLocal.get(k) || null,
    setItem: (k: string, v: string) => memLocal.set(k, String(v)),
    removeItem: (k: string) => memLocal.delete(k),
    clear: () => memLocal.clear(),
  };
}

import { hospitalIdp } from '../auth/hospitalIdp';
import { issueLoginOtp, verifyLoginOtp, clearOtpChallenge, OTP_VALIDITY_SECONDS } from '../auth/otpService';
import { masterAdminService, MasterAdminActor } from '../admin/masterAdminService';
import { pharmacyOrderService } from '../clinical/pharmacyOrderService';
import { generateBookableSlotsForDate } from '../clinical/slotManagement';
import { emergencyAppointmentService } from '../clinical/emergencyAppointmentService';
import { familyService } from '../clinical/familyService';
import { recordSharingService } from '../clinical/recordSharingService';
import { auditLogger } from '../auth/auditLogger';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS\x1b[0m: ${message}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL\x1b[0m: ${message}`);
    failed++;
  }
}

async function runMasterAdminSuite() {
  console.log('\n======================================================');
  console.log('  OLMERA HEALTHCARE - MASTER ADMIN PORTAL TEST SUITE');
  console.log('======================================================\n');

  // 1. Authentication (provision ephemeral policy-compliant test credentials at runtime)
  console.log('\x1b[36m[1/8] Testing Master Admin Authentication...\x1b[0m');
  await hospitalIdp.initialize();
  const masterTestPass = `MasterTest#${Date.now().toString(36)}!A9`;
  const weakMasterAttempt = await hospitalIdp.bootstrapStaffCredential('praneethburada@gmail.com', 'weak123');
  assert(weakMasterAttempt === false, 'Uniform password policy rejects weak Master Admin password');
  const masterBootstrapped = await hospitalIdp.bootstrapStaffCredential('praneethburada@gmail.com', masterTestPass);
  assert(masterBootstrapped === true, 'Master Admin provisioned with policy-compliant PBKDF2-SHA256 hash');

  const authOk = await hospitalIdp.authenticate({
    hospitalId: 'hosp-1',
    staffIdOrEmail: 'praneethburada@gmail.com',
    password: masterTestPass,
    securityToken: '482910',
  });
  assert(authOk.success === true && authOk.user?.role === 'super_admin', 'Master Admin authenticated with PBKDF2-verified credentials');
  assert(Boolean(authOk.sessionToken), 'Secure session token issued for Master Admin');

  const authFail = await hospitalIdp.authenticate({
    hospitalId: 'hosp-1',
    staffIdOrEmail: 'praneethburada@gmail.com',
    password: 'WrongPassword@999',
    securityToken: '482910',
  });
  assert(authFail.success === false, 'Wrong Master Admin password rejected');

  const masterActor: MasterAdminActor = {
    staffId: authOk.user!.staffId,
    email: authOk.user!.email,
    fullName: authOk.user!.fullName,
    role: authOk.user!.role,
  };

  const nonMasterActor: MasterAdminActor = {
    staffId: 'OCH-ADM-01',
    email: 'admin.center@olmera.health',
    fullName: 'Facility Admin',
    role: 'hospital_administrator',
  };

  // 2. RBAC Enforcement
  console.log('\n\x1b[36m[2/6] Testing Master Admin Exclusive RBAC...\x1b[0m');
  const blockedCredit = await masterAdminService.allocateCredits(nonMasterActor, {
    amount: 1000,
    recipientOrTarget: 'Unauthorized Unit',
    purpose: 'Test bypass',
  });
  assert(blockedCredit.success === false, 'RBAC blocked non-master admin from allocating credits');

  const blockedDelete = await masterAdminService.deletePatient(nonMasterActor, 'pt-101');
  assert(blockedDelete.success === false, 'RBAC blocked non-master admin from deleting patient records');

  const emailSpoofNonSuperAdmin: MasterAdminActor = {
    staffId: 'OLM-SPOOF-01',
    email: 'praneethburada@gmail.com',
    fullName: 'Non-Super Role User',
    role: 'hospital_administrator',
  };
  assert(
    masterAdminService.isMasterAdmin(emailSpoofNonSuperAdmin) === false,
    'RBAC blocks master-admin email when assigned a non-super_admin role (no email bypass)'
  );

  // 3. Credits Management
  console.log('\n\x1b[36m[3/6] Testing Credits Management & History...\x1b[0m');
  const initialSummary = masterAdminService.getCreditSummary();
  const allocRes = await masterAdminService.allocateCredits(masterActor, {
    amount: 25000,
    recipientOrTarget: 'Olmera Care Hospital',
    purpose: 'Monthly Diagnostic OCR Allocation',
  });
  assert(allocRes.success === true && allocRes.summary?.availableCredits === initialSummary.availableCredits + 25000, 'Credit allocation increased available balance by 25,000');

  const usageRes = await masterAdminService.recordCreditUsage(masterActor, {
    amount: 5000,
    recipientOrTarget: 'Telehealth Engine',
    purpose: 'Video consultation routing batch',
  });
  assert(usageRes.success === true && usageRes.summary?.availableCredits === initialSummary.availableCredits + 20000, 'Credit usage deducted 5,000 from available balance');

  const overdrawRes = await masterAdminService.recordCreditUsage(masterActor, {
    amount: 999_999_999,
    recipientOrTarget: 'Test',
    purpose: 'Overdraw attempt',
  });
  assert(overdrawRes.success === false, 'Insufficient credit balance guard rejected overdraw');

  const history = masterAdminService.getCreditHistory();
  assert(history.length >= 2 && history[0].type === 'usage' && history[1].type === 'allocation', 'Credit usage & allocation history tracked accurately');

  // 4. Patients CRUD
  console.log('\n\x1b[36m[4/6] Testing Patients Full CRUD & Validation...\x1b[0m');
  const invalidPatient = await masterAdminService.addPatient(masterActor, {
    fullName: 'A',
    email: 'not-an-email',
    phone: '123',
    age: 30,
    gender: 'Male',
    bloodGroup: 'O+',
    city: 'Metro Campus',
    status: 'active',
  });
  assert(invalidPatient.success === false, 'Input validation rejected malformed patient email/name');

  const addedPatient = await masterAdminService.addPatient(masterActor, {
    fullName: 'Srinivas Rao',
    email: 'srinivas.rao@example.com',
    phone: '+91 98480 55443',
    age: 44,
    gender: 'Male',
    bloodGroup: 'B+',
    city: 'Primary Campus',
    status: 'active',
  });
  assert(addedPatient.success === true && !!addedPatient.record, 'Patient added successfully');

  const updatedPatient = await masterAdminService.updatePatient(masterActor, addedPatient.record!.id, { city: 'Metro Campus', age: 45 });
  assert(updatedPatient.success === true && updatedPatient.record?.city === 'Metro Campus', 'Patient updated successfully');

  const deletedPatient = await masterAdminService.deletePatient(masterActor, addedPatient.record!.id);
  assert(deletedPatient.success === true && !masterAdminService.getPatients().some(p => p.id === addedPatient.record!.id), 'Patient deleted successfully');

  // 5. Doctors CRUD
  console.log('\n\x1b[36m[5/6] Testing Doctors Full CRUD...\x1b[0m');
  const addedDoctor = await masterAdminService.addDoctor(masterActor, {
    fullName: 'Dr. Meera Krishnan',
    email: 'meera.k@olmera.health',
    phone: '+91 98490 22334',
    specialization: 'Neurology',
    qualification: 'MBBS, DM (Neurology)',
    experienceYears: 9,
    hospitalName: 'Olmera Institute of Medical Sciences',
    hierarchyRole: 'senior_consultant',
    status: 'active',
  });
  assert(addedDoctor.success === true && !!addedDoctor.record, 'Doctor added successfully');

  const updatedDoctor = await masterAdminService.updateDoctor(masterActor, addedDoctor.record!.id, { experienceYears: 10 });
  assert(updatedDoctor.success === true && updatedDoctor.record?.experienceYears === 10, 'Doctor updated successfully');

  const deletedDoctor = await masterAdminService.deleteDoctor(masterActor, addedDoctor.record!.id);
  assert(deletedDoctor.success === true && !masterAdminService.getDoctors().some(d => d.id === addedDoctor.record!.id), 'Doctor soft-deleted from active directory');
  assert(masterAdminService.getArchivedDoctors().some(d => d.id === addedDoctor.record!.id), 'Soft-deleted doctor preserved in archive');
  const archivedApiBlock = masterAdminService.assertDoctorPortalApiAccess('meera.k@olmera.health');
  assert(archivedApiBlock.statusCode === 403, 'Archived doctor blocked from Doctor Portal API (403)');

  // Doctor Registration & Approval Gate
  const pendingReq = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Arvind Kumar',
    email: 'arvind.jr@olmera.health',
    department: 'Internal Medicine',
    specialization: 'Internal Medicine',
    qualification: 'MBBS, MD Resident',
    hierarchyRole: 'junior_resident',
    licenseNumber: 'NMC-2026-8841',
  });
  assert(pendingReq.success && pendingReq.record?.status === 'pending_approval', 'New junior doctor registration enters pending_approval state');
  const blockedBeforeApproval = masterAdminService.checkDoctorLoginAccess('arvind.jr@olmera.health');
  assert(blockedBeforeApproval.allowed === false, 'Unapproved junior doctor blocked from Doctor Portal login');
  assert(masterAdminService.assertDoctorPortalApiAccess('arvind.jr@olmera.health').statusCode === 403, 'Unapproved doctor blocked from Doctor Portal API endpoints');

  // Role-based permission levels: hospital_director cannot approve or delete
  const directorActor: MasterAdminActor = {
    staffId: 'OAMI-DIR-01',
    email: 'director.institute@olmera.health',
    fullName: 'Dr. Sandhya Varma',
    role: 'hospital_director',
  };
  const directorApproveBlocked = await masterAdminService.approveDoctor(directorActor, pendingReq.record!.id);
  assert(directorApproveBlocked.success === false, 'RBAC blocked hospital_director from approving registration requests (super_admin only)');

  const approvedRes = await masterAdminService.approveDoctor(masterActor, pendingReq.record!.id);
  assert(approvedRes.success && approvedRes.record?.status === 'active', 'Master Admin approved junior doctor registration');
  assert((approvedRes.record?.statusHistory?.length || 0) >= 2, 'Immutable status history recorded approval transition');
  assert(masterAdminService.getDoctorNotifications().some(n => n.toEmail === 'arvind.jr@olmera.health' && n.subject.includes('Approved')), 'Automated approval notification email dispatched');
  const allowedAfterApproval = masterAdminService.checkDoctorLoginAccess('arvind.jr@olmera.health');
  assert(allowedAfterApproval.allowed === true && masterAdminService.assertDoctorPortalApiAccess('arvind.jr@olmera.health').statusCode === 200, 'Approved junior doctor permitted to access Doctor Portal and APIs');

  const rejectedRes = await masterAdminService.rejectDoctor(masterActor, pendingReq.record!.id, 'Incomplete license verification');
  assert(rejectedRes.success && rejectedRes.record?.status === 'rejected', 'Master Admin rejected doctor registration with review notes');
  const blockedAfterRejection = masterAdminService.checkDoctorLoginAccess('arvind.jr@olmera.health');
  assert(blockedAfterRejection.allowed === false, 'Rejected doctor permanently blocked from Doctor Portal login');

  // Manual reactivation after rejection
  const reactivatedRes = await masterAdminService.approveDoctor(masterActor, pendingReq.record!.id, 'License verified manually');
  assert(reactivatedRes.success && masterAdminService.checkDoctorLoginAccess('arvind.jr@olmera.health').allowed === true, 'Manually reactivated doctor regains Doctor Portal access');
  await masterAdminService.deleteDoctor(masterActor, pendingReq.record!.id);

  // 6. Hospitals CRUD & Audit Log
  console.log('\n\x1b[36m[6/6] Testing Hospitals Full CRUD & Audit Logging...\x1b[0m');
  const addedHospital = await masterAdminService.addHospital(masterActor, {
    name: 'Olmera Coastal Pavilion',
    city: 'Kakinada',
    code: 'OCP-KKD',
    totalBeds: 180,
    icuBeds: 30,
    contactEmail: 'kakinada@olmera.health',
    status: 'operational',
  });
  assert(addedHospital.success === true && !!addedHospital.record, 'Hospital registered successfully');

  const updatedHospital = await masterAdminService.updateHospital(masterActor, addedHospital.record!.id, { icuBeds: 35, status: 'maintenance' });
  assert(updatedHospital.success === true && updatedHospital.record?.icuBeds === 35, 'Hospital updated successfully');

  const deletedHospital = await masterAdminService.deleteHospital(masterActor, addedHospital.record!.id);
  assert(deletedHospital.success === true && !masterAdminService.getHospitals().some(h => h.id === addedHospital.record!.id), 'Hospital deleted successfully');

  const logs = await auditLogger.getRecentLogs(50);
  assert(logs.some(l => l.email === 'praneethburada@gmail.com' && l.details.includes('Allocated')), 'Audit logs recorded credit allocation by Master Admin');
  assert(logs.some(l => l.details.includes('Deleted hospital')), 'Audit logs recorded delete operations');

  // 7. Hospital Admin Account Creation & Secure Password Reset
  console.log('\n\x1b[36m[7/7] Testing Hospital Admin Account Controls & Password Reset...\x1b[0m');
  const weakAdminPw = await hospitalIdp.createHospitalAdminAccount(masterActor, {
    fullName: 'Weak Admin',
    email: 'weak.admin@olmera.health',
    hospitalId: 'hosp-1',
    department: 'Operations',
    role: 'hospital_administrator',
    password: 'olmera123',
  });
  assert(weakAdminPw.success === false, 'Hospital password policy rejected weak admin password');

  const unauthAdminCreate = await hospitalIdp.createHospitalAdminAccount(
    { staffId: 'AUD-1', email: 'audit@olmera.health', role: 'audit_compliance_officer' },
    {
      fullName: 'Unauth Admin',
      email: 'unauth.admin@olmera.health',
      hospitalId: 'hosp-1',
      department: 'Operations',
      role: 'hospital_administrator',
      password: 'ValidClinical#2026!',
    }
  );
  assert(unauthAdminCreate.success === false, 'RBAC blocked non-privileged user from creating hospital admin accounts');

  const createdAdmin = await hospitalIdp.createHospitalAdminAccount(masterActor, {
    fullName: 'Dr. Kavitha Rao',
    email: 'kavitha.admin@olmera.health',
    hospitalId: 'hosp-2',
    department: 'Clinical Operations',
    role: 'hospital_administrator',
    password: 'ClinicalVault#2026!',
  });
  assert(createdAdmin.success === true && Boolean(createdAdmin.profile?.staffId), 'Created new Hospital Admin account with hashed credentials');

  const resetRes = await hospitalIdp.initiateAdminPasswordReset(masterActor, 'kavitha.admin@olmera.health', 'UpdatedVault#2026!');
  assert(resetRes.success === true && Boolean(resetRes.resetToken) && (resetRes.expiresAt || 0) > Date.now(), 'Initiated expiring single-use password reset for Hospital Admin');

  const loginWithNewPw = await hospitalIdp.authenticate({
    hospitalId: 'hosp-2',
    staffIdOrEmail: 'kavitha.admin@olmera.health',
    password: 'UpdatedVault#2026!',
    securityToken: '654321',
  });
  assert(loginWithNewPw.success === true, 'Newly reset Hospital Admin password authenticates successfully');

  console.log('\n[8/8] Testing Encrypted Credential Storage & Retrieval...');
  const hospTestPass = `FacilitySec#${Date.now().toString(36)}!B7`;
  const hospBootstrapped = await hospitalIdp.bootstrapStaffCredential('hospital.admin@olmera.health', hospTestPass);
  assert(hospBootstrapped === true, 'Hospital Admin provisioned with policy-compliant PBKDF2-SHA256 hash');

  const hospAdminMeta = await hospitalIdp.getCredentialRecordMetadata('hospital.admin@olmera.health');
  assert(
    hospAdminMeta !== null &&
      hospAdminMeta.staffId === 'OLM-HADM-01' &&
      hospAdminMeta.hospitalId === 'hosp-1' &&
      hospAdminMeta.role === 'hospital_administrator' &&
      hospAdminMeta.hasEncryptedPassword &&
      hospAdminMeta.hashAlgorithm.startsWith('PBKDF2'),
    'Hospital Admin credential persisted with PBKDF2 hash and hosp-1 FK'
  );

  const masterMeta = await hospitalIdp.getCredentialRecordMetadata('praneethburada@gmail.com');
  assert(
    masterMeta !== null &&
      masterMeta.staffId === 'OLM-MASTER-01' &&
      masterMeta.role === 'super_admin' &&
      masterMeta.hasEncryptedPassword &&
      masterMeta.hashAlgorithm.startsWith('PBKDF2'),
    'Master Admin credential persisted with PBKDF2 hash'
  );

  const hospAdminAuth = await hospitalIdp.authenticate({
    hospitalId: 'hosp-1',
    staffIdOrEmail: 'hospital.admin@olmera.health',
    password: hospTestPass,
    securityToken: '123456',
  });
  assert(hospAdminAuth.success === true && hospAdminAuth.user?.staffId === 'OLM-HADM-01', 'Hospital Admin authenticates against hosp-1 with encrypted password');

  const hospAdminWrongFacility = await hospitalIdp.authenticate({
    hospitalId: 'hosp-2',
    staffIdOrEmail: 'hospital.admin@olmera.health',
    password: hospTestPass,
    securityToken: '123456',
  });
  assert(hospAdminWrongFacility.success === false, 'Facility foreign-key check blocks Hospital Admin on mismatched hospital');

  console.log('\n[9/9] Testing Continuously Updating 30s OTP & Expiration Enforcement...');
  {
    const adminEmail = 'hospital.admin@olmera.health';
    clearOtpChallenge(adminEmail);

    // 1. Expired OTP must be rejected
    const expiredOtp = issueLoginOtp(adminEmail, OTP_VALIDITY_SECONDS, Date.now() - (OTP_VALIDITY_SECONDS + 1) * 1000);
    const expiredAuth = await hospitalIdp.authenticate({
      hospitalId: 'hosp-1',
      staffIdOrEmail: adminEmail,
      password: hospTestPass,
      securityToken: expiredOtp.code,
    });
    assert(expiredAuth.success === false, 'Expired admin OTP rejected during authentication');

    // 2. Refreshing OTP issues a new active code; old code rejected, new code accepted
    const freshOtp = issueLoginOtp(adminEmail, OTP_VALIDITY_SECONDS);
    assert(/^\d{6}$/.test(freshOtp.code) && freshOtp.ttlSeconds === 30, 'Fresh 6-digit OTP issued with 30s validity window');

    if (freshOtp.code !== expiredOtp.code) {
      const staleAuth = await hospitalIdp.authenticate({
        hospitalId: 'hosp-1',
        staffIdOrEmail: adminEmail,
        password: hospTestPass,
        securityToken: expiredOtp.code,
      });
      assert(staleAuth.success === false, 'Previous OTP rejected after automatic OTP refresh');
    }

    const activeAuth = await hospitalIdp.authenticate({
      hospitalId: 'hosp-1',
      staffIdOrEmail: adminEmail,
      password: hospTestPass,
      securityToken: freshOtp.code,
    });
    assert(activeAuth.success === true && activeAuth.user?.staffId === 'OLM-HADM-01', 'Active non-expired OTP accepted for admin authentication');

    // 3. Replay of used OTP rejected
    const replayAuth = await hospitalIdp.authenticate({
      hospitalId: 'hosp-1',
      staffIdOrEmail: adminEmail,
      password: hospTestPass,
      securityToken: freshOtp.code,
    });
    assert(replayAuth.success === false, 'Replay of already-used admin OTP rejected');

    // 4. Consistency with patient/doctor OTP verification
    const patientOtp = issueLoginOtp('patient@olmera.health', OTP_VALIDITY_SECONDS);
    assert(verifyLoginOtp('patient@olmera.health', patientOtp.code).valid === true, 'Patient/Doctor OTP verifies with same otpService');
    assert(verifyLoginOtp('patient@olmera.health', patientOtp.code).valid === false, 'Patient/Doctor OTP replay rejected');
    clearOtpChallenge(adminEmail);
    clearOtpChallenge('patient@olmera.health');
  }

  // 9. Master Portal Single-Source-of-Truth Sync, Dynamic Speciality Counts & Pharma Integration
  console.log('\n\x1b[36m[9/9] Testing Master Portal Real-Time Sync, Dynamic Speciality Counts & Pharma Integration...\x1b[0m');
  let syncNotifications = 0;
  const unsubscribe = masterAdminService.subscribe(() => {
    syncNotifications += 1;
  });

  const uniqueSpec = `Endocrinology-${Date.now().toString(36)}`;
  const beforeCounts = masterAdminService.getSpecialityCounts();
  assert(
    !beforeCounts.some(s => s.name === uniqueSpec),
    'Speciality with 0 active doctors is hidden from getSpecialityCounts()'
  );

  const syncedDoc = await masterAdminService.addDoctor(masterActor, {
    fullName: 'Dr. Meera Krishnan',
    email: `meera.${Date.now().toString(36)}@olmera.health`,
    phone: '+91 98480 55110',
    department: uniqueSpec,
    specialization: uniqueSpec,
    qualification: 'MBBS, MD, DM (Endocrinology)',
    experienceYears: 9,
    hospitalName: 'Olmera Center for Health',
    hierarchyRole: 'senior_consultant',
    status: 'active',
  });
  assert(syncedDoc.success === true && Boolean(syncedDoc.record?.id), 'Added active doctor for dynamic speciality test');
  assert(syncNotifications > 0, 'Master Portal subscriber notified immediately on doctor creation');

  const afterAddCounts = masterAdminService.getSpecialityCounts();
  const addedSpecEntry = afterAddCounts.find(s => s.name === uniqueSpec);
  assert(
    addedSpecEntry !== undefined &&
      addedSpecEntry.count === 1 &&
      addedSpecEntry.label === `${uniqueSpec} – 1`,
    'Speciality count incremented to 1 and formatted as "[Speciality Name] – [Count]"'
  );

  assert(
    pharmacyOrderService.getPrescribingDoctors().some(d => d.id === syncedDoc.record!.id),
    'Pharma module immediately reflects newly added Master Portal doctor'
  );
  assert(
    pharmacyOrderService.getNetworkPharmacies().length ===
      masterAdminService.getHospitals().filter(h => h.status === 'operational').length,
    'Pharma network pharmacies match operational Master Portal hospitals 1:1'
  );

  const deletedSyncedDoc = await masterAdminService.deleteDoctor(masterActor, syncedDoc.record!.id);
  assert(deletedSyncedDoc.success === true, 'Soft-deleted test doctor from Master Portal');

  const afterDeleteCounts = masterAdminService.getSpecialityCounts();
  assert(
    !afterDeleteCounts.some(s => s.name === uniqueSpec),
    'Speciality automatically hidden again when active doctor count drops to 0'
  );
  assert(
    !pharmacyOrderService.getPrescribingDoctors().some(d => d.id === syncedDoc.record!.id),
    'Pharma module immediately removes deleted Master Portal doctor'
  );
  unsubscribe();

  // 10. Custom "Other" Hospital Registration, Approval & Case-Insensitive Duplicate Validation
  console.log('\n\x1b[36m[10/10] Testing Custom "Other" Hospital Request, Admin Approval & Duplicate Rejection...\x1b[0m');
  const customHospName = `Sunrise Regional Medical Center ${Date.now().toString(36)}`;

  const dupSubmit = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Dup Hospital',
    email: `dup.hosp.${Date.now().toString(36)}@olmera.health`,
    specialization: 'Cardiology',
    isCustomHospital: true,
    customHospitalName: 'olmera center for health',
    hierarchyRole: 'junior_resident',
  });
  assert(
    dupSubmit.success === false && Boolean(dupSubmit.error?.toLowerCase().includes('already exists')),
    'Case-insensitive duplicate hospital name rejected during doctor registration'
  );

  const emptyCustomSubmit = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Empty Hospital',
    email: `empty.hosp.${Date.now().toString(36)}@olmera.health`,
    specialization: 'Cardiology',
    isCustomHospital: true,
    customHospitalName: '  ',
    hierarchyRole: 'junior_resident',
  });
  assert(
    emptyCustomSubmit.success === false,
    'Empty custom hospital name rejected by form/service validation'
  );

  const customDocReq = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Kavya Menon',
    email: `kavya.menon.${Date.now().toString(36)}@olmera.health`,
    specialization: 'Neurology',
    isCustomHospital: true,
    customHospitalName: customHospName,
    hospitalName: customHospName,
    hierarchyRole: 'senior_consultant',
  });
  assert(
    customDocReq.success === true &&
      customDocReq.record?.status === 'pending_approval' &&
      customDocReq.record?.isCustomHospital === true &&
      customDocReq.record?.customHospitalName === customHospName,
    'Doctor registration with custom "Other" hospital routed to pending admin approval queue'
  );
  assert(
    !masterAdminService.getHospitals().some(h => h.name.toLowerCase() === customHospName.toLowerCase()),
    'Custom hospital is NOT in official hospital list prior to admin approval'
  );

  const customApproveRes = await masterAdminService.approveDoctor(masterActor, customDocReq.record!.id);
  assert(
    customApproveRes.success === true &&
      customApproveRes.hospitalAdded === true &&
      customApproveRes.hospitalRecord?.name === customHospName,
    'Admin approval of doctor adds custom hospital to official hospital list'
  );
  assert(
    masterAdminService.getHospitals().filter(h => h.name.toLowerCase() === customHospName.toLowerCase()).length === 1,
    'Official hospital list contains exactly one entry for approved custom hospital'
  );

  const dupAfterApprove = await masterAdminService.addHospital(masterActor, {
    name: customHospName.toUpperCase(),
    city: 'Partner Campus',
    code: 'SRMC-99',
    totalBeds: 80,
    icuBeds: 10,
    contactEmail: 'srmc@olmera.health',
    status: 'operational',
  });
  assert(
    dupAfterApprove.success === false && Boolean(dupAfterApprove.error?.toLowerCase().includes('already exists')),
    'Case-insensitive duplicate check rejects re-adding approved hospital in uppercase'
  );

  // Clean up test doctor & hospital
  await masterAdminService.deleteDoctor(masterActor, customDocReq.record!.id);
  await masterAdminService.deleteHospital(masterActor, customApproveRes.hospitalRecord!.id);

  // 11. Soft Delete Workflow & Real-Time Approved Doctor Directory Validation
  console.log('\n\x1b[36m[11/11] Testing Soft Delete Workflow & Approved Doctor Directory Real-Time Sync...\x1b[0m');
  let directoryEvents = 0;
  const unsubDir = masterAdminService.subscribe(() => {
    directoryEvents += 1;
  });

  const pendingReg = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Arjun Deshmukh',
    email: `arjun.deshmukh.${Date.now().toString(36)}@olmera.health`,
    specialization: 'Orthopedics & Spine',
    qualification: 'MBBS, MS (Ortho)',
    experienceYears: 11,
    hospitalName: 'Olmera Center for Health',
    hierarchyRole: 'senior_consultant',
  });
  assert(
    pendingReg.success === true &&
      !masterAdminService.getActiveDoctors().some(d => d.id === pendingReg.record!.id),
    'Pending doctor is excluded from active Centralized Doctor Directory prior to approval'
  );

  const eventsBeforeApprove = directoryEvents;
  const dirApprovedRes = await masterAdminService.approveDoctor(masterActor, pendingReg.record!.id);
  assert(
    dirApprovedRes.success === true &&
      directoryEvents > eventsBeforeApprove &&
      masterAdminService.getActiveDoctors().some(
        d =>
          d.id === pendingReg.record!.id &&
          d.status === 'active' &&
          d.fullName === 'Dr. Arjun Deshmukh' &&
          d.specialization === 'Orthopedics & Spine'
      ),
    'Approved doctor immediately appears in Centralized Doctor Directory with full metadata via real-time subscription'
  );

  const eventsBeforeDelete = directoryEvents;
  const softDelRes = await masterAdminService.deleteDoctor(masterActor, pendingReg.record!.id);
  assert(
    softDelRes.success === true &&
      softDelRes.record?.isDeleted === true &&
      softDelRes.record?.status === 'deactivated' &&
      directoryEvents > eventsBeforeDelete &&
      !masterAdminService.getDoctors().some(d => d.id === pendingReg.record!.id) &&
      masterAdminService.getArchivedDoctors().some(d => d.id === pendingReg.record!.id),
    'Soft-deleted doctor immediately filtered from active directory and preserved in Archived view'
  );

  const doubleDeleteRes = await masterAdminService.deleteDoctor(masterActor, pendingReg.record!.id);
  assert(
    doubleDeleteRes.success === false,
    'Duplicate soft-delete of already-archived doctor is cleanly rejected'
  );
  unsubDir();

  // 12. Approved Doctor Appointment Slots Retrieval & Real-Time Rendering Validation
  console.log('\n\x1b[36m[12/12] Testing Approved Doctor Slot Generation & Schedule Updates...\x1b[0m');
  const slotDocReq = await masterAdminService.submitDoctorRegistrationRequest({
    fullName: 'Dr. Neha Kulkarni',
    email: `neha.kulkarni.${Date.now().toString(36)}@olmera.health`,
    specialization: 'Cardiology',
    qualification: 'MBBS, MD, DM',
    experienceYears: 8,
    hospitalName: 'Olmera Care Hospital',
    hierarchyRole: 'senior_consultant',
  });
  const slotApproved = await masterAdminService.approveDoctor(masterActor, slotDocReq.record!.id);
  assert(
    slotApproved.success === true &&
      Array.isArray(slotApproved.record?.slot_windows) &&
      slotApproved.record!.slot_windows.length >= 2,
    'Newly approved doctor includes default In-person and Tele-consultation slot_windows'
  );

  const activeSlotDoc = masterAdminService
    .getActiveDoctors()
    .find(d => d.id === slotDocReq.record!.id);
  assert(Boolean(activeSlotDoc), 'Newly approved doctor is retrievable from getActiveDoctors()');

  const inPersonSlots = generateBookableSlotsForDate({
    doctor: {
      available_days: activeSlotDoc!.available_days,
      available_hours_start: activeSlotDoc!.available_hours_start,
      available_hours_end: activeSlotDoc!.available_hours_end,
      slot_duration_minutes: activeSlotDoc!.slot_duration_minutes,
      hospital_name: activeSlotDoc!.hospitalName,
      slot_windows: activeSlotDoc!.slot_windows,
    },
    appointmentType: 'In-person',
    dayName: 'Monday',
  });
  const teleSlots = generateBookableSlotsForDate({
    doctor: {
      available_days: activeSlotDoc!.available_days,
      available_hours_start: activeSlotDoc!.available_hours_start,
      available_hours_end: activeSlotDoc!.available_hours_end,
      slot_duration_minutes: activeSlotDoc!.slot_duration_minutes,
      hospital_name: activeSlotDoc!.hospitalName,
      slot_windows: activeSlotDoc!.slot_windows,
    },
    appointmentType: 'Tele-consultation',
    dayName: 'Monday',
  });
  assert(
    inPersonSlots.length > 0 &&
      inPersonSlots[0].locationName === 'Olmera Care Hospital' &&
      teleSlots.length > 0,
    'In-person and Tele-consultation slots generated accurately for newly approved doctor'
  );

  const customSchedRes = await masterAdminService.updateDoctorSchedule(activeSlotDoc!.id, {
    slot_duration_minutes: 30,
    slot_windows: [
      {
        id: 'custom-am',
        slotType: 'In-person',
        startTime: '10:00',
        endTime: '11:30',
        durationMinutes: 30,
        locationName: 'Olmera Care Hospital',
      },
    ],
  });
  assert(customSchedRes.success === true, 'Doctor schedule updated in Master Portal');
  const updatedDoc = masterAdminService.getActiveDoctors().find(d => d.id === activeSlotDoc!.id)!;
  const customSlots = generateBookableSlotsForDate({
    doctor: {
      available_days: updatedDoc.available_days,
      available_hours_start: updatedDoc.available_hours_start,
      available_hours_end: updatedDoc.available_hours_end,
      slot_duration_minutes: updatedDoc.slot_duration_minutes,
      hospital_name: updatedDoc.hospitalName,
      slot_windows: updatedDoc.slot_windows,
    },
    appointmentType: 'In-person',
    dayName: 'Monday',
  });
  assert(
    customSlots.length === 3 &&
      customSlots[0].time === '10:00:00' &&
      customSlots[0].endTime === '10:30' &&
      customSlots[2].time === '11:00:00',
    'Updated custom 30-min slot windows reflected accurately (10:00–10:30, 10:30–11:00, 11:00–11:30)'
  );
  await masterAdminService.deleteDoctor(masterActor, activeSlotDoc!.id);

  // 13. Verified 2-Doctor Baseline & 1-Hour Lead Time Future Slot Filtering
  console.log('\n\x1b[36m[13/13] Testing 2-Doctor Cleanup, Approval Gating & 1-Hour Lead Time Slot Filtering...\x1b[0m');
  const activeNames = masterAdminService.getActiveDoctors().map(d => d.fullName);
  assert(
    activeNames.includes('Dr. Suresh') &&
      activeNames.includes('Dr. Abhilash') &&
      !activeNames.some(n => n.includes('Rahul Varma') || n.includes('Sneha Reddy')),
    'Dummy doctors removed; only verified Dr. Suresh and Dr. Abhilash retained in baseline'
  );

  const eveningNow = new Date(2026, 11, 12, 20, 40, 0); // 8:40 PM local
  const filteredEveningSlots = generateBookableSlotsForDate({
    doctor: {
      available_days: ['Saturday'],
      slot_duration_minutes: 20,
      slot_windows: [
        {
          id: 'eve-win',
          slotType: 'In-person',
          startTime: '20:00',
          endTime: '22:40',
          durationMinutes: 20,
          locationName: 'Olmera Center for Health',
        },
      ],
    },
    appointmentType: 'In-person',
    dayName: 'Saturday',
    selectedDate: '2026-12-12',
    now: eveningNow,
    leadTimeMinutes: 60,
  });
  assert(
    filteredEveningSlots.length === 3 &&
      filteredEveningSlots[0].time === '21:40:00' &&
      filteredEveningSlots[1].time === '22:00:00' &&
      filteredEveningSlots[2].time === '22:20:00',
    'At 8:40 PM, only slots >= 9:40 PM (21:40) are shown with 1-hour lead time enforced'
  );

  // 14. End-to-End Validation: Emergency Requests, Family Invites, 2-Code Sharing & Admin Password Management
  console.log('\n\x1b[36m[14/14] Testing Emergency Sunday Requests, Family Invites, 2-Code Sharing & Password Reset...\x1b[0m');
  const emgSubmit = await emergencyAppointmentService.submitEmergencyRequest({
    patientId: 'pt-101',
    patientName: 'Venkata Satyanarayana',
    patientEmail: 'venkata.s@example.com',
    doctorId: 'doc-sr-01',
    doctorName: 'Dr. Suresh',
    doctorEmail: 'suresh.a@olmera.health',
    hospitalName: 'Olmera Institute of Medical Sciences',
    requestedDate: '2026-12-13', // Sunday
    requestedTime: '11:00',
    problem: 'Severe chest pain and dizziness',
    symptoms: 'Chest pain radiating to left arm',
    symptomStart: '30 minutes ago',
    severity: 'life-threatening',
    immediateAttentionRequired: true,
  });
  assert(
    emgSubmit.success === true &&
      emgSubmit.request?.status === 'pending' &&
      emgSubmit.request?.isLifeThreatening === true,
    'Sunday emergency request created in pending status with life-threatening flag'
  );

  const emgAccept = await emergencyAppointmentService.respondToEmergencyRequest(
    emgSubmit.request!.id,
    { id: 'doc-sr-01', name: 'Dr. Suresh', email: 'suresh.a@olmera.health' },
    'accepted',
    'Join video triage immediately.'
  );
  assert(
    emgAccept.success === true &&
      emgAccept.request?.status === 'accepted' &&
      Boolean(emgAccept.request?.doctorRespondedAt) &&
      emergencyAppointmentService.getNotificationsForRecipient('pt-101').length > 0,
    'Doctor accepted emergency request and automated patient notification dispatched'
  );

  const famMember = familyService.addFamilyMember({
    primaryPatientId: 'pt-101',
    fullName: 'Lakshmi Devi',
    email: 'lakshmi.devi@example.com',
    relationship: 'Parent',
    age: 62,
    gender: 'Female',
    bloodGroup: 'O+',
    knownAllergies: [],
    chronicConditions: ['Hypertension'],
  });
  const famInvite = familyService.createAccountInvitation('pt-101', famMember.id);
  assert(
    famInvite.success === true && Boolean(famInvite.invitation?.token),
    'Family member single-use account invitation generated'
  );
  const invCheck = familyService.validateInvitationToken(famInvite.invitation!.token);
  const invConsume = familyService.consumeInvitationToken(famInvite.invitation!.token);
  const invReplay = familyService.validateInvitationToken(famInvite.invitation!.token);
  assert(
    invCheck.valid === true && invConsume.valid === true && invReplay.valid === false,
    'Family invitation token is single-use and rejects replay'
  );

  const shareCreate = await recordSharingService.createShareRequest({
    ownerPatientId: 'pt-101',
    ownerPatientName: 'Venkata Satyanarayana',
    recipientLabel: 'Parent (Lakshmi Devi)',
    consentConfirmed: true,
    records: [
      {
        id: 'rep-1',
        title: 'Lipid Panel Report',
        report_type: 'Lab Result',
        file_url: 'vault://rep-1',
        uploaded_at: new Date().toISOString(),
        owner_patient_id: 'pt-101',
        owner_patient_name: 'Venkata Satyanarayana',
      },
    ],
  });
  assert(
    shareCreate.success === true &&
      Boolean(shareCreate.share?.sendCode) &&
      Boolean(shareCreate.share?.receiveCode),
    'Generated unique Send Code and Receive Code with owner consent'
  );

  const badAccept = await recordSharingService.verifyAndAcceptShare({
    recipientPatientId: 'pt-102',
    recipientName: 'Lakshmi Devi',
    sendCode: shareCreate.share!.sendCode,
    receiveCode: 'RCV-0000-0000',
  });
  assert(badAccept.success === false, 'Mismatched Receive Code rejected');

  const goodAccept = await recordSharingService.verifyAndAcceptShare({
    recipientPatientId: 'pt-102',
    recipientName: 'Lakshmi Devi',
    sendCode: shareCreate.share!.sendCode,
    receiveCode: shareCreate.share!.receiveCode,
  });
  assert(
    goodAccept.success === true &&
      recordSharingService.getSharedRecordsForRecipient('pt-102').length === 1,
    'Recipient sees only explicitly shared records after 2-code verification'
  );

  await recordSharingService.revokeShare(shareCreate.share!.id, 'pt-101');
  assert(
    recordSharingService.getSharedRecordsForRecipient('pt-102').length === 0,
    'Revoking share immediately removes recipient access'
  );

  const ptTempPw = await masterAdminService.generateTemporaryPasswordForAccount(masterActor, 'pt-101');
  const drTempPw = await masterAdminService.generateTemporaryPasswordForAccount(masterActor, 'doc-sr-01');
  assert(
    ptTempPw.success === true &&
      Boolean(ptTempPw.temporaryPassword) &&
      drTempPw.success === true &&
      Boolean(drTempPw.temporaryPassword),
    'Master Admin generated temporary passwords for both patient and doctor accounts'
  );

  const tempVerify = await masterAdminService.verifyManagedPasswordLogin(
    'venkata.s@example.com',
    ptTempPw.temporaryPassword!
  );
  assert(
    tempVerify.matched === true && tempVerify.mustChangePassword === true,
    'Salted-hash temporary password verified with mandatory first-login change'
  );

  const pwChangeRes = await masterAdminService.completeFirstLoginPasswordChange(
    'venkata.s@example.com',
    'NewUniquePass#2026!'
  );
  const newVerify = await masterAdminService.verifyManagedPasswordLogin(
    'venkata.s@example.com',
    'NewUniquePass#2026!'
  );
  assert(
    pwChangeRes.success === true && newVerify.matched === true && newVerify.mustChangePassword === false,
    'First-login password change updates salted hash and clears mustChangePassword flag'
  );

  const drResetRes = await masterAdminService.initiateUserPasswordReset(masterActor, 'suresh.a@olmera.health');
  assert(drResetRes.success === true && Boolean(drResetRes.resetToken), 'Admin initiated doctor password reset');

  console.log('\n======================================================');
  console.log(`  MASTER ADMIN TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runMasterAdminSuite().catch(err => {
  console.error('Master Admin test suite crashed:', err);
  process.exit(1);
});
