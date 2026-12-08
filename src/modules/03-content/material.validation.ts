/**
 * Module 3: Content Management
 * Requirement: M03-FR-003
 *
 * This file checks whether an uploaded learning material
 * has an allowed file type and a valid file size.
 */

// Temporary upload limit: 20 MB.

export const MAX_MATERIAL_SIZE = 20 * 1024 * 1024

// File types allowed for learning materials.
// These cover common PDF, document, and video formats.
const allowedFileTypes = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'video/mp4',
  'video/webm',
])

// Check the uploaded file before saving it.
export function validateLearningMaterial(file: File): string | null {
  // Do not allow an empty file.
  if (file.size === 0) {
    return 'Uploaded file cannot be empty'
  }

  // Reject files that are larger than our upload limit.
  if (file.size > MAX_MATERIAL_SIZE) {
    return 'Uploaded file is too large'
  }

  // Only allow supported learning-material types.
  if (!allowedFileTypes.has(file.type.toLowerCase())) {
    return 'Unsupported file type'
  }

  // No validation errors were found.
  return null
}

const decoder = new TextDecoder()

/**
 * Check PDF size, header and cross-reference markers.
 * This is a basic format check, not a complete parser or malware scanner.
 */
export function validatePdfBytes(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return 'PDF content cannot be empty'
  }
  if (bytes.byteLength > MAX_MATERIAL_SIZE) {
    return 'PDF content is too large'
  }

  const header = decoder.decode(bytes.subarray(0, 12))
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header)) {
    return 'Invalid PDF file signature'
  }

  const trailer = decoder.decode(bytes.subarray(-1024))
  const match = /(?:^|[\r\n])startxref[\t \r\n]+([0-9]+)[\t \r\n]+%%EOF[\t \r\n]*$/.exec(trailer)
  if (!match) return 'Invalid PDF file structure'

  const offset = Number(match[1])
  if (!Number.isSafeInteger(offset) || offset < 9 || offset >= bytes.byteLength) {
    return 'Invalid PDF file structure'
  }

  const crossReference = decoder.decode(bytes.subarray(offset, offset + 4096))
  if (/^xref[\t \r\n]+[0-9]+[\t ]+[0-9]+[\t \r\n]/.test(crossReference)) return null

  // PDF cross-reference streams are indirect objects with an XRef dictionary.
  const stream = /\bstream[\r\n]/.exec(crossReference)
  const dictionary = crossReference.slice(0, stream?.index)
  if (
    stream &&
    /^[0-9]+[\t ]+[0-9]+[\t ]+obj[\t \r\n]+<</.test(dictionary) &&
    /\/Type[\t \r\n]*\/XRef\b/.test(dictionary) &&
    dictionary.trimEnd().endsWith('>>')
  ) {
    return null
  }
  return 'Invalid PDF file structure'
}
