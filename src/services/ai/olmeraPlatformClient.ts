/**
 * Olmera Healthcare - Unified Platform API Client
 *
 * Connects frontend modules to the authenticated serverless endpoints:
 * - POST /api/ocr  (Google Cloud Vision OCR + Gemini Vision + MedGemma)
 * - POST /api/fhir (HL7 FHIR R4/R5 export, import, validation, remote push)
 * - POST /api/mcp  (JSON-RPC 2.0 Model Context Protocol bridge)
 *
 * Attaches Firebase ID token and CSRF token automatically, and falls back
 * gracefully to local TypeScript engines when offline or unconfigured.
 */

import { auth } from '../../lib/firebase';
import { getOrCreateCsrfToken } from '../security/securityControls';
import { mcpBridge, MCPJsonRpcRequest, MCPJsonRpcResponse } from './mcp/mcpIntegration';
import { fhirSyncEngine, FHIRVersion, OlmeraClinicalRecord } from '../clinical/fhirSyncEngine';
import { medicalDocumentPipeline } from './medgemma/medicalDocumentPipeline';

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const csrfToken = getOrCreateCsrfToken();
  const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
  return {
    'Content-Type': 'application/json',
    'X-CSRF-Token': csrfToken,
    ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
  };
}

export async function callOcrApi(params: {
  fileName: string;
  mimeType: string;
  base64Data?: string;
  rawText?: string;
  isHandwritten?: boolean;
}): Promise<{
  extractedText: string;
  ocrProvider: string;
  medGemmaConnected: boolean;
  temperatureUsed: number;
  requiresClinicianReview: boolean;
}> {
  if (typeof window !== 'undefined' && auth.currentUser) {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch('/api/ocr', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(params),
      });
      if (resp.ok) {
        return await resp.json();
      }
    } catch {
      // Fallback to local OCR normalization pipeline
    }
  }

  const local = await medicalDocumentPipeline.processDocument({
    fileName: params.fileName,
    format: params.mimeType.includes('pdf') ? 'pdf' : 'jpg',
    rawText: params.rawText || '',
    isHandwritten: params.isHandwritten,
  });
  return {
    extractedText: local.normalizedText,
    ocrProvider: 'local_pipeline',
    medGemmaConnected: false,
    temperatureUsed: 0.1,
    requiresClinicianReview: local.validation.requiresClinicianReview,
  };
}

export async function callMcpApi(request: MCPJsonRpcRequest): Promise<MCPJsonRpcResponse> {
  if (typeof window !== 'undefined' && auth.currentUser) {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch('/api/mcp', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(request),
      });
      if (resp.ok) {
        return (await resp.json()) as MCPJsonRpcResponse;
      }
    } catch {
      // Fallback to in-process MCP bridge
    }
  }
  return mcpBridge.handleRequest(request);
}

export async function callFhirExportApi(record: OlmeraClinicalRecord, fhirVersion: FHIRVersion = 'R4') {
  if (typeof window !== 'undefined' && auth.currentUser) {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch('/api/fhir', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ action: 'export', record, fhirVersion }),
      });
      if (resp.ok) {
        return await resp.json();
      }
    } catch {
      // Fallback to local FHIR sync engine
    }
  }
  const bundle = fhirSyncEngine.exportToFHIR(record, fhirVersion);
  const validation = fhirSyncEngine.validateStrict(bundle, fhirVersion);
  return { bundle, validation };
}
