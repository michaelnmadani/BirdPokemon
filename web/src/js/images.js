// Downscale a picked/taken photo to the same sizes the iOS app stores.

export const FULL_MAX = 2048;
export const THUMB_MAX = 400;
export const COPY_MAX = 1280; // the copy kept in the account: about 200 KB
const PREVIEW_MAX = 240; // for a list of photos still to be saved

async function decode(file) {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Fall through to <img> decoding (older Safari, unusual formats).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toJpeg(source, maxDimension, quality) {
  const width = source.width ?? source.naturalWidth;
  const height = source.height ?? source.naturalHeight;
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode photo'))), 'image/jpeg', quality);
  });
}

/** -> { full: Blob, thumb: Blob } */
export async function processPhoto(file) {
  const source = await decode(file);
  const [full, thumb] = await Promise.all([toJpeg(source, FULL_MAX, 0.85), toJpeg(source, THUMB_MAX, 0.8)]);
  source.close?.();
  return { full, thumb };
}

async function smaller(blob, maxDimension, quality) {
  const source = await decode(blob);
  try {
    return await toJpeg(source, maxDimension, quality);
  } finally {
    source.close?.();
  }
}

/** The smaller copy of a saved photo that is kept in the account. */
export const reducedPhoto = (blob) => smaller(blob, COPY_MAX, 0.7);

/** The small picture for lists, for a photo that came back from the account. */
export const thumbnail = (blob) => smaller(blob, THUMB_MAX, 0.8);

/** A small copy to show in a list: a phone can't hold dozens of full-size photos at once. */
export async function previewPhoto(file) {
  const source = await decode(file);
  try {
    return await toJpeg(source, PREVIEW_MAX, 0.7);
  } finally {
    source.close?.();
  }
}
