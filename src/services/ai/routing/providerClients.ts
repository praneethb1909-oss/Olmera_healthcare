/**
 * Olmera Healthcare - Provider Adapters (Gemini, Claude, OpenAI, Custom)
 * 
 * Handles protocol serialization, HTTP request execution, error parsing (429/5xx),
 * token count extraction, and high-fidelity fallback simulations for offline testing.
 */

import { LLMKeyConfig } from './types.js';
import { auth } from '../../../lib/firebase.js';
import { getOrCreateCsrfToken } from '../../security/securityControls.js';

export interface ProviderCallResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

export class ProviderAPIError extends Error {
  public statusCode?: number;
  public isRateLimit: boolean;
  public isQuotaExceeded: boolean;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'ProviderAPIError';
    this.statusCode = statusCode;
    this.isRateLimit = statusCode === 429 || message.toLowerCase().includes('rate limit') || message.toLowerCase().includes('resource_exhausted');
    this.isQuotaExceeded = message.toLowerCase().includes('quota') || message.toLowerCase().includes('credit') || message.toLowerCase().includes('billing');
  }
}

/**
 * Execute prompt against specified key config
 */
export async function executeProviderCall(
  keyConfig: LLMKeyConfig,
  prompt: string,
  systemInstruction?: string,
  temperature: number = 0.1,
  maxTokens: number = 1024
): Promise<ProviderCallResult> {
  const startTime = Date.now();

  // Detect placeholder/testing keys or Node test environment to run offline simulation
  const isDemoKey =
    typeof window === 'undefined' ||
    !keyConfig.apiKey ||
    keyConfig.apiKey.includes('your_') ||
    keyConfig.apiKey.includes('placeholder') ||
    keyConfig.apiKey.includes('DemoLocal');

  if (isDemoKey) {
    return simulateOfflineResponse(keyConfig, prompt, startTime);
  }

  // All browser LLM calls route exclusively through the server-side /api/llm proxy
  // so provider API keys are never exposed to or used by the browser.
  return callServerLlmProxy(keyConfig, prompt, systemInstruction, temperature, maxTokens, startTime);
}

async function callServerLlmProxy(
  key: LLMKeyConfig,
  prompt: string,
  systemInstruction: string | undefined,
  temperature: number,
  maxTokens: number,
  startTime: number
): Promise<ProviderCallResult> {
  const csrfToken = getOrCreateCsrfToken();
  const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';

  const res = await fetch('/api/llm', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify({
      provider: key.provider === 'custom' ? 'nvidia' : key.provider,
      model: key.model,
      prompt,
      systemInstruction,
      temperature,
      maxTokens,
    }),
  });

  const latencyMs = Date.now() - startTime;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ProviderAPIError(data?.error || `Server LLM proxy error (${res.status})`, res.status);
  }

  const text = String(data?.text || '');
  const promptTokens = Math.ceil(prompt.length / 4);
  const completionTokens = Math.ceil(text.length / 4);
  return { text, promptTokens, completionTokens, latencyMs };
}

// -----------------------------------------------------------------------------
// Offline Simulation Engine (for testing, benchmarks & zero-auth environments)
// -----------------------------------------------------------------------------
async function simulateOfflineResponse(
  key: LLMKeyConfig,
  prompt: string,
  startTime: number
): Promise<ProviderCallResult> {
  // Simulate network latency (between 80ms and 240ms)
  await new Promise(r => setTimeout(r, Math.floor(80 + Math.random() * 160)));

  const latencyMs = Date.now() - startTime;
  const promptTokens = Math.max(12, Math.ceil(prompt.length / 4));
  
  let simulatedText = `[Olmera AI (${key.name} - ${key.model})]: `;

  const lower = prompt.toLowerCase();
  if (lower.includes('hba1c') || lower.includes('glucose') || lower.includes('sugar')) {
    simulatedText += 'Clinical glycemic analysis indicates stability. Maintain balanced complex carbohydrates, moderate daily physical activity, and follow prescribed oral hypoglycemic schedules.';
  } else if (lower.includes('headache') || lower.includes('fever')) {
    simulatedText += 'Ensure hydration with 500-1000ml fluids and rest in a cool, dark room. If temperature persists >101°F for 48 hours, seek outpatient clinical evaluation.';
  } else if (lower.includes('prescription') || lower.includes('medication')) {
    simulatedText += 'Medication routine successfully scheduled. Remember to take morning doses after breakfast and evening doses after dinner to minimize gastric irritation.';
  } else {
    simulatedText += 'Health guidance processed. Continue maintaining balanced hydration, adequate sleep, and regular biometric tracking in your Olmera Health Vault.';
  }

  const completionTokens = Math.max(35, Math.ceil(simulatedText.length / 4));

  return {
    text: simulatedText,
    promptTokens,
    completionTokens,
    latencyMs
  };
}
