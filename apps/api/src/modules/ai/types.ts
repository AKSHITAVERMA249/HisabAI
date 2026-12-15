import type { IntentResult, PhotoKhataResult } from '@hisabai/shared';

export interface ExtractIntentInput {
  message: string;
  isVoiceTranscript?: boolean;
}

/**
 * Context passed to AI models: strictly ONLY the candidate customer names for the
 * authenticated business. Never include customer IDs, balances, business_id, or other tenants' data.
 */
export interface ExtractIntentContext {
  customerNames: string[];
}

export interface TranscribeAudioInput {
  audioBuffer: Buffer;
  mimeType: string;
}

export interface ExtractFromImageInput {
  imageBuffer: Buffer;
  mimeType: string;
  caption?: string;
}

export interface AIProvider {
  extractIntent(input: ExtractIntentInput, context: ExtractIntentContext): Promise<IntentResult>;
  transcribe(audio: TranscribeAudioInput): Promise<string>;
  extractFromImage?(
    input: ExtractFromImageInput,
    context: ExtractIntentContext,
  ): Promise<PhotoKhataResult>;
}
