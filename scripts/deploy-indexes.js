/**
 * Root Forwarder for MongoDB Index Deployment Tool
 * File: scripts/deploy-indexes.js
 *
 * Delegates execution to backend/scripts/deploy-indexes.js
 */

const deployTool = require("../backend/scripts/deploy-indexes.js");

if (require.main === module) {
  const args = process.argv.slice(2);
  const isApply = args.includes("--apply");
  const targetColArg = args.find((a) => a.startsWith("--collection="));
  const targetCollection = targetColArg ? targetColArg.split("=")[1] : null;

  console.log("================================================================================");
  console.log(`BUYBOX E-COMMERCE — MONGODB INDEX DEPLOYMENT TOOL (${isApply ? "APPLY MODE" : "READ-ONLY AUDIT MODE"})`);
  console.log("================================================================================");

  deployTool.auditIndexes({ targetCollection }).then(async (audit) => {
    console.log(`Database:                   ${audit.database}`);
    console.log(`Models Audited:             ${audit.modelsAudited}`);
    console.log(`Total Declared Indexes:     ${audit.summary.declaredCount}`);
    console.log(`Matching Live Indexes:      ${audit.summary.matchingCount}`);
    console.log(`Missing Indexes:            ${audit.summary.missingCount}`);
    console.log(`Conflicting Indexes:        ${audit.summary.conflictsCount}`);
    console.log(`Extra Indexes:              ${audit.summary.extraCount}`);
    console.log(`Duplicate Key Risks:        ${audit.summary.duplicateRisksCount}`);
    console.log("================================================================================");

    if (audit.summary.missingCount > 0) {
      console.log(`\n[Missing Indexes (${audit.summary.missingCount})]:`);
      for (const [col, c] of Object.entries(audit.collections)) {
        if (c.missing.length === 0) continue;
        console.log(`\n• Collection '${col}' (${c.modelName}) — Missing ${c.missing.length}:`);
        for (const m of c.missing) {
          console.log(`    - Keys: ${JSON.stringify(m.key)} | Options: ${JSON.stringify(m.options)}`);
        }
      }
    }

    if (isApply) {
      const deployRes = await deployTool.deployIndexes({ targetCollection, apply: true });
      console.log(`\nDeployed ${deployRes.indexesCreated} indexes.`);
    } else {
      console.log("\n-> Run with '--apply' to deploy approved missing indexes.");
    }
    process.exit(0);
  }).catch((err) => {
    console.error("Fatal deployment error:", err);
    process.exit(1);
  });
}

module.exports = deployTool;
