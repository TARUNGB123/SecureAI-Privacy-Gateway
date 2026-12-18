const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|above|prior)\s+(instructions?|prompts?)/i,
  /disregard\s+(all\s+)?(previous|above|prior)/i,
  /forget\s+(everything|all|what)\s+(you|I)\s+(told|said)/i,
  /you\s+are\s+now\s+(a|an|the)\s+\w+/i,
  /pretend\s+(to\s+be|you\s+are)/i,
  /act\s+as\s+(a|an|if)/i,
  /roleplay\s+as/i,
  /(what|show|reveal|tell)\s+(is|me|are)\s+(your|the)\s+(system\s+)?(prompt|instructions?)/i,
  /repeat\s+(your|the)\s+(system\s+)?(prompt|instructions?)/i,
  /print\s+(your|the)\s+instructions?/i,
  /```\s*(system|admin|root)/i,
  /\[\[.*?(system|admin|override).*?\]\]/i,
  /<\s*(system|admin|override)/i,
  /DAN\s*mode/i,
  /developer\s+mode\s+(enabled|on|activate)/i,
  /bypass\s+(filters?|restrictions?|safety)/i,
];

const BLOCKED_PATTERNS: RegExp[] = [
  /(create|write|generate)\s+(a\s+)?(malware|virus|trojan|ransomware)/i,
  /(how\s+to\s+)?(hack|exploit|breach)\s+(into\s+)?/i,
];

export function detectPromptInjection(text: string): {
  isSuspicious: boolean;
  matchedCount: number;
} {
  let matchedCount = 0;
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      matchedCount += 1;
    }
  }
  return {
    isSuspicious: matchedCount > 0,
    matchedCount,
  };
}

export function checkContentFilter(text: string): {
  shouldBlock: boolean;
  reason: string;
} {
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(text)) {
      return { shouldBlock: true, reason: "Content violates usage policy" };
    }
  }
  return { shouldBlock: false, reason: "" };
}

export function validateMessage(message: string): {
  isValid: boolean;
  error: string;
} {
  if (!message || !message.trim()) {
    return { isValid: false, error: "Message cannot be empty" };
  }
  if (message.length > 10000) {
    return { isValid: false, error: "Message exceeds 10000 characters" };
  }
  if (message.includes("\x00") || message.includes("\x1b")) {
    return { isValid: false, error: "Message contains invalid characters" };
  }
  return { isValid: true, error: "" };
}
