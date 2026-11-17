// Windows only: runStep (lib/check.mjs) runs each step through this relay, spawned detached with a stdin pipe it never writes.
// A desk process killed from outside (taskkill without /T, Ctrl+C) takes only its direct child down; the relay outlives it,
// sees its stdin end, and kills the step's tree. argv[2]: JSON [cmd, args, shell]; cwd and env come from the relay's own.
const { spawn, spawnSync } = require('node:child_process');
const { writeSync } = require('node:fs');

const [cmd, args, shell] = JSON.parse(process.argv[2]);
const c = spawn(cmd, args, { shell, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
// fd 3 hands runStep a spawn error, which it reports as if it had spawned the step itself
c.on('error', ({ code, message, errno, syscall, path, spawnargs }) => writeSync(3, JSON.stringify({ code, message, errno, syscall, path, spawnargs })));
c.on('close', (code) => process.exit(code ?? 1));

const orphaned = () => {
  // until it is reaped, the child's handle pins its pid, so taskkill cannot hit a reused one
  if (c.pid && c.exitCode === null && c.signalCode === null) spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true });
  process.exit(1);
};
process.stdin.on('end', orphaned).on('close', orphaned).on('error', orphaned).resume();
