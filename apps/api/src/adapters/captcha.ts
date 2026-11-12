/** Bot check for public forms. Placeholder: token `dev-ok`. Later: Cloudflare Turnstile. */
export interface Captcha {
  verify(token: string, ip: string | null): Promise<boolean>;
}

export const DEV_CAPTCHA_TOKEN = "dev-ok";

export class DevCaptcha implements Captcha {
  async verify(token: string) {
    return token === DEV_CAPTCHA_TOKEN;
  }
}
