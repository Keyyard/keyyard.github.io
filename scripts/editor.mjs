// `npm run editor`: starts the dev server and opens the playground world editor.
// The editor only exists in dev builds, so it never ships to the live site.
import { spawn } from "node:child_process";

const path = "/playground?editor=1";
let opened = false;

const dev = spawn("npx", ["next", "dev", ...process.argv.slice(2)], {
  shell: true,
  stdio: ["inherit", "pipe", "inherit"],
});

function openBrowser(url) {
  const cmd =
    process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  spawn(cmd, { shell: true, stdio: "ignore", detached: true }).unref();
}

let base = "http://localhost:3000";
dev.stdout.on("data", (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  const local = text.match(/Local:\s+(http:\/\/[^\s]+)/);
  if (local) base = local[1].replace(/\/$/, "");
  if (!opened && /Ready in|ready started/i.test(text)) {
    opened = true;
    const url = base + path;
    console.log(`\n  World editor: ${url}  (F8 toggles editor / play)\n`);
    openBrowser(url);
  }
});

dev.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => dev.kill(sig));
