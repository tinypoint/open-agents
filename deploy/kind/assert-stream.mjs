import { readFile } from "node:fs/promises";

const paths = process.argv.slice(2);
if (paths.length !== 2) {
  throw new Error("Usage: node assert-stream.mjs FIRST_FILE RESUMED_FILE");
}

const chunks = [];
for (const path of paths) {
  const contents = await readFile(path, "utf8");
  for (const line of contents.split("\n").filter(Boolean)) {
    chunks.push(JSON.parse(line));
  }
}

if (chunks.length !== 5) {
  throw new Error(`Expected 5 chunks, received ${chunks.length}`);
}
const indexes = chunks.map(({ index }) => index);
if (new Set(indexes).size !== indexes.length) {
  throw new Error(`Duplicate stream indexes: ${JSON.stringify(indexes)}`);
}
for (let index = 0; index < chunks.length; index += 1) {
  const chunk = chunks[index];
  if (chunk.index !== index || chunk.value !== `durable-chunk-${index}`) {
    throw new Error(`Unexpected chunk at position ${index}`);
  }
}

console.log("Durable stream is complete, ordered, and duplicate-free");
