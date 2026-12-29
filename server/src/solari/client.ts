/**
 * Solari client wrapper. All Solari Browser SDK calls go through here.
 * Lifecycle: browserSession.close() releases the browser and the Solari
 * session slot; solari.close() shuts down the loopback proxy on process exit.
 */
import { Solari } from "@solarisdk/browser";
import { config } from "../config/index.js";

let browserSolari: Solari | null = null;

export function getBrowserSolari(): Solari {
  if (!browserSolari) {
    if (!config.solariApiKey) throw new Error("SOLARI_API_KEY is not configured");
    browserSolari = new Solari({ apiKey: config.solariApiKey });
  }
  return browserSolari;
}

export async function closeAllClients(): Promise<void> {
  if (browserSolari) {
    try {
      await browserSolari.close();
    } catch (err) {
      console.error("Error closing Solari client:", err instanceof Error ? err.message : err);
    }
    browserSolari = null;
  }
}
