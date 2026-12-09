import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { getConfig, getDMMF } = require("@prisma/internals");
const { GeneratorProcess } = require("@prisma/generator-helper");
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(projectRoot, "prisma", "schema.prisma");
const datamodel = await fs.readFile(schemaPath, "utf8");
const schemaFiles = [[schemaPath, datamodel]];
const config = await getConfig({ datamodel: schemaFiles, ignoreEnvVarErrors: true });
const clientGenerator = config.generators.find((item) => item.provider.value === "prisma-client-js");
if (!clientGenerator) throw new Error("The schema must declare a prisma-client-js generator.");
if (clientGenerator.config.engineType !== "client") {
  throw new Error('Offline generation requires generator engineType = "client".');
}

const generatorPath = require.resolve("@prisma/client/generator-build");
const generator = new GeneratorProcess(generatorPath, { isNode: true });
try {
  await generator.init();
  const manifest = await generator.getManifest({
    ...clientGenerator,
    output: { fromEnvVar: null, value: path.join(projectRoot, "node_modules", ".prisma", "client") },
  });
  if (!manifest || manifest.requiresEngines?.length) {
    throw new Error("Prisma Client requested a downloaded engine; check the Prisma engineType setting.");
  }
  await generator.generate({
    generator: {
      ...clientGenerator,
      output: { fromEnvVar: null, value: path.join(projectRoot, "node_modules", ".prisma", "client") },
    },
    otherGenerators: config.generators.filter((item) => item.name !== clientGenerator.name),
    schemaPath,
    datamodel,
    dmmf: await getDMMF({ datamodel: schemaFiles }),
    datasources: config.datasources,
    version: require("@prisma/client/package.json").version,
    binaryPaths: { schemaEngine: {}, queryEngine: {}, libqueryEngine: {} },
    // `engineType = "client"` uses the driver adapter instead of a downloaded
    // query-engine binary. Keep noEngine false so Prisma enables adapter support.
    noEngine: false,
    allowNoModels: true,
    envPaths: { rootEnvPath: null, schemaEnvPath: undefined },
  });
} finally {
  generator.stop();
}
console.log("Prisma Client generated with the client engine (no downloaded query engine required).");
