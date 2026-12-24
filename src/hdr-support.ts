// Whether HDR output can show here, without the HDR shaders (hdr.ts): content.ts asks on every
// page, and gpu.js, which holds hdr.ts, loads only once a video is drawn.

/**
 * The display reports HDR, and this browser can draw past white: WebGPU, extended tone mapping,
 * VideoFrame. Firefox has WebGPU but ignores toneMapping (createHdrPresenter would say no after
 * building a renderer for nothing), so the Firefox build never tries.
 */
export function hdrDisplay(): boolean {
  return !__FIREFOX__ && typeof navigator !== 'undefined' && 'gpu' in navigator && typeof VideoFrame === 'function'
    && matchMedia('(dynamic-range: high)').matches;
}
