// Asks for the sign-in keys in the terminal (typing is hidden) and saves them to .env.local, which is
// git-ignored and never uploaded. Press Enter to skip any you don't have yet. Run: node scripts/setup-secrets.mjs
import fs from "node:fs";
import readline from "node:readline";

const ASK = [
  ["SUPABASE_ACCESS_TOKEN", "Supabase access token (supabase.com/dashboard/account/tokens)", true],
  ["GOOGLE_CLIENT_ID", "Google OAuth Client ID (ends in .apps.googleusercontent.com)", false],
  ["GOOGLE_CLIENT_SECRET", "Google OAuth Client secret", true],
  ["SMTP_USER", "Gmail address that sends sign-in emails", false],
  ["SMTP_PASS", "Gmail app password (16 letters)", true],
];

function ask(label, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => rl.output.write(s.includes(label) ? s : s.replace(/[^\r\n]/g, "•"));
    }
    rl.question(`${label}: `, (a) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(a.trim().replace(/\s+/g, hidden ? "" : " "));
    });
  });
}

const file = ".env.local";
let env = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const saved = [];
for (const [key, label, hidden] of ASK) {
  const v = await ask(label + " (Enter to skip)", hidden);
  if (!v) continue;
  const line = `${key}=${v}`;
  env = new RegExp(`^${key}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${key}=.*$`, "m"), line) : `${env.replace(/\n?$/, "\n")}${line}\n`;
  saved.push(key);
}
fs.writeFileSync(file, env);
console.log(saved.length ? `Saved: ${saved.join(", ")}. Tell Claude "saved".` : "Nothing saved.");
