export class CallEvent {
  public static ERROR: string = 'error'
  public static STATUS_MESSAGE: string = 'status_message'
  public static NEW_ICE_CANDIDATE: string = 'new_ice_candidate'
  public static ICE_CONNECTION_STATE_CHANGE: string =
    'ice_connection_state_change'
  public static SIGNALING_STATE_CHANGE: string = 'signaling_state_change'
  public static REMOTE_STREAM_ADDED: string = 'remote_stream_added'
  public static LOCAL_STREAM_ADDED: string = 'local_stream_added'
  public static LOCAL_DISPLAY_MEDIA_TRACK_ADDED: string =
    'local_display_media_track_added'
  public static REMOTE_SDP_PROTOCOL_RECEIVED: string =
    'remote_sdp_protocol_received'
  public static REMOTE_HANGUP: string = 'remote_hangup'
  public static WEBSOCKET_CLOSED: string = 'websocket_closed'
  public static WSS_RESPONSE: string = 'wss_response'
  public static CALLER_STARTED: string = 'caller_started'
  public static REMOTE_TEXT_CHAT_MESSAGE: string = 'remote_text_chat_message'
  /** A chat file arriving (SFU): IncomingChatFile, several times per file. */
  public static REMOTE_CHAT_FILE: string = 'remote_chat_file'
  public static REMOTE_CLIENT_REGISTERED: string = 'remote_client_registered'
  /** This client joined the room; data: participant count including itself. */
  public static JOINED_ROOM: string = 'joined_room'
  public static LOCAL_VIDEO_MEDIA_CHANGE: string = 'local_video_media_change'
  /** SFU calls; data: identities of the remote participants speaking now. */
  public static ACTIVE_SPEAKERS_CHANGED: string = 'active_speakers_changed'
  /** SFU calls; data: { sessionId, sharing } when a screen share starts/ends. */
  public static REMOTE_SCREEN_SHARE: string = 'remote_screen_share'
  /**
   * SFU calls; data: ParticipantInfo (name, microphone / camera muted) when a
   * remote participant joins or any of those change.
   */
  public static REMOTE_PARTICIPANT_INFO: string = 'remote_participant_info'
}
