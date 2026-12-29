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
  /** SFU calls; data: { from, emoji } when someone sends a reaction. */
  public static REMOTE_REACTION: string = 'remote_reaction'
  /**
   * SFU calls; data: { sessionId, from, raisedAt, initial } when a remote
   * participant raises (raisedAt > 0) or lowers (0) a hand; initial is true
   * for hands already up when this client joined or the tile appeared.
   */
  public static REMOTE_HAND: string = 'remote_hand'
  /**
   * SFU calls; data: { sessionId, quality }: 'excellent' | 'good' | 'poor' |
   * 'lost' | 'unknown'. sessionId is '' for this client's own connection.
   */
  public static CONNECTION_QUALITY: string = 'connection_quality'
  /** data: { oldTrack, newTrack } after a camera or microphone switch. */
  public static LOCAL_TRACK_REPLACED: string = 'local_track_replaced'
  /** No camera could be opened after a failed switch (phones): it is off now. */
  public static LOCAL_CAMERA_LOST: string = 'local_camera_lost'
  /**
   * The page came back to the front, or the camera or microphone works again
   * after an interruption: videos the browser paused should play again.
   */
  public static LOCAL_MEDIA_RESUMED: string = 'local_media_resumed'
  /**
   * The room is locked: this person knocked and waits for the host. Detail:
   * a function that gives up waiting.
   */
  public static KNOCKING: string = 'knocking'
  /** The knock ended. Detail: 'admitted', 'denied' or 'cancelled'. */
  public static KNOCK_ENDED: string = 'knock_ended'
  /** SFU calls; the connection dropped and LiveKit reconnects: 'reconnecting' or 'reconnected'. */
  public static CONNECTION_STATE: string = 'connection_state'
  /** WEBSOCKET_CLOSED's detail when the host removed this person. */
  public static REMOVED_BY_HOST: string = 'removed_by_host'
  /**
   * SFU calls; data: { camera, shown }: the self view shows `shown`, the
   * background-blurred copy of `camera` while blur is on, else camera.
   */
  public static LOCAL_SELF_VIEW: string = 'local_self_view'
  /** SFU calls; background blur could not start (it is off again). */
  public static BACKGROUND_BLUR_FAILED: string = 'background_blur_failed'
}
