// Second test reporter of scripts/run-files.mjs: one failed test file path per line, read back to decide the flake retry. The runner dedupes.
export default async function* (source) {
  for await (const event of source) if (event.type === 'test:fail' && event.data.todo === undefined) yield `${event.data.file}\n`;
}
