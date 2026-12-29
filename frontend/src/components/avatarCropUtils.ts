import { ALLOWED_AVATAR_MIME_TYPES, MAX_AVATAR_BYTES } from '../services/auth'
import type { AvatarFileValidationResult } from './userAvatarHelpers'

export const CROP_STAGE_SIZE = 280
export const CROP_VIEWPORT_SIZE = 240
export const CROP_OUTPUT_SIZE = 512
export const MIN_CROP_ZOOM = 1
export const MAX_CROP_ZOOM = 3
export const MAX_AVATAR_SOURCE_BYTES = 10 * 1024 * 1024

export interface ImageDimensions {
  width: number
  height: number
}

export interface CropOffset {
  x: number
  y: number
}

export interface CoverBaseSize {
  baseScale: number
  baseWidth: number
  baseHeight: number
}

export interface SourceCropRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

function clamp(value: number, min: number, max: number): number {
  const clamped = Math.min(max, Math.max(min, value))
  return clamped === 0 ? 0 : clamped
}

export function validateAvatarSourceFile(
  file: Pick<File, 'type' | 'size' | 'name'>,
): AvatarFileValidationResult {
  if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
    return {
      valid: false,
      error: '仅支持 PNG、JPEG、GIF 或 WebP 格式的图片',
    }
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: '所选图片文件为空，请重新选择',
    }
  }
  if (file.size > MAX_AVATAR_SOURCE_BYTES) {
    return {
      valid: false,
      error: '原始图片大小不能超过 10 MB',
    }
  }
  return { valid: true }
}

export function clampCropZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_CROP_ZOOM
  return clamp(zoom, MIN_CROP_ZOOM, MAX_CROP_ZOOM)
}

/**
 * Computes cover-fit dimensions at zoom=1 so the shorter image edge matches viewportSize.
 */
export function computeCoverBaseSize(
  image: ImageDimensions,
  viewportSize: number = CROP_VIEWPORT_SIZE,
): CoverBaseSize {
  const safeWidth = Math.max(1, image.width)
  const safeHeight = Math.max(1, image.height)
  const baseScale = Math.max(viewportSize / safeWidth, viewportSize / safeHeight)
  return {
    baseScale,
    baseWidth: safeWidth * baseScale,
    baseHeight: safeHeight * baseScale,
  }
}

/**
 * Clamps pan offset so the scaled image always covers the entire crop circle with zero gaps.
 */
export function clampCropOffset(
  offset: CropOffset,
  image: ImageDimensions,
  zoom: number,
  viewportSize: number = CROP_VIEWPORT_SIZE,
): CropOffset {
  const safeZoom = clampCropZoom(zoom)
  const { baseWidth, baseHeight } = computeCoverBaseSize(image, viewportSize)
  const displayWidth = baseWidth * safeZoom
  const displayHeight = baseHeight * safeZoom
  const maxOffsetX = Math.max(0, (displayWidth - viewportSize) / 2)
  const maxOffsetY = Math.max(0, (displayHeight - viewportSize) / 2)
  return {
    x: clamp(offset.x, -maxOffsetX, maxOffsetX),
    y: clamp(offset.y, -maxOffsetY, maxOffsetY),
  }
}

/**
 * Scales the pan offset proportionally when zooming so the visual focal point stays centered,
 * then clamps strictly inside the new zoom bounds.
 */
export function scaleOffsetForZoom(
  offset: CropOffset,
  prevZoom: number,
  nextZoom: number,
  image: ImageDimensions,
  viewportSize: number = CROP_VIEWPORT_SIZE,
): CropOffset {
  const safePrev = clampCropZoom(prevZoom)
  const safeNext = clampCropZoom(nextZoom)
  const ratio = safeNext / safePrev
  return clampCropOffset(
    { x: offset.x * ratio, y: offset.y * ratio },
    image,
    safeNext,
    viewportSize,
  )
}

/**
 * Maps the visible circular crop viewport into exact natural-image source coordinates for ctx.drawImage.
 */
export function computeSourceCropRect(
  image: ImageDimensions,
  offset: CropOffset,
  zoom: number,
  viewportSize: number = CROP_VIEWPORT_SIZE,
): SourceCropRect {
  const safeZoom = clampCropZoom(zoom)
  const { baseScale, baseWidth, baseHeight } = computeCoverBaseSize(image, viewportSize)
  const clampedOffset = clampCropOffset(offset, image, safeZoom, viewportSize)
  const totalScale = baseScale * safeZoom
  const displayWidth = baseWidth * safeZoom
  const displayHeight = baseHeight * safeZoom

  const cropLeftCss = (displayWidth - viewportSize) / 2 - clampedOffset.x
  const cropTopCss = (displayHeight - viewportSize) / 2 - clampedOffset.y

  const rawSize = viewportSize / totalScale
  const sw = Math.min(rawSize, image.width)
  const sh = Math.min(rawSize, image.height)
  const sx = clamp(cropLeftCss / totalScale, 0, Math.max(0, image.width - sw))
  const sy = clamp(cropTopCss / totalScale, 0, Math.max(0, image.height - sh))

  return { sx, sy, sw, sh }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/png' | 'image/jpeg',
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality)
  })
}

export async function exportCroppedAvatarFile(
  imageElement: HTMLImageElement,
  offset: CropOffset,
  zoom: number,
  options?: {
    viewportSize?: number
    outputSize?: number
    maxBytes?: number
  },
): Promise<File> {
  const viewportSize = options?.viewportSize ?? CROP_VIEWPORT_SIZE
  const outputSize = options?.outputSize ?? CROP_OUTPUT_SIZE
  const maxBytes = options?.maxBytes ?? MAX_AVATAR_BYTES

  const naturalWidth = imageElement.naturalWidth
  const naturalHeight = imageElement.naturalHeight
  if (!naturalWidth || !naturalHeight) {
    throw new Error('图片尚未加载完成')
  }

  const rect = computeSourceCropRect(
    { width: naturalWidth, height: naturalHeight },
    offset,
    zoom,
    viewportSize,
  )

  const canvas = document.createElement('canvas')
  canvas.width = outputSize
  canvas.height = outputSize
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('当前浏览器不支持图片裁剪')
  }

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    imageElement,
    rect.sx,
    rect.sy,
    rect.sw,
    rect.sh,
    0,
    0,
    outputSize,
    outputSize,
  )

  const pngBlob = await canvasToBlob(canvas, 'image/png')
  if (pngBlob && pngBlob.size > 0 && pngBlob.size <= maxBytes) {
    return new File([pngBlob], 'avatar.png', { type: 'image/png' })
  }

  // Fallback to JPEG if PNG exceeds 2 MB (fill solid background so transparent pixels do not turn black).
  const jpegCanvas = document.createElement('canvas')
  jpegCanvas.width = outputSize
  jpegCanvas.height = outputSize
  const jpegCtx = jpegCanvas.getContext('2d')
  if (!jpegCtx) {
    throw new Error('当前浏览器不支持图片裁剪')
  }
  jpegCtx.fillStyle = '#ffffff'
  jpegCtx.fillRect(0, 0, outputSize, outputSize)
  jpegCtx.imageSmoothingEnabled = true
  jpegCtx.imageSmoothingQuality = 'high'
  jpegCtx.drawImage(canvas, 0, 0)

  for (const quality of [0.92, 0.85, 0.78]) {
    const jpegBlob = await canvasToBlob(jpegCanvas, 'image/jpeg', quality)
    if (jpegBlob && jpegBlob.size > 0 && jpegBlob.size <= maxBytes) {
      return new File([jpegBlob], 'avatar.jpg', { type: 'image/jpeg' })
    }
  }

  throw new Error('裁剪后的头像文件仍超过 2 MB，请尝试其他图片')
}
