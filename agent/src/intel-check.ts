// Live check of Firecrawl scam intel. Usage: npx tsx src/intel-check.ts
import "dotenv/config";
import { scamIntel } from "./integrations.js";
const t = Date.now();
const intel = await scamIntel();
console.log(`${Date.now() - t}ms: ${intel.domains.size} domains, ${intel.addresses.size} addresses`);
for (const d of ["raydlum.io", "phantomweb.app", "solana.com"]) console.log(d, intel.domains.has(d) ? "LISTED" : "not listed");
