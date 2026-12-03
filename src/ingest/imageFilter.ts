import { jpegSize } from './jpeg.ts';

// um extrato de imagem tem poucas paginas: nao adianta reconhecer 30 imagens
// de um PDF qualquer nem uma imagem gigante que so gasta CPU
const MAX_OCR_IMAGES = 4;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
// OCR aloca ~4 bytes por pixel: 24 MP ja sao 96 MB por imagem.
const MAX_IMAGE_PIXELS = 24_000_000;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;

/**
 * O que o OCR consegue processar sem estourar memoria, na ordem do PDF, e
 * quantas imagens ficaram de fora (para o recibo nao fingir que leu tudo).
 *
 * Separado de `ocrImages` para testar os tetos sem carregar o tesseract.
 * Imagem sem SOF legivel fica de fora: o worker nao teria como saber o
 * tamanho real antes de alocar.
 */
export interface OcrSelection {
  images: Uint8Array[];
  /** imagens que o OCR nao vai ler: grandes demais, sem SOF ou acima do teto */
  skipped: number;
}

export function selectOcrImages(images: Uint8Array[]): OcrSelection {
  let totalBytes = 0;
  const usable = images
    .filter((image) => image.length > 0 && image.length <= MAX_IMAGE_BYTES)
    .filter((image) => {
      const size = jpegSize(image);
      if (!size || size.width * size.height > MAX_IMAGE_PIXELS) return false;
      if (totalBytes + image.length > MAX_TOTAL_BYTES) return false;
      totalBytes += image.length;
      return true;
    })
    .slice(0, MAX_OCR_IMAGES);
  return { images: usable, skipped: images.length - usable.length };
}
