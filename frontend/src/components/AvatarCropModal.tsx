import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { Alert, App, Button, Modal, Slider, Spin } from 'antd'
import { ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons'
import { uploadMyAvatar, type UserAvatarResponse } from '../services/auth'
import { responseErrorText } from '../utils/requestError'
import {
  CROP_STAGE_SIZE,
  CROP_VIEWPORT_SIZE,
  MAX_CROP_ZOOM,
  MIN_CROP_ZOOM,
  clampCropOffset,
  clampCropZoom,
  computeCoverBaseSize,
  exportCroppedAvatarFile,
  scaleOffsetForZoom,
  type CropOffset,
  type ImageDimensions,
} from './avatarCropUtils'
import './Modal.css'
import './AvatarCropModal.css'

interface AvatarCropModalProps {
  open: boolean
  imageUrl: string | null
  onCancel: () => void
  onUploaded: (updated: UserAvatarResponse) => Promise<void> | void
}

interface DragState {
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
}

function AvatarCropModal({
  open,
  imageUrl,
  onCancel,
  onUploaded,
}: AvatarCropModalProps) {
  const { message } = App.useApp()
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<DragState | null>(null)

  const [imageSize, setImageSize] = useState<ImageDimensions | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [zoom, setZoom] = useState<number>(MIN_CROP_ZOOM)
  const [offset, setOffset] = useState<CropOffset>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const imageSizeRef = useRef(imageSize)
  imageSizeRef.current = imageSize

  useEffect(() => {
    setImageSize(null)
    setLoadError(null)
    setZoom(MIN_CROP_ZOOM)
    setOffset({ x: 0, y: 0 })
    setDragging(false)
    dragRef.current = null
  }, [imageUrl, open])

  const updateZoom = useCallback((nextZoomRaw: number) => {
    const nextZoom = clampCropZoom(nextZoomRaw)
    const prevZoom = zoomRef.current
    if (nextZoom === prevZoom) return
    setZoom(nextZoom)
    const currentSize = imageSizeRef.current
    if (currentSize) {
      setOffset((prev) =>
        scaleOffsetForZoom(prev, prevZoom, nextZoom, currentSize, CROP_VIEWPORT_SIZE),
      )
    }
  }, [])

  // Attach non-passive wheel listener so zooming over the stage never scrolls the background page.
  useEffect(() => {
    const stageEl = stageRef.current
    if (!open || !stageEl) return
    const handleWheel = (event: WheelEvent) => {
      if (!imageSizeRef.current) return
      event.preventDefault()
      const step = event.deltaY < 0 ? 0.12 : -0.12
      updateZoom(zoomRef.current + step)
    }
    stageEl.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      stageEl.removeEventListener('wheel', handleWheel)
    }
  }, [open, updateZoom])

  const handleImageLoad = () => {
    const img = imageRef.current
    if (!img || !img.naturalWidth || !img.naturalHeight) {
      setLoadError('无法读取所选图片，请重新选择')
      return
    }
    setImageSize({ width: img.naturalWidth, height: img.naturalHeight })
    setLoadError(null)
    setZoom(MIN_CROP_ZOOM)
    setOffset({ x: 0, y: 0 })
  }

  const handleImageError = () => {
    setImageSize(null)
    setLoadError('图片加载失败，请选择有效的 PNG、JPG、GIF 或 WebP 图片')
  }

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!imageSize || uploading) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    }
    setDragging(true)
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId || !imageSize) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    setOffset(
      clampCropOffset(
        { x: drag.originX + dx, y: drag.originY + dy },
        imageSize,
        zoom,
        CROP_VIEWPORT_SIZE,
      ),
    )
  }

  const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleConfirm = async () => {
    const img = imageRef.current
    if (!img || !imageSize || uploading) return
    setUploading(true)
    try {
      const croppedFile = await exportCroppedAvatarFile(img, offset, zoom)
      const updated = await uploadMyAvatar(croppedFile)
      await onUploaded(updated)
    } catch (error) {
      message.error(responseErrorText(error) || '上传头像失败，请稍后重试')
    } finally {
      setUploading(false)
    }
  }

  const baseSize = imageSize ? computeCoverBaseSize(imageSize, CROP_VIEWPORT_SIZE) : null
  const displayWidth = baseSize ? baseSize.baseWidth * zoom : 0
  const displayHeight = baseSize ? baseSize.baseHeight * zoom : 0

  return (
    <Modal
      title="裁剪头像"
      open={open}
      onCancel={() => {
        if (!uploading) onCancel()
      }}
      maskClosable={!uploading}
      closable={!uploading}
      keyboard={!uploading}
      destroyOnHidden
      width={380}
      className="stripe-modal avatar-crop-modal"
      footer={
        <>
          <Button disabled={uploading} onClick={onCancel}>
            取消
          </Button>
          <Button
            type="primary"
            disabled={!imageSize || Boolean(loadError) || uploading}
            loading={uploading}
            onClick={() => void handleConfirm()}
          >
            保存头像
          </Button>
        </>
      }
    >
      <div className="avatar-crop-body">
        <div
          ref={stageRef}
          className={`avatar-crop-stage${dragging ? ' is-dragging' : ''}${!imageSize ? ' is-loading' : ''}`}
          style={{ width: CROP_STAGE_SIZE, height: CROP_STAGE_SIZE }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          {imageUrl && (
            <img
              ref={imageRef}
              src={imageUrl}
              alt="待裁剪头像"
              draggable={false}
              className="avatar-crop-image"
              onLoad={handleImageLoad}
              onError={handleImageError}
              style={
                imageSize
                  ? {
                      width: `${displayWidth}px`,
                      height: `${displayHeight}px`,
                      transform: `translate(-50%, -50%) translate3d(${offset.x}px, ${offset.y}px, 0)`,
                    }
                  : { opacity: 0 }
              }
            />
          )}

          <div
            className="avatar-crop-mask"
            style={{ width: CROP_VIEWPORT_SIZE, height: CROP_VIEWPORT_SIZE }}
            aria-hidden
          />

          {!imageSize && !loadError && (
            <div className="avatar-crop-spinner">
              <Spin />
            </div>
          )}
        </div>

        {loadError && <Alert type="error" showIcon message={loadError} />}

        <div className="avatar-crop-controls">
          <ZoomOutOutlined className="avatar-crop-zoom-icon" aria-hidden />
          <Slider
            className="avatar-crop-slider"
            min={MIN_CROP_ZOOM}
            max={MAX_CROP_ZOOM}
            step={0.05}
            value={zoom}
            disabled={!imageSize || uploading}
            tooltip={{ formatter: (val) => `${(val ?? MIN_CROP_ZOOM).toFixed(2)}×` }}
            onChange={(val) => updateZoom(val)}
          />
          <ZoomInOutlined className="avatar-crop-zoom-icon" aria-hidden />
        </div>
      </div>
    </Modal>
  )
}

export default AvatarCropModal
