import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { createTransport } from 'nodemailer';
import { randomUUID } from 'node:crypto';

const user = process.argv[2]?.trim() || '';
if (!/^[a-z0-9._+-]+@gmail\.com$/i.test(user) || !process.stdin.isTTY) {
  console.error('Run npm run setup:gmail -- your-address@gmail.com in an interactive terminal.');
  process.exit(1);
}
const file = '.env.local';
const original = readFileSync(file, 'utf8');
const input = createInterface({
  input: process.stdin, terminal: true, historySize: 0,
  output: new Writable({ write(_chunk, _encoding, done) { done(); } })
});
input.on('SIGINT', () => { input.close(); process.exit(1); });
console.log('Enter the 16-character Google App Password (hidden). Do not use your Gmail login password.');
const pass = (await input.question('')).replace(/\s/g, '');
input.close();
if (!/^[a-z0-9]{16}$/i.test(pass)) {
  console.error('Expected a 16-character App Password. No settings changed.');
  process.exit(1);
}
const smtp = createTransport({
  host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass },
  connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
});
try {
  await smtp.verify();
} catch (error) {
  console.error(error.code === 'EAUTH' ? 'Google rejected the credentials. Check the account and App Password.' :
    'Cannot verify Gmail SMTP. Check network access to smtp.gmail.com on port 465.');
  process.exit(1);
}
const updated = original.replace(/^[ \t]*(?:export[ \t]+)?(?:EMAIL_PROVIDER|GMAIL_USER|GMAIL_APP_PASSWORD)[ \t]*=.*$/gm, '')
  + '\nEMAIL_PROVIDER=gmail\nGMAIL_USER=' + user + '\nGMAIL_APP_PASSWORD=' + pass + '\n';
if (original !== readFileSync(file, 'utf8')) throw new Error('Settings changed during setup. Please retry.');
const tmp = '.env.' + randomUUID() + '.local';
writeFileSync(tmp, updated, { flag: 'wx', mode: 0o600 });
try { renameSync(tmp, file); } finally { rmSync(tmp, { force: true }); }
console.log('Gmail SMTP verified. Settings saved. Restart StudioPulse. No email was sent.');
