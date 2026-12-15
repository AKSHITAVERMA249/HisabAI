import type { ApiEnv } from '../../config/env.js';

const MAX_AUDIO_BYTES = 16 * 1024 * 1024;

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
}

export interface WhatsAppMediaClient {
  downloadMedia(mediaId: string, defaultMimeType?: string): Promise<DownloadedMedia>;
}

export interface MediaClientDeps {
  env: Pick<ApiEnv, 'WHATSAPP_ACCESS_TOKEN' | 'WHATSAPP_API_VERSION' | 'WHATSAPP_API_BASE_URL'>;
  fetchImpl?: typeof fetch;
}

export function createWhatsAppMediaClient(deps: MediaClientDeps): WhatsAppMediaClient {
  const { env } = deps;
  const fetchFn = deps.fetchImpl ?? fetch;

  return {
    async downloadMedia(mediaId: string, defaultMimeType = 'audio/ogg'): Promise<DownloadedMedia> {
      const metadataUrl = `${env.WHATSAPP_API_BASE_URL}/${env.WHATSAPP_API_VERSION}/${encodeURIComponent(mediaId)}`;
      const metaResponse = await fetchFn(metadataUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
        },
        signal: AbortSignal.timeout(15_000),
      });

      if (!metaResponse.ok) {
        throw new Error(`Meta media lookup failed with HTTP ${metaResponse.status}`);
      }

      const metaJson = (await metaResponse.json()) as {
        url?: unknown;
        mime_type?: unknown;
      };
      if (typeof metaJson.url !== 'string' || !metaJson.url.startsWith('http')) {
        throw new Error('Meta media response did not contain a valid download URL');
      }

      const mediaResponse = await fetchFn(metaJson.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
        },
        signal: AbortSignal.timeout(20_000),
      });

      if (!mediaResponse.ok) {
        throw new Error(`Meta media download failed with HTTP ${mediaResponse.status}`);
      }

      const arrayBuf = await mediaResponse.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_AUDIO_BYTES) {
        throw new Error('Downloaded audio media size is out of allowed bounds');
      }

      const mimeType =
        typeof metaJson.mime_type === 'string' && metaJson.mime_type.length > 0
          ? metaJson.mime_type.split(';')[0]!.trim()
          : defaultMimeType;

      return {
        buffer: Buffer.from(arrayBuf),
        mimeType,
      };
    },
  };
}
