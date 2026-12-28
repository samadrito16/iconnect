import emeraldDeskImg from '../assets/backgrounds/emerald-desk.jpg'
import emeraldDeskThumb from '../assets/backgrounds/thumbs/emerald-desk.jpg'
import warmCornerImg from '../assets/backgrounds/warm-corner.jpg'
import warmCornerThumb from '../assets/backgrounds/thumbs/warm-corner.jpg'
import midnightDeskImg from '../assets/backgrounds/midnight-desk.jpg'
import midnightDeskThumb from '../assets/backgrounds/thumbs/midnight-desk.jpg'
import firesideLoungeImg from '../assets/backgrounds/fireside-lounge.jpg'
import firesideLoungeThumb from '../assets/backgrounds/thumbs/fireside-lounge.jpg'
import walnutSideboardImg from '../assets/backgrounds/walnut-sideboard.jpg'
import walnutSideboardThumb from '../assets/backgrounds/thumbs/walnut-sideboard.jpg'
import charcoalStudyImg from '../assets/backgrounds/charcoal-study.jpg'
import charcoalStudyThumb from '../assets/backgrounds/thumbs/charcoal-study.jpg'
import brightMinimalistImg from '../assets/backgrounds/bright-minimalist.jpg'
import brightMinimalistThumb from '../assets/backgrounds/thumbs/bright-minimalist.jpg'
import sunlitBlindsImg from '../assets/backgrounds/sunlit-blinds.jpg'
import sunlitBlindsThumb from '../assets/backgrounds/thumbs/sunlit-blinds.jpg'
import amberBlindsImg from '../assets/backgrounds/amber-blinds.jpg'
import amberBlindsThumb from '../assets/backgrounds/thumbs/amber-blinds.jpg'
import botanicalPanelImg from '../assets/backgrounds/botanical-panel.jpg'
import botanicalPanelThumb from '../assets/backgrounds/thumbs/botanical-panel.jpg'
import cornerWindowImg from '../assets/backgrounds/corner-window.jpg'
import cornerWindowThumb from '../assets/backgrounds/thumbs/corner-window.jpg'
import amberShelvesImg from '../assets/backgrounds/amber-shelves.jpg'
import amberShelvesThumb from '../assets/backgrounds/thumbs/amber-shelves.jpg'
import violetStudioImg from '../assets/backgrounds/violet-studio.jpg'
import violetStudioThumb from '../assets/backgrounds/thumbs/violet-studio.jpg'
import cobaltStudioImg from '../assets/backgrounds/cobalt-studio.jpg'
import cobaltStudioThumb from '../assets/backgrounds/thumbs/cobalt-studio.jpg'
import darkLoftImg from '../assets/backgrounds/dark-loft.jpg'
import darkLoftThumb from '../assets/backgrounds/thumbs/dark-loft.jpg'
import navyWindowImg from '../assets/backgrounds/navy-window.jpg'
import navyWindowThumb from '../assets/backgrounds/thumbs/navy-window.jpg'
import warmWalnutDeskImg from '../assets/backgrounds/warm-walnut-desk.jpg'
import warmWalnutDeskThumb from '../assets/backgrounds/thumbs/warm-walnut-desk.jpg'

export type StudioBackgroundId =
  | 'emerald-desk'
  | 'warm-corner'
  | 'midnight-desk'
  | 'fireside-lounge'
  | 'walnut-sideboard'
  | 'charcoal-study'
  | 'bright-minimalist'
  | 'sunlit-blinds'
  | 'amber-blinds'
  | 'botanical-panel'
  | 'corner-window'
  | 'amber-shelves'
  | 'violet-studio'
  | 'cobalt-studio'
  | 'dark-loft'
  | 'navy-window'
  | 'warm-walnut-desk'

export type CameraBackgroundId = 'none' | StudioBackgroundId

export type CameraBackgroundOption = {
  id: StudioBackgroundId
  label: string
  src: string
  thumbSrc: string
}

export const CAMERA_BACKGROUNDS: readonly CameraBackgroundOption[] = [
  { id: 'emerald-desk', label: 'Emerald Desk', src: emeraldDeskImg, thumbSrc: emeraldDeskThumb },
  { id: 'warm-corner', label: 'Warm Corner', src: warmCornerImg, thumbSrc: warmCornerThumb },
  { id: 'midnight-desk', label: 'Midnight Desk', src: midnightDeskImg, thumbSrc: midnightDeskThumb },
  { id: 'fireside-lounge', label: 'Fireside Lounge', src: firesideLoungeImg, thumbSrc: firesideLoungeThumb },
  { id: 'walnut-sideboard', label: 'Walnut Sideboard', src: walnutSideboardImg, thumbSrc: walnutSideboardThumb },
  { id: 'charcoal-study', label: 'Charcoal Study', src: charcoalStudyImg, thumbSrc: charcoalStudyThumb },
  { id: 'bright-minimalist', label: 'Bright Minimalist', src: brightMinimalistImg, thumbSrc: brightMinimalistThumb },
  { id: 'sunlit-blinds', label: 'Sunlit Blinds', src: sunlitBlindsImg, thumbSrc: sunlitBlindsThumb },
  { id: 'amber-blinds', label: 'Amber Blinds', src: amberBlindsImg, thumbSrc: amberBlindsThumb },
  { id: 'botanical-panel', label: 'Botanical Panel', src: botanicalPanelImg, thumbSrc: botanicalPanelThumb },
  { id: 'corner-window', label: 'Corner Window', src: cornerWindowImg, thumbSrc: cornerWindowThumb },
  { id: 'amber-shelves', label: 'Amber Shelves', src: amberShelvesImg, thumbSrc: amberShelvesThumb },
  { id: 'violet-studio', label: 'Violet Studio', src: violetStudioImg, thumbSrc: violetStudioThumb },
  { id: 'cobalt-studio', label: 'Cobalt Studio', src: cobaltStudioImg, thumbSrc: cobaltStudioThumb },
  { id: 'dark-loft', label: 'Dark Loft', src: darkLoftImg, thumbSrc: darkLoftThumb },
  { id: 'navy-window', label: 'Navy Window', src: navyWindowImg, thumbSrc: navyWindowThumb },
  { id: 'warm-walnut-desk', label: 'Warm Walnut Desk', src: warmWalnutDeskImg, thumbSrc: warmWalnutDeskThumb },
]

export const CAMERA_BACKGROUND_IDS: readonly CameraBackgroundId[] = [
  'none',
  ...CAMERA_BACKGROUNDS.map(background => background.id),
]

export function findCameraBackground(id: CameraBackgroundId): CameraBackgroundOption | undefined {
  if (id === 'none') return undefined
  return CAMERA_BACKGROUNDS.find(background => background.id === id)
}
