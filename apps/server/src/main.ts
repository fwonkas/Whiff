import { loadServerConfig } from "./config.ts";
import { startServer } from "./server.ts";

const server = await startServer(loadServerConfig());
const stop = () => void server.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
