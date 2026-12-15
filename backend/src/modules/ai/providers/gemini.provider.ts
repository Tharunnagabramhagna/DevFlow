import { reserveStarterSlot } from '../starterAllowance';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { IAIProvider, AIProviderOptions, AIProviderResponse } from './ai.provider.interface';
import { PromptSanitizer } from '../promptSanitizer';
import { env } from '../../../config/env';
import { AppError, InternalServerError, BadRequestError } from '../../../utils/errors';
import logger from '../../../utils/logger';

export interface GeminiChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface GeminiChatReply {
  reply: string;
  modelName: string;
  promptTokens?: number;
  completionTokens?: number;
  latencyMs: number;
}

function classifyGeminiChatError(err: unknown, timeoutMs: number, aborted: boolean): AppError {
  if (err instanceof AppError) {
    return err;
  }
  if (aborted) {
    return new AppError(499, 'AI_REQUEST_ABORTED', 'AI request was cancelled.');
  }
  const status =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const lower = rawMessage.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied')
  ) {
    return new AppError(
      401,
      'AI_INVALID_KEY',
      'Gemini rejected the API key. Check the configured or session key and try again.'
    );
  }

  const isQuotaExhausted =
    lower.includes('exceeded your current quota') ||
    lower.includes('insufficient_quota') ||
    lower.includes('quota') ||
    lower.includes('billing') ||
    lower.includes('daily limit');

  if (isQuotaExhausted) {
    return new AppError(
      429,
      'AI_QUOTA_EXCEEDED',
      'Gemini API quota is unavailable or exhausted for the active key.'
    );
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('rate_limit') ||
    lower.includes('too many requests')
  ) {
    return new AppError(
      429,
      'AI_RATE_LIMITED',
      'Gemini temporary rate limit reached. Wait a moment and retry.'
    );
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return new AppError(
      504,
      'AI_TIMEOUT',
      `Gemini request timed out after ${timeoutMs}ms. Please retry.`
    );
  }

  return new AppError(
    502,
    'AI_PROVIDER_ERROR',
    'Gemini could not complete this request right now. Please try again.'
  );
}

export class GeminiProvider implements IAIProvider {
  readonly name = 'gemini-provider';
  private client: GoogleGenAI | null = null;
  private modelName: string;

  constructor(apiKey: string, modelName?: string) {
    const key = apiKey;
    this.modelName = modelName || env.AI_MODEL || 'gemini-3.5-flash';

    if (key && key.trim().length > 0) {
      this.client = new GoogleGenAI({ apiKey: key });
    }
  }

  async generateStructured<T>(
    prompt: string,
    systemInstruction: string,
    schema: z.ZodSchema<T>,
    options?: AIProviderOptions
  ): Promise<AIProviderResponse<T>> {
    if (!this.client) {
      throw new InternalServerError('Gemini provider is not configured with an API key');
    }

    const startTime = Date.now();
    const timeoutMs = options?.timeoutMs || env.AI_REQUEST_TIMEOUT_MS || 30000;

    // Secret scrub before sending to external API
    const sanitizedPrompt = PromptSanitizer.scrubSecrets(prompt);
    const sanitizedSystemInstruction = PromptSanitizer.scrubSecrets(systemInstruction);

    // Structured requests always use the shared key. Never infer an actor from the prompt.
    await reserveStarterSlot(options?.actorId);

    // Timeout protection via Promise.race
    const apiCallPromise = (async () => {
      const response = await this.client!.models.generateContent({
        model: this.modelName,
        contents: sanitizedPrompt,
        config: {
          systemInstruction: sanitizedSystemInstruction,
          responseMimeType: 'application/json',
          temperature: options?.temperature ?? 0.1,
          maxOutputTokens: options?.maxOutputTokens ?? 4096,
        },
      });

      return response;
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        reject(new InternalServerError(`Gemini AI request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      const response = await Promise.race([apiCallPromise, timeoutPromise]);
      const latencyMs = Date.now() - startTime;

      const responseText = response.text || '';
      if (!responseText) {
        throw new InternalServerError('Empty response received from Gemini model');
      }

      // Parse and validate JSON against Zod schema
      let jsonPayload: unknown;
      try {
        jsonPayload = JSON.parse(responseText);
      } catch (err) {
        logger.error('Failed to parse Gemini response as JSON');
        throw new BadRequestError('AI model returned an invalid JSON structure');
      }

      const parsedData = schema.parse(jsonPayload);

      return {
        data: parsedData,
        modelName: this.modelName,
        promptTokens: response.usageMetadata?.promptTokenCount,
        completionTokens: response.usageMetadata?.candidatesTokenCount,
        latencyMs,
        rawResponse: responseText,
      };
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        logger.error('Gemini response failed schema validation');
        throw new BadRequestError('AI model output did not match expected schema', err.errors);
      }
      logger.error('Gemini API call failed');
      throw err;
    }
  }

  /**
   * Read-only conversational chat completion through Google Gemini with secret scrubbing,
   * timeout enforcement, cancellation support, and safe error classification.
   */
  async generateChatReply(params: {
    messages: GeminiChatTurn[];
    systemInstruction: string;
    options?: AIProviderOptions & { signal?: AbortSignal };
  }): Promise<GeminiChatReply> {
    if (!this.client) {
      throw new AppError(
        503,
        'AI_NOT_CONFIGURED',
        'Gemini provider is not configured with an API key.'
      );
    }

    const startTime = Date.now();
    const timeoutMs = params.options?.timeoutMs || env.AI_REQUEST_TIMEOUT_MS || 30000;
    const signal = params.options?.signal;

    if (signal?.aborted) {
      throw new AppError(499, 'AI_REQUEST_ABORTED', 'AI request was cancelled.');
    }

    const sanitizedSystemInstruction = PromptSanitizer.scrubSecrets(params.systemInstruction);
    const contents = params.messages.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: PromptSanitizer.scrubSecrets(msg.content) }],
    }));

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    try {
      const apiPromise = this.client.models.generateContent({
        model: this.modelName,
        contents,
        config: {
          systemInstruction: sanitizedSystemInstruction,
          temperature: params.options?.temperature ?? 0.3,
          maxOutputTokens: params.options?.maxOutputTokens ?? 2048,
          ...(signal ? { abortSignal: signal } : {}),
        },
      });

      const guardPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AppError(504, 'AI_TIMEOUT', `Gemini request timed out after ${timeoutMs}ms. Please retry.`));
        }, timeoutMs);
        timer.unref?.();

        if (signal) {
          onAbort = () => reject(new AppError(499, 'AI_REQUEST_ABORTED', 'AI request was cancelled.'));
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });

      const response = await Promise.race([apiPromise, guardPromise]);
      const rawText = (response.text || '').trim();
      if (!rawText) {
        throw new AppError(502, 'AI_EMPTY_RESPONSE', 'Gemini returned an empty response. Please retry.');
      }

      return {
        reply: PromptSanitizer.scrubSecrets(rawText),
        modelName: this.modelName,
        promptTokens: response.usageMetadata?.promptTokenCount,
        completionTokens: response.usageMetadata?.candidatesTokenCount,
        latencyMs: Date.now() - startTime,
      };
    } catch (err) {
      const classified = classifyGeminiChatError(err, timeoutMs, Boolean(signal?.aborted));
      logger.warn('Gemini chat request failed', {
        code: classified.code,
        statusCode: classified.statusCode,
        model: this.modelName,
      });
      throw classified;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
}

