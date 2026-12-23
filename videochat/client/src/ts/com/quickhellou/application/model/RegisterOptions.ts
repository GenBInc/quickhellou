/**
 * Peer registration data.
 *
 * @export
 * @class RegisterOptions
 */
export class RegisterOptions {
  public name: string = "remoteClientRegistered";
  public clientId: string;
  public sessionId: string;
  public type: string;
  public uuid: string;
  /** Name shown on the tile (SFU calls), '' when none was set. */
  public displayName: string = '';
}
