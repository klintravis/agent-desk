// Third test reporter of scripts/run-files.mjs (only with --write-timings): `<file>\t<duration_ms>` per top-level test or file-level failure; the runner has no event for a passing file as a whole.
export default async function* (source) {
  for await (const event of source) if ((event.type === 'test:pass' || event.type === 'test:fail') && event.data.nesting === 0) yield `${event.data.file}\t${event.data.details.duration_ms}\n`;
}
