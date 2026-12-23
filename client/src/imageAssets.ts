export interface EncodedImage {
  base64: string;
  dataUrl: string;
  bytes: number;
}

async function blobBase64(blob: Blob): Promise<EncodedImage> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  const base64 = btoa(binary);
  return { base64, dataUrl: `data:${blob.type};base64,${base64}`, bytes: bytes.length };
}

async function decodeImage(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) return createImageBitmap(file);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function dimensions(image: ImageBitmap | HTMLImageElement): { width: number; height: number } {
  return 'naturalWidth' in image
    ? { width: image.naturalWidth, height: image.naturalHeight }
    : { width: image.width, height: image.height };
}

function encodeCanvas(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Не удалось обработать изображение.')), 'image/webp', quality);
  });
}

async function encodeWithinLimit(canvas: HTMLCanvasElement, maxBytes: number): Promise<EncodedImage> {
  for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3]) {
    const encoded = await blobBase64(await encodeCanvas(canvas, quality));
    if (encoded.bytes <= maxBytes) return encoded;
  }
  throw new Error(`Не удалось сжать изображение до ${Math.round(maxBytes / 1024)} КБ.`);
}

export async function resizeWebP(file: File, width: number, height: number, maxBytes: number, crop = true): Promise<EncodedImage> {
  const image = await decodeImage(file);
  try {
    const source = dimensions(image);
    if (!source.width || !source.height) throw new Error('Не удалось прочитать изображение.');
    const scale = crop ? Math.max(width / source.width, height / source.height) : Math.min(1, width / source.width, height / source.height);
    const outputWidth = crop ? width : Math.max(1, Math.round(source.width * scale));
    const outputHeight = crop ? height : Math.max(1, Math.round(source.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Обработка изображений недоступна.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    const drawWidth = source.width * scale;
    const drawHeight = source.height * scale;
    context.drawImage(image, (outputWidth - drawWidth) / 2, (outputHeight - drawHeight) / 2, drawWidth, drawHeight);
    return encodeWithinLimit(canvas, maxBytes);
  } finally {
    if ('close' in image) image.close();
  }
}

export interface AvatarCrop {
  x: number;
  y: number;
  size: number;
}

export async function cropAvatar(file: File, crop: AvatarCrop): Promise<EncodedImage> {
  const image = await decodeImage(file);
  try {
    const source = dimensions(image);
    if (!source.width || !source.height || ![crop.x, crop.y, crop.size].every(Number.isFinite) || crop.size <= 0) {
      throw new Error('Не удалось прочитать область изображения.');
    }
    const size = Math.min(crop.size, source.width, source.height);
    const x = Math.max(0, Math.min(source.width - size, crop.x));
    const y = Math.max(0, Math.min(source.height - size, crop.y));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Обработка изображений недоступна.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, x, y, size, size, 0, 0, 256, 256);
    return encodeWithinLimit(canvas, 64 * 1024);
  } finally {
    if ('close' in image) image.close();
  }
}

export async function prepareAvatar(file: File): Promise<{ avatar: string; animatedAvatar?: string }> {
  const avatar = await resizeWebP(file, 256, 256, 64 * 1024);
  if (file.type !== 'image/gif' && !/\.gif$/i.test(file.name)) return { avatar: avatar.base64, animatedAvatar: '' };
  if (file.size > 512 * 1024) throw new Error('GIF должен быть не больше 512 КБ.');
  const animated = await blobBase64(file);
  return { avatar: avatar.base64, animatedAvatar: animated.base64 };
}

export async function prepareBanner(file: File): Promise<{ base64: string; type: 'image/webp' | 'image/gif' }> {
  if (file.type === 'image/gif' || /\.gif$/i.test(file.name)) {
    if (file.size > 1024 * 1024) throw new Error('GIF-баннер должен быть не больше 1 МБ.');
    const image = await decodeImage(file);
    try {
      const source = dimensions(image);
      if (!source.width || !source.height || source.width > 1024 || source.height > 576) {
        throw new Error('GIF-баннер должен быть не больше 1024 × 576.');
      }
    } finally {
      if ('close' in image) image.close();
    }
    return { base64: (await blobBase64(file)).base64, type: 'image/gif' };
  }
  const encoded = await resizeWebP(file, 960, 240, 100 * 1024);
  return { base64: encoded.base64, type: 'image/webp' };
}

export async function prepareChatImage(file: File): Promise<string> {
  const encoded = await resizeWebP(file, 1280, 1280, 200 * 1024, false);
  return encoded.base64;
}

export function encodedDataUrl(base64: string, type = 'image/webp'): string {
  return `data:${type};base64,${base64}`;
}
