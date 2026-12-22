/** The pixel size a JPEG, PNG or GIF states in its own header, or null when it states none. */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null
  let at = 2, turned = false
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at++; continue }
    if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd8) { at += 2; continue }
    if (marker === 0xd9 || marker === 0xda) return null
    const length = view.getUint16(at + 2)
    if (marker === 0xe1) turned ||= exifTurned(view, at + 4, Math.min(at + 2 + length, bytes.length))
    // Every start-of-frame marker; C4, C8 and CC are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = view.getUint16(at + 5), width = view.getUint16(at + 7)
      return turned ? { width: height, height: width } : { width, height }
    }
    at += 2 + length
  }
  return null
}

/** Whether a photo's EXIF orientation shows it on its side, as a phone held upright writes it. */
function exifTurned(view: DataView, start: number, end: number): boolean {
  if (start + 14 > end || view.getUint32(start) !== 0x45786966) return false
  const tiff = start + 6, little = view.getUint16(tiff) === 0x4949
  const directory = tiff + view.getUint32(tiff + 4, little)
  if (directory + 2 > end) return false
  const entries = view.getUint16(directory, little)
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12
    if (entry + 12 > end) return false
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) >= 5
  }
  return false
}
