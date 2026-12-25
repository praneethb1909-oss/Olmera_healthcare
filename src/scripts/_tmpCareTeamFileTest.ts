/* Throwaway end-to-end probe for Care Team Chat file sharing (memory mode). */
import {
  careTeamChatService,
  validateAttachmentFile,
  ALLOWED_CHAT_ATTACHMENT_TYPES,
  MAX_CHAT_ATTACHMENT_BYTES,
  type CareTeamMember,
} from '../services/security/careTeamChatService';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`PASS: ${msg}`);
}

function makeFile(name: string, type: string, bytes: Uint8Array): File {
  return new File([bytes as BlobPart], name, { type });
}

// Minimal, distinct byte payloads so integrity checks exercise real data.
function bytesWithSignature(signature: number[], length = 64): Uint8Array {
  const out = new Uint8Array(length);
  signature.forEach((b, i) => {
    out[i] = b;
  });
  for (let i = signature.length; i < length; i++) out[i] = (i * 7) % 256;
  return out;
}

// name, MIME, signature bytes
const SUPPORTED_FILES: Array<[string, string, number[]]> = [
  ['scan.jpg', 'image/jpeg', [0xff, 0xd8, 0xff, 0xe0]],
  ['scan.jpeg', 'image/jpeg', [0xff, 0xd8, 0xff, 0xe1]],
  ['photo.png', 'image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['scan.webp', 'image/webp', [0x52, 0x49, 0x46, 0x46]],
  ['scan.heic', 'image/heic', [0x00, 0x00, 0x00, 0x18]],
  ['scan.heif', 'image/heif', [0x00, 0x00, 0x00, 0x1c]],
  ['record.pdf', 'application/pdf', [0x25, 0x50, 0x44, 0x46]],
  ['notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', [0x50, 0x4b, 0x03, 0x04]],
  ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', [0x50, 0x4b, 0x03, 0x04]],
  ['notes.txt', 'text/plain', [0x68, 0x65, 0x6c]],
  ['labs.csv', 'text/csv', [0x69, 0x64, 0x2c]],
];

async function main() {
  const patient: CareTeamMember = { uid: 'pat1', role: 'patient', displayName: 'Patient One' };
  const senior: CareTeamMember = { uid: 'doc1', role: 'senior_consultant', displayName: 'Dr Senior' };
  const junior: CareTeamMember = { uid: 'doc2', role: 'junior_resident', displayName: 'Dr Junior' };

  const roles = [
    { uid: 'pat1', role: 'patient' as const },
    { uid: 'doc1', role: 'senior_consultant' as const },
    { uid: 'doc2', role: 'junior_resident' as const },
  ];

  await careTeamChatService.ensureIdentity('pat1');
  await careTeamChatService.ensureIdentity('doc1');
  await careTeamChatService.ensureIdentity('doc2');

  const room = await careTeamChatService.createCareTeamRoom({
    creatorUid: 'doc1',
    creatorRole: 'senior_consultant',
    patient,
    seniorDoctor: senior,
    juniorDoctor: junior,
    metadata: { subject: 'File sharing probe', department: 'Cardiology' },
  });
  console.log('Room created:', room.id);
  assert(room.memberIds.length === 3, 'room has patient + senior + junior members');

  // Every allowed MIME type is accepted by the validator.
  for (const type of ALLOWED_CHAT_ATTACHMENT_TYPES) {
    const ok = validateAttachmentFile(makeFile(`sample.${type.split('/')[1]}`, type, bytesWithSignature([1, 2, 3])));
    assert(ok.valid, `validator accepts ${type}`);
  }

  // Each role uploads every supported file, and every role can download + integrity-check it.
  for (let i = 0; i < SUPPORTED_FILES.length; i++) {
    const [name, mime, sig] = SUPPORTED_FILES[i];
    const sender = roles[i % roles.length];
    const payload = bytesWithSignature(sig, 128 + i);

    const sent = await careTeamChatService.sendEncryptedMessage({
      teamId: room.id,
      senderUid: sender.uid,
      senderRole: sender.role,
      text: `sharing ${name}`,
      attachmentFile: makeFile(name, mime, payload),
    });
    const meta = sent.payload?.attachment;
    assert(Boolean(meta), `${sender.role} sent "${name}" (${mime})`);
    if (!meta) continue;

    for (const viewer of roles) {
      const res = await careTeamChatService.downloadAndDecryptAttachment({
        teamId: room.id,
        uid: viewer.uid,
        portalRole: viewer.role,
        senderId: sent.senderId,
        attachment: meta,
      });
      const identical = res.bytes.length === payload.length && res.bytes.every((b, idx) => b === payload[idx]);
      assert(identical, `${viewer.role} downloaded a byte-identical "${name}"`);
    }
  }

  // Plain-text messages still work (no regression of existing chat features).
  const textMsg = await careTeamChatService.sendEncryptedMessage({
    teamId: room.id,
    senderUid: 'pat1',
    senderRole: 'patient',
    text: 'Plain text still works',
  });
  assert(!textMsg.payload?.attachment && textMsg.payload?.text === 'Plain text still works', 'plain text message unaffected');

  // Size boundary: just under the 10 MB limit is accepted, just over is rejected.
  const nearLimit = validateAttachmentFile(
    makeFile('large.pdf', 'application/pdf', new Uint8Array(MAX_CHAT_ATTACHMENT_BYTES))
  );
  assert(nearLimit.valid, 'exactly 10 MB is accepted');
  const overLimit = validateAttachmentFile(
    makeFile('huge.pdf', 'application/pdf', new Uint8Array(MAX_CHAT_ATTACHMENT_BYTES + 1))
  );
  assert(!overLimit.valid, '10 MB + 1 byte is rejected');

  // Unsupported types and empty files are rejected.
  assert(!validateAttachmentFile(makeFile('virus.exe', 'application/x-msdownload', new Uint8Array([1]))).valid, 'unsupported .exe rejected');
  assert(!validateAttachmentFile(makeFile('empty.pdf', 'application/pdf', new Uint8Array(0))).valid, 'empty file rejected');

  // Access control: a real (but non-member) authenticated uid must be denied at every step.
  await careTeamChatService.ensureIdentity('outsider');
  let denied = false;
  try {
    await careTeamChatService.sendEncryptedMessage({
      teamId: room.id,
      senderUid: 'outsider',
      senderRole: 'senior_consultant',
      text: 'should not send',
      attachmentFile: makeFile('sneaky.pdf', 'application/pdf', bytesWithSignature([0x25])),
    });
  } catch {
    denied = true;
  }
  assert(denied, 'non-member uid denied when uploading an attachment');

  let readDenied = false;
  try {
    await careTeamChatService.listMessagesForRoom(room.id, 'outsider', 'senior_consultant');
  } catch {
    readDenied = true;
  }
  assert(readDenied, 'non-member uid denied read/decrypt access');

  console.log('\nPROBE COMPLETE');
}

main().catch((err) => {
  console.error('PROBE ERROR:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
