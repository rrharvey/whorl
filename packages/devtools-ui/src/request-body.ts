/**
 * Making a recorded request body readable.
 *
 * A body can carry images as base64 text, which is most of its bytes and none of
 * its meaning to a person reading it. Each image is lifted out of the text and
 * shown as a picture, and the text keeps a short note where it was.
 */

import { formatBytes } from './format.js'

export interface BodyImage {
  readonly mediaType: string
  /** Base64, exactly as the body carried it. */
  readonly data: string
  readonly bytes: number
}

export interface ReadableBody {
  readonly text: string
  readonly images: readonly BodyImage[]
}

/** The image types a browser draws from a data URL. Anything else stays as text. */
const IMAGE_TYPE = /^image\/(png|jpeg|gif|webp)$/
const BASE64 = /^[A-Za-z0-9+/=\s]+$/

function read(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const fields: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) fields[key] = entry
  return fields
}

/** The image an object holds, when it is the shape providers use: a media type beside base64 data. */
function imageIn(fields: Record<string, unknown>): BodyImage | undefined {
  const data = fields['data']
  const type = fields['media_type'] ?? fields['mediaType']
  if (typeof data !== 'string' || typeof type !== 'string') return undefined
  if (!IMAGE_TYPE.test(type) || !BASE64.test(data)) return undefined
  return { mediaType: type, data, bytes: Math.floor((data.length * 3) / 4) }
}

/**
 * The body indented when it is JSON, with each image replaced by a note and
 * returned beside it, in the order they appear.
 */
export function readableBody(text: string): ReadableBody {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { text, images: [] }
  }
  const images: BodyImage[] = []
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    const fields = read(value)
    if (fields === undefined) return value
    const image = imageIn(fields)
    if (image !== undefined) {
      images.push(image)
      return {
        ...fields,
        data: `[${image.mediaType} · ${formatBytes(image.bytes)} · image ${images.length} below]`,
      }
    }
    return Object.fromEntries(Object.entries(fields).map(([key, entry]) => [key, walk(entry)]))
  }
  return { text: JSON.stringify(walk(parsed), null, 2), images }
}
