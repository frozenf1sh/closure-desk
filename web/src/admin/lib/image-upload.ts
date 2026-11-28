const WEBP = "image/webp";
const PNG = "image/png";
const JPEG = "image/jpeg";
const SVG = "image/svg+xml";
// 与服务端媒体校验的位图上限一致。
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 20_000_000;

/** 保留可读的原名，并将 UTF-8 文件名限制在服务端允许的长度内。 */
function imageFilename(original: string, extension: string): string {
  const stem = original
    .replace(/\.[^.]*$/, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  const shortStem = Array.from(stem).slice(0, 60).join("").replace(/-$/, "");
  return `${shortStem || "image"}.${extension}`;
}

/** 确认文件格式，跳过带动画的 PNG，避免画布只留下第一帧。 */
async function canEncode(file: File, contentType: string): Promise<boolean> {
  const signature = new DataView(await file.slice(0, 8).arrayBuffer());
  if (contentType === JPEG) {
    return signature.byteLength >= 3 && signature.getUint16(0) === 0xffd8 && signature.getUint8(2) === 0xff;
  }
  if (signature.byteLength !== 8 || signature.getUint32(0) !== 0x89504e47 || signature.getUint32(4) !== 0x0d0a1a0a) {
    return false;
  }

  // APNG 的 acTL 块位于第一个 IDAT 前。
  for (let offset = 8; offset + 12 <= file.size;) {
    const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
    const kind = chunk.getUint32(4);
    if (kind === 0x6163544c) return false; // acTL
    if (kind === 0x49444154) return true; // IDAT
    offset += chunk.getUint32(0) + 12;
  }
  return false;
}

/** 浏览器支持时编码高质量 WebP，保留透明度与拍摄方向。 */
async function encodeWebp(file: File, contentType: string, signal?: AbortSignal): Promise<Blob | null> {
  if (!(await canEncode(file, contentType))) return null;
  signal?.throwIfAborted();

  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  try {
    signal?.throwIfAborted();
    const pixels = image.width * image.height;
    const resize = pixels > MAX_IMAGE_PIXELS;
    const scale = resize ? Math.sqrt(16_000_000 / pixels) : 1;
    canvas.width = Math.max(1, Math.floor(image.width * scale));
    canvas.height = Math.max(1, Math.floor(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const quality = contentType === PNG ? 0.95 : 0.92;
    const encoded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, WEBP, quality));
    if (encoded?.type !== WEBP || encoded.size === 0 || encoded.size > MAX_IMAGE_BYTES) return null;
    return resize || encoded.size < file.size ? encoded : null;
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** 在计算摘要前确定最终上传的图片字节、名称和 MIME 类型。 */
export async function prepareImageUpload(file: File, contentType: string, signal?: AbortSignal): Promise<File> {
  signal?.throwIfAborted();
  switch (contentType) {
    case JPEG:
    case PNG: {
      const encoded = await encodeWebp(file, contentType, signal).catch(() => null);
      signal?.throwIfAborted();
      if (encoded) {
        return new File([encoded], imageFilename(file.name, "webp"), { type: WEBP, lastModified: file.lastModified });
      }
      break;
    }
    case WEBP:
    case SVG:
      break;
    default:
      return file;
  }

  const extension = contentType === JPEG ? "jpg" : contentType === SVG ? "svg" : contentType.slice(6);
  const filename = imageFilename(file.name, extension);
  if (filename === file.name && contentType === file.type) return file;
  return new File([file], filename, { type: contentType, lastModified: file.lastModified });
}
