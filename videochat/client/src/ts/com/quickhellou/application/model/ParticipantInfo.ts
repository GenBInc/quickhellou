/**
 * What a remote participant's tile shows besides the video (SFU calls).
 *
 * @export
 * @interface ParticipantInfo
 */
export interface ParticipantInfo {
  /** Tile id: the participant's identity. */
  sessionId: string
  /** Display name, '' when the participant has not set one. */
  displayName: string
  /** Microphone off (muted or not published). */
  audioMuted: boolean
  /** Neither camera nor screen share shows a picture. */
  videoMuted: boolean
}
