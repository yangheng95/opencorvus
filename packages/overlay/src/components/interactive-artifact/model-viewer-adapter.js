import { ModelViewerElement } from "@google/model-viewer"

export function createModelViewer() {
  const element = document.createElement("model-viewer")
  // Each constructor resets the shared loaders, so set both paths before assigning src.
  ModelViewerElement.dracoDecoderLocation = new URL("./model-viewer-decoders/draco/gltf/", document.baseURI).href
  ModelViewerElement.ktx2TranscoderLocation = new URL("./model-viewer-decoders/basis/", document.baseURI).href
  return element
}

export function configureModelViewer(element, options) {
  const sourceChanged = element.src !== options.src
  element.src = options.src
  element.alt = options.alt
  element.poster = options.poster ?? ""
  element.cameraControls = true
  element.touchAction = "pan-y"
  element.exposure = options.exposure
  element.cameraOrbit = options.cameraOrbit ?? "auto auto auto"
  element.animationName = options.animation
  element.autoplay = Boolean(options.animation)
  return sourceChanged
}

export function clearModelViewerSource(element) {
  element.src = null
  element.poster = ""
}

export function setModelViewerAccessibility(element, translations) {
  element.a11y = translations
}

export function resetModelViewerCamera(element, cameraOrbit) {
  element.cameraOrbit = cameraOrbit ?? "auto auto auto"
  element.cameraTarget = "auto auto auto"
  element.fieldOfView = "auto"
  element.jumpCameraToGoal()
}

export function modelViewerAnimationState(element) {
  return {
    available: element.availableAnimations.length > 0,
    paused: element.paused,
  }
}

export function toggleModelViewerAnimation(element) {
  if (element.paused) element.play()
  else element.pause()
}

export function captureModelViewerCamera(element) {
  return {
    cameraOrbit: element.getCameraOrbit().toString(),
    cameraTarget: element.getCameraTarget().toString(),
    fieldOfView: `${element.getFieldOfView()}deg`,
  }
}

export function restoreModelViewerCamera(element, position) {
  element.cameraOrbit = position.cameraOrbit
  element.cameraTarget = position.cameraTarget
  element.fieldOfView = position.fieldOfView
  element.jumpCameraToGoal()
}
