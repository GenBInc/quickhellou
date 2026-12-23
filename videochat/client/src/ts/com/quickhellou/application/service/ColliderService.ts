import { Util } from '../../Util'
import { ColliderServiceEvent } from '../model/ColliderServiceEvent'
import { FormService } from '../../../genb/base/services/FormService'
import { Log } from '../../../genb/base/utils/Log'
import { BaseUtils } from '../../../genb/base/utils/BaseUtils'
import { StringUtils } from '../../../genb/base/utils/StringUtils'

/**
 * Signaling channel WebSocket facade.
 * Handles communication with the Collider service.
 *
 * @export
 * @class ColliderService
 * @extends {EventDispatcherService}
 */
export class ColliderService extends FormService {
  public static MESSAGE: string = 'message'

  /**
   * Setups an instance.
   *
   * @static
   * @param {string} wssUrl the WebSocket URL
   * @param {string} wssPostUrl th WebSocket POST URL
   * @param {boolean} force force instance setup
   * @returns {ColliderService}
   * @memberof ColliderService
   */
  public static setupInstance(
    wssUrl: string,
    wssPostUrl: string,
    force: boolean
  ): ColliderService {
    if (!ColliderService.instance || force) {
      ColliderService.instance = new ColliderService(wssUrl, wssPostUrl)
      this.instance.isSet = true
    }
    return ColliderService.instance
  }

  /**
   * Gets an instance.
   *
   * @static
   * @returns
   * @memberof ColliderService
   */
  public static getInstance() {
    if (!!ColliderService.instance) {
      if (BaseUtils.isObjectDefined(this.instance.isSet)) {
        return ColliderService.instance
      }
    }
    // Log.warn('ColliderService::getInstance Collider service is not set.')
    return null
  }

  private static instance: ColliderService

  private websocket: WebSocket
  public isSet: boolean = false
  private wssUrl: string
  private wssPostUrl: string

  private roomId: string
  private clientID: string

  private registered: boolean = false

  private ROOM_TYPE: string = 'room'

  private onerror: any

  /**
   * Creates an instance of ColliderService.
   *
   * @private
   * @param {string} [wssUrl]
   * @param {string} [wssPostUrl]
   * @memberof ColliderService
   */
  private constructor(wssUrl?: string, wssPostUrl?: string) {
    super()
    if (BaseUtils.isObjectDefined(wssUrl)) {
      this.wssUrl = wssUrl
    }
    if (BaseUtils.isObjectDefined(wssPostUrl)) {
      this.wssPostUrl = wssPostUrl
    }
  }

  /**
   * Opens signaling channel.
   *
   * @public
   * @returns {Promise<any>}
   * @memberof ColliderService
   */
  public open(): Promise<any> {
    if (this.wssUrl === undefined) {
      Log.error('The WebSocket address is either invalid or unset. Breaking.')
      return Promise.reject(Error('WebSocket address is not set.'))
    }

    if (BaseUtils.isObjectDefined(this.websocket)) {
      if (this.websocket.readyState === WebSocket.OPEN) {
        Log.log('ColliderService: signaling channel already open.')
        return Promise.resolve()
      }
      // A socket that is still connecting or closing belongs to a previous
      // call; drop it so its late events cannot affect the new one.
      this.detachAndClose(this.websocket)
    }

    Log.log(`Opening signaling channel: ${this.wssUrl}`)
    return new Promise((resolve: any, reject: any) => {
      const ws: WebSocket = new WebSocket(this.wssUrl)
      this.websocket = ws

      ws.onopen = (): void => {
        if (this.websocket !== ws) {
          return // superseded by a newer socket
        }
        Log.log('Signaling channel opened.')

        ws.onerror = (event: any): void => {
          Log.warn(`Signaling channel error. ${event}`)
        }
        ws.onclose = (event: CloseEvent): void => {
          Log.log(`Collider channel closed with code:${event.code}`)
          // Ignore late close events of an old socket (e.g. after hangup +
          // rejoin): they must not clear or report on the current socket.
          if (this.websocket !== ws) {
            return
          }
          this.websocket = null
          this.registered = false
          this.dispatchEvent(ColliderServiceEvent.CLOSE, event.code)
        }

        resolve()
      }

      ws.onmessage = (event: any) => {
        if (this.websocket !== ws) {
          return
        }
        const message: any = Util.parseJSON(event.data)
        Log.log('Collider -> Client: ', message)
        if (!BaseUtils.isObjectDefined(message)) {
          Log.log('Failed to parse WSS message: ' + event.data)
          return
        }
        if (!StringUtils.isEmpty(message.error)) {
          Log.log('Signaling server error message: ' + message.error)
          return
        }
        this.dispatchEvent(ColliderServiceEvent.MESSAGE, message.msg)
      }

      ws.onerror = (ev: Event): void => {
        if (this.websocket === ws) {
          this.websocket = null
        }
        reject(Error(`WebSocket error. ${ev}`))
      }
    })
  }

  /**
   * True when the signaling channel is open and registered.
   *
   * @public
   * @returns {boolean}
   * @memberof ColliderService
   */
  public isOpen(): boolean {
    return (
      !!this.websocket &&
      this.websocket.readyState === WebSocket.OPEN &&
      this.registered
    )
  }

  /**
   * Detaches all handlers from a socket and closes it.
   *
   * @private
   * @param {WebSocket} ws
   * @memberof ColliderService
   */
  private detachAndClose(ws: WebSocket): void {
    ws.onopen = null
    ws.onmessage = null
    ws.onerror = null
    ws.onclose = null
    try {
      ws.close()
    } catch (e) {
      Log.warn('ColliderService: closing socket failed', e)
    }
    if (this.websocket === ws) {
      this.websocket = null
    }
  }

  /**
   * Responds on ping request.
   *
   * @public
   * @memberof ColliderService
   */
  public respondOnPingRequest(): void {
    const pingMessage: any = {
      cmd: 'ping',
      roomid: this.roomId,
      roomtype: this.ROOM_TYPE,
      clientid: this.clientID,
    }
    this.postMessage(pingMessage)
  }

  /**
   * Calls update session logic to clear non-referenced message out.
   *
   * @public
   * @param {string} sessionsList
   * @memberof ColliderService
   */
  public updateSession(sessionsList: string): void {
    const message: any = {
      cmd: 'session-update',
      roomid: this.roomId,
      roomtype: this.ROOM_TYPE,
      msg: sessionsList,
    }
    this.postMessage(message)
  }

  /**
   * Register client into room.
   *
   * @public
   * @param {string} roomId
   * @param {string} clientID
   * @returns {Promise<any>}
   * @memberof ColliderService
   */
  public register(roomId: string, clientID: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.roomId = roomId
      this.clientID = clientID

      if (!BaseUtils.isObjectDefined(this.roomId)) {
        Log.log('ERROR: Missing roomID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing roomID.' })
      }

      if (!BaseUtils.isObjectDefined(this.clientID)) {
        Log.log('ERROR: Missing clientID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing clientID.' })
      }

      if (!this.websocket || this.websocket.readyState !== WebSocket.OPEN) {
        return reject({ code: 0, message: 'WebSocket not open.' })
      }

      const registerMessage: object = {
        cmd: 'register',
        roomid: this.roomId,
        roomtype: this.ROOM_TYPE,
        clientid: this.clientID,
        token: Util.clientToken,
      }

      this.websocket.send(JSON.stringify(registerMessage))
      this.registered = true

      return resolve({ code: 1, message: 'Signaling channel registered.' })
    })
  }

  /**
   * Deregisters client form the websocket service.
   * 
   * @param roomId the room ID
   * @param clientId the client ID
   * @returns the deregistration result
   */
  deregister(roomId: string, clientId: string) {
    return new Promise((resolve, reject) => {
      
      if (!BaseUtils.isObjectDefined(this.roomId)) {
        Log.log('ERROR: Missing roomID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing roomID.' })
      }

      if (!BaseUtils.isObjectDefined(this.clientID)) {
        Log.log('ERROR: Missing clientID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing clientID.' })
      }

      if (!this.websocket || this.websocket.readyState !== WebSocket.OPEN) {
        return reject({ code: 0, message: 'WebSocket not open.' })
      }

      const registerMessage: object = {
        cmd: 'deregister',
        roomid: roomId,
        roomtype: this.ROOM_TYPE,
        clientid: clientId,
      }

      this.websocket.send(JSON.stringify(registerMessage))
      this.registered = false

      return resolve({ code: 1, message: 'Signaling channel deregistered.' })
    })
  }

  /**
   * Destroy application transmitter.
   */
  destroy() {
    this.dispatchEvent(ColliderServiceEvent.DESTROY)
  }

  public touch(roomId: string, clientID: string): Promise<any> {
    return new Promise((resolve, reject) => {
      // Only touch for the currently registered client. A stale caller (e.g. a
      // retry job of a previous call) must not change the channel identity.
      if (roomId !== this.roomId || clientID !== this.clientID) {
        return reject({ code: 0, message: 'Stale touch ignored.' })
      }

      if (!BaseUtils.isObjectDefined(this.roomId)) {
        Log.log('ERROR: Missing roomID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing roomID.' })
      }

      if (!BaseUtils.isObjectDefined(this.clientID)) {
        Log.log('ERROR: Missing clientID. Stopping client registration.')
        return reject({ code: 0, message: 'Missing clientID.' })
      }

      if (!this.websocket || this.websocket.readyState !== WebSocket.OPEN) {
        return reject({ code: 0, message: 'WebSocket not open.' })
      }

      const registerMessage: object = {
        cmd: 'touch',
        roomid: this.roomId,
        roomtype: this.ROOM_TYPE,
        clientid: this.clientID,
      }

      this.websocket.send(JSON.stringify(registerMessage))

      return resolve({ code: 1, message: 'Touch sent.' })
    })
  }

  /**
   * Closes signaling channel.
   *
   * @public
   * @param {boolean} async
   * @returns
   * @memberof ColliderService
   */
  public async close(async: boolean) {
    Log.log('Closing websocket.')
    if (!!this.websocket) {
      // Detach first: the close event of this socket arrives later and must
      // not be reported as an unexpected disconnect of a following call.
      this.detachAndClose(this.websocket)
    }

    const hadIdentity: boolean = !!this.clientID && !!this.roomId
    // Capture the URL, then reset the identity right away so a quick rejoin
    // starts clean even while the DELETE request is still in flight.
    const path: string = this.getWssPostUrl()
    this.clientID = null
    this.roomId = null
    this.registered = false

    if (!hadIdentity) {
      return
    }
    // Tell Collider that we're done.
    try {
      await Util.sendUrlRequest('POST', path, async, 'DELETE')
    } catch (error) {
      Log.log('Error deleting web socket connection: ' + error.message)
    }
  }

  /**
   * Sends a websocket message.
   *
   * @public
   * @param {*} message
   * @param {boolean} [persistant=true]
   * @returns
   * @memberof ColliderService
   */
  public send(message: any, persistant: boolean = true) {
    if (!this.roomId || !this.clientID) {
      Log.log('ERROR: ColliderService has not registered.')
      return
    }

    const wssMessage: object = {
      cmd: 'send',
      msg: message,
      persistant: persistant.toString(),
    }
    this.postMessage(wssMessage)
  }

  /**
   * Sends a message to other client.
   *
   * @param {string} roomId
   * @param {string} clientId
   * @param {string} otherClientId
   * @param {*} message
   * @returns
   * @memberof ColliderService
   */
  public sendToOther(
    roomId: string,
    clientId: string,
    otherClientId: string,
    message: any
  ) {
    if (!this.roomId || !this.clientID) {
      Log.log('ERROR: ColliderService has not registered.')
      return
    }
    const wssMessage: object = {
      cmd: 'send-to-other',
      roomid: roomId,
      clientid: clientId,
      otherid: otherClientId,
      msg: message,
    }
    this.postMessage(wssMessage)
  }

  /**
   * Broadcasts a message.
   *
   * @param {string} type
   * @param {*} data
   * @memberof ColliderService
   */
  public broadcast(inputType: string, inputData: any) {
    const wssMessage: object = {
      cmd: 'broadcast',
      msg: JSON.stringify({
        type: inputType,
        roomid: this.roomId,
        clientid: this.clientID,
        data: inputData,
      }),
    }
    this.postMessage(wssMessage)
  }

  /**
   * Gets WebSocket communication path.
   *
   * @public
   * @returns {string}
   * @memberof ColliderService
   */
  public getWssPostUrl(): string {
    return Util.withClientToken(
      `${this.wssPostUrl}/${this.roomId}/${this.clientID}`
    )
  }

  /**
   * If WebSocket connection is available then it sends a WebSocket message.
   * Otherwise, it sends a POST message.
   *
   * @private
   * @param {any} wssMessage
   * @memberof ColliderService
   */
  private postMessage(wssMessage: any): void {
    const msgString: string = JSON.stringify(wssMessage)
    if (this.websocket && this.websocket.readyState === WebSocket.OPEN) {
      this.websocket.send(msgString)
    } else {
      this.post(this.getWssPostUrl(), wssMessage.msg)
    }
  }
}
