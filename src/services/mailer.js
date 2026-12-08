import nodemailer from 'nodemailer';

export class OtpMailer {
  constructor({ host, port = 465, user, pass, from, logger } = {}) {
    this.host = host || null;
    this.port = Number(port) || 465;
    this.user = user || null;
    this.pass = pass || null;
    this.from = from || user || 'no-reply@pulsegate.local';
    this.logger = logger;
    this.transporter = null;

    if (this.host && this.user && this.pass) {
      this.transporter = nodemailer.createTransport({
        host: this.host,
        port: this.port,
        secure: this.port === 465,
        auth: {
          user: this.user,
          pass: this.pass,
        },
      });
    }
  }

  get isSmtpConfigured() {
    return Boolean(this.transporter);
  }

  async sendOtp({ to, otp, scope, expiresInSeconds }) {
    const isAdmin = scope === 'admin-login';
    const subject = isAdmin
      ? `[PulseGate Admin] Your Admin Portal Login OTP: ${otp}`
      : `[PulseGate] Your Sign-Up Verification OTP: ${otp}`;

    const text = isAdmin
      ? `Your PulseGate Admin Portal (/admin) one-time password is: ${otp}\n\nExpires in ${Math.floor(expiresInSeconds / 60)} minutes. Do not share this code.`
      : `Welcome to PulseGate! Your sign-up verification one-time password is: ${otp}\n\nExpires in ${Math.floor(expiresInSeconds / 60)} minutes.`;

    if (!this.transporter) {
      return { deliveryMode: 'sandbox', deliveredTo: to };
    }

    await this.transporter.sendMail({
      from: this.from,
      to,
      subject,
      text,
    });

    this.logger?.info({ to, scope }, 'Sent OTP verification email via SMTP');
    return { deliveryMode: 'smtp', deliveredTo: to };
  }
}
