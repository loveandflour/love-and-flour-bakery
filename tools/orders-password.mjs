// Makes the two secrets the orders page (/orders) needs, for Netlify's
// environment variables (Site configuration → Environment variables).
//
//   node tools/orders-password.mjs
//
// It asks for the password without showing it, then prints:
//   ORDERS_PASSWORD_HASH   the password, hashed with scrypt (never the password)
//   ORDERS_SESSION_SECRET  a random key that signs login cookies
// Changing either one logs every device out.
//
// For scripts: ORDERS_PASSWORD=… node tools/orders-password.mjs --quiet
import { scrypt, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const LOG_N = 15; // N = 32768
const R = 8;
const P = 1;

function ask(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      // echo only the prompt, not the typed characters
      if (s.includes(question)) process.stdout.write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const quiet = process.argv.includes('--quiet');
let password = process.env.ORDERS_PASSWORD;
if (!password) {
  password = await ask('Password for the orders page: ');
  const again = await ask('Same password again: ');
  if (password !== again) {
    console.error('The two passwords did not match.');
    process.exit(1);
  }
}
if (password.length < 12) {
  console.error('Use at least 12 characters (a few random words works well).');
  process.exit(1);
}

const salt = randomBytes(16);
const hash = await new Promise((resolve, reject) =>
  scrypt(password, salt, 32, { N: 2 ** LOG_N, r: R, p: P, maxmem: 256 * 2 ** LOG_N * R }, (e, k) => (e ? reject(e) : resolve(k))),
);

if (!quiet) console.log('\nAdd these two in Netlify → Project configuration → Environment variables:\n');
console.log(`ORDERS_PASSWORD_HASH=scrypt:${LOG_N}:${R}:${P}:${salt.toString('base64')}:${hash.toString('base64')}`);
console.log(`ORDERS_SESSION_SECRET=${randomBytes(32).toString('base64url')}`);
