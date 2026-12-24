/**
 * Olmera Healthcare - AI Medical Report Reader & Biomarker Extractor
 * 
 * Extracts lab values, highlights out-of-range results, explains clinical terminology,
 * and maintains longitudinal historical biomarker comparisons.
 */

import { SmartLLMRouter } from './routing';

export interface LabBiomarker {
  testName: string;
  category: 'Metabolic' | 'Lipid' | 'Hematology' | 'Renal' | 'Thyroid' | 'Liver';
  value: number;
  unit: string;
  referenceRange: {
    min: number;
    max: number;
    display: string;
  };
  status: 'normal' | 'high' | 'low' | 'critical' | 'unknown';
  laymanExplanation: {
    en: string;
    te: string;
    hi: string;
  };
  clinicalRecommendation: string;
}

export function normalizeBiomarkerUnit(unit: string): string {
  return unit.trim().toLowerCase().replace(/\s+/g, '').replace(/[µμ]/g, 'u');
}

// Multiplicative factors converting common SI/conventional clinical lab units to conventional units
const UNIT_CONVERSION_TO_CONVENTIONAL: Array<{
  match: RegExp;
  siUnit: string;
  conventionalUnit: string;
  factor: number;
}> = [
  { match: /glucose/, siUnit: 'mmol/l', conventionalUnit: 'mg/dl', factor: 18.0182 },
  { match: /cholesterol|ldl|hdl/, siUnit: 'mmol/l', conventionalUnit: 'mg/dl', factor: 38.67 },
  { match: /triglyceride/, siUnit: 'mmol/l', conventionalUnit: 'mg/dl', factor: 88.57 },
  { match: /creatinine/, siUnit: 'umol/l', conventionalUnit: 'mg/dl', factor: 1 / 88.4 },
  { match: /hemoglobin/, siUnit: 'g/l', conventionalUnit: 'g/dl', factor: 0.1 },
  { match: /vitamin d/, siUnit: 'nmol/l', conventionalUnit: 'ng/ml', factor: 1 / 2.496 },
];

export function convertBiomarkerUnit(
  testName: string,
  value: number,
  fromUnit: string,
  toUnit: string
): number | null {
  const fromNorm = normalizeBiomarkerUnit(fromUnit);
  const toNorm = normalizeBiomarkerUnit(toUnit);
  if (fromNorm === toNorm) return value;

  const lowerName = testName.toLowerCase();
  const rule = UNIT_CONVERSION_TO_CONVENTIONAL.find((r) => r.match.test(lowerName));
  if (!rule) return null;

  if (fromNorm === rule.siUnit && toNorm === rule.conventionalUnit) {
    return Number((value * rule.factor).toFixed(2));
  }
  if (fromNorm === rule.conventionalUnit && toNorm === rule.siUnit) {
    return Number((value / rule.factor).toFixed(2));
  }
  return null;
}

export interface ExtractedReportSummary {
  reportId: string;
  reportTitle: string;
  sampleDate: string;
  laboratoryName: string;
  biomarkers: LabBiomarker[];
  overallSummary: {
    en: string;
    te: string;
    hi: string;
  };
  criticalAlerts: string[];
}

export interface BiomarkerTrendPoint {
  date: string;
  value: number;
  status: 'normal' | 'high' | 'low' | 'critical';
  reportTitle: string;
}

// Standard Clinical Reference Database for Automated Extraction
const CLINICAL_BENCHMARKS: Record<string, {
  category: LabBiomarker['category'];
  unit: string;
  min: number;
  max: number;
  display: string;
  layman: { en: string; te: string; hi: string };
}> = {
  'fasting blood glucose': {
    category: 'Metabolic',
    unit: 'mg/dL',
    min: 70,
    max: 99,
    display: '70 - 99 mg/dL',
    layman: {
      en: 'Fasting glucose measures circulating sugar after 8 hours without food. Key indicator for diabetes assessment.',
      te: 'ఉపవాస రక్త చక్కెర: 8 గంటల పాటు ఆహారం తీసుకోకుండా రక్తంలో చక్కెర స్థాయిని కొలుస్తుంది.',
      hi: 'फास्टिंग ब्लड शुगर: 8 घंटे बिना खाए शरीर में शुगर की मात्रा को दर्शाता है।'
    }
  },
  'hba1c': {
    category: 'Metabolic',
    unit: '%',
    min: 4.0,
    max: 5.6,
    display: '4.0 - 5.6 %',
    layman: {
      en: 'HbA1c reflects your average blood sugar levels over the past 2 to 3 months.',
      te: 'HbA1c: గత 2 నుండి 3 నెలల సగటు రక్త చక్కెర స్థాయిని ప్రతిబింబిస్తుంది.',
      hi: 'HbA1c: पिछले 2-3 महीनों के औसत ब्लड शुगर लेवल को दर्शाता है।'
    }
  },
  'total cholesterol': {
    category: 'Lipid',
    unit: 'mg/dL',
    min: 125,
    max: 200,
    display: '< 200 mg/dL',
    layman: {
      en: 'Measures total circulating blood lipids. Elevated levels contribute to arterial plaque.',
      te: 'రక్తంలో మొత్తం కొలెస్ట్రాల్ పరిమాణాన్ని తెలియజేస్తుంది.',
      hi: 'टोटल कोलेस्ट्रॉल: खून में कुल वसा की मात्रा को मापता है।'
    }
  },
  'serum creatinine': {
    category: 'Renal',
    unit: 'mg/dL',
    min: 0.6,
    max: 1.2,
    display: '0.6 - 1.2 mg/dL',
    layman: {
      en: 'Waste product filtered by healthy kidneys. Elevated levels suggest reduced renal filtration capacity.',
      te: 'సీరం క్రియాటినిన్: మూత్రపిండాల పనితీరును సూచించే ముఖ్యమైన పరీక్ష.',
      hi: 'सीरम क्रिएटिनिन: किडनी के सुचारू रूप से कार्य करने का मुख्य संकेतक है।'
    }
  },
  'hemoglobin': {
    category: 'Hematology',
    unit: 'g/dL',
    min: 12.0,
    max: 16.5,
    display: '12.0 - 16.5 g/dL',
    layman: {
      en: 'Protein in red blood cells carrying oxygen across your body. Low values indicate anemia.',
      te: 'హీమోగ్లోబిన్: శరీరానికి ఆక్సిజన్ అందించే ఎర్ర రక్త కణాల ప్రోటీన్.',
      hi: 'हीमोग्लोबिन: शरीर में ऑक्सीजन ले जाने वाले लाल रक्त कणों की मात्रा।'
    }
  },
  'tsh': {
    category: 'Thyroid',
    unit: 'uIU/mL',
    min: 0.4,
    max: 4.2,
    display: '0.4 - 4.2 uIU/mL',
    layman: {
      en: 'Thyroid Stimulating Hormone regulating body metabolism and energy expenditure.',
      te: 'TSH: థైరాయిడ్ గ్రంధి పనితీరు మరియు జీవక్రియ నియంత్రణను సూచిస్తుంది.',
      hi: 'TSH: थायरॉयड ग्रंथि और मेटाबॉलिज्म की कार्यप्रणाली को नियंत्रित करता है।'
    }
  },
  'ldl cholesterol': {
    category: 'Lipid',
    unit: 'mg/dL',
    min: 0,
    max: 100,
    display: '< 100 mg/dL',
    layman: {
      en: 'Low-density lipoprotein cholesterol; elevated levels increase atherosclerotic cardiovascular risk.',
      te: 'LDL కొలెస్ట్రాల్: అధిక స్థాయిలు గుండె మరియు రక్తనాళాల ప్రమాదాన్ని పెంచుతాయి.',
      hi: 'LDL कोलेस्ट्रॉल: उच्च स्तर हृदय और रक्त वाहिकाओं के जोखिम को बढ़ाता है।'
    }
  },
  'hdl cholesterol': {
    category: 'Lipid',
    unit: 'mg/dL',
    min: 40,
    max: 90,
    display: '>= 40 mg/dL',
    layman: {
      en: 'High-density lipoprotein cholesterol that helps clear excess lipids from arteries.',
      te: 'HDL కొలెస్ట్రాల్: రక్తనాళాల నుండి అదనపు కొవ్వును తొలగించడంలో సహాయపడుతుంది.',
      hi: 'HDL कोलेस्ट्रॉल: धमनियों से अतिरिक्त वसा को साफ करने में मदद करता है।'
    }
  },
  'triglycerides': {
    category: 'Lipid',
    unit: 'mg/dL',
    min: 0,
    max: 150,
    display: '< 150 mg/dL',
    layman: {
      en: 'Circulating blood fats influenced by carbohydrate and lipid metabolism.',
      te: 'ట్రైగ్లిజరైడ్స్: రక్తంలో ఉండే కొవ్వుల స్థాయిని సూచిస్తుంది.',
      hi: 'ट्राइग्लिसराइड्स: रक्त में वसा के स्तर को दर्शाता है।'
    }
  },
  'egfr': {
    category: 'Renal',
    unit: 'mL/min/1.73m2',
    min: 60,
    max: 120,
    display: '>= 60 mL/min/1.73m2',
    layman: {
      en: 'Estimated glomerular filtration rate measuring overall kidney filtration capacity.',
      te: 'eGFR: మూత్రపిండాల వడపోత సామర్థ్యాన్ని అంచనా వేస్తుంది.',
      hi: 'eGFR: किडनी की छानने की क्षमता का अनुमान लगाता है।'
    }
  },
  'alt': {
    category: 'Liver',
    unit: 'U/L',
    min: 7,
    max: 56,
    display: '7 - 56 U/L',
    layman: {
      en: 'Alanine aminotransferase enzyme reflecting hepatocellular integrity.',
      te: 'ALT: కాలేయ ఆరోగ్యాన్ని సూచించే ముఖ్యమైన ఎంజైమ్.',
      hi: 'ALT: लिवर के स्वास्थ्य को दर्शाने वाला प्रमुख एंजाइम।'
    }
  },
  'ast': {
    category: 'Liver',
    unit: 'U/L',
    min: 10,
    max: 40,
    display: '10 - 40 U/L',
    layman: {
      en: 'Aspartate aminotransferase enzyme evaluated alongside ALT for liver function.',
      te: 'AST: కాలేయ పనితీరును అంచనా వేసే ఎంజైమ్.',
      hi: 'AST: लिवर की कार्यप्रणाली को मापने वाला एंजाइम।'
    }
  },
  'wbc': {
    category: 'Hematology',
    unit: 'cells/uL',
    min: 4000,
    max: 11000,
    display: '4,000 - 11,000 /uL',
    layman: {
      en: 'White blood cell count reflecting immune response and infection status.',
      te: 'తెల్ల రక్త కణాలు: రోగనిరోధక శక్తి మరియు ఇన్ఫెక్షన్ స్థితిని సూచిస్తాయి.',
      hi: 'श्वेत रक्त कोशिकाएं: प्रतिरक्षा प्रतिक्रिया और संक्रमण की स्थिति दर्शाती हैं।'
    }
  },
  'vitamin d': {
    category: 'Metabolic',
    unit: 'ng/mL',
    min: 30,
    max: 100,
    display: '30 - 100 ng/mL',
    layman: {
      en: '25-hydroxy vitamin D essential for bone mineralization and immune regulation.',
      te: 'విటమిన్ D: ఎముకల బలం మరియు రోగనిరోధక శక్తికి అవసరం.',
      hi: 'विटामिन D: हड्डियों की मजबूती और प्रतिरक्षा के लिए आवश्यक।'
    }
  }
};

export function extractReportBiomarkers(reportText: string, reportTitle: string = 'Diagnostic Lab Panel'): ExtractedReportSummary {
  const normalized = reportText.toLowerCase();
  const biomarkers: LabBiomarker[] = [];
  const alerts: string[] = [];

  // Parse known biomarkers
  const knownUnitPattern =
    '(?:mL\\/min\\/1\\.73m2|cells\\/uL|uIU\\/mL|mmol\\/L|umol\\/L|µmol\\/L|μmol\\/L|nmol\\/L|mg\\/dL|ng\\/mL|g\\/dL|g\\/L|U\\/L|%)';
  for (const [key, benchmark] of Object.entries(CLINICAL_BENCHMARKS)) {
    // Regex looking for whole-word biomarker name followed by numeric value and optional clinical unit on the same line
    const regex = new RegExp(
      `\\b${key}\\b[^\\n0-9]*?([0-9]+(?:\\.[0-9]+)?)\\s*(${knownUnitPattern})?`,
      'i'
    );
    const match = normalized.match(regex);

    if (match) {
      const val = parseFloat(match[1]);
      const matchedUnit = match[2] ? match[2].trim() : undefined;
      // Only treat the unit as matching the benchmark when no conflicting unit was written in the report
      const unitMatchesBenchmark =
        !matchedUnit ||
        normalizeBiomarkerUnit(matchedUnit) === normalizeBiomarkerUnit(benchmark.unit);
      const resolvedUnit = matchedUnit
        ? unitMatchesBenchmark
          ? benchmark.unit
          : matchedUnit
        : benchmark.unit;

      let status: LabBiomarker['status'] = 'unknown';
      const convertedForValidation: number | null = unitMatchesBenchmark
        ? val
        : convertBiomarkerUnit(key, val, resolvedUnit, benchmark.unit);

      if (convertedForValidation !== null) {
        status = 'normal';
        if (convertedForValidation > benchmark.max) {
          status = convertedForValidation > benchmark.max * 1.4 ? 'critical' : 'high';
        } else if (convertedForValidation < benchmark.min) {
          status = convertedForValidation < benchmark.min * 0.7 ? 'critical' : 'low';
        }
        if (status !== 'normal') {
          const conversionNote = unitMatchesBenchmark
            ? ''
            : ` (~${convertedForValidation} ${benchmark.unit})`;
          alerts.push(
            `${key.toUpperCase()}: ${val} ${resolvedUnit}${conversionNote} is outside reference range (${benchmark.display})`
          );
        }
      } else {
        alerts.push(
          `${key.toUpperCase()}: Unit mismatch — reported in ${resolvedUnit}, expected ${benchmark.unit}; range validation skipped pending manual review.`
        );
      }

      biomarkers.push({
        testName: key.replace(/\b\w/g, l => l.toUpperCase()),
        category: benchmark.category,
        value: val,
        unit: resolvedUnit,
        referenceRange: {
          min: benchmark.min,
          max: benchmark.max,
          display: unitMatchesBenchmark ? benchmark.display : `${benchmark.display} (source reported in ${resolvedUnit})`
        },
        status: status,
        laymanExplanation: benchmark.layman,
        clinicalRecommendation:
          status === 'unknown'
            ? `Unit mismatch (${resolvedUnit} vs benchmark ${benchmark.unit}). Verify this result directly against the laboratory's reference range.`
            : status === 'normal'
              ? 'Maintain healthy lifestyle and balanced diet.'
              : 'Consult your attending physician to evaluate dosage adjustment or dietary modifications.'
      });
    }
  }

  // Dynamically build summary exclusively from the biomarkers extracted from reportText
  const abnormalCount = biomarkers.filter(b => b.status === 'high' || b.status === 'low' || b.status === 'critical').length;
  const unknownCount = biomarkers.filter(b => b.status === 'unknown').length;
  const normalCount = biomarkers.length - abnormalCount - unknownCount;
  const highlightedList = biomarkers
    .map(b => `${b.testName}: ${b.value} ${b.unit} (${b.status})`)
    .join('; ');
  const unknownSuffix = unknownCount > 0 ? `, ${unknownCount} unit-mismatch/unverified` : '';

  const overallSummary =
    biomarkers.length === 0
      ? {
          en: `No structured numeric biomarkers were detected in the uploaded content of "${reportTitle}". Review the source document directly or upload a text-readable lab report/image for quantitative extraction.`,
          te: `"${reportTitle}" నివేదికలో సంఖ్యాత్మక బయోమార్కర్లు గుర్తించబడలేదు. దయచేసి మూల పత్రాన్ని పరిశీలించండి.`,
          hi: `"${reportTitle}" रिपोर्ट में कोई संख्यात्मक बायोमार्कर नहीं मिला। कृपया मूल दस्तावेज़ की समीक्षा करें।`,
        }
      : {
          en: `Extracted ${biomarkers.length} biomarker(s) from "${reportTitle}" (${normalCount} within reference range, ${abnormalCount} out-of-range${unknownSuffix}): ${highlightedList}.`,
          te: `"${reportTitle}" నుండి ${biomarkers.length} బయోమార్కర్లు గుర్తించబడ్డాయి (${normalCount} సాధారణం, ${abnormalCount} పరిధి వెలుపల${unknownCount > 0 ? `, ${unknownCount} యూనిట్ అసమతుల్యత` : ''}): ${highlightedList}.`,
          hi: `"${reportTitle}" से ${biomarkers.length} बायोमार्कर निकाले गए (${normalCount} सामान्य, ${abnormalCount} सीमा से बाहर${unknownCount > 0 ? `, ${unknownCount} यूनिट असंगत` : ''}): ${highlightedList}.`,
        };

  return {
    reportId: `rep-${Date.now()}`,
    reportTitle: reportTitle,
    sampleDate: new Date().toISOString().split('T')[0],
    laboratoryName: 'Olmera Diagnostic Center (NABL Accredited)',
    biomarkers: biomarkers,
    criticalAlerts: alerts,
    overallSummary,
  };
}

export const extractBiomarkers = extractReportBiomarkers;

/**
 * Generates in-depth clinical narrative using NVIDIA NIM Multi-Model Router
 */
export async function analyzeReportWithLLM(
  summary: ExtractedReportSummary,
  language: 'en' | 'te' | 'hi' = 'en'
): Promise<string> {
  try {
    const router = SmartLLMRouter.getInstance();
    const biomarkersList = summary.biomarkers.map(b => `${b.testName}: ${b.value} ${b.unit} (Ref: ${b.referenceRange.display}, Status: ${b.status})`).join('\n');
    const prompt = `Analyze this clinical diagnostic report titled "${summary.reportTitle}":\n\nBiomarkers:\n${biomarkersList}\n\nCritical Alerts:\n${summary.criticalAlerts.join('\n')}\n\nProvide an empathetic, clinically rigorous explanation in ${language === 'te' ? 'Telugu (తెలుగు)' : language === 'hi' ? 'Hindi (हिंदी)' : 'English'}. Include:
1. Overall organ system health summary
2. Explanation of out-of-range biomarkers
3. Actionable lifestyle and nutritional guidance
4. Recommendations on medical specialty follow-up. Add clinical safety notice.`;

    const res = await router.completePrompt({
      prompt,
      systemInstruction: 'You are an Olmera AI Clinical Pathologist. Explain laboratory biomarkers clearly and accurately.',
      temperature: 0.1,
      maxTokens: 1024,
      taskType: 'clinical_summary'
    });

    return res.content;
  } catch (err) {
    console.warn('AI report narrative generation fallback:', err);
    return summary.overallSummary[language] || summary.overallSummary.en;
  }
}
