// Entry point for the Render WEB service: `node dist/serve.js` (or `tsx src/serve.ts`).
import { connect } from "./pg.js";
import { createApiServer } from "./api/server.js";

const db = connect();
const port = Number(process.env.PORT ?? 3000);
createApiServer(db as any).listen(port, () => console.log(`API listening on :${port}`));

process.on("SIGTERM", async () => { await db.end(); process.exit(0); });
