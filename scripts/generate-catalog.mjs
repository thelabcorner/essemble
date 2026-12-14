// Read-only authoring command; intentionally not a consumer resolver or release gate.
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {rootDir} from "../src/catalog.mjs";
import {parseStrictJson,readPilotInputs,generateDescriptorCatalog} from "../src/component-descriptors.mjs";
const args=process.argv.slice(2);
try {
  if(args.length>1||args.some(x=>!["--check","--catalog"].includes(x)))throw Error("Usage: node scripts/generate-catalog.mjs [--check|--catalog]");
  const cbytes=await fs.readFile(path.join(rootDir,"registry","catalog.json"));
  const lbytes=await fs.readFile(path.join(rootDir,"essemble.lock.json"));
  const catalog=parseStrictJson(cbytes.toString("utf8")),lock=parseStrictJson(lbytes.toString("utf8"));
  const {catalog:generated,receipt}=generateDescriptorCatalog(catalog,lock,await readPilotInputs(rootDir,catalog,lock));
  const hash=b=>createHash("sha256").update(b).digest("hex");
  if(!cbytes.equals(await fs.readFile(path.join(rootDir,"registry","catalog.json")))||!lbytes.equals(await fs.readFile(path.join(rootDir,"essemble.lock.json"))))throw Error("Catalog or source lock changed during generation; retry against a stable snapshot");
  const report={...receipt,baselineFileSha256:hash(cbytes),sourceLockFileSha256:hash(lbytes)};
  if(args[0]==="--catalog")console.log(JSON.stringify(generated,null,2));
  else if(args[0]==="--check"){
    console.log(JSON.stringify(report,null,2));
    if(!receipt.equivalent)process.exitCode=2;
  }else console.log(JSON.stringify({catalog:generated,receipt:report},null,2));
}catch(error){console.error("Descriptor catalog generation failed: "+error.message);process.exitCode=1;}