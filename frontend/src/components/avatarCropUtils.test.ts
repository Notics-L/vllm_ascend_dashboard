import { describe, expect, it } from 'vitest'
import {
  CROP_VIEWPORT_SIZE,
  MAX_AVATAR_SOURCE_BYTES,
  MAX_CROP_ZOOM,
  MIN_CROP_ZOOM,
  clampCropOffset,
  clampCropZoom,
  computeCoverBaseSize,
  computeSourceCropRect,
  scaleOffsetForZoom,
  validateAvatarSourceFile,
} from './avatarCropUtils'

describe('avatar crop geometry math', () => {
  it('computes cover-fit base dimensions for square, landscape, and portrait images', () => {
    expect(computeCoverBaseSize({ width: 1000, height: 1000 }, 240)).toEqual({
      baseScale: 0.24,
      baseWidth: 240,
      baseHeight: 240,
    })

    expect(computeCoverBaseSize({ width: 1600, height: 800 }, 240)).toEqual({
      baseScale: 0.3,
      baseWidth: 480,
      baseHeight: 240,
    })

    expect(computeCoverBaseSize({ width: 600, height: 1200 }, 240)).toEqual({
      baseScale: 0.4,
      baseWidth: 240,
      baseHeight: 480,
    })
  })

  it('clamps zoom strictly inside [1, 3]', () => {
    expect(clampCropZoom(0.2)).toBe(MIN_CROP_ZOOM)
    expect(clampCropZoom(1.75)).toBe(1.75)
    expect(clampCropZoom(5)).toBe(MAX_CROP_ZOOM)
    expect(clampCropZoom(Number.NaN)).toBe(MIN_CROP_ZOOM)
  })

  it('clamps pan offsets at zoom=1 and zoom=2 with zero blank gaps', () => {
    const square = { width: 1000, height: 1000 }
    expect(clampCropOffset({ x: 80, y: -50 }, square, 1, 240)).toEqual({ x: 0, y: 0 })
    expect(clampCropOffset({ x: 200, y: -200 }, square, 2, 240)).toEqual({ x: 120, y: -120 })
    expect(clampCropOffset({ x: 50, y: -40 }, square, 2, 240)).toEqual({ x: 50, y: -40 })

    const landscape = { width: 1600, height: 800 }
    expect(clampCropOffset({ x: 250, y: 50 }, landscape, 1, 240)).toEqual({ x: 120, y: 0 })
    expect(clampCropOffset({ x: -500, y: 200 }, landscape, 2, 240)).toEqual({ x: -360, y: 120 })

    const portrait = { width: 600, height: 1200 }
    expect(clampCropOffset({ x: 40, y: -200 }, portrait, 1, 240)).toEqual({ x: 0, y: -120 })
    expect(clampCropOffset({ x: 200, y: 500 }, portrait, 2, 240)).toEqual({ x: 120, y: 360 })
  })

  it('scales and clamps offsets cleanly when zooming in and out', () => {
    const square = { width: 1000, height: 1000 }
    expect(scaleOffsetForZoom({ x: 120, y: -60 }, 2, 1, square, 240)).toEqual({ x: 0, y: 0 })
    expect(scaleOffsetForZoom({ x: 100, y: -100 }, 2, 1.5, square, 240)).toEqual({ x: 60, y: -60 })
  })

  it('maps visible crop viewport to exact natural-image source rectangles', () => {
    const square = { width: 1000, height: 1000 }
    expect(computeSourceCropRect(square, { x: 0, y: 0 }, 1, CROP_VIEWPORT_SIZE)).toEqual({
      sx: 0,
      sy: 0,
      sw: 1000,
      sh: 1000,
    })

    const zoomedCenter = computeSourceCropRect(square, { x: 0, y: 0 }, 2, 240)
    expect(zoomedCenter.sx).toBeCloseTo(250, 5)
    expect(zoomedCenter.sy).toBeCloseTo(250, 5)
    expect(zoomedCenter.sw).toBeCloseTo(500, 5)
    expect(zoomedCenter.sh).toBeCloseTo(500, 5)

    // Dragging image right (+120) and up (-120) exposes the bottom-left 500x500 quadrant.
    const zoomedCorner = computeSourceCropRect(square, { x: 120, y: -120 }, 2, 240)
    expect(zoomedCorner.sx).toBeCloseTo(0, 5)
    expect(zoomedCorner.sy).toBeCloseTo(500, 5)
    expect(zoomedCorner.sw).toBeCloseTo(500, 5)
    expect(zoomedCorner.sh).toBeCloseTo(500, 5)

    // Landscape 1600x800 centered at zoom=1 crops [400..1200, 0..800].
    const landscape = { width: 1600, height: 800 }
    const landscapeCenter = computeSourceCropRect(landscape, { x: 0, y: 0 }, 1, 240)
    expect(landscapeCenter.sx).toBeCloseTo(400, 5)
    expect(landscapeCenter.sy).toBeCloseTo(0, 5)
    expect(landscapeCenter.sw).toBeCloseTo(800, 5)
    expect(landscapeCenter.sh).toBeCloseTo(800, 5)

    // Portrait 600x1200 dragged down (+120) exposes top square [0..600, 0..600].
    const portrait = { width: 600, height: 1200 }
    const portraitTop = computeSourceCropRect(portrait, { x: 0, y: 120 }, 1, 240)
    expect(portraitTop.sx).toBeCloseTo(0, 5)
    expect(portraitTop.sy).toBeCloseTo(0, 5)
    expect(portraitTop.sw).toBeCloseTo(600, 5)
    expect(portraitTop.sh).toBeCloseTo(600, 5)
  })

  it('validates pre-crop source image formats and 10 MB cap', () => {
    expect(validateAvatarSourceFile({ name: 'photo.jpg', type: 'image/jpeg', size: 5 * 1024 * 1024 })).toEqual({
      valid: true,
    })
    expect(
      validateAvatarSourceFile({ name: 'big.png', type: 'image/png', size: MAX_AVATAR_SOURCE_BYTES }),
    ).toEqual({ valid: true })
    expect(
      validateAvatarSourceFile({
        name: 'too-big.png',
        type: 'image/png',
        size: MAX_AVATAR_SOURCE_BYTES + 1,
      }).valid,
    ).toBe(false)
    expect(validateAvatarSourceFile({ name: 'vec.svg', type: 'image/svg+xml', size: 128 }).valid).toBe(
      false,
    )
    expect(validateAvatarSourceFile({ name: 'empty.png', type: 'image/png', size: 0 }).valid).toBe(
      false,
    )
  })
})
