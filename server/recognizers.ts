export interface PatternDef {
  name: string;
  regex: RegExp;
  score: number;
  validator?: (match: string) => boolean;
}

export interface RecognizerDef {
  name: string;
  entityType: string;
  patterns: PatternDef[];
  contextWords: string[];
  isIndian?: boolean;
}

function luhnCheck(cardNumber: string): boolean {
  const digits = cardNumber.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = parseInt(digits[i], 10);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export const INDIAN_RECOGNIZERS: RecognizerDef[] = [
  {
    name: "IndianPANRecognizer",
    entityType: "IN_PAN",
    isIndian: true,
    patterns: [
      {
        name: "indian_pan_pattern",
        regex: /\b[A-Z]{3}[ABCFGHLJPT][A-Z][0-9]{4}[A-Z]\b/g,
        score: 0.85,
      },
      {
        name: "indian_pan_pattern_loose",
        regex: /\b[A-Za-z]{5}[0-9]{4}[A-Za-z]\b/g,
        score: 0.6,
      },
    ],
    contextWords: [
      "pan",
      "pan card",
      "pan number",
      "permanent account number",
      "income tax",
      "tax id",
      "pan no",
      "pan#",
    ],
  },
  {
    name: "IndianAadhaarRecognizer",
    entityType: "IN_AADHAAR",
    isIndian: true,
    patterns: [
      {
        name: "aadhaar_spaced",
        regex: /\b[2-9][0-9]{3}\s[0-9]{4}\s[0-9]{4}\b/g,
        score: 0.85,
      },
      {
        name: "aadhaar_dashed",
        regex: /\b[2-9][0-9]{3}-[0-9]{4}-[0-9]{4}\b/g,
        score: 0.85,
      },
      {
        name: "aadhaar_continuous",
        regex: /\b[2-9][0-9]{11}\b/g,
        score: 0.7,
      },
    ],
    contextWords: [
      "aadhaar",
      "aadhar",
      "uidai",
      "uid",
      "aadhaar number",
      "aadhaar no",
      "aadhaar card",
      "unique identification",
      "aadhaar#",
      "adhar",
    ],
  },
  {
    name: "IndianPhoneRecognizer",
    entityType: "IN_PHONE_NUMBER",
    isIndian: true,
    patterns: [
      {
        name: "indian_phone_intl",
        regex: /\+91[-\s]?[6-9][0-9]{9}\b/g,
        score: 0.9,
      },
      {
        name: "indian_phone_std",
        regex: /\b0[6-9][0-9]{9}\b/g,
        score: 0.85,
      },
      {
        name: "indian_phone_spaced",
        regex: /\b[6-9][0-9]{2}[-\s][0-9]{3}[-\s][0-9]{4}\b/g,
        score: 0.8,
      },
      {
        name: "indian_phone_plain",
        regex: /\b[6-9][0-9]{9}\b/g,
        score: 0.7,
      },
    ],
    contextWords: [
      "phone",
      "mobile",
      "contact",
      "cell",
      "telephone",
      "whatsapp",
      "call",
      "sms",
      "number",
      "ph",
      "mob",
    ],
  },
  {
    name: "IndianVoterIDRecognizer",
    entityType: "IN_VOTER_ID",
    isIndian: true,
    patterns: [
      {
        name: "voter_id_pattern",
        regex: /\b[A-Z]{3}[0-9]{7}\b/g,
        score: 0.75,
      },
    ],
    contextWords: [
      "voter",
      "voter id",
      "epic",
      "election",
      "electoral",
      "voter card",
      "election card",
      "voter id card",
    ],
  },
  {
    name: "IndianPassportRecognizer",
    entityType: "IN_PASSPORT",
    isIndian: true,
    patterns: [
      {
        name: "passport_new",
        regex: /\b[A-PR-WY-Z][0-9]{2}[0-9]{7}\b/g,
        score: 0.8,
      },
      {
        name: "passport_standard",
        regex: /\b[A-PR-WY-Z][0-9]{7}\b/g,
        score: 0.75,
      },
    ],
    contextWords: [
      "passport",
      "passport number",
      "passport no",
      "travel document",
      "passport#",
      "indian passport",
    ],
  },
  {
    name: "IndianDrivingLicenseRecognizer",
    entityType: "IN_DRIVING_LICENSE",
    isIndian: true,
    patterns: [
      {
        name: "dl_spaced",
        regex: /\b[A-Z]{2}[-\s]?[0-9]{2}[-\s]?(?:19|20)[0-9]{2}[-\s]?[0-9]{7}\b/g,
        score: 0.85,
      },
      {
        name: "dl_compact",
        regex: /\b[A-Z]{2}[0-9]{2}(?:19|20)[0-9]{9}\b/g,
        score: 0.8,
      },
      {
        name: "dl_old",
        regex: /\b[A-Z]{2}[0-9]{13}\b/g,
        score: 0.7,
      },
    ],
    contextWords: [
      "driving license",
      "driver license",
      "dl",
      "driving licence",
      "driver's license",
      "dl number",
      "dl no",
      "rto",
    ],
  },
  {
    name: "IndianGSTRecognizer",
    entityType: "IN_GST",
    isIndian: true,
    patterns: [
      {
        name: "gst_pattern",
        regex: /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9]Z[A-Z0-9]\b/g,
        score: 0.9,
      },
    ],
    contextWords: [
      "gst",
      "gstin",
      "gst number",
      "gst no",
      "goods and services tax",
      "tax number",
      "gst#",
    ],
  },
  {
    name: "IndianIFSCRecognizer",
    entityType: "IN_IFSC",
    isIndian: true,
    patterns: [
      {
        name: "ifsc_pattern",
        regex: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g,
        score: 0.85,
      },
    ],
    contextWords: [
      "ifsc",
      "ifsc code",
      "bank code",
      "branch code",
      "neft",
      "rtgs",
      "imps",
      "bank transfer",
    ],
  },
  {
    name: "IndianBankAccountRecognizer",
    entityType: "IN_BANK_ACCOUNT",
    isIndian: true,
    patterns: [
      {
        name: "bank_account_common",
        regex: /\b[0-9]{11,16}\b/g,
        score: 0.4,
      },
      {
        name: "bank_account_sbi",
        regex: /\b[0-9]{11}\b/g,
        score: 0.35,
      },
    ],
    contextWords: [
      "account",
      "account number",
      "a/c",
      "bank account",
      "account no",
      "savings account",
      "current account",
      "account#",
      "acct",
    ],
  },
];

export const STANDARD_RECOGNIZERS: RecognizerDef[] = [
  {
    name: "EmailRecognizer",
    entityType: "EMAIL_ADDRESS",
    patterns: [
      {
        name: "email",
        regex: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
        score: 0.95,
      },
    ],
    contextWords: ["email", "e-mail", "mail", "contact"],
  },
  {
    name: "CreditCardRecognizer",
    entityType: "CREDIT_CARD",
    patterns: [
      {
        name: "credit_card",
        regex: /\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|6(?:011|5[0-9]{2})[0-9]{12}|(?:[0-9]{4}[-\s]){3}[0-9]{4})\b/g,
        score: 0.85,
        validator: luhnCheck,
      },
    ],
    contextWords: ["credit", "card", "visa", "mastercard", "amex", "debit", "cvv", "cc"],
  },
  {
    name: "UsSsnRecognizer",
    entityType: "US_SSN",
    patterns: [
      {
        name: "ssn_dashed",
        regex: /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
        score: 0.85,
      },
    ],
    contextWords: ["ssn", "social security", "social", "tin"],
  },
  {
    name: "IpRecognizer",
    entityType: "IP_ADDRESS",
    patterns: [
      {
        name: "ipv4",
        regex: /\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\b/g,
        score: 0.85,
      },
    ],
    contextWords: ["ip", "ip address", "host", "server", "client ip"],
  },
  {
    name: "PhoneRecognizer",
    entityType: "PHONE_NUMBER",
    patterns: [
      {
        name: "intl_phone",
        regex: /\+(?!91)[1-9][0-9]{0,2}[-\s.]?\(?[0-9]{2,4}\)?[-\s.]?[0-9]{3,4}[-\s.]?[0-9]{3,4}\b/g,
        score: 0.8,
      },
      {
        name: "us_phone",
        regex: /(?:\+?1[-\s.]?)?\([2-9][0-9]{2}\)[-\s.]?[0-9]{3}[-\s.]?[0-9]{4}\b/g,
        score: 0.8,
      },
      {
        name: "us_phone_dashed",
        regex: /\b[2-9][0-9]{2}-[0-9]{3}-[0-9]{4}\b/g,
        score: 0.75,
      },
    ],
    contextWords: ["phone", "telephone", "call", "mobile", "fax", "contact", "tel"],
  },
  {
    name: "DateTimeRecognizer",
    entityType: "DATE_TIME",
    patterns: [
      {
        name: "date_slash_dash",
        regex: /\b(?:0?[1-9]|[12][0-9]|3[01])[/-](?:0?[1-9]|1[0-2])[/-](?:19|20)[0-9]{2}\b/g,
        score: 0.75,
      },
      {
        name: "date_iso",
        regex: /\b(?:19|20)[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])\b/g,
        score: 0.75,
      },
      {
        name: "date_month_name",
        regex: /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+[0-9]{1,2}(?:st|nd|rd|th)?(?:,?\s+(?:19|20)[0-9]{2})?\b/gi,
        score: 0.7,
      },
    ],
    contextWords: ["dob", "date", "birth", "born", "on", "scheduled", "date of birth"],
  },
  {
    name: "UrlRecognizer",
    entityType: "URL",
    patterns: [
      {
        name: "url_http",
        regex: /\bhttps?:\/\/[^\s<>"{}|\\^`[\]]+/g,
        score: 0.85,
      },
    ],
    contextWords: ["url", "website", "link", "site"],
  },
];
