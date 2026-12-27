/**
 * Olmera Healthcare - Multilingual AI Healthcare Assistant Service
 * 
 * Languages: English, Telugu (తెలుగు), Hindi (हिंदी)
 * Modalities: Natural text and Web Speech voice synthesis/recognition
 * Safety: Mandatory emergency evaluation before any standard AI generation.
 */

import { evaluateEmergency, EmergencyEvaluation } from './emergencyTriage';
import { OPEN_PROFILE_EDIT_FLAG } from '../storage/avatarUpload';
import { getOrCreateCsrfToken } from '../security/securityControls';

export type AssistantLanguage = 'en' | 'te' | 'hi';

export interface PlatformAssistantAction {
  type: 'navigate' | 'toggle_theme';
  target?: string;
  label: string;
  editProfile?: boolean;
}

export interface AssistantMessage {
  id: string;
  sender: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  language: AssistantLanguage;
  isEmergencyAlert?: boolean;
  emergencyData?: EmergencyEvaluation;
  suggestedActions?: string[];
  sourceCitations?: string[];
  action?: PlatformAssistantAction;
}

export interface PatientHealthContext {
  patientName: string;
  activeConditions?: string[];
  currentMedications?: string[];
  recentBiomarkers?: string[];
  restingBloodPressure?: string;
  bloodGlucose?: string;
}

const PLATFORM_INTENTS: Array<{
  pattern: RegExp;
  action: (role?: string) => PlatformAssistantAction;
  reply: string;
}> = [
  {
    pattern: /\b(edit|change|update|upload)\s+(my\s+)?(profile|photo|picture|avatar|age|dob|blood\s*group|emergency\s*contact)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-profile' : 'patient-profile',
      label: 'Open Edit Profile',
      editProfile: true,
    }),
    reply: 'Opening your Profile page in Edit mode so you can update your photo, age, and personal details.',
  },
  {
    pattern: /\b(my\s+)?profile\b|\baccount\s+details\b|\bpatient\s+id\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-profile' : 'patient-profile',
      label: 'Open My Profile',
    }),
    reply: 'Opening your Profile page.',
  },
  {
    pattern: /\b(settings?|system\s+config(urations?)?|preferences|alert\s+protocols?|vault\s+security)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-settings' : 'settings',
      label: 'Open System Configurations',
    }),
    reply: 'Opening System Configurations.',
  },
  {
    pattern: /\b(book|schedule|new)\s+(an?\s+)?(appointment|visit|consultation|opd)\b/i,
    action: () => ({ type: 'navigate', target: 'hospitals', label: 'Book Appointment' }),
    reply: 'Opening Network Hospitals so you can choose a department, specialist, and slot to book.',
  },
  {
    pattern: /\b(my\s+)?(appointments?|visits?|upcoming\s+visits?)\b/i,
    action: () => ({ type: 'navigate', target: 'patient-appointments', label: 'Open My Appointments' }),
    reply: 'Opening My Appointments.',
  },
  {
    pattern: /\b(find|search|show)\s+(a\s+)?(doctor|specialist|cardiologist|neurologist|dermatologist|orthopedic|physician)\b/i,
    action: () => ({ type: 'navigate', target: 'patient-find-doctor', label: 'Find Specialist' }),
    reply: 'Opening Find Specialist so you can search verified Olmera doctors.',
  },
  {
    pattern: /\b(prescriptions?|medications?|medicines?|rx|pill\s+schedule|medication\s+schedule)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-prescriptions' : 'patient-prescriptions',
      label: 'Open Prescriptions',
    }),
    reply: 'Opening Prescriptions & Medication Schedule.',
  },
  {
    pattern: /\b(lab\s+reports?|medical\s+reports?|health\s+records?|reports?|records?|diagnostics?)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-diagnostics' : 'patient-medical-reports',
      label: 'Open Lab & Medical Reports',
    }),
    reply: 'Opening Lab & Medical Reports.',
  },
  {
    pattern: /\b(billing|bills?|invoices?|payments?|receipts?)\b/i,
    action: () => ({ type: 'navigate', target: 'patient-billing', label: 'Open Billing & Records' }),
    reply: 'Opening Billing & Records.',
  },
  {
    pattern: /\b(care\s+team\s+chat|team\s+chat|message\s+(my\s+)?doctor|chat\s+with\s+doctor)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-team-chat' : 'patient-team-chat',
      label: 'Open Care Team Chat',
    }),
    reply: 'Opening Care Team Chat.',
  },
  {
    pattern: /\b(support|concierge|help\s+desk|contact\s+support)\b/i,
    action: () => ({ type: 'navigate', target: 'patient-support', label: 'Open Care Concierge' }),
    reply: 'Opening Care Concierge Support.',
  },
  {
    pattern: /\b(notifications?|alerts?|updates?)\b/i,
    action: (role) => ({
      type: 'navigate',
      target: role === 'doctor' ? 'doctor-notifications' : 'patient-notifications',
      label: 'Open Notifications',
    }),
    reply: 'Opening Notifications.',
  },
  {
    pattern: /\b(map|nearby|gps|hospitals?\s+near\s+me|clinics?\s+near\s+me)\b/i,
    action: () => ({ type: 'navigate', target: 'patient-location-map', label: 'Open Nearby Map' }),
    reply: 'Opening the Healthcare GPS Map for nearby hospitals and clinics.',
  },
  {
    pattern: /\b(dark\s+mode|light\s+mode|toggle\s+theme|switch\s+theme|parchment)\b/i,
    action: () => ({ type: 'toggle_theme', label: 'Toggle Theme' }),
    reply: 'Switching the display theme now.',
  },
  {
    pattern: /\b(dashboard|home\s+page|go\s+home|overview)\b/i,
    action: () => ({ type: 'navigate', target: 'dashboard', label: 'Open Dashboard' }),
    reply: 'Navigating to your Dashboard.',
  },
];

const PLATFORM_DOMAIN_KEYWORDS =
  /\b(olmera|portal|profile|photo|picture|avatar|age|settings?|config|patient\s*id|appointment|book|visit|doctor|specialist|hospital|clinic|prescription|medication|medicine|rx|lab|report|record|billing|invoice|payment|chat|team\s*chat|message|support|concierge|notification|alert|map|nearby|gps|theme|dark|light|password|security|login|logout|dashboard|feature|how\s+do\s+i|where\s+is|help|symptom|emergency|ambulance|108)\b/i;

const PLATFORM_SYSTEM_INSTRUCTION =
  'You are Olmera Platform Assistant. You ONLY answer questions about the Olmera Healthcare platform features, navigation, and operations ' +
  '(Dashboard, Appointments, Booking, Find Specialist, Hospitals, Prescriptions, Lab & Medical Reports, Billing, Care Team Chat, Care Concierge, ' +
  'Notifications, My Profile for editing personal info/age/photo, and System Configurations for read-only profile summary, Patient ID system, Alert Protocols, and Vault Security). ' +
  'Keep replies under 80 words, clear, friendly, and actionable. ' +
  'If the user asks anything unrelated to Olmera platform features or healthcare portal operations, politely refuse and list 3 things you can help with inside Olmera.';

export function detectPlatformAction(
  userInput: string,
  role?: string
): { action: PlatformAssistantAction; reply: string } | null {
  const clean = userInput.trim();
  if (!clean) return null;
  for (const intent of PLATFORM_INTENTS) {
    if (intent.pattern.test(clean)) {
      return { action: intent.action(role), reply: intent.reply };
    }
  }
  return null;
}

export function triggerPlatformAction(
  action: PlatformAssistantAction,
  setView?: (view: any) => void,
  onToggleTheme?: () => void
): void {
  if (action.type === 'toggle_theme') {
    onToggleTheme?.();
    return;
  }
  if (action.type === 'navigate' && action.target) {
    if (action.editProfile && typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem(OPEN_PROFILE_EDIT_FLAG, '1');
      } catch {
        // ignore storage access issues
      }
    }
    if (setView) {
      setView(action.target);
    } else if (typeof window !== 'undefined' && (window as any).setView) {
      (window as any).setView(action.target);
    }
  }
}

async function callPlatformLlm(query: string, role?: string): Promise<string | null> {
  if (typeof fetch === 'undefined') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('/api/llm', {
      method: 'POST',
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': getOrCreateCsrfToken(),
      },
      body: JSON.stringify({
        provider: 'nvidia',
        prompt: `User role: ${role || 'patient'}. Question: ${query}`,
        systemInstruction: PLATFORM_SYSTEM_INSTRUCTION,
        temperature: 0.1,
        maxTokens: 220,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = String(data?.text || data?.content || data?.reply || '').trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function processAssistantQuery(
  userInput: string,
  language: AssistantLanguage = 'en',
  _patientContext?: PatientHealthContext,
  _conversationHistory: unknown[] = [],
  role?: string
): Promise<AssistantMessage> {
  const timestamp = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const trimmed = userInput.trim();

  // 1. Mandatory Emergency Red-Flag Triage
  const emergencyCheck = evaluateEmergency(trimmed);
  if (emergencyCheck.isEmergency) {
    return {
      id: `msg-${Date.now()}`,
      sender: 'assistant',
      text: emergencyCheck.guidanceText[language] || emergencyCheck.guidanceText.en,
      timestamp,
      language,
      isEmergencyAlert: true,
      emergencyData: emergencyCheck,
      suggestedActions: [
        'Call 108 Emergency Ambulance',
        'Open Nearby Map',
      ],
    };
  }

  // 2. Direct Natural-Language Platform Action Execution
  const matched = detectPlatformAction(trimmed, role);
  if (matched) {
    return {
      id: `msg-${Date.now()}`,
      sender: 'assistant',
      text: matched.reply,
      timestamp,
      language,
      action: matched.action,
      suggestedActions: [
        'Edit my profile',
        'Book an appointment',
        'Open prescriptions',
      ],
    };
  }

  // 3. Strict Platform-Only Guard: politely decline off-topic prompts
  if (!PLATFORM_DOMAIN_KEYWORDS.test(trimmed)) {
    return {
      id: `msg-${Date.now()}`,
      sender: 'assistant',
      text:
        'I only assist with Olmera Healthcare platform features and operations. Try asking me to open or guide you through Appointments, My Profile, System Configurations, Prescriptions, Lab Reports, Billing, or Care Team Chat.',
      timestamp,
      language,
      suggestedActions: [
        'Edit my profile',
        'Book an appointment',
        'Open lab reports',
      ],
    };
  }

  // 4. LLM-powered response strictly scoped to Olmera platform features
  const llmReply = await callPlatformLlm(trimmed, role);
  if (llmReply) {
    return {
      id: `msg-${Date.now()}`,
      sender: 'assistant',
      text: llmReply,
      timestamp,
      language,
      suggestedActions: [
        'Open my profile',
        'Open settings',
        'Book an appointment',
      ],
      sourceCitations: ['Olmera Platform LLM Assistant'],
    };
  }

  // 5. Deterministic platform-only fallback when /api/llm is offline/unconfigured
  return {
    id: `msg-${Date.now()}`,
    sender: 'assistant',
    text:
      'I can help you navigate and use Olmera directly. Say short commands like "edit my profile", "book appointment", "my prescriptions", "lab reports", "billing", "care team chat", "open settings", or "dark mode".',
    timestamp,
    language,
    suggestedActions: [
      'Edit my profile',
      'My prescriptions',
      'Open settings',
    ],
  };
}
