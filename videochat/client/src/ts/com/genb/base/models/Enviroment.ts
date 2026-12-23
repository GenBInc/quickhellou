export class Enviroment {
  public static LOCAL: string = "local";
  public static SANDBOX: string = "sandbox";
  public static PRODUCTION: string = "production";

  public static LOCAL_HOSTNAME: string = "Computer";
  // Was `"elara.genesi.pl" || "test.venturevisa.com"`, which is always the first.
  public static SANDBOX_HOSTNAME: string = "elara.genesi.pl";
  public static PRODUCTION_HOSTNAME: string = "deposit.venturevisa.com";
}
