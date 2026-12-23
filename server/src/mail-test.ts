// Checks the mail settings: node server/src/mail-test.ts you@example.com
import { config } from "./config.ts";
import { sendTest } from "./mail.ts";

const to = process.argv[2];
if (!config.smtpUrl) console.error("SMTP_URL is empty in .env.");
else if (!to?.includes("@")) console.error("Give the address that should receive the test, for example you@example.com.");
else {
	try {
		await sendTest(to);
		console.log(`Sent. Look in the inbox and the spam folder of ${to}.`);
		process.exit(0);
	} catch (e) {
		// Never print the settings themselves: they hold the password.
		console.error(`Not sent: ${(e as Error).message}`);
	}
}
process.exit(1);
