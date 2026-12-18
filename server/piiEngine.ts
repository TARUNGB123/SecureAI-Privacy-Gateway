import {
  INDIAN_RECOGNIZERS,
  STANDARD_RECOGNIZERS,
  type RecognizerDef,
} from "./recognizers.ts";

export interface RecognizerResult {
  entityType: string;
  start: number;
  end: number;
  score: number;
}

export interface EntityFound {
  type: string;
  original: string;
  placeholder: string;
  confidence: number;
  start: number;
  end: number;
}

export interface AnonymizationResult {
  anonymizedText: string;
  mapping: Record<string, string>;
  entitiesFound: EntityFound[];
  categoryCounts: Record<string, number>;
  originalText: string;
}

export const PERSON_DENY_LIST = new Set<string>([
  // Social Media & Tech Companies
  "linkedin", "facebook", "twitter", "instagram", "youtube", "tiktok", "snapchat",
  "whatsapp", "telegram", "discord", "reddit", "pinterest", "tumblr", "medium",
  "google", "microsoft", "apple", "amazon", "netflix", "spotify", "uber", "lyft",
  "airbnb", "dropbox", "slack", "zoom", "skype", "teams", "outlook", "gmail",
  "yahoo", "bing", "duckduckgo", "brave", "firefox", "chrome", "safari", "edge",
  "paypal", "stripe", "razorpay", "paytm", "phonepe", "gpay", "venmo", "cashapp",

  // AI/ML & Developer Tools
  "chatgpt", "openai", "gemini", "claude", "copilot", "alexa", "siri", "cortana",
  "github", "gitlab", "bitbucket", "jira", "confluence", "notion", "figma", "canva",
  "docker", "kubernetes", "terraform", "ansible", "jenkins", "travis", "circleci",
  "mongodb", "postgres", "mysql", "redis", "elasticsearch", "kafka", "rabbitmq",
  "aws", "azure", "gcp", "heroku", "vercel", "netlify", "digitalocean", "cloudflare",
  "pytorch", "tensorflow", "keras", "scikit", "pandas", "numpy", "jupyter",

  // Professional Platforms & Services
  "glassdoor", "indeed", "naukri", "monster", "angel", "wellfound", "upwork", "fiverr",
  "coursera", "udemy", "edx", "udacity", "pluralsight", "skillshare", "codecademy",
  "leetcode", "hackerrank", "codechef", "codeforces", "topcoder", "kaggle",
  "stackoverflow", "quora", "wikipedia", "arxiv", "researchgate",

  // Days and Months
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",

  // Countries and Regions
  "india", "usa", "america", "europe", "asia", "africa", "australia", "canada",
  "england", "britain", "china", "japan", "germany", "france", "italy", "spain",
  "brazil", "mexico", "russia", "korea", "singapore", "dubai", "london", "paris",
  "tokyo", "beijing", "sydney", "toronto", "berlin", "mumbai", "delhi", "bangalore",
  "hyderabad", "chennai", "kolkata", "pune", "ahmedabad", "jaipur", "lucknow",

  // Job Titles and Roles
  "ceo", "cto", "cfo", "coo", "cmo", "cio", "vp", "svp", "evp", "avp",
  "director", "manager", "lead", "senior", "junior", "intern", "associate",
  "engineer", "developer", "analyst", "consultant", "architect", "designer",
  "founder", "cofounder", "partner", "president", "chairman", "head",

  // Common Words & Titles
  "hello", "hi", "hey", "dear", "thanks", "thank", "regards", "sincerely",
  "mr", "mrs", "ms", "dr", "prof", "sir", "madam", "miss",
  "software", "hardware", "data", "cloud", "mobile", "web", "frontend", "backend",
  "fullstack", "devops", "machine", "learning", "artificial", "intelligence",
  "resume", "portfolio", "profile", "bio", "summary", "experience", "skills",

  // Indian Companies & Brands
  "infosys", "wipro", "tcs", "hcl", "cognizant", "accenture", "deloitte", "kpmg",
  "flipkart", "swiggy", "zomato", "ola", "byju", "unacademy", "zerodha", "cred",
  "reliance", "tata", "mahindra", "bajaj", "hdfc", "icici", "axis", "kotak", "sbi",

  // Education
  "iit", "iim", "nit", "bits", "vit", "mit", "stanford", "harvard", "oxford",
  "cambridge", "berkeley", "cmu", "caltech", "princeton", "yale", "cornell",
  "university", "college", "institute", "school", "academy",
]);

const NON_PERSON_WORDS = new Set<string>([
  "the", "this", "that", "these", "those", "please", "summarize", "explain", "write",
  "help", "what", "why", "how", "when", "where", "who", "can", "could", "would",
  "patient", "customer", "student", "applicant", "employee", "account", "holder",
  "transaction", "order", "complaint", "contract", "clause", "feedback", "notes",
  "follow", "followup", "contact", "phone", "mobile", "email", "address", "dob",
  "ssn", "pan", "aadhaar", "aadhar", "ifsc", "gst", "voter", "passport", "driving",
  "license", "licence", "card", "number", "bank", "savings", "current", "credit",
  "rs", "inr", "usd", "hr", "it", "id", "role", "midterm", "structures", "beneficiary",
  "indian", "standard", "unknown", "professional", "damaged", "prescribed", "medication",
  "first", "second", "third", "party", "sum", "completion", "services", "am", "pm",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
  "report", "summary", "document", "section", "department", "total", "status",
  "invoice", "receipt", "agreement", "confidential", "internal", "enterprise",
]);

export interface DocumentAnonymizationSession {
  anonymizeTextSegment(text: string): string;
  getMapping(): Record<string, string>;
  getEntitiesFound(): EntityFound[];
  getCategoryCounts(): Record<string, number>;
  getTotalOccurrences(): number;
}

export class PIIAnonymizer {
  private readonly recognizers: RecognizerDef[];
  private readonly scoreThreshold: number;

  constructor(useIndianRecognizers = true, scoreThreshold?: number) {
    const envThreshold = Number(process.env.PRESIDIO_SCORE_THRESHOLD);
    this.scoreThreshold =
      scoreThreshold ?? (Number.isFinite(envThreshold) && envThreshold > 0 ? envThreshold : 0.5);
    this.recognizers = useIndianRecognizers
      ? [...INDIAN_RECOGNIZERS, ...STANDARD_RECOGNIZERS]
      : [...STANDARD_RECOGNIZERS];
  }

  private hasContextAround(text: string, start: number, end: number, contextWords: string[]): boolean {
    if (contextWords.length === 0) return false;
    const windowStart = Math.max(0, start - 80);
    const windowEnd = Math.min(text.length, end + 80);
    const snippet = text.slice(windowStart, windowEnd).toLowerCase();
    return contextWords.some((word) => snippet.includes(word.toLowerCase()));
  }

  private detectPersons(text: string): RecognizerResult[] {
    const results: RecognizerResult[] = [];

    const isValidNameCandidate = (candidate: string): boolean => {
      const words = candidate.trim().split(/\s+/);
      if (words.length === 0 || words.length > 3) return false;
      for (const word of words) {
        const lower = word.toLowerCase();
        if (PERSON_DENY_LIST.has(lower) || NON_PERSON_WORDS.has(lower)) {
          return false;
        }
        if (word.length < 2) return false;
      }
      return true;
    };

    const contextPatterns: Array<{ regex: RegExp; score: number }> = [
      {
        regex: /\b(?:I['’]?m|I[ \t]+am|my[ \t]+name[ \t]+is|call[ \t]+me)[ \t]+([A-Z][a-z]{1,20}(?:[ \t]+[A-Z][a-z]{1,20}){0,2})\b/g,
        score: 0.85,
      },
      {
        regex: /\b(?:Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Prof\.?)[ \t]+([A-Z][a-z]{1,20}(?:[ \t]+[A-Z][a-z]{1,20}){0,2})\b/g,
        score: 0.88,
      },
      {
        regex: /\b(?:Patient|Customer|Student|Applicant|Holder|Employee|Name|Account[ \t]+holder):?[ \t]+([A-Z][a-z]{1,20}(?:[ \t]+[A-Z][a-z]{1,20}){0,2})\b/g,
        score: 0.85,
      },
    ];

    for (const { regex, score } of contextPatterns) {
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        const name = match[1];
        if (!name) continue;
        const nameStart = match.index + match[0].indexOf(name);
        const nameEnd = nameStart + name.length;
        if (isValidNameCandidate(name)) {
          results.push({
            entityType: "PERSON",
            start: nameStart,
            end: nameEnd,
            score,
          });
        }
      }
    }

    const fullNameRegex = /\b([A-Z][a-z]{1,20}(?:[ \t]+[A-Z][a-z]{1,20}){1,2})\b/g;
    let match: RegExpExecArray | null;
    while ((match = fullNameRegex.exec(text)) !== null) {
      const name = match[1];
      if (!name) continue;
      if (isValidNameCandidate(name)) {
        results.push({
          entityType: "PERSON",
          start: match.index,
          end: match.index + name.length,
          score: 0.78,
        });
      }
    }

    return results;
  }

  private resolveOverlaps(results: RecognizerResult[]): RecognizerResult[] {
    if (results.length === 0) return [];

    const sorted = [...results].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.end - b.start - (a.end - a.start);
    });

    const unique: RecognizerResult[] = [];
    const occupied: Array<[number, number]> = [];

    for (const res of sorted) {
      const overlaps = occupied.some(
        ([start, end]) => Math.max(start, res.start) < Math.min(end, res.end)
      );
      if (!overlaps) {
        unique.push(res);
        occupied.push([res.start, res.end]);
      }
    }

    return unique;
  }

  analyze(text: string, entities?: string[]): RecognizerResult[] {
    const rawResults: RecognizerResult[] = [];
    const allowedEntities = entities ? new Set(entities) : null;

    for (const recognizer of this.recognizers) {
      if (allowedEntities && !allowedEntities.has(recognizer.entityType)) {
        continue;
      }

      for (const pattern of recognizer.patterns) {
        pattern.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.regex.exec(text)) !== null) {
          const matchedText = match[0];
          if (pattern.validator && !pattern.validator(matchedText)) {
            continue;
          }

          let score = pattern.score;
          if (
            this.hasContextAround(
              text,
              match.index,
              match.index + matchedText.length,
              recognizer.contextWords
            )
          ) {
            score = Math.min(1.0, score + 0.35);
          }

          if (score >= this.scoreThreshold) {
            rawResults.push({
              entityType: recognizer.entityType,
              start: match.index,
              end: match.index + matchedText.length,
              score: Number(score.toFixed(2)),
            });
          }
        }
      }
    }

    if (!allowedEntities || allowedEntities.has("PERSON")) {
      const personResults = this.detectPersons(text).filter(
        (r) => r.score >= this.scoreThreshold
      );
      rawResults.push(...personResults);
    }

    return this.resolveOverlaps(rawResults);
  }

  createSession(initialMapping?: Record<string, string>): DocumentAnonymizationSession {
    const valueToPlaceholder = new Map<string, string>();
    const placeholderToValue: Record<string, string> = {};
    const entityCounters: Record<string, number> = {};
    const categoryCounts: Record<string, number> = {};
    const entitiesFound: EntityFound[] = [];
    let totalOccurrences = 0;

    if (initialMapping) {
      for (const [placeholder, originalValue] of Object.entries(initialMapping)) {
        if (!placeholder || typeof originalValue !== "string" || !originalValue) continue;
        placeholderToValue[placeholder] = originalValue;
        const match = /^\[([A-Z0-9_]+)_(\d+)\]$/.exec(placeholder);
        if (match) {
          const entityType = match[1];
          const num = Number(match[2]);
          if (Number.isFinite(num)) {
            entityCounters[entityType] = Math.max(entityCounters[entityType] || 0, num);
          }
          valueToPlaceholder.set(`${entityType}::${originalValue}`, placeholder);
        }
      }
    }

    const getOrAssignPlaceholder = (entityType: string, originalValue: string): string => {
      const key = `${entityType}::${originalValue}`;
      const existing = valueToPlaceholder.get(key);
      if (existing) {
        return existing;
      }
      const count = (entityCounters[entityType] || 0) + 1;
      entityCounters[entityType] = count;
      const placeholder = `[${entityType}_${count}]`;
      valueToPlaceholder.set(key, placeholder);
      placeholderToValue[placeholder] = originalValue;
      return placeholder;
    };

    return {
      anonymizeTextSegment: (text: string): string => {
        if (!text) return text;
        const results = this.analyze(text);
        if (results.length === 0) return text;

        const forwardSorted = [...results].sort((a, b) => a.start - b.start);
        const assigned = forwardSorted.map((result) => {
          const originalValue = text.slice(result.start, result.end);
          const placeholder = getOrAssignPlaceholder(result.entityType, originalValue);
          return { result, originalValue, placeholder };
        });

        for (const item of assigned) {
          totalOccurrences += 1;
          categoryCounts[item.result.entityType] =
            (categoryCounts[item.result.entityType] || 0) + 1;
          entitiesFound.push({
            type: item.result.entityType,
            original: item.originalValue,
            placeholder: item.placeholder,
            confidence: item.result.score,
            start: item.result.start,
            end: item.result.end,
          });
        }

        const reverseSorted = [...assigned].sort((a, b) => b.result.start - a.result.start);
        let output = text;
        for (const { result, placeholder } of reverseSorted) {
          output =
            output.slice(0, result.start) + placeholder + output.slice(result.end);
        }
        return output;
      },
      getMapping: () => ({ ...placeholderToValue }),
      getEntitiesFound: () => [...entitiesFound],
      getCategoryCounts: () => ({ ...categoryCounts }),
      getTotalOccurrences: () => totalOccurrences,
    };
  }

  anonymize(text: string): AnonymizationResult {
    const session = this.createSession();
    const anonymizedText = session.anonymizeTextSegment(text);

    return {
      anonymizedText,
      mapping: session.getMapping(),
      entitiesFound: session.getEntitiesFound(),
      categoryCounts: session.getCategoryCounts(),
      originalText: text,
    };
  }

  deAnonymize(text: string, mapping: Record<string, string>): string {
    let result = text;
    // Sort keys longest-first so [PERSON_10] is replaced before [PERSON_1]
    const entries = Object.entries(mapping).sort((a, b) => b[0].length - a[0].length);
    for (const [placeholder, originalValue] of entries) {
      result = result.split(placeholder).join(originalValue);
    }
    return result;
  }

  getSupportedEntities(): string[] {
    const set = new Set<string>(["PERSON"]);
    for (const rec of this.recognizers) {
      set.add(rec.entityType);
    }
    return Array.from(set).sort();
  }
}

export function getAnonymizer(options?: {
  useIndianRecognizers?: boolean;
  scoreThreshold?: number;
}): PIIAnonymizer {
  return new PIIAnonymizer(
    options?.useIndianRecognizers ?? true,
    options?.scoreThreshold
  );
}
