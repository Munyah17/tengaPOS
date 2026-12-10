// QR code generation for ZIMRA fiscal receipts.
// Single encoder (qrcode-generator), three render targets:
//  - qrToDataUrl:      PNG data URL for <img> (screen preview, print window, jsPDF)
//  - qrToRasterBytes:  ESC/POS GS v 0 raster bit image for thermal printers.
//    Raster rather than the firmware QR command (GS ( k) because cheap clone
//    printers implement raster printing far more reliably than onboard QR.

import qrcode from 'qrcode-generator'

/** Boolean module matrix for `text` (error-correction level M). */
export function qrModules(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  const modules = []
  for (let r = 0; r < count; r++) {
    const row = []
    for (let c = 0; c < count; c++) row.push(qr.isDark(r, c))
    modules.push(row)
  }
  return modules
}

/** PNG data URL of the QR code, for <img> tags and jsPDF addImage. */
export function qrToDataUrl(text, scale = 6, margin = 2) {
  const modules = qrModules(text)
  const size = (modules.length + margin * 2) * scale
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, size, size)
  ctx.fillStyle = '#000000'
  for (let r = 0; r < modules.length; r++) {
    for (let c = 0; c < modules[r].length; c++) {
      if (modules[r][c]) ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale)
    }
  }
  return canvas.toDataURL('image/png')
}

/**
 * ESC/POS GS v 0 raster bit image of the QR code.
 * Includes the 4-module quiet zone the QR spec requires for scanners.
 */
export function qrToRasterBytes(text, scale = 4, quietZone = 4) {
  const modules = qrModules(text)
  const side = (modules.length + quietZone * 2) * scale // px
  const widthBytes = Math.ceil(side / 8)
  const data = new Uint8Array(widthBytes * side)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const mr = Math.floor(y / scale) - quietZone
      const mc = Math.floor(x / scale) - quietZone
      const dark = mr >= 0 && mc >= 0 && mr < modules.length && mc < modules.length && modules[mr][mc]
      if (dark) data[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  // GS v 0 m xL xH yL yH -- m=0 normal raster bit image
  const header = [
    0x1d, 0x76, 0x30, 0x00,
    widthBytes & 0xff, (widthBytes >> 8) & 0xff,
    side & 0xff, (side >> 8) & 0xff,
  ]
  return new Uint8Array([...header, ...data])
}
