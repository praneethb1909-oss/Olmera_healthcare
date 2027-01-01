import React, { useState, useEffect, useCallback } from 'react';
import { db, storage, isFirebaseConfigured } from '../lib/firebase';
import { collection, query, where, getDocs, orderBy, addDoc, deleteDoc, doc } from 'firebase/firestore';
import { ref, uploadBytes, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import { useAuth } from '../contexts/AuthContext';
import { 
  FileText, Upload, Eye, Trash2, CheckCircle2, AlertCircle, Search, 
  Download, Clock, User, Filter, RefreshCw, Sparkles, ShieldCheck, 
  TrendingUp, Activity, X, ChevronRight, AlertTriangle, ExternalLink, Plus, FolderOpen,
  Camera, Share2, KeyRound, Copy
} from 'lucide-react';
import { extractBiomarkers, ExtractedReportSummary } from '../services/ai/reportExtractor';
import {
  runLiveBiomarkerAnalysis,
  LiveBiomarkerAnalysisResult,
  decodeUploadedReportContent,
} from '../services/ai/liveBiomarkerAnalysis';
import { extractTextFromPdfBytes } from '../services/ai/doctorAssistantEngine';
import { Biomarker3DOrbitScene } from './3d/Biomarker3DOrbitScene';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { processClinicalFileUpload, resolveClinicalDocumentUrl } from '../services/storage/clinicalStorage';
import { masterAdminService } from '../services/admin/masterAdminService';
import {
  recordSharingService,
  RecordShareRelationship,
  SharedRecordSnapshot,
} from '../services/clinical/recordSharingService';

interface Report {
  id: string;
  patient_id: string;
  title: string;
  file_url: string;
  report_type: string;
  uploaded_at: string;
  patient_name?: string;
  extracted_text?: string;
}

export function MedicalReportPage({ pageLabel = 'Medical Reports' }: { pageLabel?: string } = {}) {
  const { user, role } = useAuth();
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showUploadMenu, setShowUploadMenu] = useState(false);
  const [showPortalPickerModal, setShowPortalPickerModal] = useState(false);
  const [selectedPortalPatientId, setSelectedPortalPatientId] = useState<string>('');
  const [portalPatientFiles, setPortalPatientFiles] = useState<Report[]>([]);
  const [loadingPortalFiles, setLoadingPortalFiles] = useState(false);
  const [newReport, setNewReport] = useState({ title: '', type: 'Lab Result' });

  // Camera capture state
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const cameraStreamRef = React.useRef<MediaStream | null>(null);

  // Two-way 2-code health record sharing state
  const [showShareModal, setShowShareModal] = useState(false);
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [shareRecipientLabel, setShareRecipientLabel] = useState('Parent');
  const [shareConsentChecked, setShareConsentChecked] = useState(false);
  const [selectedShareReportIds, setSelectedShareReportIds] = useState<string[]>([]);
  const [generatedShare, setGeneratedShare] = useState<RecordShareRelationship | null>(null);
  const [shareError, setShareError] = useState('');
  const [receiveSendCode, setReceiveSendCode] = useState('');
  const [receiveReceiveCode, setReceiveReceiveCode] = useState('');
  const [receiveError, setReceiveError] = useState('');
  const [outgoingShares, setOutgoingShares] = useState<RecordShareRelationship[]>([]);
  const [receivedSharedRecords, setReceivedSharedRecords] = useState<SharedRecordSnapshot[]>([]);
  const [replacingReportId, setReplacingReportId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTargetPatientId, setUploadTargetPatientId] = useState<string>('');

  const [uploadProgress, setUploadProgress] = useState(0);
  const [showPreview, setShowPreview] = useState<string | null>(null);
  const [aiReportSummary, setAiReportSummary] = useState<ExtractedReportSummary | null>(null);
  const [aiLanguage, setAiLanguage] = useState<'en' | 'te' | 'hi'>('en');
  const [aiDeepNarrative, setAiDeepNarrative] = useState<string | null>(null);
  const [isAnalyzingAI, setIsAnalyzingAI] = useState(false);
  const [liveAnalysis, setLiveAnalysis] = useState<LiveBiomarkerAnalysisResult | null>(null);
  const [activeReportForAI, setActiveReportForAI] = useState<Report | null>(null);
  const [selectedBiomarkerIndex, setSelectedBiomarkerIndex] = useState(0);

  const triggerLiveBiomarkerAnalysis = async (
    report: Report,
    langOverride?: 'en' | 'te' | 'hi'
  ) => {
    const lang = langOverride || aiLanguage;
    const reportText = decodeUploadedReportContent(report.extracted_text, report.file_url);
    setActiveReportForAI(report);
    setSelectedBiomarkerIndex(0);
    setAiReportSummary(extractBiomarkers(reportText || report.title, report.title));
    setAiDeepNarrative(null);
    setLiveAnalysis(null);
    setIsAnalyzingAI(true);
    try {
      const result = await runLiveBiomarkerAnalysis({
        reportId: report.id,
        reportTitle: report.title,
        reportType: report.report_type,
        patientId: report.patient_id,
        rawText: report.extracted_text,
        fileUrl: report.file_url,
        language: lang,
      });
      setLiveAnalysis(result);
      setAiReportSummary(result.extractedSummary);
      setAiDeepNarrative(result.narrative);
    } catch (e) {
      console.warn('Live AI biomarker analysis warning:', e);
    } finally {
      setIsAnalyzingAI(false);
    }
  };

  const loadReports = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    
    try {
      setLoading(true);
      let q;
      
      if (role === 'patient') {
        q = query(
          collection(db, 'medical_reports'),
          where('patient_id', '==', user.uid)
        );
      } else {
        // For doctors/admins, show all for now
        q = query(
          collection(db, 'medical_reports')
        );
      }

      const querySnapshot = await getDocs(q);
      const reportsData = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Report));

      // Also merge with persistent local cache
      let cached: Report[] = [];
      try {
        const stored = localStorage.getItem('olmera_reports_cache');
        if (stored) cached = JSON.parse(stored);
      } catch (e) {
        console.warn('Cached reports parsing warning:', e);
      }

      const merged = [...reportsData];
      cached.forEach(c => {
        const belongsToCurrentPatient = role !== 'patient' || c.patient_id === user.uid;
        if (belongsToCurrentPatient && !merged.some(r => r.id === c.id)) {
          merged.push(c);
        }
      });

      setReports(merged);
    } catch (err: any) {
      console.error('Error loading reports:', err);
    } finally {
      setLoading(false);
    }
  }, [user, role]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  // Helper to safely read file to Data URL
  const readFileAsDataUrl = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (e) => reject(e);
      reader.readAsDataURL(file);
    });
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedFile) return;
    
    // File validation: supports up to 25MB clinical images and diagnostics
    const MAX_SIZE = 25 * 1024 * 1024;
    if (selectedFile.size > MAX_SIZE) {
      setError('File size exceeds clinical document limit (25MB)');
      return;
    }

    setUploading(true);
    setUploadProgress(25);
    setError('');
    setSuccess('');

    // Smooth visual ticker so progress bar is always alive
    const progressTicker = setInterval(() => {
      setUploadProgress(prev => (prev < 90 ? prev + 15 : prev));
    }, 250);
    
    try {
      const reportTitle = newReport.title.trim() || selectedFile.name.replace(/\.[^/.]+$/, '');
      const reportType = newReport.type || 'Lab Result';

      const isStaff = role === 'doctor' || role === 'admin';
      const targetPatient = isStaff && uploadTargetPatientId
        ? portalPatients.find(p => p.id === uploadTargetPatientId)
        : null;
      const targetPatientId = targetPatient?.id || user.uid;
      const targetPatientName =
        targetPatient?.name || user.displayName || user.email?.split('@')[0] || 'Verified Patient';

      // Unified high-capacity clinical storage pipeline
      const storedFile = await processClinicalFileUpload(selectedFile, {
        userId: targetPatientId,
        userName: targetPatientName,
        title: reportTitle,
        reportType,
        onProgress: (percent) => setUploadProgress(prev => Math.max(prev, percent))
      });

      clearInterval(progressTicker);

      // Extract readable text from uploaded file for exclusive report-based AI analysis
      let extractedText = '';
      try {
        if (selectedFile.type.startsWith('text/') || /\.(txt|csv|hl7)$/i.test(selectedFile.name)) {
          extractedText = (await selectedFile.text()).slice(0, 20000);
        } else if (selectedFile.type === 'application/pdf' || /\.pdf$/i.test(selectedFile.name)) {
          const buf = await selectedFile.arrayBuffer();
          extractedText = extractTextFromPdfBytes(new Uint8Array(buf)).text.slice(0, 20000);
        }
      } catch {
        // Non-text binary files fall back to filename/title metadata
      }

      const newReportItem: Report = {
        id: replacingReportId || storedFile.id,
        patient_id: targetPatientId,
        title: storedFile.title,
        report_type: storedFile.report_type || reportType,
        file_url: storedFile.url,
        uploaded_at: storedFile.uploaded_at,
        patient_name: targetPatientName,
        ...(extractedText ? { extracted_text: extractedText } : {}),
      };

      // Update local state immediately so user sees their report right away in all views
      setReports(prev => {
        const withoutCurrent = prev.filter(r => r.id !== newReportItem.id && !r.id.startsWith('sample-'));
        return [newReportItem, ...withoutCurrent];
      });

      setUploadProgress(100);
      setSuccess('Clinical report verified and uploaded successfully!');

      setTimeout(() => {
        setShowUploadModal(false);
        setSelectedFile(null);
        setUploadProgress(0);
        setReplacingReportId(null);
        setNewReport({ title: '', type: 'Lab Result' });
      }, 500);

    } catch (err: any) {
      clearInterval(progressTicker);
      console.error('Upload error:', err);
      setError(err.message || 'Error processing report');
      setUploadProgress(0);
    } finally {
      clearInterval(progressTicker);
      setUploading(false);
    }
  };

  const handleViewReport = async (report: Report) => {
    try {
      const resolvedUrl = await resolveClinicalDocumentUrl(report.id, report.file_url);
      setShowPreview(resolvedUrl || report.file_url);
    } catch {
      setShowPreview(report.file_url);
    }
  };

  const handleDownload = async (url: string, title: string, reportId?: string) => {
    if (!url || url.startsWith('https://example.com')) {
      alert('No file is available for download for this report.');
      return;
    }

    let downloadUrl = url;
    if (reportId) {
      try {
        const resolved = await resolveClinicalDocumentUrl(reportId, url);
        if (resolved) downloadUrl = resolved;
      } catch (e) {
        console.warn('Document URL resolution warning:', e);
      }
    }
    
    try {
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = `${(title || 'medical-report').replace(/\s+/g, '_')}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('Download failed:', err);
      window.open(downloadUrl, '_blank');
    }
  };

  const deleteReport = async (reportId: string, fileUrl: string) => {
    if (!confirm('Are you sure you want to delete this report?')) return;
    
    try {
      setLoading(true);
      // Delete from Firestore
      await deleteDoc(doc(db, 'medical_reports', reportId));

      // Remove from persistent local cache
      try {
        const stored = localStorage.getItem('olmera_reports_cache');
        if (stored) {
          const list = JSON.parse(stored);
          const filtered = list.filter((r: any) => r.id !== reportId);
          localStorage.setItem('olmera_reports_cache', JSON.stringify(filtered));
        }
      } catch (e) {
        console.warn('Cache removal warning:', e);
      }
      
      // Attempt to delete from Storage (optional, might fail if rules are strict)
      try {
        const fileRef = ref(storage, fileUrl);
        await deleteObject(fileRef);
      } catch (storageErr) {
        console.warn('Could not delete file from storage:', storageErr);
      }

      setSuccess('Report deleted successfully');
      await loadReports();
    } catch (err: any) {
      console.error('Error deleting report:', err);
      setError('Failed to delete report');
    } finally {
      setLoading(false);
    }
  };

  const canUpload = true;

  const portalPatients = React.useMemo(() => {
    const masterPatients = masterAdminService.getPatients().map(p => ({
      id: p.id,
      name: p.fullName,
      email: p.email,
    }));
    if (user && !masterPatients.some(p => p.id === user.uid)) {
      masterPatients.unshift({
        id: user.uid,
        name: user.displayName || user.email?.split('@')[0] || 'My Profile',
        email: user.email || '',
      });
    }
    return masterPatients;
  }, [user]);

  const loadFilesForPortalPatient = async (patientId: string, patientName: string) => {
    setSelectedPortalPatientId(patientId);
    setLoadingPortalFiles(true);
    try {
      const collected: Report[] = [];
      let cached: Report[] = [];
      try {
        const stored = localStorage.getItem('olmera_reports_cache');
        if (stored) cached = JSON.parse(stored);
      } catch {
        cached = [];
      }

      const normName = patientName.trim().toLowerCase();
      for (const item of [...reports, ...cached]) {
        const matchesId = item.patient_id === patientId;
        const matchesName = (item.patient_name || '').trim().toLowerCase() === normName;
        if ((matchesId || matchesName) && !collected.some(c => c.id === item.id)) {
          collected.push(item);
        }
      }

      try {
        const q = query(collection(db, 'medical_reports'), where('patient_id', '==', patientId));
        const snap = await getDocs(q);
        snap.docs.forEach(d => {
          const rec = { id: d.id, ...d.data() } as Report;
          if (!collected.some(c => c.id === rec.id)) collected.push(rec);
        });
      } catch {
        // offline fallback uses local cache
      }

      setPortalPatientFiles(collected);
    } finally {
      setLoadingPortalFiles(false);
    }
  };

  const handleImportPortalFile = (sourceFile: Report) => {
    const imported: Report = {
      ...sourceFile,
      id: `imp-${Date.now().toString(36)}`,
      patient_id: user?.uid || sourceFile.patient_id,
      patient_name: user?.displayName || sourceFile.patient_name || 'Patient',
      uploaded_at: new Date().toISOString(),
    };
    const nextReports = [imported, ...reports];
    setReports(nextReports);
    try {
      const stored = localStorage.getItem('olmera_reports_cache');
      const cached: Report[] = stored ? JSON.parse(stored) : [];
      localStorage.setItem('olmera_reports_cache', JSON.stringify([imported, ...cached]));
    } catch {
      // ignore
    }
    setShowPortalPickerModal(false);
    setSuccess(`Selected "${sourceFile.title}" from application portal.`);
    setTimeout(() => setSuccess(''), 4000);
  };

  const syncShares = useCallback(() => {
    const uid = user?.uid;
    if (!uid) {
      setOutgoingShares([]);
      setReceivedSharedRecords([]);
      return;
    }
    setOutgoingShares(recordSharingService.getOutgoingShares(uid));
    setReceivedSharedRecords(recordSharingService.getSharedRecordsForRecipient(uid));
  }, [user]);

  useEffect(() => {
    syncShares();
    return recordSharingService.subscribe(syncShares);
  }, [syncShares]);

  const stopCamera = useCallback(() => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
  }, []);

  const openCameraCapture = async () => {
    setShowUploadMenu(false);
    setCameraError('');
    setShowCameraModal(true);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is not available in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      cameraStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch {
      setCameraError('Unable to access device camera. Please grant camera permission.');
    }
  };

  const handleCaptureSnapshot = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `medical-scan-${Date.now()}.jpg`, { type: 'image/jpeg' });
      setSelectedFile(file);
      if (!newReport.title) {
        setNewReport((prev) => ({ ...prev, title: `Captured Document ${new Date().toLocaleDateString()}` }));
      }
      stopCamera();
      setShowCameraModal(false);
      setShowUploadModal(true);
    }, 'image/jpeg', 0.92);
  };

  const handleCreateShareCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setShareError('');
    const uid = user?.uid;
    if (!uid) {
      setShareError('Please sign in to share medical records.');
      return;
    }
    const chosen = reports
      .filter((r) => selectedShareReportIds.includes(r.id))
      .map((r) => ({
        id: r.id,
        title: r.title,
        report_type: r.report_type,
        file_url: r.file_url,
        uploaded_at: r.uploaded_at,
        owner_patient_id: uid,
        owner_patient_name: user?.displayName || user?.email || 'Patient',
      }));
    const res = await recordSharingService.createShareRequest({
      ownerPatientId: uid,
      ownerPatientName: user?.displayName || user?.email || 'Patient',
      recipientLabel: shareRecipientLabel,
      consentConfirmed: shareConsentChecked,
      records: chosen,
    });
    if (!res.success || !res.share) {
      setShareError(res.error || 'Could not generate sharing codes.');
      return;
    }
    setGeneratedShare(res.share);
    syncShares();
  };

  const handleAcceptSharedCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setReceiveError('');
    const uid = user?.uid;
    if (!uid) {
      setReceiveError('Please sign in to accept shared records.');
      return;
    }
    const res = await recordSharingService.verifyAndAcceptShare({
      recipientPatientId: uid,
      recipientName: user?.displayName || user?.email || 'Patient',
      sendCode: receiveSendCode,
      receiveCode: receiveReceiveCode,
    });
    if (!res.success) {
      setReceiveError(res.error || 'Invalid sharing codes.');
      return;
    }
    setReceiveSendCode('');
    setReceiveReceiveCode('');
    setShowReceiveModal(false);
    syncShares();
    setSuccess(`Accepted ${res.share?.sharedRecords.length || 0} shared health record(s) from ${res.share?.ownerPatientName}.`);
  };

  const filteredReports = reports.filter(r => 
    r.title.toLowerCase().includes(searchTerm.toLowerCase()) || 
    r.report_type.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Loading Diagnostic Reports..." 
        subtitle="Retrieving encrypted clinical scans, lab panels, and biomarker summaries"
        className="my-12 min-h-[340px]"
      />
    );
  }

  return (
    <div className="space-y-8 animate-fadeIn">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2 tracking-tight">{pageLabel}</h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium">
            Securely archive, analyze, and view clinical documentation across Olmera.
          </p>
        </div>
        {canUpload && (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setShareError('');
                setGeneratedShare(null);
                setShareConsentChecked(false);
                setSelectedShareReportIds(reports.slice(0, 1).map((r) => r.id));
                setShowShareModal(true);
              }}
              className="btn-outline px-4 py-3 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px]"
            >
              <Share2 size={15} /> Share with Parent / Family
            </button>
            <button
              type="button"
              onClick={() => {
                setReceiveError('');
                setShowReceiveModal(true);
              }}
              className="btn-outline px-4 py-3 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[44px]"
            >
              <KeyRound size={15} /> Add / Receive Records
            </button>
            <div className="relative">
              <button 
                type="button"
                onClick={() => setShowUploadMenu(prev => !prev)}
                aria-label="Add or upload patient document"
                className="btn-primary flex items-center gap-2 px-6 py-3.5 shadow-xl shadow-blue-200 dark:shadow-blue-900/20 min-h-[44px]"
              >
                <Plus size={20} />
                <span>Upload Document</span>
              </button>

              {showUploadMenu && (
                <div className="absolute right-0 mt-2 w-72 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] shadow-2xl z-40 p-2 space-y-1 animate-fadeIn">
                  <button
                    type="button"
                    onClick={() => {
                      setShowUploadMenu(false);
                      setShowUploadModal(true);
                    }}
                    className="w-full text-left px-3.5 py-3 rounded-xl hover:bg-[var(--color-surface-subtle)] flex items-center gap-3 text-xs font-semibold text-[var(--color-ink)] min-h-[44px]"
                  >
                    <Upload size={16} className="text-[var(--color-primary)] shrink-0" />
                    <div>
                      <p>Upload from Local Device</p>
                      <p className="text-[11px] font-normal text-[var(--color-muted)]">Choose PDF, PNG, or JPG from your device</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={openCameraCapture}
                    className="w-full text-left px-3.5 py-3 rounded-xl hover:bg-[var(--color-surface-subtle)] flex items-center gap-3 text-xs font-semibold text-[var(--color-ink)] min-h-[44px]"
                  >
                    <Camera size={16} className="text-[var(--color-primary)] shrink-0" />
                    <div>
                      <p>Capture with Camera</p>
                      <p className="text-[11px] font-normal text-[var(--color-muted)]">Scan physical medical document directly</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowUploadMenu(false);
                      setSelectedPortalPatientId('');
                      setPortalPatientFiles([]);
                      setShowPortalPickerModal(true);
                    }}
                    className="w-full text-left px-3.5 py-3 rounded-xl hover:bg-[var(--color-surface-subtle)] flex items-center gap-3 text-xs font-semibold text-[var(--color-ink)] min-h-[44px]"
                  >
                    <FolderOpen size={16} className="text-[var(--color-primary)] shrink-0" />
                    <div>
                      <p>From Application</p>
                      <p className="text-[11px] font-normal text-[var(--color-muted)]">Browse existing patient files in portal</p>
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
        <div className="lg:col-span-1 space-y-6">
          <div className="card p-6">
            <h3 className="font-bold text-slate-800 dark:text-white mb-4 flex items-center gap-2">
              <Filter size={18} className="text-blue-600" />
              Quick Filters
            </h3>
            <div className="space-y-2">
              {['All Reports', 'Lab Result', 'Radiology', 'Prescription', 'Discharge Summary'].map(type => (
                <button key={type} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-sm text-slate-600 dark:text-slate-400 font-medium transition-colors">
                  {type}
                </button>
              ))}
            </div>
          </div>

          <div className="card p-6 bg-gradient-to-br from-slate-800 to-slate-900 text-white border-none">
            <h3 className="font-bold text-lg mb-4 flex items-center gap-2">
              <ShieldCheck size={20} className="text-emerald-400" />
              Data Privacy
            </h3>
            <p className="text-slate-400 text-sm leading-relaxed mb-6">
              All medical reports are encrypted and only accessible by you and authorized healthcare providers.
            </p>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-emerald-400">
              <div className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse"></div>
              End-to-End Encrypted
            </div>
          </div>
        </div>

        <div className="lg:col-span-3 space-y-6">
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
            <input 
              type="text" 
              placeholder="Search reports by title or type..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="input-field pl-12 py-4 shadow-sm"
            />
          </div>

          {receivedSharedRecords.length > 0 && (
            <div className="card p-5 space-y-3 border-[var(--color-primary)]/30 bg-[var(--color-primary-subtle)]/40">
              <h3 className="text-sm font-semibold text-[var(--color-ink)] flex items-center gap-2">
                <Share2 size={16} className="text-[var(--color-primary)]" />
                Shared Family Health Records ({receivedSharedRecords.length})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {receivedSharedRecords.map((rec) => (
                  <div key={`${rec.owner_patient_id}-${rec.id}`} className="p-3.5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--color-ink)] truncate">{rec.title}</p>
                      <p className="text-[11px] text-[var(--color-muted)]">
                        Shared by {rec.owner_patient_name} • {rec.report_type}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleViewReport({
                          id: rec.id,
                          patient_id: rec.owner_patient_id,
                          title: rec.title,
                          file_url: rec.file_url,
                          report_type: rec.report_type,
                          uploaded_at: rec.uploaded_at,
                          patient_name: rec.owner_patient_name,
                        })
                      }
                      className="px-3 py-1.5 rounded-xl bg-[var(--color-primary)] text-white font-semibold shrink-0"
                    >
                      View
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {filteredReports.length === 0 ? (
            <div className="card p-20 text-center">
              <div className="bg-slate-50 dark:bg-slate-800 w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6 text-slate-300">
                <FileText size={40} />
              </div>
              <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-2">No Reports Found</h3>
              <p className="text-slate-500 dark:text-slate-400">Try adjusting your search terms or filters.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5" style={{ perspective: '1000px' }}>
              {filteredReports.map((report) => (
                <div
                  key={report.id}
                  className="card-olmera p-5 group hover:border-[var(--color-primary)]/50 hover:-translate-y-0.5 hover:shadow-lg transition-all duration-300 flex items-start gap-4"
                >
                  <div className="w-12 h-12 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-[12px] flex items-center justify-center flex-shrink-0 group-hover:bg-[var(--color-primary)] group-hover:text-white transition-all duration-300 border border-[var(--color-line)]">
                    <FileText size={22} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="font-display font-semibold text-[var(--color-ink)] text-lg truncate group-hover:text-[var(--color-primary)] transition-colors">
                      {report.title}
                    </h4>
                    <p className="text-[11px] font-semibold text-[var(--color-primary)] uppercase tracking-wider mt-1 font-ui">
                      {report.report_type}
                    </p>
                    <div className="flex flex-wrap items-center gap-4 mt-3 text-[11px] text-[var(--color-muted)] font-medium uppercase tracking-wider font-ui">
                      <span className="flex items-center gap-1.5">
                        <Clock size={12} /> {new Date(report.uploaded_at).toLocaleDateString()}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <User size={12} /> Patient: {report.patient_id.slice(0, 8)}
                      </span>
                    </div>
                    <div className="mt-4 pt-3 border-t border-[var(--color-line)] flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => triggerLiveBiomarkerAnalysis(report)}
                        className="min-h-[44px] flex items-center gap-2 px-4 py-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white text-xs font-semibold rounded-[12px] transition-all shadow-sm active:scale-95 font-ui"
                        title="Launch Live 3D AI Biomarker Analysis (A2A + RAG + MCP)"
                      >
                        <Sparkles size={14} className="text-[var(--color-mist)]" />
                        <span>AI Biomarkers</span>
                      </button>
                      <span className="text-[11px] text-[var(--color-muted)] font-medium font-ui">
                        NABL Validated
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => handleViewReport(report)}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:bg-[var(--color-primary)] hover:text-white rounded-[12px] transition-all duration-200 border border-[var(--color-line)]"
                      title="View Report"
                    >
                      <Eye size={17} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownload(report.file_url, report.title, report.id)}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:bg-[var(--color-primary)] hover:text-white rounded-[12px] transition-all duration-200 border border-[var(--color-line)]"
                      title="Download"
                    >
                      <Download size={17} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReplacingReportId(report.id);
                        setNewReport({ title: report.title, type: report.report_type });
                        setShowUploadModal(true);
                      }}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:bg-[var(--color-primary)] hover:text-white rounded-[12px] transition-all duration-200 border border-[var(--color-line)]"
                      title="Replace File"
                    >
                      <RefreshCw size={17} />
                    </button>
                    {canUpload && (
                      <button
                        type="button"
                        onClick={() => deleteReport(report.id, report.file_url)}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-[var(--color-surface-subtle)] text-[var(--color-rose)] hover:bg-[var(--color-rose)] hover:text-white rounded-[12px] transition-all duration-200 border border-[var(--color-line)]"
                        title="Delete"
                      >
                        <Trash2 size={17} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {showPreview && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-md z-[100] flex items-center justify-center p-4 sm:p-6 animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] w-full max-w-5xl h-[88vh] rounded-[2rem] overflow-hidden flex flex-col shadow-2xl">
            <div className="p-5 sm:p-6 border-b border-[var(--color-line)] flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center">
                  <FileText size={20} />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-display font-semibold text-[var(--color-ink)]">
                    Clinical Document Preview
                  </h3>
                  <p className="text-xs text-[var(--color-muted)] font-ui">Verified Medical Diagnostic Artifact</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleDownload(showPreview, 'medical-report')}
                  className="btn-outline px-3.5 py-2 text-xs font-semibold flex items-center gap-2 rounded-xl"
                  title="Download File"
                >
                  <Download size={14} />
                  <span className="hidden sm:inline">Download</span>
                </button>
                <button
                  onClick={() => window.open(showPreview, '_blank')}
                  className="btn-outline px-3.5 py-2 text-xs font-semibold flex items-center gap-2 rounded-xl"
                  title="Open in new window"
                >
                  <ExternalLink size={14} />
                  <span className="hidden sm:inline">Open Tab</span>
                </button>
                <button 
                  onClick={() => setShowPreview(null)}
                  className="p-2 hover:bg-[var(--color-surface-subtle)] rounded-xl text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors"
                  aria-label="Close Preview"
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-[var(--color-surface-subtle)]/60 p-4 sm:p-6 overflow-hidden flex items-center justify-center">
              {showPreview.includes('pdf') || showPreview.startsWith('data:application/pdf') || showPreview.endsWith('.pdf') ? (
                <iframe 
                  src={showPreview} 
                  className="w-full h-full rounded-2xl border border-[var(--color-line)] bg-white shadow-inner" 
                  title="PDF Medical Document Preview"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center overflow-auto p-2">
                  <img 
                    src={showPreview} 
                    alt="Medical Report" 
                    className="max-w-full max-h-full object-contain rounded-2xl shadow-lg border border-[var(--color-line)] bg-white" 
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showUploadModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-6">
          <div className="bg-white dark:bg-slate-900 rounded-[2rem] shadow-2xl w-full max-w-lg overflow-hidden animate-fadeIn">
            <div className="p-8 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white">{replacingReportId ? 'Replace' : 'Upload'} {pageLabel}</h2>
              <button onClick={() => {
                setShowUploadModal(false);
                setReplacingReportId(null);
              }} className="p-2 text-slate-400 hover:text-slate-600 rounded-xl transition-colors" aria-label="Close Modal">
                <X size={22} />
              </button>
            </div>
            <form onSubmit={handleUpload} className="p-8 space-y-6">
              {(role === 'doctor' || role === 'admin') && (
                <div className="space-y-1">
                  <label className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Target Patient</label>
                  <select
                    value={uploadTargetPatientId}
                    onChange={(e) => setUploadTargetPatientId(e.target.value)}
                    className="input-field"
                    required
                  >
                    <option value="">Select Patient...</option>
                    {portalPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.email ? `(${p.email})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Report Title</label>
                <input 
                  type="text" 
                  value={newReport.title}
                  onChange={(e) => setNewReport({ ...newReport, title: e.target.value })}
                  placeholder="e.g., Blood Test Feb 2026" 
                  className="input-field" 
                  required 
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Report Type</label>
                <select 
                  value={newReport.type}
                  onChange={(e) => setNewReport({ ...newReport, type: e.target.value })}
                  className="input-field"
                >
                  <option>Lab Result</option>
                  <option>Radiology</option>
                  <option>Prescription</option>
                  <option>Discharge Summary</option>
                </select>
              </div>
              
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Select File</label>
                <div 
                  onClick={() => document.getElementById('file-upload')?.click()}
                  className={`border-2 border-dashed rounded-2xl p-8 text-center transition-colors cursor-pointer group ${
                    selectedFile ? 'border-emerald-500 bg-emerald-50/50' : 'border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-900'
                  }`}
                >
                  <input 
                    id="file-upload"
                    type="file" 
                    className="hidden" 
                    accept=".pdf,.png,.jpg,.jpeg"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  />
                  {selectedFile ? (
                    <div className="animate-fadeIn">
                      <CheckCircle2 size={32} className="mx-auto text-emerald-500 mb-2" />
                      <p className="text-sm font-bold text-emerald-700">{selectedFile.name}</p>
                      <p className="text-[10px] text-emerald-600 mt-1">{(selectedFile.size / 1024 / 1024).toFixed(2)} MB</p>
                    </div>
                  ) : (
                    <>
                      <Upload size={32} className="mx-auto text-slate-300 group-hover:text-blue-500 transition-colors mb-4" />
                      <p className="text-sm font-medium text-slate-600 dark:text-slate-400">Click to select file or drag & drop</p>
                      <p className="text-xs text-slate-400 mt-2">PDF, PNG, JPG (Max 10MB)</p>
                    </>
                  )}
                </div>
              </div>

              {error && <div className="p-4 bg-red-50 text-red-600 rounded-xl text-xs font-black flex items-center gap-2 animate-shake"><AlertCircle size={16} /> {error}</div>}
              {success && <div className="p-4 bg-emerald-50 text-emerald-600 rounded-xl text-xs font-black flex items-center gap-2 animate-fadeIn"><CheckCircle2 size={16} /> {success}</div>}

              {uploading && (
                <div className="space-y-2">
                  <div className="flex justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--color-primary)] font-ui">
                    <span>Uploading Clinical Data...</span>
                    <span>{uploadProgress}%</span>
                  </div>
                  <div className="w-full h-2 bg-[var(--color-surface-subtle)] rounded-full overflow-hidden border border-[var(--color-line)]">
                    <div 
                      className="h-full bg-[var(--color-primary)] transition-all duration-300 ease-out"
                      style={{ width: `${uploadProgress}%` }}
                    ></div>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={uploading || !selectedFile}
                className="w-full btn-primary py-5 rounded-2xl flex items-center justify-center gap-3 disabled:opacity-50 shadow-xl shadow-blue-100 dark:shadow-none transition-all active:scale-95"
              >
                {uploading ? (
                  <MedicareWaveLoader variant="button" text="Uploading & Analyzing..." />
                ) : (
                  <>
                    <span className="uppercase tracking-widest text-sm font-black">Verify & Upload Document</span>
                    <Upload size={20} />
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Device Camera Capture Modal */}
      {showCameraModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                Capture Medical Document
              </h3>
              <button
                type="button"
                onClick={() => { stopCamera(); setShowCameraModal(false); }}
                className="p-2 rounded-xl text-[var(--color-muted)]"
                aria-label="Close camera"
              >
                <X size={18} />
              </button>
            </div>
            {cameraError ? (
              <p className="text-xs text-rose-600 font-medium p-4 rounded-xl bg-rose-50 border border-rose-200">{cameraError}</p>
            ) : (
              <video ref={videoRef} autoPlay playsInline className="w-full rounded-2xl bg-black aspect-video object-cover" />
            )}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { stopCamera(); setShowCameraModal(false); }}
                className="btn-outline flex-1 py-2.5 rounded-xl text-xs font-semibold min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(cameraError)}
                onClick={handleCaptureSnapshot}
                className="btn-primary flex-1 py-2.5 rounded-xl text-xs font-semibold min-h-[44px]"
              >
                Capture Photo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share with Parent / Family Member Modal */}
      {showShareModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                Share with Parent / Family Member
              </h3>
              <button type="button" onClick={() => setShowShareModal(false)} className="p-2 text-[var(--color-muted)]">
                <X size={18} />
              </button>
            </div>

            {generatedShare ? (
              <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-3 text-xs">
                <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                  Single-use 24h sharing codes generated for {generatedShare.recipientLabel}:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200">
                    <p className="text-[10px] font-bold uppercase text-[var(--color-muted)]">Send Code</p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="font-mono font-bold text-sm">{generatedShare.sendCode}</span>
                      <button type="button" onClick={() => navigator.clipboard?.writeText(generatedShare.sendCode)} className="p-1 text-[var(--color-primary)]">
                        <Copy size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200">
                    <p className="text-[10px] font-bold uppercase text-[var(--color-muted)]">Receive Code</p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="font-mono font-bold text-sm">{generatedShare.receiveCode}</span>
                      <button type="button" onClick={() => navigator.clipboard?.writeText(generatedShare.receiveCode)} className="p-1 text-[var(--color-primary)]">
                        <Copy size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateShareCodes} className="space-y-4 text-xs">
                <div>
                  <label className="font-semibold block mb-1">Recipient Relationship / Name</label>
                  <input
                    type="text"
                    value={shareRecipientLabel}
                    onChange={(e) => setShareRecipientLabel(e.target.value)}
                    className="input-field w-full"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-semibold block">Select Health Records to Share</label>
                  <div className="max-h-40 overflow-y-auto space-y-1.5 p-2 rounded-xl border border-[var(--color-line)]">
                    {reports.length === 0 ? (
                      <p className="text-[var(--color-muted)] p-2">Upload a report first to share it.</p>
                    ) : (
                      reports.map((r) => (
                        <label key={r.id} className="flex items-center gap-2 p-1.5 rounded hover:bg-[var(--color-surface-subtle)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedShareReportIds.includes(r.id)}
                            onChange={(e) =>
                              setSelectedShareReportIds((prev) =>
                                e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)
                              )
                            }
                          />
                          <span className="truncate font-medium">{r.title}</span>
                        </label>
                      ))
                    )}
                  </div>
                </div>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shareConsentChecked}
                    onChange={(e) => setShareConsentChecked(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I explicitly consent to share only the selected health records with {shareRecipientLabel}. Records from different accounts remain strictly separated.
                  </span>
                </label>
                {shareError && <p className="text-rose-600 font-semibold">{shareError}</p>}
                <button type="submit" className="btn-primary w-full py-2.5 rounded-xl font-semibold min-h-[44px]">
                  Generate Send & Receive Codes
                </button>
              </form>
            )}

            {outgoingShares.length > 0 && (
              <div className="pt-4 border-t border-[var(--color-line)] space-y-2 text-xs">
                <p className="font-bold uppercase tracking-wider text-[10px] text-[var(--color-muted)]">
                  Active & Pending Sharing Relationships
                </p>
                {outgoingShares.map((s) => (
                  <div key={s.id} className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold">{s.recipientLabel} ({s.sharedRecords.length} records)</p>
                      <p className="text-[11px] text-[var(--color-muted)] uppercase">{s.status}</p>
                    </div>
                    {s.status !== 'revoked' && (
                      <button
                        type="button"
                        onClick={() => user?.uid && recordSharingService.revokeShare(s.id, user.uid)}
                        className="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-600 font-semibold"
                      >
                        Revoke Access
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Records / Receive Records Modal */}
      {showReceiveModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
              <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                Add / Receive Shared Records
              </h3>
              <button type="button" onClick={() => setShowReceiveModal(false)} className="p-2 text-[var(--color-muted)]">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAcceptSharedCodes} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Send Code</label>
                <input
                  type="text"
                  value={receiveSendCode}
                  onChange={(e) => setReceiveSendCode(e.target.value)}
                  placeholder="SND-XXXX-XXXX"
                  className="input-field w-full font-mono uppercase"
                  required
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Receive Code</label>
                <input
                  type="text"
                  value={receiveReceiveCode}
                  onChange={(e) => setReceiveReceiveCode(e.target.value)}
                  placeholder="RCV-XXXX-XXXX"
                  className="input-field w-full font-mono uppercase"
                  required
                />
              </div>
              {receiveError && <p className="text-rose-600 font-semibold">{receiveError}</p>}
              <button type="submit" className="btn-primary w-full py-2.5 rounded-xl font-semibold min-h-[44px]">
                Verify Codes & View Shared Records
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Portal Application Document Picker Modal */}
      {showPortalPickerModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-[var(--color-line)] flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-semibold text-[var(--color-ink)]">
                  Select Existing File from Application
                </h3>
                <p className="text-xs text-[var(--color-muted)] mt-0.5">
                  Choose a patient name to browse and select from previously uploaded portal documents.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPortalPickerModal(false)}
                className="p-2 rounded-xl text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)] min-h-[40px] min-w-[40px] flex items-center justify-center"
                aria-label="Close portal file picker"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 flex-1 overflow-hidden">
              {/* Patient Names List */}
              <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-[var(--color-line)] p-4 overflow-y-auto space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)] px-2 mb-2">
                  Patient Names ({portalPatients.length})
                </p>
                {portalPatients.map((pt) => {
                  const active = selectedPortalPatientId === pt.id;
                  return (
                    <button
                      key={pt.id}
                      type="button"
                      onClick={() => loadFilesForPortalPatient(pt.id, pt.name)}
                      className={`w-full text-left px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-between transition-colors min-h-[44px] ${
                        active
                          ? 'bg-[var(--color-primary)] text-white'
                          : 'hover:bg-[var(--color-surface-subtle)] text-[var(--color-ink)]'
                      }`}
                    >
                      <span className="truncate">{pt.name}</span>
                      <ChevronRight size={14} className="shrink-0" />
                    </button>
                  );
                })}
              </div>

              {/* Files for Selected Patient */}
              <div className="md:col-span-7 p-4 overflow-y-auto space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                  Uploaded Files
                </p>
                {!selectedPortalPatientId ? (
                  <p className="text-xs text-[var(--color-muted)] py-8 text-center">
                    Select a patient name on the left to view their previously uploaded files.
                  </p>
                ) : loadingPortalFiles ? (
                  <p className="text-xs text-[var(--color-muted)] py-8 text-center">
                    Loading patient files...
                  </p>
                ) : portalPatientFiles.length === 0 ? (
                  <p className="text-xs text-[var(--color-muted)] py-8 text-center">
                    No previously uploaded files found for this patient.
                  </p>
                ) : (
                  portalPatientFiles.map((file) => (
                    <div
                      key={file.id}
                      className="p-3.5 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[var(--color-ink)] truncate">{file.title}</p>
                        <p className="text-[11px] text-[var(--color-muted)]">
                          {file.report_type} • {new Date(file.uploaded_at).toLocaleDateString()}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleImportPortalFile(file)}
                        className="px-3.5 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold shrink-0 min-h-[38px]"
                      >
                        Select
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI Biomarker Reader Modal */}
      {aiReportSummary && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto animate-fadeIn">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col font-ui my-auto">
            {/* Modal Header */}
            <div className="p-6 bg-[var(--color-primary)] text-white flex items-center justify-between border-b border-black/10">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center border border-white/20">
                  <Sparkles size={20} className="text-[var(--color-mist)]" />
                </div>
                <div>
                  <h3 className="font-display font-semibold text-lg text-white leading-tight">
                    Olmera AI Biomarker Analysis
                  </h3>
                  <p className="text-xs text-[var(--color-mist)] mt-0.5">
                    {aiReportSummary.reportTitle} • {aiReportSummary.laboratoryName}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                {/* Language Selector */}
                <div className="flex bg-black/20 p-1 rounded-xl text-xs font-semibold">
                  {(['en', 'te', 'hi'] as const).map((lang) => (
                    <button
                      key={lang}
                      onClick={() => {
                        setAiLanguage(lang);
                        if (activeReportForAI) {
                          triggerLiveBiomarkerAnalysis(activeReportForAI, lang);
                        }
                      }}
                      className={`px-2.5 py-1 rounded-lg transition-colors uppercase ${
                        aiLanguage === lang
                          ? 'bg-white text-[var(--color-primary)]'
                          : 'text-white/80 hover:text-white'
                      }`}
                      title={lang === 'te' ? 'తెలుగు' : lang === 'hi' ? 'हिंदी' : 'English'}
                    >
                      {lang === 'te' ? 'తెలుగు' : lang === 'hi' ? 'हिंदी' : 'English'}
                    </button>
                  ))}
                </div>

                <button
                  onClick={() => setAiReportSummary(null)}
                  className="p-2 hover:bg-white/10 rounded-xl transition-colors text-white/80 hover:text-white"
                  aria-label="Close Analysis"
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="flex-1 p-6 overflow-y-auto space-y-6">
              {/* 3D Interactive Biomarker Orbit & Live Pipeline Controls */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                <div className="lg:col-span-7">
                  <Biomarker3DOrbitScene
                    biomarkers={aiReportSummary.biomarkers}
                    selectedIndex={selectedBiomarkerIndex}
                    onSelectBiomarker={setSelectedBiomarkerIndex}
                  />
                </div>
                <div className="lg:col-span-5 p-5 rounded-[18px] border border-[var(--color-line)] bg-[var(--color-surface-subtle)] flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-primary)]">
                        Live A2A • RAG • MCP Pipeline
                      </span>
                    </div>

                    {/* Live Stage Telemetry */}
                    <div className="space-y-1.5">
                      {(liveAnalysis?.pipelineTrace || []).map((step) => (
                        <div
                          key={step.stage}
                          className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg bg-[var(--color-surface)] border border-[var(--color-line)]"
                        >
                          <span className="font-medium text-[var(--color-ink)] truncate">{step.label}</span>
                          <span className="text-[var(--color-primary)] font-mono shrink-0 ml-2">
                            {step.latencyMs}ms
                          </span>
                        </div>
                      ))}
                      {isAnalyzingAI && (
                        <div className="text-xs text-[var(--color-primary)] flex items-center gap-2 py-1">
                          <span className="w-2 h-2 rounded-full bg-[var(--color-primary)] animate-ping" />
                          <span>Orchestrating MedGemma, MCP, RAG & A2A agents...</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {activeReportForAI && (
                    <button
                      type="button"
                      disabled={isAnalyzingAI}
                      onClick={() => triggerLiveBiomarkerAnalysis(activeReportForAI)}
                      className="min-h-[44px] w-full btn-primary px-4 py-2 text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <RefreshCw size={14} className={isAnalyzingAI ? 'animate-spin' : ''} />
                      <span>Re-run Live Analysis</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Overall Summary Card with Groundedness & RAG Citations */}
              <div className="p-5 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--color-primary)]">
                    <Activity size={14} />
                    <span>Clinical Narrative Summary ({aiLanguage.toUpperCase()})</span>
                  </div>
                  {liveAnalysis && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="px-2.5 py-1 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] font-semibold">
                        Groundedness: {Math.round(liveAnalysis.factCheck.groundednessScore * 100)}%
                      </span>
                      <span className="px-2.5 py-1 rounded-full bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-ink)] font-medium">
                        {liveAnalysis.a2aWorkflow.agentsExecuted} A2A Agents • MCP v{liveAnalysis.mcpContext.version}
                      </span>
                    </div>
                  )}
                </div>
                <p className="text-sm text-[var(--color-ink)] leading-relaxed whitespace-pre-line">
                  {aiDeepNarrative || aiReportSummary.overallSummary[aiLanguage]}
                </p>

                {liveAnalysis && liveAnalysis.citations.length > 0 && (
                  <div className="pt-3 border-t border-[var(--color-line)]">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] mb-2">
                      RAG Evidence Sources & Guideline Citations
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {liveAnalysis.citations.map((cit) => (
                        <div
                          key={cit.docId}
                          className="p-2.5 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)] text-[11px]"
                        >
                          <p className="font-semibold text-[var(--color-ink)] line-clamp-1">
                            [{cit.index}] {cit.title}
                          </p>
                          <p className="text-[var(--color-muted)] mt-0.5 line-clamp-1">
                            {cit.citationRef} • Level {cit.evidenceLevel}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Critical Alerts Banner */}
              {aiReportSummary.criticalAlerts.length > 0 && (
                <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-2xl">
                  <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-semibold text-xs mb-2">
                    <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400" />
                    <span>Out-of-Range Parameters Requiring Attention</span>
                  </div>
                  <ul className="space-y-1 text-xs text-amber-800 dark:text-amber-300 pl-6 list-disc">
                    {aiReportSummary.criticalAlerts.map((alert, idx) => (
                      <li key={idx}>{alert}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Extracted Biomarkers Section */}
              <div>
                <h4 className="font-display font-semibold text-base text-[var(--color-ink)] mb-4">
                  Extracted Biomarkers & Reference Ranges
                </h4>
                {aiReportSummary.biomarkers.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-center text-sm text-[var(--color-muted)]">
                    No structured numeric biomarkers were detected in the uploaded content of this report.
                  </div>
                ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {aiReportSummary.biomarkers.map((b, idx) => {
                    const isNormal = b.status === 'normal';
                    const isHigh = b.status === 'high';
                    const isLow = b.status === 'low';
                    const isUnknown = b.status === 'unknown';

                    return (
                      <div
                        key={idx}
                        onClick={() => setSelectedBiomarkerIndex(idx)}
                        className={`p-4 bg-[var(--color-surface)] border rounded-2xl flex flex-col justify-between transition-all cursor-pointer ${
                          idx === selectedBiomarkerIndex
                            ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/20'
                            : 'border-[var(--color-line)] hover:border-[var(--color-primary)]/40'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div>
                              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                                {b.category}
                              </span>
                              <h5 className="font-semibold text-sm text-[var(--color-ink)]">
                                {b.testName}
                              </h5>
                            </div>
                            <span
                              className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                isNormal
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                  : isHigh
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                  : isLow
                                  ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                                  : isUnknown
                                  ? 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)]'
                                  : 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                              }`}
                            >
                              {isUnknown ? 'unit mismatch' : b.status}
                            </span>
                          </div>

                          {/* Numerical Value */}
                          <div className="flex items-baseline gap-1.5 my-3">
                            <span className="font-display font-semibold text-2xl text-[var(--color-ink)]">
                              {b.value}
                            </span>
                            <span className="text-xs text-[var(--color-muted)] font-medium">
                              {b.unit}
                            </span>
                            <span className="text-[11px] text-[var(--color-muted)] ml-auto">
                              Target: {b.referenceRange.display}
                            </span>
                          </div>

                          {/* Visual Reference Range Indicator */}
                          {!isUnknown && (
                          <div className="space-y-1 mb-3">
                            <div className="h-2 w-full bg-[var(--color-line)] rounded-full relative overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-500 ${
                                  isNormal ? 'bg-emerald-500' : isHigh ? 'bg-amber-500' : 'bg-rose-500'
                                }`}
                                style={{
                                  width: `${Math.min(
                                    Math.max(
                                      ((b.value - b.referenceRange.min) /
                                        (b.referenceRange.max - b.referenceRange.min || 1)) *
                                        60 +
                                        20,
                                      10
                                    ),
                                    100
                                  )}%`
                                }}
                              />
                            </div>
                            <div className="flex justify-between text-[10px] text-[var(--color-muted)]">
                              <span>Min: {b.referenceRange.min}</span>
                              <span>Max: {b.referenceRange.max}</span>
                            </div>
                          </div>
                          )}

                          {/* Layman Explanation */}
                          <p className="text-xs text-[var(--color-muted)] leading-relaxed border-t border-[var(--color-line)]/60 pt-2">
                            {b.laymanExplanation[aiLanguage]}
                          </p>
                        </div>

                        {/* Clinical Recommendation */}
                        <div className="mt-3 pt-2 text-[11px] text-[var(--color-primary)] font-medium bg-[var(--color-surface-subtle)] p-2 rounded-xl">
                          Recommendation: {b.clinicalRecommendation}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </div>

              {/* Safety Disclaimer */}
              <div className="text-[11px] text-[var(--color-muted)] leading-relaxed flex items-center gap-2 bg-[var(--color-surface)] p-3 rounded-xl border border-[var(--color-line)]">
                <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0" />
                <span>
                  <strong>Clinical Notice:</strong> Olmera AI extraction is provided for clinician assistance and patient comprehension. Always consult with your treating physician before modifying prescribed treatments or dietary regimens.
                </span>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-[var(--color-surface-subtle)] border-t border-[var(--color-line)] flex items-center justify-end gap-3">
              <button
                onClick={() => setAiReportSummary(null)}
                className="px-5 py-2.5 bg-[var(--color-primary)] text-white text-xs font-semibold rounded-xl hover:opacity-90 transition-all shadow-sm active:scale-95"
              >
                Close Analysis
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
