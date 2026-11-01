/**
 * Small previews of the captured frames (GridLab › Captures): decoded once, scaled down to THUMB_W
 * and re-encoded as JPEG, so the full-size bitmaps are not kept in memory.
 */
import { pngSize } from "$lib/core/png";
import { decodeTga } from "$lib/core/tga";

const THUMB_W = 320;

export async function makeThumb(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  // PNG: decoded by the WebView; TGA (Camera Tool frames): decoded here, the WebView cannot.
  const src: Blob | ImageData = pngSize(bytes)
    ? new Blob([bytes], { type: "image/png" })
    : (() => {
        const img = decodeTga(bytes);
        return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      })();
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(src, { resizeWidth: THUMB_W, resizeQuality: "medium" });
  } catch {
    bmp = await createImageBitmap(src); // resize options unsupported: scale on the canvas
  }
  const w = THUMB_W, h = Math.max(1, Math.round((bmp.height * THUMB_W) / bmp.width));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const small = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.8));
  canvas.width = canvas.height = 0;
  return URL.createObjectURL(small ?? new Blob());
}
