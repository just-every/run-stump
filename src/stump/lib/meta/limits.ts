/**
 * What Facebook, Instagram and Google Business Profile take in one post, so a
 * post that will not fit is known before its day. docs/networks.md carries the
 * same figures with the page each was read on, 22 Dec 2026.
 */
import { pictureSize } from './image.ts'

export type LocalNetwork = 'facebook' | 'instagram' | 'google'
export interface PostProblem { code: string; message: string; media_id?: string }
export interface Picture { id?: string; name: string; type: string; size: number; bytes: Uint8Array }

/** Not on a Meta page: the figure other tools publish. Facebook's own answer decides. */
export const FACEBOOK_TEXT_MAX = 63_206
export const INSTAGRAM_CAPTION_MAX = 2200
export const INSTAGRAM_HASHTAGS_MAX = 30
export const INSTAGRAM_MENTIONS_MAX = 20
/** Meta's guide says 20 and its error text says 10; 10 is safe on both. */
export const INSTAGRAM_PICTURES_MAX = 10
export const INSTAGRAM_ALT_MAX = 1000
/** Not on a Google page: the figure the profile's own editor shows. */
export const GOOGLE_TEXT_MAX = 1500

interface PictureRules { name: string; types: string[]; words: string; max: number; min?: number; side?: number; ratio?: [number, number]; toFix: string }
const PICTURES: Readonly<Record<LocalNetwork, PictureRules>> = {
  facebook: { name: 'Facebook', types: ['image/jpeg', 'image/png', 'image/gif'], words: 'JPEG, PNG or GIF', max: 10_000_000, toFix: 'Save it as a JPEG and attach that instead.' },
  instagram: { name: 'Instagram', types: ['image/jpeg'], words: 'JPEG only', max: 8_000_000, ratio: [0.8, 1.91], toFix: 'Save it as a JPEG and attach that instead.' },
  google: { name: 'Google Business Profile', types: ['image/jpeg', 'image/png'], words: 'JPEG or PNG', max: 5_000_000, min: 10_240, side: 250, toFix: 'Save it as a JPEG and attach that instead.' },
}

function pictureProblem(network: LocalNetwork, picture: Picture): PostProblem | null {
  const rules = PICTURES[network], named = `${rules.name} does not take ${picture.name}`
  const found = (code: string, message: string): PostProblem => ({ code, message, ...(picture.id ? { media_id: picture.id } : {}) })
  if (!rules.types.includes(picture.type)) return found('picture_type', `${named}: it is ${picture.type}, and ${rules.name} takes ${rules.words}. ${rules.toFix}`)
  if (picture.size > rules.max) return found('picture_too_large', `${named}: it is ${picture.size} bytes, over the ${rules.max} byte limit. Save it smaller and attach that instead.`)
  if (rules.min && picture.size < rules.min) return found('picture_too_small', `${named}: it is ${picture.size} bytes, under the ${rules.min} byte minimum. Attach a larger picture.`)
  const size = pictureSize(picture.bytes)
  if (!size?.width || !size.height) return found('picture_unreadable', `${named}: its file does not say how large the picture is. ${rules.toFix}`)
  if (rules.side && Math.min(size.width, size.height) < rules.side) return found('picture_too_small', `${named}: it is ${size.width} by ${size.height} pixels, and each side is at least ${rules.side}. Attach a larger picture.`)
  const shape = size.width / size.height
  // Half a pixel's grace, so 1080 by 566 still counts as 1.91 to 1.
  if (rules.ratio && (shape < rules.ratio[0] - 0.005 || shape > rules.ratio[1] + 0.005)) {
    return found('picture_shape', `${named}: it is ${size.width} by ${size.height} pixels, and Instagram takes shapes from 4 by 5 (such as 1080 by 1350) to 1.91 by 1 (such as 1080 by 566). Crop it to one of those and attach that instead.`)
  }
  return null
}

export const pictureProblems = (network: LocalNetwork, pictures: Picture[]): PostProblem[] =>
  pictures.map(picture => pictureProblem(network, picture)).filter((found): found is PostProblem => found !== null)

/** What the text itself breaks beyond its length, which the drafting count measures. */
export function captionProblems(text: string): PostProblem[] {
  const hashtags = text.match(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu)?.length ?? 0, mentions = text.match(/(?<![\p{L}\p{N}_.])@[\p{L}\p{N}_.]+/gu)?.length ?? 0
  return [
    ...(hashtags > INSTAGRAM_HASHTAGS_MAX ? [{ code: 'too_many_hashtags', message: `The caption has ${hashtags} hashtags; Instagram takes ${INSTAGRAM_HASHTAGS_MAX}.` }] : []),
    ...(mentions > INSTAGRAM_MENTIONS_MAX ? [{ code: 'too_many_mentions', message: `The caption tags ${mentions} accounts; Instagram takes ${INSTAGRAM_MENTIONS_MAX}.` }] : []),
  ]
}

/** Google may turn down a post with a phone number in its text (support.google.com/business/answer/7342169). */
export const hasPhoneNumber = (text: string) => /(?<![\p{L}\p{N}/=?&#.-])(?:\+|\(?0|\(\d)[\d() .-]{7,}\d/u.test(text) || /(?<!\d)\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\d)/.test(text)
