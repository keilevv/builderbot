import { createBot, createProvider, createFlow } from "@builderbot/bot";
import { MemoryDB as Database } from "@builderbot/bot";
import { BaileysProvider as Provider } from "@builderbot/provider-baileys";
import welcomeFlow from "./flows/welcome.js";
import registerFlow from "./flows/register.js";
import fullSamplesFlow from "./flows/sample.js";

const PORT = process.env.PORT ?? 3008;

// Globals so we can shut down cleanly
global.httpServer = null;
global.adapterProvider = null;

process.on("uncaughtException", (err) =>
  console.error("Uncaught Exception:", err)
);
process.on("unhandledRejection", (reason) =>
  console.error("Unhandled Rejection:", reason)
);
process.on("exit", (code) => console.log("Process exiting with code:", code));

const main = async () => {
  const adapterFlow = createFlow([welcomeFlow, registerFlow, fullSamplesFlow]);

  const adapterProvider = createProvider(Provider);
  global.adapterProvider = adapterProvider;

  const adapterDB = new Database();

  const { handleCtx, httpServer } = await createBot({
    flow: adapterFlow,
    provider: adapterProvider,
    database: adapterDB,
  });

  // --- ROUTES ---
  adapterProvider.server.post(
    "/v1/messages",
    handleCtx(async (bot, req, res) => {
      const { number, message, urlMedia } = req.body;
      await bot.sendMessage(number, message, { media: urlMedia ?? null });
      return res.end("sended");
    })
  );

  adapterProvider.server.post(
    "/v1/get-session",
    handleCtx(async (bot, req, res) => {
      try {
        const state = global.adapterProvider?.provider?.ws?.state;

        let isConnected =
          state === "open" ||
          global.adapterProvider?.provider?.isConnected === true;

        if (isConnected) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ status: "connected" }));
        }

        // NOT CONNECTED → return QR code
        const fs = await import("fs");

        const qrPath = "./bot.qr.png";

        if (!fs.existsSync(qrPath)) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(
            JSON.stringify({
              status: "disconnected",
              qr: null,
              message: "QR not generated yet",
            })
          );
        }

        const image = fs.readFileSync(qrPath);
        res.writeHead(200, { "Content-Type": "image/png" });
        return res.end(image);
      } catch (err) {
        console.error("Error in get-session:", err);
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ status: "error", error: err.message }));
      }
    })
  );

  adapterProvider.server.post(
    "/v1/register",
    handleCtx(async (bot, req, res) => {
      const { number, name } = req.body;
      await bot.dispatch("REGISTER_FLOW", { from: number, name });
      return res.end("trigger");
    })
  );

  adapterProvider.server.post(
    "/v1/samples",
    handleCtx(async (bot, req, res) => {
      const { number, name } = req.body;
      await bot.dispatch("SAMPLES", { from: number, name });
      return res.end("trigger");
    })
  );

  adapterProvider.server.post(
    "/v1/blacklist",
    handleCtx(async (bot, req, res) => {
      const { number, intent } = req.body;
      if (intent === "remove") bot.blacklist.remove(number);
      if (intent === "add") bot.blacklist.add(number);

      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ status: "ok", number, intent }));
    })
  );

  httpServer(+PORT);

  console.log(`🛜 HTTP Server ON :${PORT}`);
};

const shutdown = async (signal) => {
  console.log(`\n🛑 Received ${signal}. Shutting down cleanly...`);

  try {
    if (global.httpServer) {
      await new Promise((resolve) => global.httpServer.close(resolve));
      console.log("✅ HTTP server closed");
    }

    const ws = global.adapterProvider?.provider?.ws;
    if (ws?.close) {
      await ws.close();
      console.log("✅ Baileys socket closed");
    }
  } catch (err) {
    console.error("❌ Error during shutdown:", err);
  } finally {
    process.exit(0);
  }
};

process.on("SIGINT", shutdown); // Ctrl + C
process.on("SIGTERM", shutdown); // kill <pid>
process.on("SIGTSTP", shutdown); // Ctrl + Z (PREVENTS SUSPEND BUG)

main().catch((err) => {
  console.error("Fatal error starting bot:", err);
  process.exit(1);
});
