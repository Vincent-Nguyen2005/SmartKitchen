import nodemailer, { Transporter } from "nodemailer";

export class MailServiceError extends Error {
  constructor(message: string, readonly code: "EMAIL_NOT_CONFIGURED" | "EMAIL_DELIVERY_FAILED") {
    super(message);
    this.name = "MailServiceError";
  }
}

/**
 * The two code emails. Each purpose has its own subject, wording and code, so a registration code and a password
 * reset code can never be mistaken for each other (Vietnamese, as in the app):
 * - "verification": registration (POST /register, /resend-otp): "Mã xác nhận đăng ký", 6 digits, 5 minutes;
 * - "reset": Quên mật khẩu (POST /password-reset/request, also its "Gửi lại mã"): "Mã đặt lại mật khẩu", 8 digits,
 *   10 minutes.
 */
export type CodeEmailPurpose = "verification" | "reset";
export const CODE_EMAILS: Record<CodeEmailPurpose, { subject: string; heading: string; intro: string; expiry: string; text: (code: string) => string }> = {
  verification: {
    subject: "Mã xác nhận đăng ký SmartKitchen",
    heading: "Mã xác nhận đăng ký",
    intro: "Nhập mã này trong ứng dụng để hoàn tất đăng ký tài khoản SmartKitchen.",
    expiry: "Mã có hiệu lực trong 5 phút. Nếu bạn không đăng ký, hãy bỏ qua email này.",
    text: (code) => `Mã xác nhận đăng ký SmartKitchen của bạn là ${code}. Mã có hiệu lực trong 5 phút. Nếu bạn không đăng ký, hãy bỏ qua email này.`,
  },
  reset: {
    subject: "Mã đặt lại mật khẩu SmartKitchen",
    heading: "Mã đặt lại mật khẩu",
    intro: "Nhập mã này trong ứng dụng (Quên mật khẩu) để đặt mật khẩu mới.",
    expiry: "Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.",
    text: (code) => `Mã đặt lại mật khẩu SmartKitchen của bạn là ${code}. Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.`,
  },
};

export class MailService {
  private transporter?: Transporter;

  /** Registration code (register / resend-otp). */
  async sendOtpEmail(email: string, otpCode: string): Promise<void> {
    await this.sendCodeEmail("verification", email, otpCode, "Unable to send the verification email. Please try again later.");
  }

  /** Password reset code (Quên mật khẩu and its "Gửi lại mã"). */
  async sendPasswordResetEmail(email: string, code: string): Promise<void> {
    await this.sendCodeEmail("reset", email, code, "Unable to send the password reset email. Please try again later.");
  }

  private async sendCodeEmail(purpose: CodeEmailPurpose, email: string, code: string, failure: string): Promise<void> {
    const transporter = this.getTransporter();
    const template = CODE_EMAILS[purpose];
    try {
      const result = await transporter.sendMail({
        from: process.env.EMAIL_FROM || `SmartKitchen App <${process.env.SMTP_USER}>`,
        to: email,
        subject: template.subject,
        text: template.text(code),
        html: this.renderCodeEmail(purpose, code),
      });
      if (!result.accepted?.length) throw new Error("SMTP rejected the recipient");
    } catch (error) {
      // No address or code in the log: only the purpose and the error.
      console.error(`[auth-service] ${purpose} email delivery failed:`, error instanceof Error ? error.message : String(error));
      throw new MailServiceError(failure, "EMAIL_DELIVERY_FAILED");
    }
  }

  private getTransporter(): Transporter {
    if (this.transporter) return this.transporter;
    const host = process.env.SMTP_HOST || "smtp.gmail.com";
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER;
    const password = process.env.SMTP_PASS;
    const isLocalMailpit = host === "mailpit";
    if ((!isLocalMailpit && (!user || !password)) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new MailServiceError("Email delivery is not configured on the server.", "EMAIL_NOT_CONFIGURED");
    }
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      ...(!isLocalMailpit && { auth: { user, pass: password } }),
      ...(isLocalMailpit && { ignoreTLS: true }),
      tls: { minVersion: "TLSv1.2" },
    });
    return this.transporter;
  }

  private renderCodeEmail(purpose: CodeEmailPurpose, code: string): string {
    const template = CODE_EMAILS[purpose];
    return `<!doctype html>
<html lang="vi">
  <body style="margin:0;background:#f4f7f3;font-family:Arial,sans-serif;color:#17211f">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fff;border:1px solid #e3e9e4;border-radius:16px">
          <tr><td style="padding:32px">
            <p style="margin:0 0 12px;color:#2f6b5f;font-size:16px;font-weight:bold">SmartKitchen</p>
            <h1 style="margin:0 0 12px;font-size:24px">${template.heading}</h1>
            <p style="margin:0;color:#68736f;font-size:15px;line-height:1.6">${template.intro}</p>
            <p style="margin:24px 0;padding:16px;background:#f4f7f3;border-radius:12px;text-align:center;color:#2f6b5f;font-size:32px;font-weight:bold;letter-spacing:8px">${code}</p>
            <p style="margin:0;color:#68736f;font-size:13px;line-height:1.6">${template.expiry}</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
  }
}
