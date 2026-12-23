import nodemailer from "nodemailer";
import { config } from "./config.ts";

const transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : null;

export async function sendTest(to: string): Promise<void> {
	await transport?.sendMail({ from: config.mailFrom, to, subject: "equzex test", text: "Password reset emails work." });
}

export async function sendReset(to: string, token: string): Promise<void> {
	await transport?.sendMail({
		from: config.mailFrom,
		to,
		subject: "Reset your equzex password",
		text: `Open this link within one hour to choose a new password:\n\n${config.publicUrl}/reset#${token}\n\nIf you did not ask for this, ignore this email.`,
	});
}
