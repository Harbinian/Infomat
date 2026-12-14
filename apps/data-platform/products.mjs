import { digest } from './catalog.mjs';
import { runJob, examples, exampleNames } from './jobs.mjs';

// Only bundled, synthetic inputs can reach the browser. Local job results use a separate repository.
export function demoProducts(catalog) {
  const available = exampleNames.flatMap((name) => {
    try {
      return examples(catalog, name);
    } catch (error) {
      if (error.code !== 'JOB_FIELD') throw error;
      return [];
    }
  });
  return available.map(({ title, contract, inputs }) => {
    const result = runJob({ catalog, contract, inputs });
    return {
      id: result.id,
      name: title,
      version: catalog.version,
      revision: digest(JSON.stringify({ contract, inputs, result })),
      accepted: result.summary.outputRows,
      rejected: result.summary.rejectedRows,
      columns: result.columns,
      rows: result.rows,
      issues: result.rejected,
      lineage: result.lineage,
    };
  });
}
