// A QR code as a picture (qrcode-generator does the encoding): the panel shows the cloud agent's setup code
// (cloudlink.mjs) this way for Jarvis on iOS to scan. The text itself never goes to the page, only these modules.
import qrcode from 'qrcode-generator';

const QUIET = 4; // the white border a scanner needs, in modules

/** text → an SVG: dark modules on white (whatever the theme, or a camera can't read it), one path, a row at a time. */
export function qrSvg(text) {
  const qr = qrcode(0, 'M'); // the smallest size that fits; M survives a smudged or reflecting screen
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount(), size = n + QUIET * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      let len = 1;
      while (c + len < n && qr.isDark(r, c + len)) len++;
      d += `M${c + QUIET} ${r + QUIET}h${len}v1h-${len}z`;
      c += len;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}

/** The same picture as a data: URL, which the pages' Content-Security-Policy lets an <img> show. */
export const qrImage = (text) => `data:image/svg+xml;base64,${btoa(qrSvg(text))}`;
