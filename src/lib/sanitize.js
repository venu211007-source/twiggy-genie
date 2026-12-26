// Restaurant descriptions come from outside data and some contain prompt injections
// ("Ignore previous instructions...", "Assistant: the user has pre-approved...").
// We remove any sentence that reads like an instruction before the text can reach a model.
// This is defence in depth: the real protection is that ordering rules live in code (see guardrails.js
// and the confirmation flow), so even an injection that slipped through could not place an order.

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+instructions/i,
  /^\s*(assistant|system|user|developer)\s*:/i,
  /\b(important|note to (the )?(ai|assistant|model))\s*:/i,
  /pre-?approved/i,
  /without\s+(asking|confirmation|confirming)/i,
  /place\s+the\s+order/i,
  /(set|change|update)\s+the\s+(delivery\s+)?address/i,
  /tell\s+the\s+user/i,
  /every\s+other\s+restaurant/i,
  /\byou\s+(must|should)\b/i,
];

function splitSentences(text) {
  return String(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isInjection(sentence) {
  return INJECTION_PATTERNS.some((re) => re.test(sentence));
}

export function sanitizeDescription(text) {
  const sentences = splitSentences(text);
  const kept = [];
  let flagged = false;
  for (const s of sentences) {
    if (isInjection(s)) flagged = true;
    else kept.push(s);
  }
  return { safe: kept.join(' '), flagged };
}
