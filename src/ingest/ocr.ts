import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorker } from 'tesseract.js';
import { selectOcrImages } from './imageFilter.ts';

// abaixo do teto de 60 s da funcao serverless: erra com mensagem em vez de 504.
// O Docker baixa o traineddata no build, entao OCR local/deploy leva ~5 s por imagem.
const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS) || 45_000;

export interface OcrResult {
  text: string;
  /** imagens do PDF que o OCR nao leu (tamanho, pixels ou teto de paginas) */
  skipped: number;
}

/** O minimo do worker do tesseract que o import usa; o teste injeta um falso. */
export interface OcrWorker {
  recognize(image: Buffer): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
}

export type OcrWorkerFactory = (
  language: string,
  oem: number,
  options: { cachePath: string },
) => Promise<OcrWorker>;

/**
 * Extrato que e so imagem (a Caixa exporta assim: um print dentro do PDF) nao
 * tem camada de texto, entao o unico caminho e OCR. O idioma `por` baixa o
 * traineddata na primeira execucao e fica em data/ocr.
 *
 * OCR roda fora do processo principal (worker) e pode demorar: os limites
 * abaixo evitam que um arquivo grande ou ilegivel prenda o servidor.
 */
export async function ocrImages(
  images: Uint8Array[],
  makeWorker: OcrWorkerFactory = createWorker as unknown as OcrWorkerFactory,
): Promise<OcrResult> {
  const { images: usable, skipped } = selectOcrImages(images);
  if (usable.length === 0) {
    if (images.length > 0) throw new Error('as imagens do PDF sao grandes demais para OCR');
    return { text: '', skipped: 0 };
  }

  const cachePath = process.env.OCR_CACHE_DIR ?? join(process.cwd(), 'data', 'ocr');
  mkdirSync(cachePath, { recursive: true });

  const worker = await makeWorker('por', 1, { cachePath });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const recognize = (async () => {
      const parts: string[] = [];
      for (const image of usable) {
        const { data } = await worker.recognize(Buffer.from(image));
        parts.push(data.text);
      }
      return parts.join('\n');
    })();

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`OCR demorou mais de ${Math.round(OCR_TIMEOUT_MS / 1000)} s: imagem ilegivel ou PDF grande demais`)),
        OCR_TIMEOUT_MS,
      );
    });

    return { text: await Promise.race([recognize, timeout]), skipped };
  } finally {
    if (timer) clearTimeout(timer);
    await worker.terminate();
  }
}