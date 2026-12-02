/**
 * Root Forwarder for MongoDB Logical Backup Tool
 * File: scripts/mongodb-backup.js
 *
 * Delegates execution to backend/scripts/mongodb-backup.js
 */

const backupTool = require("../backend/scripts/mongodb-backup.js");

if (require.main === module) {
  const args = process.argv.slice(2);
  const isExecute = args.includes("--execute");
  const dryRun = !isExecute || args.includes("--dry-run");
  const keepArg = args.find((a) => a.startsWith("--keep="));
  const keep = keepArg ? parseInt(keepArg.split("=")[1], 10) : null;

  console.log("==================================================");
  console.log(`BUYBOX MONGODB LOGICAL BACKUP TOOL [${dryRun ? "DRY-RUN INSPECTION" : "EXECUTE"}]`);
  console.log("==================================================");

  backupTool
    .createBackup({ dryRun, keep })
    .then((report) => {
      console.log(`- Database: ${report.sourceDatabase} (${report.sourceUriMasked})`);
      console.log(`- Total Collections: ${report.totalCollections}`);
      console.log(`- Total Documents: ${report.totalDocuments}`);
      if (!dryRun) {
        console.log(`- Total Archive Size: ${(report.totalBytes / 1024).toFixed(2)} KB`);
        console.log(`- Backup Directory: ${report.targetDir}`);
        console.log(`- Manifest: ${report.targetDir}/manifest.json`);
      }
      console.log(`- Duration: ${report.durationMs}ms`);
      console.log("==================================================");
      if (dryRun) {
        console.log("NOTICE: This was a dry-run. No backup files were written.");
        console.log("To execute a live backup, re-run with: node scripts/mongodb-backup.js --execute");
      } else {
        console.log("STATUS: Backup completed and verified with SHA-256 manifests.");
      }
      console.log("==================================================");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Backup failed with error:", err.message);
      process.exit(1);
    });
}

module.exports = backupTool;
