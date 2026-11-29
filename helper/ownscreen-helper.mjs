// Started by Chrome or Firefox when OwnScreen talks to the helper.
// Answers on stdout; stdout must carry nothing else.
import { dataFolder } from "./paths.mjs";
import { createHandler, encodeMessage, messageReader } from "./host.mjs";

const handle = createHandler({ folder: dataFolder() });
let pending = Promise.resolve();
process.stdin.on("data", messageReader(message => {
  pending = pending.then(async () => {
    const reply = encodeMessage(await handle(message));
    await new Promise(resolve => process.stdout.write(reply, resolve));
  });
}));
process.stdin.on("end", () => { pending.finally(() => process.exit(0)); });
