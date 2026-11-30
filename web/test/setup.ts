/**
 * Node polyfills for the browser globals the CV pipeline touches.
 * OpenCV.js only duck-types ImageData (data/width/height), so a minimal
 * class is enough to run the whole detection path headless.
 */

if (typeof globalThis.ImageData === 'undefined') {
  class NodeImageData {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    readonly colorSpace = 'srgb';

    constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, height?: number) {
      if (typeof dataOrWidth === 'number') {
        this.width = dataOrWidth;
        this.height = widthOrHeight;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
      } else {
        this.data = dataOrWidth;
        this.width = widthOrHeight;
        this.height = height ?? dataOrWidth.length / 4 / widthOrHeight;
      }
    }
  }
  (globalThis as Record<string, unknown>).ImageData = NodeImageData;
}

export {};
