// pnpm hash-password <password>: prints the PASSWORD_HASH value for the login gate.
import { hashPassword } from "@/lib/auth";

const password = process.argv[2];
if (!password) {
  console.error("Usage: pnpm hash-password <password>");
  process.exit(2);
}
console.log(hashPassword(password));
