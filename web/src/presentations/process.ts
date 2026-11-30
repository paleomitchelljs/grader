import { bitmapToImageData, renderPdfPages } from '../pdf/load';
import { cvReady } from '../cv/opencv-loader';
import { NAME_BOX_MM, PX_PER_MM, readPage, scanPresentationPage } from './scan';
import { pres, type PresPage } from './session';

const yieldToUI = () => new Promise<void>(r => setTimeout(r, 0));

function grayToCanvas(gray: Uint8Array, w: number, h: number): OffscreenCanvas {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = gray[i]!;
    rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
  }
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d')!.putImageData(new ImageData(rgba, w, h), 0, 0);
  return canvas;
}

export async function processPresentationScan(): Promise<void> {
  const { pdfFile, layout } = pres.state;
  if (!pdfFile || !layout) return;
  pres.update({ busy: 'Loading OpenCV…', pages: [], current: 0 });
  try {
    await cvReady();
    const pages: PresPage[] = [];
    for await (const { bitmap, pageNum, totalPages } of renderPdfPages(pdfFile)) {
      pres.update({ busy: `Reading page ${pageNum} of ${totalPages}…` });
      await yieldToUI();
      try {
        const scan = scanPresentationPage(bitmapToImageData(bitmap), layout);
        const reading = readPage(scan, layout);
        const canvas = grayToCanvas(scan.gray, scan.width, scan.height);
        const nb = NAME_BOX_MM;
        const nameCrop = await createImageBitmap(canvas,
          nb.x0 * PX_PER_MM, nb.y0 * PX_PER_MM, (nb.x1 - nb.x0) * PX_PER_MM, (nb.y1 - nb.y0) * PX_PER_MM);
        const image = await canvas.convertToBlob({ type: 'image/png' });
        const detected = reading.cells.map(row => row.map(c => c.valueIdx));
        pages.push({
          pageNum,
          image,
          width: scan.width,
          height: scan.height,
          nameCrop,
          detected,
          edited: detected.map(row => [...row]),
          flags: reading.cells.map(row => row.map(c => c.flag)),
          notes: reading.notes,
          touched: new Set(),
          reviewer: null,
        });
        const nFlags = reading.cells.flat().filter(c => c.flag).length;
        pres.log(`page ${pageNum}: threshold ${reading.threshold.toFixed(2)}, ${nFlags} flagged cell${nFlags === 1 ? '' : 's'}` +
          (scan.fiducialsFound ? '' : ' (markers NOT found)'), scan.fiducialsFound ? 'info' : 'warn');
      } catch (err) {
        pres.log(`page ${pageNum} failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
      } finally {
        bitmap.close();
      }
    }
    pres.update({ pages, current: 0, busy: null });
    pres.log(`Done: ${pages.length} page${pages.length === 1 ? '' : 's'}.`);
  } catch (err) {
    pres.update({ busy: null });
    pres.log(`ERROR: ${err instanceof Error ? err.message : String(err)}`, 'err');
  }
}
