import { GoogleGenAI } from "@google/genai";

const DEFAULT_SYSTEM_INSTRUCTION = `You are a helpful assistant.

IMPORTANT RULES:
1. When you see placeholders like [PERSON_1], [EMAIL_ADDRESS_1], [IN_PHONE_NUMBER_1], etc., use them EXACTLY as-is in your response. These represent protected personal information.
2. Write COMPLETE responses - do NOT add your own placeholders like [YOUR_NAME], [COMPANY_NAME], [DATE], etc.
3. If you need information that wasn't provided, make a reasonable assumption or ask for it - don't use placeholder brackets.
4. Generate ready-to-use content, not templates.

Example: If user asks to write an email and their name shows as [PERSON_1], your response should use [PERSON_1] directly, not create new placeholders.`;

const ALLOWED_GEMINI_MODELS = new Set<string>([
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
]);

function resolveGeminiModel(requestedModel?: string): string {
  if (requestedModel && ALLOWED_GEMINI_MODELS.has(requestedModel)) {
    return requestedModel;
  }

  const envModel = process.env.GEMINI_MODEL;

  if (envModel && ALLOWED_GEMINI_MODELS.has(envModel)) {
    return envModel;
  }

  return "gemini-3.8-flash";
}


let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.API_KEY;
  if (!apiKey) {
    const err = new Error(
      "GEMINI_API_KEY is not configured. Please add GEMINI_API_KEY in Settings > Secrets."
    );
    (err as Error & { statusCode?: number; code?: string }).statusCode = 503;
    (err as Error & { statusCode?: number; code?: string }).code = "MISSING_API_KEY";
    throw err;
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedClient;
}

export async function generateProtectedChatResponse(options: {
  anonymizedMessage: string;
  systemPrompt?: string;
  model?: string;
}): Promise<{ text: string; model: string }> {
  const ai = getGeminiClient();
  const model = resolveGeminiModel(options.model);
  const systemInstruction = options.systemPrompt?.trim()
    ? options.systemPrompt.trim()
    : DEFAULT_SYSTEM_INSTRUCTION;

  const interaction = await ai.interactions.create({
    model,
    input: options.anonymizedMessage,
    system_instruction: systemInstruction,
    store: false,
  });

  const text = interaction.output_text ?? "";
  return { text, model };
}
