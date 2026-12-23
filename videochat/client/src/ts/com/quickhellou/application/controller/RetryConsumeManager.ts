import { ColliderService } from '../service/ColliderService'
import { PeerConnectionClient } from '../../PeerConnectionClient'
import { Log } from '../../../genb/base/utils/Log'
import { RetryJobEvent } from '../events/RetryJobEvent'
import { FormService } from '../../../genb/base/services/FormService'
import { BaseUtils } from '../../../genb/base/utils/BaseUtils'
import { Util } from '../../Util'

export class RetryConsumeManager extends FormService {
  private colliderService: ColliderService
  private pcClient: PeerConnectionClient
  private roomId: string
  private clientId: string
  private hostUrl: string

  private status: string = '__init__'
  private timer: number = null

  /**
   * Creates an instance of RetryConsumeManager.
   *
   * @param {ColliderService} colliderService
   * @param {PeerConnectionClient} pcClient
   * @memberof RetryConsumeManager
   */
  constructor(
    colliderService: ColliderService,
    pcClient: PeerConnectionClient,
    roomId: string,
    clientId: string,
    hostUrl: string
  ) {
    super()
    this.colliderService = colliderService
    this.pcClient = pcClient
    this.roomId = roomId
    this.clientId = clientId
    this.hostUrl = hostUrl
  }

  /**
   * Starts jobs.
   *
   * @memberof RetryConsumeManager
   */
  public start(): void {
    this.status = 'touch'
    this.doJob()
  }

  /**
   * Triggers next job.
   *
   * @memberof RetryConsumeManager
   */
  public next() {
    if (this.status !== 'stopped') {
      this.status = 'consume'
    }
  }

  /**
   * Stops the job for good (hangup, peer removed). Pending timers are cleared
   * and late responses are ignored.
   */
  public stop(): void {
    this.status = 'stopped'
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
  }

  /**
   * Requests doing a job.
   *
   * @private
   * @memberof RetryConsumeManager
   */
  private doJob(): void {
    Log.log('**** status', this.status)

    this.timer = null
    if (this.status === 'stopped' || !this.pcClient.requireDataConsume) {
      return
    }

    if (this.status === 'touch') {
      this.touch()
    } else if (this.status === 'consume') {
      this.consume()
    }
    if (this.status !== 'complete' && this.status !== 'stopped') {
      this.timer = window.setTimeout(() => {
        this.doJob()
      }, 3000)
    }
  }

  /**
   * Request touch in go app.
   *
   * @private
   * @memberof RetryConsumeManager
   */
  private touch(): void {
    this.colliderService.touch(this.roomId, this.clientId).catch(() => {
      // stale or channel not open: nothing to do, consume retries anyway
    })
  }

  /**
   * Requests consume in py app.
   *
   * @private
   * @memberof RetryConsumeManager
   */
  private consume(): void {
    this.post(
      Util.withClientToken(
        `${this.hostUrl}/consume/${this.roomId}/${this.pcClient.getSessionId()}/${this.clientId}`
      )
    ).then((result: any) => {
      if (!result || this.status === 'stopped') {
        return
      }
      const resultJson: any = JSON.parse(result)
      const messages: any[] = resultJson.messages
      if (!BaseUtils.isObjectDefined(messages)) {
        return
      }
      messages.forEach((message) => {
        this.pcClient.receiveSignalingMessage(message)
      })
      if (messages.length > 0) {
        this.pcClient.requireDataConsume = false
        this.status = 'complete'
        this.dispatchEvent(RetryJobEvent.COMPLETE)
      }
    })
  }
}
