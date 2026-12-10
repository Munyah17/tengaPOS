import { describe, it, expect } from 'vitest'
import { qrModules, qrToRasterBytes } from './qrCode'

describe('qrModules', () => {
  it('returns a square module matrix', () => {
    const m = qrModules('https://fdms.zimra.co.zw/Receipt/Find?receiptGlobalNo=1&deviceID=123')
    expect(m.length).toBeGreaterThan(20)
    expect(m.every((row) => row.length === m.length)).toBe(true)
    expect(m.some((row) => row.some(Boolean))).toBe(true)
  })
})

describe('qrToRasterBytes', () => {
  const url = 'https://fdms.zimra.co.zw/Receipt/Find?receiptGlobalNo=1&deviceID=123'

  it('emits a GS v 0 raster header matching the payload size', () => {
    const bytes = qrToRasterBytes(url, 4, 4)
    expect(bytes[0]).toBe(0x1d)
    expect(bytes[1]).toBe(0x76)
    expect(bytes[2]).toBe(0x30)
    expect(bytes[3]).toBe(0x00)
    const widthBytes = bytes[4] + (bytes[5] << 8)
    const height = bytes[6] + (bytes[7] << 8)
    expect(bytes.length).toBe(8 + widthBytes * height)
  })

  it('scales the image to a printable width', () => {
    const modules = qrModules(url).length + 8 // +quiet zone both sides
    const bytes = qrToRasterBytes(url, 4, 4)
    const height = bytes[6] + (bytes[7] << 8)
    expect(height).toBe(modules * 4)
  })
})
