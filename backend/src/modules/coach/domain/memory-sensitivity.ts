/**
 * Sensitive health content detection for AI memories (injuries, diagnoses, symptoms, allergies, medicines).
 *
 * Used by the extraction worker (sensitive candidates are never stored automatically) and by memory edits (an edit
 * that introduces health content marks the memory sensitive and sends it back for explicit approval).
 */

/**
 * Node-side safety gate for sensitive health information.
 * Evaluates candidate category, English clinical terms, Tamil script, and Tanglish phrases.
 * Sensitive items must NEVER be automatically stored in persistent memory.
 */
export function isSensitiveHealthContent(
  category: string,
  text: string,
  sourceQuote?: string | null,
): boolean {
  if (category === 'injuries' || category === 'medical') {
    return true;
  }

  const combined = `${text} ${sourceQuote ?? ''}`.toLowerCase();

  // 1. English clinical / injury / allergy / symptom patterns
  const englishSensitiveRegex =
    /\b(injur\w*|pain\w*|hurts?|aches?|aching|soreness|tears?|torn|sprains?|strains?|fractures?|broken|dislocat\w*|rotator cuff|meniscus|acl|mcl|pcl|tendon\w*|impingement|herniat\w*|disc bulge|sciatica|concussion|diagnos\w*|doctors?|physicians?|hospitals?|clinics?|surger\w*|surgical|syndromes?|diseases?|illness\w*|diabet\w*|hypertens\w*|cardiac|heart (?:attack|condition|disease)|asthma|arthritis|epilepsy|seizures?|cancer|tumors?|chest pain|shortness of breath|dizziness|faint\w*|nausea|vomit\w*|swelling|numbness|blood|allerg\w*|anaphylax\w*|prescri\w*|medicat\w*|medicines?|steroids?|insulin|inhalers?|antibiotics?|depress\w*|anxi\w*)\b/i;

  if (englishSensitiveRegex.test(combined)) {
    return true;
  }

  // 2. Tamil script sensitive patterns (injuries, diagnoses, symptoms, doctors, medicines)
  const tamilSensitiveRegex =
    /(வலி|காயம்|முறிவு|நோய்|மருத்துவர்|மருந்து|ஒவ்வாமை|சுளுக்கு|ஆபரேஷன்|அறுவை|வீக்கம்|மயக்கம்|மூச்சுத்திணறல்|நெஞ்சு வலி|ஆஸ்துமா|நீரிழிவு|இரத்த அழுத்தம்)/;

  if (tamilSensitiveRegex.test(combined)) {
    return true;
  }

  // 3. Tanglish (colloquial Tamil in Latin script) sensitive patterns
  const tanglishSensitiveRegex =
    /\b(vali|valik\w+|kaayam|maruthuvar|marunthu|sulukku|veeng\w+|veekam|mayakkam|udambu vali|muthuku vali|kaal vali|kai vali|knee vali|shoulder vali|back vali|chest vali|doctor kitta|(?:operation|surgery) (?:panninen|pannanga|pannirukken)|heart attack|asthma|allergy)\b/i;

  if (tanglishSensitiveRegex.test(combined)) {
    return true;
  }

  return false;
}

